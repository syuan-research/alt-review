import fs from "node:fs";
import path from "node:path";
import type { OpenFields } from "@alt-review/core";
import { inheritedRows, rolloutBytes, rolledBackRows } from "./codex-history.js";
import type { HarnessAdapter } from "./index.js";
import {
  Blocks, compactMeta, contentId, emitMessage, meta, metrics, num, readHead, readRows, record,
  str, text, timestamp, toolCall, toolStatus,
} from "./shared.js";

const callTypes = new Set([
  "function_call", "custom_tool_call", "web_search_call", "tool_search_call",
  "local_shell_call", "image_generation_call",
]);
const resultTypes = new Set(["function_call_output", "custom_tool_call_output", "tool_search_output"]);
const eventTypes = new Set([
  "task_started", "task_complete", "turn_started", "turn_complete", "turn_aborted",
  "turn_interrupted", "thread_rolled_back", "context_compacted", "error", "warning",
]);
const rawEventTypes = new Set(["user_message", "agent_message", "agent_reasoning", "item_completed"]);

// Context Codex files under the `user` role. The user typed none of it.
const contextBlocks: RegExp[] = [
  ["<recommended_plugins>", "</recommended_plugins>"],
  ["<environment_context>", "</environment_context>"],
  ["<permissions instructions>", "</permissions instructions>"],
  ["# AGENTS.md instructions", "</INSTRUCTIONS>"],
  ["<AGENTS.md", "</INSTRUCTIONS>"],
  ["<INSTRUCTIONS>", "</INSTRUCTIONS>"],
  ["<user_instructions>", "</user_instructions>"],
].map(([open, close]) => {
  const literal = (marker: string) => marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // A block is whole lines from its opening marker to its closing one. A marker the user merely
  // mentions, or that is never closed, is not a block and stays the user's own words.
  return new RegExp(`^[ \\t]*${literal(open)}[\\s\\S]*?${literal(close)}[ \\t]*(?:\\r?\\n)?`, "gm");
});

/** `message` without the injected context blocks: empty when it carries no words of the user's own. */
export function codexUserText(message: string): string {
  return contextBlocks.reduce((rest, block) => rest.replace(block, ""), message).trim();
}

function readableReasoning(item: OpenFields): string | undefined {
  for (const value of [item.content, item.summary, item.thinking, item.text]) {
    const pieces: unknown[] = Array.isArray(value) ? value : [value];
    const content = pieces.map((piece) => {
      const part = record(piece);
      return typeof piece === "string" ? piece : str(part.text ?? part.summary_text ?? part.thinking) ?? "";
    }).join("\n");
    if (content.trim()) return content;
  }
}

