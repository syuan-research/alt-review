import fs from "node:fs";
import type { MessageRole, NormalizedBlock, OpenFields, RawFileRef } from "@tracecraft/core";

export interface JsonlRow {
  value: OpenFields;
  ref: RawFileRef;
  unparsed?: string;
  block_id_prefix?: string;
}

export function record(value: unknown): OpenFields {
  return value && typeof value === "object" && !Array.isArray(value) ? value as OpenFields : {};
}

export function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function timestamp(value: unknown): string | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function text(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(text).join("\n");
  const part = record(value);
  const plain = part.text ?? part.summary_text ?? part.thinking;
  if (typeof plain === "string") return plain;
  return value == null ? "" : JSON.stringify(value);
}

export function readJson(path: string): OpenFields {
  return fs.existsSync(path) ? record(JSON.parse(fs.readFileSync(path, "utf8"))) : {};
}

export function readRows(path: string, input = fs.readFileSync(path, "utf8")): JsonlRow[] {
  const rows: JsonlRow[] = [];
  const lines = input.replace(/^\uFEFF/, "").split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    const ref = { path, line: index + 1 };
    try {
      const parsed: unknown = JSON.parse(line);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        rows.push({ value: record(parsed), ref });
        continue;
      }
    } catch {
      // Keep partial or malformed rows visible alongside the valid JSONL.
    }
    rows.push({ value: {}, ref, unparsed: line });
  }
  return rows;
}

export function readHead(path: string): string {
  const fd = fs.openSync(path, "r");
  try {
    const buffer = Buffer.alloc(64 * 1024);
    return buffer.toString("utf8", 0, fs.readSync(fd, buffer));
  } finally {
    fs.closeSync(fd);
  }
}

export function role(value: unknown): MessageRole | undefined {
  switch (value) {
    case "user": case "assistant": case "system": case "tool": return value;
    case "human": case "user_message": return "user";
    case "model": case "agent": case "assistant_message": case "agent_message": return "assistant";
    case "developer": return "system";
    case "function": case "toolResult": case "tool_result": case "function_call_output": return "tool";
  }
}

export function metrics(value: OpenFields) {
  const usage = record(value.usage);
  const details = record(usage.output_tokens_details ?? usage.completion_tokens_details);
  return {
    duration_ms: num(value.duration_ms ?? value.durationMs),
    think_tokens: num(value.think_tokens ?? value.reasoning_tokens ?? usage.reasoning_output_tokens ?? details.reasoning_tokens),
    output_tokens: num(value.output_tokens ?? usage.output_tokens ?? usage.completion_tokens ?? usage.output),
  };
}

export function toolStatus(...sources: OpenFields[]): boolean | null {
  let success = false;
  for (const value of sources) {
    if (
      value.is_error === true || value.isError === true || value.ok === false ||
      value.success === false || (num(value.exit_code ?? value.exitCode) ?? 0) !== 0 ||
      (value.error != null && value.error !== false && value.error !== "")
    ) return false;
    success ||= value.is_error === false || value.isError === false || value.ok === true ||
      value.success === true || num(value.exit_code ?? value.exitCode) === 0;
  }
  return success ? true : null;
}

type BlockInput = Omit<NormalizedBlock, "turn_idx">;

export class Blocks {
  readonly items: NormalizedBlock[] = [];
  private turn = 1;
  private speaker?: MessageRole;

  add(block: BlockInput): void {
    if (block.kind !== "meta") {
      const speaker = block.role === "tool" ? "assistant" : block.role;
      if (this.speaker && (this.speaker !== speaker || speaker === "user")) this.turn++;
      this.speaker = speaker;
    }
    this.items.push({
      timestamp: null,
      duration_ms: null,
      think_tokens: null,
      output_tokens: null,
      ...block,
      turn_idx: this.turn,
    });
  }
}

export function meta(blocks: Blocks, row: JsonlRow, kind = "unknown_record", content?: unknown, id = contentId(row)): void {
  blocks.add({
    block_id: id,
    kind: "meta",
    role: "system",
    content: row.unparsed ?? text(content ?? row.value),
    meta_kind: kind,
    meta_data: row.value,
    raw_ref: row.ref,
    timestamp: timestamp(row.value.timestamp ?? row.value.created_at ?? row.value.at),
  });
}

export function contentId(row: JsonlRow): string {
  return `${row.block_id_prefix ?? ""}${row.ref.line ?? 1}`;
}

