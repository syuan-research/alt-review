import fs from "node:fs";
import path from "node:path";
import type { HarnessAdapter } from "./index.js";
import {
  array, Blocks, compactMeta, contentId, emitMessage, meta, metrics, readRows,
  record, role, str, text, timestamp, toolCall, toolStatus,
} from "./shared.js";

function transcriptPath(inputPath: string): string | undefined {
  const directory = fs.statSync(inputPath).isDirectory();
  if (!directory && !/^transcript(?:_full)?\.jsonl$/i.test(path.basename(inputPath))) return undefined;
  const dir = directory ? inputPath : path.dirname(inputPath);
  const logs = directory ? [dir, path.join(dir, ".system_generated", "logs")] : [dir];
  const candidates = logs.map((log) => path.join(log, "transcript_full.jsonl"));
  candidates.push(...(directory ? logs.map((log) => path.join(log, "transcript.jsonl")) : [inputPath]));
  return candidates.find((file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile());
}

export const agy: HarnessAdapter = {
  harness: "agy",
  detect(inputPath) { return transcriptPath(inputPath) !== undefined; },
  async decode(inputPath) {
    const file = transcriptPath(inputPath);
    if (!file) throw new Error(`Antigravity transcript not found: ${inputPath}`);
    const blocks = new Blocks();
    let pending: typeof blocks.items = [];
    let sessionId: string | undefined;
    let model: string | undefined;
    let title: string | undefined;
    let openingPrompt: string | undefined;
    let truncated = false;
    for (const row of readRows(file)) {
      const source = row.value;
      const message = { ...source, ...record(source.message) };
      const type = str(message.type)?.toLowerCase();
      const speaker = type === "user_input" ? "user" : type === "planner_response" ? "assistant"
        : role(str(message.role)?.toLowerCase() ?? type);
      const position = contentId(row);
      sessionId ??= str(source.session_id ?? source.sessionId);
      title ??= str(source.title);
      if (speaker === "user") {
        openingPrompt ??= str(text(message.content ?? message.text ?? message.message).replace(/\s+/g, " ").trim().slice(0, 80));
      }
      model = str(message.model ?? message.model_id) ?? model;
      const fields = message.truncated_fields;
      truncated ||= Boolean(str(fields) || array(fields).length || Object.keys(record(fields)).length) ||
        /<truncated \d+ bytes>/i.test(row.unparsed ?? JSON.stringify(source));

      if (type === "generic") {
        const id = str(message.tool_call_id ?? message.call_id);
        const index = id ? pending.findIndex((call) => call.tool_call_id === id) : 0;
        const call = index >= 0 ? pending.splice(index, 1)[0] : undefined;
        const output = message.output ?? message.result ?? message.content ?? message.text ?? source;
        const lightweightMeta = compactMeta(source, true);
        blocks.add({
          ...metrics(message), block_id: position, kind: "tool_result", role: "tool",
          content: text(output), tool_call_id: id ?? call?.tool_call_id ?? null,
          parent_id: call?.block_id, tool_name: str(message.name) ?? call?.tool_name ?? null,
          ok: toolStatus(message, record(message.details), record(output)),
          timestamp: timestamp(message.timestamp ?? message.created_at ?? message.at), raw_ref: row.ref,
          ...(lightweightMeta ? { meta_data: lightweightMeta } : {}),
        });
      } else if (type === "thinking") {
        const lightweightMeta = compactMeta(source, false);
        blocks.add({
          ...metrics(message), block_id: position, kind: "thinking", role: "assistant",
          content: text(message.thinking ?? message.content ?? message.text),
          timestamp: timestamp(message.timestamp ?? message.created_at ?? message.at), model: model ?? null,
          raw_ref: row.ref, ...(lightweightMeta ? { meta_data: lightweightMeta } : {}),
        });
      } else if (type === "system_message" || type === "checkpoint") {
        meta(blocks, row, type, message.content ?? message.text);
      } else if (speaker || Array.isArray(message.tool_calls)) {
        if (speaker === "user" || speaker === "assistant") pending = [];
        const start = blocks.items.length;
        emitMessage(blocks, row, { ...message, role: speaker ?? "assistant", model });
        pending.push(...blocks.items.slice(start).filter((block) => block.kind === "tool_call"));
      } else {
        meta(blocks, row);
      }
    }
    const transcriptDir = path.dirname(file);
    const systemDir = path.dirname(transcriptDir);
    const sessionDir = path.basename(transcriptDir) === "logs" && path.basename(systemDir) === ".system_generated"
      ? path.dirname(systemDir) : transcriptDir;
    const dirName = path.basename(sessionDir);
    if (!sessionId && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(dirName)) sessionId = dirName;
    return {
      harness: "agy", title: title ?? openingPrompt ?? dirName,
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
  async decode(inputPath) {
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
        const lightweightMeta = compactMeta(value);
        blocks.add({
          ...metrics(message), block_id: contentId(row), kind: "thinking", role: "assistant",
          content: text(message.thinking ?? message.text ?? message.content),
          timestamp: timestamp(message.timestamp), ...(lightweightMeta ? { meta_data: lightweightMeta } : {}), raw_ref: row.ref,
        });
      } else if (message.type === "tool_call" || message.type === "function_call") {
        const id = contentId(row);
        const lightweightMeta = compactMeta(value);
        blocks.add({
          ...metrics(message), ...toolCall(message, id), block_id: id, kind: "tool_call", role: "tool",
          timestamp: timestamp(message.timestamp), ...(lightweightMeta ? { meta_data: lightweightMeta } : {}), raw_ref: row.ref,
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