export const codex: HarnessAdapter = {
  harness: "codex",
  detect(inputPath) {
    if (!/\.jsonl(?:\.zst)?$/i.test(inputPath) || !fs.statSync(inputPath, { throwIfNoEntry: false })?.isFile()) return false;
    if (/\.zst$/i.test(inputPath)) return true;
    const head = readHead(inputPath);
    return readRows(inputPath, head).some(({ value }) => value.type === "session_meta" && value.payload) ||
      /^\s*\{[^{}\r\n]*"type"\s*:\s*"session_meta"/m.test(head);
  },
  async decode(inputPath) {
    const selected = readRows(inputPath, rolloutBytes(inputPath).toString("utf8"));
    const header = selected.find((row) => row.value.type === "session_meta");
    const info = record(header?.value.payload);
    const sessionId = str(info.id ?? info.session_id);
    const spawn = record(record(record(info.source).subagent).thread_spawn);
    const parent = str(info.forked_from_id ?? info.parent_thread_id ?? spawn.parent_thread_id);
    const prefix = inheritedRows(inputPath, info.history_base);
    const rows = header ? [header, ...prefix.rows, ...selected.filter((row) => row !== header)] : selected;
    const rolledBack = rolledBackRows(rows);
    const blocks = new Blocks();
    if (prefix.gap) {
      blocks.add({
        block_id: "codex:history-gap", kind: "meta", role: "system", meta_kind: "history_gap",
        content: prefix.gap,
      });
    }
    const calls = new Map<string, { id: string; name: string | null | undefined }>();
    const ids = new Map<string, number>();
    let model: string | undefined;
    let thinkingLevel: string | undefined;
    let previousTokenTotal: string | undefined;

    for (const row of rows) {
      const item = record(row.value.payload);
      const type = str(item.type) ?? "";
      if (rolledBack.has(row)) {
        meta(blocks, row, "rolled_back", "");
        continue;
      }
      switch (row.value.type) {
        case "session_meta":
          model = str(item.model) ?? model;
          previousTokenTotal = undefined;
          meta(blocks, row, "session_meta", record(item.base_instructions).text ?? item);
          continue;
        case "turn_context":
          model = str(item.model) ?? model;
          thinkingLevel = str(item.effort ?? item.reasoning_effort) ?? thinkingLevel;
          meta(blocks, row, "turn_context", item);
          continue;
        case "compacted":
          meta(blocks, row, "compaction", item.message ?? item.summary ?? item);
          continue;
        case "event_msg":
          if (type === "token_count") {
            const tokenInfo = record(item.info);
            const total = Object.entries(record(tokenInfo.total_token_usage)).sort(([a], [b]) => a.localeCompare(b));
            const signature = total.length ? JSON.stringify(total) : undefined;
            const duplicate = signature !== undefined && previousTokenTotal === signature;
            previousTokenTotal = signature ?? previousTokenTotal;
            const usage = record(tokenInfo.last_token_usage);
            blocks.add({
              block_id: contentId(row), kind: "meta", role: "system", meta_kind: type,
              content: text(item), meta_data: row.value, raw_ref: row.ref,
              timestamp: timestamp(row.value.timestamp),
              think_tokens: duplicate ? null : num(usage.reasoning_output_tokens),
              output_tokens: duplicate ? null : num(usage.output_tokens),
            });
          } else if (rawEventTypes.has(type)) {
            // The full event remains in meta_data; the text index reads content.
            meta(blocks, row, type, "");
          } else {
            meta(blocks, row, eventTypes.has(type) ? type : "unknown_record", item.message ?? item.text);
          }
          continue;
        case "response_item":
          break;
        default:
          meta(blocks, row);
          continue;
      }

      const callId = str(item.call_id);
      const nativeId = str(item.id) ?? callId;
      const baseId = nativeId ? `${row.block_id_prefix ?? ""}${type}:${nativeId}` : contentId(row);
      const seen = ids.get(baseId) ?? 0;
      ids.set(baseId, seen + 1);
      const id = seen ? `${baseId}:${seen}` : baseId;
      const isResult = resultTypes.has(type);
      const lightweightMeta = compactMeta(row.value, isResult);
      const provenance = {
        ...metrics(item), raw_ref: row.ref, ...(lightweightMeta ? { meta_data: lightweightMeta } : {}),
        timestamp: timestamp(item.timestamp ?? row.value.timestamp), model: str(item.model) ?? model ?? null,
        thinking_level: str(item.thinking_level) ?? thinkingLevel ?? null,
      };
      if (type === "message") {
        const content = text(item.content);
        // Codex files injected context under the `user` role. Keep it out of the conversation, not out of the record.
        if (item.role === "user" && content.trim() && !codexUserText(content)) {
          blocks.add({
            ...provenance, block_id: id, kind: "meta", role: "system", meta_kind: "codex_context", content,
          });
        } else {
          emitMessage(blocks, row, { ...item, model: provenance.model, thinking_level: provenance.thinking_level }, id);
        }
      } else if (type === "reasoning" || type === "thinking") {
        const thinking = readableReasoning(item);
        if (thinking) {
          blocks.add({ ...provenance, block_id: id, kind: "thinking", role: "assistant", content: thinking });
        } else {
          const encrypted = str(item.encrypted_content);
          meta(blocks, row, encrypted ? "encrypted_reasoning" : type, encrypted ? "Codex stored encrypted reasoning." : item, id);
        }
      } else if (type === "compaction") {
        meta(blocks, row, "compaction", item.summary ?? item.message ?? item, id);
      } else if (callTypes.has(type)) {
        const tool = toolCall({ ...item, name: item.name ?? type, input: item.input ?? item.action }, id);
        blocks.add({ ...provenance, ...tool, block_id: id, kind: "tool_call", role: "tool" });
        if (tool.tool_call_id) calls.set(tool.tool_call_id, { id, name: tool.tool_name });
      } else if (resultTypes.has(type)) {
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
      harness: "codex", title: str(info.title) ?? path.basename(inputPath).replace(/\.jsonl(?:\.zst)?$/i, ""),
      source_identity_kind: sessionId ? "native" : "location",
      native_session_id: sessionId, primary_model: model ?? null,
      lineage: parent ? { parent_session_id: parent, origin: "fork" } : undefined,
      source_truncated: Boolean(prefix.gap),
      fields: prefix.gap ? { codex_history_gap: prefix.gap } : undefined,
      blocks: blocks.items,
    };
  },
};