export function toolCall(
  part: OpenFields,
  fallbackId: string | null,
): Pick<NormalizedBlock, "tool_name" | "tool_args" | "tool_call_id" | "content"> {
  const fn = record(part.function);
  const args = fn.arguments ?? part.arguments ?? part.args ?? part.input ?? part.parameters;
  const name = str(fn.name ?? part.name ?? part.tool_name ?? part.toolName);
  const id = str(part.call_id ?? part.tool_call_id ?? part.toolCallId ?? part.id);
  return {
    tool_call_id: id ?? fallbackId,
    tool_name: name ?? null,
    tool_args: args,
    content: text(args ?? part.content ?? part.text ?? name ?? part),
  };
}

const MAPPED_MESSAGE_KEYS = new Set([
  "content", "text", "parts", "thinking", "reasoning", "reasoning_content",
  "summary", "arguments", "args", "input", "parameters",
  "tool_calls", "toolCalls", "messages", "tools",
]);
const MAPPED_RESULT_KEYS = new Set([...MAPPED_MESSAGE_KEYS, "output", "result"]);

/**
 * Strip already-projected bulk text/argument fields from a raw record so ordinary blocks
 * keep lightweight unmapped metadata (e.g. `stopReason`, `extra`, `step_index`, or an
 * unprojected `image_generation_call.result`) without duplicating multi-kilobyte payloads.
 */
export function compactMeta(value: OpenFields, stripResult = false): OpenFields | undefined {
  const drop = stripResult ? MAPPED_RESULT_KEYS : MAPPED_MESSAGE_KEYS;
  const out: OpenFields = {};
  for (const [key, raw] of Object.entries(value)) {
    if (drop.has(key)) continue;
    if ((key === "message" || key === "payload") && raw && typeof raw === "object" && !Array.isArray(raw)) {
      const nested = compactMeta(raw as OpenFields, stripResult);
      if (nested) out[key] = nested;
      continue;
    }
    out[key] = raw;
  }
  return Object.keys(out).length ? out : undefined;
}

export function emitMessage(blocks: Blocks, row: JsonlRow, value: OpenFields, id = contentId(row)): void {
  const speaker = role(value.role ?? value.type);
  if (!speaker) {
    meta(blocks, row, "unknown_record", value, id);
    return;
  }
  const common = {
    raw_ref: row.ref,
    timestamp: timestamp(value.timestamp ?? value.created_at ?? row.value.timestamp ?? row.value.created_at ?? row.value.at),
    model: str(value.model ?? value.model_id) ?? null,
    thinking_level: str(value.thinking_level ?? value.thinkingLevel) ?? null,
  };
  const body = value.content ?? value.text ?? value.parts ?? str(value.message);
  if (speaker === "tool") {
    const lightweightMeta = compactMeta(row.value, true);
    blocks.add({
      ...common, ...metrics(value), block_id: id, kind: "tool_result", role: "tool",
      content: text(value.output ?? value.result ?? body ?? value),
      tool_call_id: str(value.tool_call_id ?? value.call_id ?? value.toolCallId) ?? null,
      tool_name: str(value.tool_name ?? value.name ?? value.toolName) ?? null,
      ok: toolStatus(value, record(value.details), record(value.output ?? value.result ?? body)),
      ...(lightweightMeta ? { meta_data: lightweightMeta } : {}),
    });
    return;
  }
  const lightweightMeta = compactMeta(row.value, false);
  const thinking = text(value.thinking ?? value.reasoning ?? value.reasoning_content);
  const message = text(body);
  const calls = array(value.tool_calls ?? value.toolCalls);
  const start = blocks.items.length;
  if (thinking.trim()) {
    blocks.add({
      ...common, block_id: `${id}#thinking`, kind: "thinking", role: "assistant", content: thinking,
    });
  }
  if (message.trim() || (!thinking.trim() && !calls.length)) {
    blocks.add({ ...common, block_id: id, kind: "message", role: speaker, content: message });
  }
  for (const [index, call] of calls.entries()) {
    const callId = `${id}:call:${index}`;
    blocks.add({
      ...common, ...toolCall(record(call), callId),
      block_id: callId, kind: "tool_call", role: "tool",
    });
  }
  const primary = blocks.items.slice(start).find((b) => b.kind === "message") ?? blocks.items[start];
  Object.assign(primary, metrics(value), lightweightMeta ? { meta_data: lightweightMeta } : {});
}
