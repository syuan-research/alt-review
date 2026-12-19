import fs from "node:fs";
import path from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { readRows, record, str, type JsonlRow } from "./shared.js";

export function rolloutBytes(file: string): Buffer {
  const bytes = fs.readFileSync(file);
  return /\.zst$/i.test(file) ? zstdDecompressSync(bytes) : bytes;
}

/** Both ids in `rollout-<timestamp>-<thread>[_<rollout>].jsonl`; an ordinary rollout repeats its thread id. */
export function rolloutIds(file: string): { thread: string; rollout: string } | undefined {
  const match = /-([a-f0-9-]{36})(?:_([a-f0-9-]{36}))?\.jsonl(?:\.zst)?$/i.exec(path.basename(file));
  return match ? { thread: match[1].toLowerCase(), rollout: (match[2] ?? match[1]).toLowerCase() } : undefined;
}

function rolloutPaths(input: string): Map<string, string> {
  const local = path.dirname(input);
  let dir = local;
  while (!["sessions", "archived_sessions"].includes(path.basename(dir)) && path.dirname(dir) !== dir) {
    dir = path.dirname(dir);
  }
  const roots = path.dirname(dir) === dir
    ? [local]
    : ["sessions", "archived_sessions"].map((name) => path.join(path.dirname(dir), name));
  const paths = new Map<string, string>();
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const id = rolloutIds(entry.name)?.rollout;
      const file = path.join(entry.parentPath, entry.name);
      if (id && (!paths.has(id) || (/\.zst$/i.test(paths.get(id)!) && !/\.zst$/i.test(file)))) {
        paths.set(id, file);
      }
    }
  }
  return paths;
}

/** Codex records the exact prefix of each inherited rollout, before compression. */
export function inheritedRows(selected: string, base: unknown): { rows: JsonlRow[]; gap?: string } {
  if (base == null) return { rows: [] };
  const segments: JsonlRow[][] = [];
  const finish = (gap?: string) => ({ rows: segments.reverse().flat(), gap });
  const visited = new Set([selected]);
  let paths: Map<string, string>;
  try {
    paths = rolloutPaths(selected);
  } catch {
    return finish("Could not locate the inherited Codex rollouts.");
  }
  while (base != null) {
    const data = record(base);
    const id = str(data.thread_id)?.toLowerCase();
    const offset = data.end_byte_offset;
    const ordinal = data.end_ordinal_exclusive;
    const file = id ? paths.get(id) : undefined;
    if (!id || !file || visited.has(file)) return finish("An inherited Codex rollout is unavailable or circular.");
    if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset <= 0) {
      return finish("An inherited Codex rollout has an invalid byte boundary.");
    }
    let bytes: Buffer;
    try {
      bytes = rolloutBytes(file);
    } catch {
      return finish("An inherited Codex rollout could not be read.");
    }
    if (offset > bytes.length || bytes[offset - 1] !== 0x0a) {
      return finish("An inherited Codex rollout ends outside a complete record.");
    }
    const rows = readRows(file, bytes.subarray(0, offset).toString("utf8"));
    const header = rows[0]?.value;
    const info = record(header?.payload);
    if (header?.type !== "session_meta" ||
      (ordinal != null && (typeof ordinal !== "number" || rows.at(-1)?.value.ordinal !== ordinal - 1))) {
      return finish("An inherited Codex rollout does not match its recorded boundary.");
    }
    visited.add(file);
    segments.push(rows.map((row) => ({ ...row, block_id_prefix: `history:${id}:` })));
    base = info.history_base;
  }
  return finish();
}

export function eventType(row: JsonlRow): string | undefined {
  return row.value.type === "event_msg" ? str(record(row.value.payload).type) : undefined;
}

/** Apply explicit, bounded Codex rollbacks to the readable history. Keep their raw rows. */
export function rolledBackRows(rows: JsonlRow[]): Set<JsonlRow> {
  const starts = rows.flatMap((row, index) => eventType(row) === "task_started" ? [index] : []);
  const active: JsonlRow[][] = [];
  const rolledBack = new Set<JsonlRow>();
  for (const [index, start] of starts.entries()) {
    const turn = rows.slice(start, starts[index + 1]);
    const controls = turn.filter((row) => eventType(row) === "thread_rolled_back");
    const aborts = turn.filter((row) => eventType(row) === "turn_aborted");
    const counts = controls.map((row) => record(row.value.payload).num_turns);
    const end = controls.at(-1);
    const abort = aborts[0];
    const frameId = str(record(turn[0].value.payload).turn_id);
    const validAbort = !abort || (aborts.length === 1 && frameId &&
      record(abort.value.payload).turn_id === frameId && turn.indexOf(abort) < turn.indexOf(controls[0]));
    if (!end || !validAbort ||
      counts.some((count) => typeof count !== "number" || !Number.isSafeInteger(count) || count < 1) ||
      turn.slice(turn.indexOf(end) + 1).some((row) => row.value.type === "response_item")) {
      active.push(turn);
      continue;
    }
    const count = (counts as number[]).reduce((total, value) => total + value, 0);
    const previous = count - (turn.some((row) => row.value.type === "response_item") ? 1 : 0);
    if (previous < 0 || previous > active.length) {
      active.push(turn);
      continue;
    }
    const removed = active.splice(active.length - previous);
    for (const row of [...removed.flat(), ...turn]) {
      if (eventType(row) !== "thread_rolled_back") rolledBack.add(row);
    }
  }
  return rolledBack;
}
