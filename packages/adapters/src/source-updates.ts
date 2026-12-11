import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { hashSourceBlocks, type SourceMeta } from "@tracecraft/core";
import { altTheory } from "./alt-theory.js";
import { decodeSource, type AdapterDecodeResult } from "./index.js";
import { zcodeInput } from "./zcode.js";

export interface SourceUpdateCheck {
  source_id: string;
  title: string;
  harness: string;
  status: "updated" | "unchanged" | "inaccessible";
  import_target: string | null;
  imported_turn_count: number;
  current_turn_count?: number;
  new_turns?: number;
  change?: "append" | "content_changed";
  raw_mtime_ms?: number;
  raw_size_bytes?: number;
  reason?: "no_original_path" | "missing" | "unreadable" | "decode_failed" | "session_mismatch";
}

function importTarget(source: SourceMeta, dataRoot: string): { target: string; file: string } | undefined {
  const raw = source.raw_ref;
  const original = raw?.original_path ?? (raw?.archived_path ? undefined : raw?.path);
  if (!original) return undefined;
  const resolved = path.resolve(dataRoot, original);
  if (source.harness === "zcode") {
    const { storePath, sessionId } = zcodeInput(resolved);
    const id = source.native_session_id ?? sessionId;
    return { file: storePath, target: id ? storePath + "::" + id : storePath };
  }
  if (source.harness === "alt-theory") {
    // If the recorded path is already a valid Alt Theory session root, keep it directly.
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory() && altTheory.detect(resolved)) {
      return { target: resolved, file: resolved };
    }
    // Older imports record the history file. Decode from the session folder so
    // history rotation and changes in runs.jsonl are visible too.
    for (let folder = path.dirname(resolved); folder !== path.dirname(folder); folder = path.dirname(folder)) {
      if (path.basename(folder) === "history") {
        const root = path.dirname(folder);
        if (altTheory.detect(root)) {
          return { target: root, file: root };
        }
      }
    }
  }
  return { file: resolved, target: resolved };
}

export async function checkSourceUpdates(sources: readonly SourceMeta[], dataRoot: string): Promise<SourceUpdateCheck[]> {
  const decodedByTarget = new Map<string, Pick<AdapterDecodeResult, "native_session_id" | "blocks"> | null>();
  const checks: SourceUpdateCheck[] = [];
  // Avoid decoding several large revisions at once.
  const inspect = async (source: SourceMeta): Promise<SourceUpdateCheck> => {
    const raw = importTarget(source, dataRoot);
    const base = {
      source_id: source.source_id, title: source.title, harness: source.harness,
      import_target: raw?.target ?? null, imported_turn_count: source.turn_count,
    };
    if (!raw) return { ...base, status: "inaccessible", reason: "no_original_path" };
    let st: fs.Stats;
    try {
      st = fs.statSync(raw.file);
      fs.accessSync(raw.file, fs.constants.R_OK);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return { ...base, status: "inaccessible", reason: code === "ENOENT" || code === "ENOTDIR" ? "missing" : "unreadable" };
    }
    const withStat = { ...base, raw_mtime_ms: st.mtimeMs, raw_size_bytes: st.size };
    const key = source.harness + "\0" + raw.target;
    if (source.raw_document_version) {
      try {
        const bytes = await fs.promises.readFile(raw.file);
        const digest = createHash("sha256").update(bytes).digest("hex");
        if (digest === source.raw_document_version) {
          return { ...withStat, status: "unchanged", current_turn_count: source.turn_count, new_turns: 0 };
        }
      } catch {
        return { ...withStat, status: "inaccessible", reason: "unreadable" };
      }
    }
    if (!decodedByTarget.has(key)) {
      try {
        const { blocks, native_session_id } = await decodeSource(raw.target, source.harness);
        decodedByTarget.set(key, { blocks, native_session_id });
      } catch {
        decodedByTarget.set(key, null);
      }
    }
    const decoded = decodedByTarget.get(key);
    if (!decoded) return { ...withStat, status: "inaccessible", reason: "decode_failed" };
    if (source.native_session_id && source.native_session_id !== decoded.native_session_id) {
      return { ...withStat, status: "inaccessible", reason: "session_mismatch" };
    }
    const blocks = decoded.blocks;
    const current_turn_count = new Set(blocks.map((block) => block.turn_idx)).size;
    const new_turns = Math.max(0, current_turn_count - source.turn_count);
    const result = { ...withStat, current_turn_count, new_turns };
    if (!source.raw_document_version && blocks.length === source.block_count && hashSourceBlocks(blocks) === source.content_hash &&
        current_turn_count === source.turn_count) return { ...result, status: "unchanged" };
    const appended = !source.raw_document_version && blocks.length > source.block_count &&
      hashSourceBlocks(blocks.slice(0, source.block_count)) === source.content_hash;
    return { ...result, status: "updated", change: appended ? "append" : "content_changed" };
  };
  for (const source of sources) {
    if (!source.trashed_at) checks.push(await inspect(source));
  }
  return checks;
}
