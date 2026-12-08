import fs from "node:fs";
import path from "node:path";
import { zstdDecompressSync } from "node:zlib";
import type { OpenFields } from "@tracecraft/core";
import type { HarnessAdapter } from "./index.js";
import {
  array, Blocks, contentId, emitMessage, meta, metrics, num, readHead, readRows,
  record, role, str, text, timestamp, toolCall, toolStatus,
} from "./shared.js";

const CODEX_CALLS = new Set([
  "function_call", "custom_tool_call", "web_search_call", "tool_search_call",
  "local_shell_call", "image_generation_call",
]);
const CODEX_RESULTS = new Set(["function_call_output", "custom_tool_call_output", "tool_search_output"]);
const CODEX_EVENTS = new Set([
  "task_started", "task_complete", "turn_started", "turn_complete", "turn_aborted",
  "turn_interrupted", "thread_rolled_back", "context_compacted", "error", "warning",
]);

function eventMessage(payload: OpenFields): OpenFields | undefined {
  switch (payload.type) {
    case "user_message": return { role: "user", content: payload.message ?? payload.text };
    case "agent_message": return { role: "assistant", content: payload.message ?? payload.text };
    case "agent_reasoning": return { role: "thinking", content: payload.text ?? payload.message };
  }
}

function codexSpeech(value: OpenFields): OpenFields | undefined {
  if (value.type === "message") return { role: value.role, content: value.content };
  if (value.type === "reasoning" || value.type === "thinking") {
    return { role: "thinking", content: value.content ?? value.summary ?? value.text };
  }
}

export const codex: HarnessAdapter = {
  harness: "codex",
  detect(inputPath) {
    if (inputPath.toLowerCase().endsWith(".jsonl.zst")) return true;
    if (!inputPath.toLowerCase().endsWith(".jsonl") || !fs.statSync(inputPath).isFile()) return false;
    const head = readHead(inputPath);
    return readRows(inputPath, head).some(({ value }) => value.type === "session_meta" && value.payload) ||
      /^\s*\{[^{}\r\n]*"type"\s*:\s*"session_meta"/m.test(head);
  },
  decode(inputPath) {
    const input = inputPath.toLowerCase().endsWith(".zst")
      ? zstdDecompressSync(fs.readFileSync(inputPath)).toString("utf8") : undefined;
    const rows = readRows(inputPath, input);
    const blocks = new Blocks();
    const calls = new Map<string, { id: string; name: string | null | undefined }>();
    const ids = new Map<string, number>();
    const canonicalSpeech = new Set(rows.flatMap(({ value }) => {
      const speech = value.type === "response_item" ? codexSpeech(record(value.payload)) : undefined;
      return speech ? [JSON.stringify([speech.role, text(speech.content)])] : [];
    }));
    let sessionId: string | undefined;
    let title: string | undefined;
    let model: string | undefined;
    let thinkingLevel: string | undefined;
    let parentSessionId: string | undefined;

    for (const row of rows) {
      const item = record(row.value.payload);
      const type = str(item.type) ?? "";
      switch (row.value.type) {
        case "session_meta": {
          const nextId = str(item.id ?? item.session_id);
          if (nextId && sessionId && nextId !== sessionId) parentSessionId = sessionId;
          const spawn = record(record(record(item.source).subagent).thread_spawn);
          parentSessionId = str(item.parent_thread_id ?? spawn.parent_thread_id) ?? parentSessionId;
          sessionId = nextId ?? sessionId;
          title = str(item.title) ?? title;
          model = str(item.model) ?? model;
          const base = record(item.base_instructions).text;
          meta(blocks, row, "session_meta", base ?? item);
          continue;
        }
        case "turn_context":
          model = str(item.model) ?? model;
          thinkingLevel = str(item.effort ?? item.reasoning_effort) ?? thinkingLevel;
          meta(blocks, row, "turn_context", item);
          continue;
        case "compacted":
          meta(blocks, row, "compaction", item.message ?? item.summary ?? item);
          continue;
        case "event_msg": {
          const speech = eventMessage(item);
          const key = speech && JSON.stringify([speech.role, text(speech.content)]);
          if (speech && key && !canonicalSpeech.has(key)) {
            if (speech.role === "thinking") {
              blocks.add({
                block_id: contentId(row), kind: "thinking", role: "assistant",
                content: text(speech.content), timestamp: timestamp(row.value.timestamp),
                model: model ?? null, thinking_level: thinkingLevel ?? null,
                meta_data: row.value, raw_ref: row.ref,
              });
            } else {
              emitMessage(blocks, row, { ...item, ...speech, model, thinking_level: thinkingLevel });
            }
          } else if (type === "token_count") {
            const usage = record(record(item.info).last_token_usage);
            blocks.add({
              block_id: contentId(row), kind: "meta", role: "system", meta_kind: type,
              content: text(item), meta_data: row.value, raw_ref: row.ref,
              timestamp: timestamp(row.value.timestamp), think_tokens: num(usage.reasoning_output_tokens),
              output_tokens: num(usage.output_tokens),
            });
          } else {
            meta(blocks, row, (speech || CODEX_EVENTS.has(type)) ? type : "unknown_record", speech?.content);
          }
          continue;
        }
        case "response_item":
          break;
        default:
          meta(blocks, row);
          continue;
      }

      const callId = str(item.call_id);
      const nativeId = str(item.id) ?? callId;
      const baseId = nativeId ? `${type}:${nativeId}` : contentId(row);
      const seen = ids.get(baseId) ?? 0;
      ids.set(baseId, seen + 1);
      const id = seen ? `${baseId}:${seen}` : baseId;
      const provenance = {
        ...metrics(item), raw_ref: row.ref, meta_data: row.value,
        timestamp: timestamp(item.timestamp ?? row.value.timestamp), model: str(item.model) ?? model ?? null,
        thinking_level: str(item.thinking_level) ?? thinkingLevel ?? null,
      };
      if (type === "message") {
        emitMessage(blocks, row, { ...item, model: provenance.model, thinking_level: provenance.thinking_level }, id);
      } else if (type === "reasoning" || type === "thinking") {
        const thinking = item.content ?? item.summary ?? item.thinking ?? item.text;
        blocks.add({
          ...provenance, block_id: id, kind: "thinking", role: "assistant", content: text(thinking),
        });
      } else if (CODEX_CALLS.has(type)) {
        const tool = toolCall({ ...item, name: item.name ?? type, input: item.input ?? item.action }, id);
        blocks.add({ ...provenance, ...tool, block_id: id, kind: "tool_call", role: "tool" });
        if (tool.tool_call_id) calls.set(tool.tool_call_id, { id, name: tool.tool_name });
      } else if (CODEX_RESULTS.has(type)) {
        const call = callId ? calls.get(callId) : undefined;
        const output = item.output ?? item.tools ?? item.content ?? item;
        blocks.add({
          ...provenance, block_id: id, kind: "tool_result", role: "tool",
          content: text(output), parent_id: call?.id, tool_call_id: callId ?? null,
          tool_name: str(item.name) ?? call?.name ?? null, ok: toolStatus(item, record(output)),
        });
      } else {
        meta(blocks, row);
      }
    }
    return {
      harness: "codex", title: title ?? path.basename(inputPath).replace(/\.jsonl(?:\.zst)?$/i, ""),
      source_identity_kind: sessionId ? "native" : "location",
      native_session_id: sessionId, primary_model: model ?? null,
      lineage: parentSessionId ? { parent_session_id: parentSessionId, origin: "fork" } : undefined,
      blocks: blocks.items,
    };
  },
};

function transcriptPath(inputPath: string): string | undefined {
  const directory = fs.statSync(inputPath).isDirectory();
  if (!directory && !/^transcript(?:_full)?\.jsonl$/i.test(path.basename(inputPath))) return undefined;
  const dir = directory ? inputPath : path.dirname(inputPath);
  const full = path.join(dir, "transcript_full.jsonl");
  if (fs.statSync(full, { throwIfNoEntry: false })?.isFile()) return full;
  const short = directory ? path.join(dir, "transcript.jsonl") : inputPath;
  return fs.statSync(short, { throwIfNoEntry: false })?.isFile() ? short : undefined;
}

export const agy: HarnessAdapter = {
  harness: "agy",
  detect(inputPath) { return transcriptPath(inputPath) !== undefined; },
  decode(inputPath) {
    const file = transcriptPath(inputPath);
    if (!file) throw new Error(`Antigravity transcript not found: ${inputPath}`);
    const blocks = new Blocks();
    let pending: typeof blocks.items = [];
    let sessionId: string | undefined;
    let model: string | undefined;
    let title: string | undefined;
    let truncated = false;
    for (const row of readRows(file)) {
      const source = row.value;
      const message = { ...source, ...record(source.message) };
      const type = str(message.type)?.toLowerCase();
      const speaker = role(str(message.role)?.toLowerCase() ?? type);
      const position = contentId(row);
      sessionId ??= str(source.session_id ?? source.sessionId);
      title ??= str(source.title);
      model = str(message.model ?? message.model_id) ?? model;
      const fields = message.truncated_fields;
      truncated ||= Boolean(str(fields) || array(fields).length || Object.keys(record(fields)).length) ||
        /<truncated \d+ bytes>/i.test(row.unparsed ?? JSON.stringify(source));

      if (type === "generic") {
        const id = str(message.tool_call_id ?? message.call_id);
        const index = id ? pending.findIndex((call) => call.tool_call_id === id) : 0;
        const call = index >= 0 ? pending.splice(index, 1)[0] : undefined;
        const output = message.output ?? message.result ?? message.content ?? message.text ?? source;
        blocks.add({
          ...metrics(message), block_id: position, kind: "tool_result", role: "tool",
          content: text(output), tool_call_id: id ?? call?.tool_call_id ?? null,
          parent_id: call?.block_id, tool_name: str(message.name) ?? call?.tool_name ?? null,
          ok: toolStatus(message, record(message.details), record(output)),
          timestamp: timestamp(message.timestamp ?? message.at), raw_ref: row.ref, meta_data: source,
        });
      } else if (type === "thinking") {
        blocks.add({
          ...metrics(message), block_id: position, kind: "thinking", role: "assistant",
          content: text(message.thinking ?? message.content ?? message.text),
          timestamp: timestamp(message.timestamp ?? message.at), model: model ?? null,
          raw_ref: row.ref, meta_data: source,
        });
      } else if (speaker || Array.isArray(message.tool_calls)) {
        if (speaker === "user" || speaker === "assistant") pending = [];
        const start = blocks.items.length;
        emitMessage(blocks, row, { ...message, role: speaker ?? "assistant", model });
        pending.push(...blocks.items.slice(start).filter((block) => block.kind === "tool_call"));
      } else {
        meta(blocks, row);
      }
    }
    const dirName = path.basename(path.dirname(file));
    if (!sessionId && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(dirName)) sessionId = dirName;
    return {
      harness: "agy", title: title ?? dirName,
      source_identity_kind: sessionId ? "native" : "location",
      native_session_id: sessionId, primary_model: model ?? null,
      source_truncated: path.basename(file).toLowerCase() === "transcript.jsonl" && truncated,
      blocks: blocks.items,
    };
  },
};

export const genericJsonl: HarnessAdapter = {
  harness: "generic-jsonl",
  detect(inputPath) {
    return /\.(jsonl|ndjson)$/i.test(inputPath) && fs.statSync(inputPath).isFile();
  },
  decode(inputPath) {
    const blocks = new Blocks();
    for (const row of readRows(inputPath)) {
      const value = row.value;
      const message = { ...value, ...record(value.message) };
      const messages = array(value.messages);
      if (messages.length) {
        for (const [i, item] of messages.entries()) {
          emitMessage(blocks, row, { ...value, ...record(item) }, `${contentId(row)}:${i}`);
        }
      } else if (role(message.role ?? message.type)) {
        emitMessage(blocks, row, message);
      } else if ((message.type === "text" || message.type === "message") && (message.text ?? message.content) != null) {
        emitMessage(blocks, row, { ...message, role: "system" });
      } else if (message.type === "thinking" || message.type === "reasoning") {
        blocks.add({
          ...metrics(message), block_id: contentId(row), kind: "thinking", role: "assistant",
          content: text(message.thinking ?? message.text ?? message.content),
          timestamp: timestamp(message.timestamp), meta_data: value, raw_ref: row.ref,
        });
      } else if (message.type === "tool_call" || message.type === "function_call") {
        const id = contentId(row);
        blocks.add({
          ...metrics(message), ...toolCall(message, id), block_id: id, kind: "tool_call", role: "tool",
          timestamp: timestamp(message.timestamp), meta_data: value, raw_ref: row.ref,
        });
      } else {
        meta(blocks, row);
      }
    }
    return {
      harness: "generic-jsonl", title: path.parse(inputPath).name, source_identity_kind: "content",
      primary_model: blocks.items.findLast((block) => block.model)?.model ?? null, blocks: blocks.items,
    };
  },
};
