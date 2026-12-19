import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { NormalizedBlock, OpenFields } from "@alt-review/core";
import type { AdapterDecodeResult, HarnessAdapter } from "./index.js";
import {
  array, Blocks, compactMeta, contentId, metrics, readJson, readRows, record, role, str, text, timestamp,
  toolCall, toolStatus, type JsonlRow,
} from "./shared.js";

function sessionRoot(inputPath: string): string {
  if (fs.statSync(inputPath).isDirectory()) return inputPath;
  const parent = path.dirname(inputPath);
  return path.basename(parent) === "history" ? path.dirname(parent) : parent;
}

function findHistory(root: string, manifest: OpenFields): string | undefined {
  const history = path.join(root, "history");
  const declared = str(manifest.piSessionFile);
  if (declared) {
    const local = path.resolve(root, declared);
    const relative = path.relative(history, local);
    if (!relative.startsWith("..") && !path.isAbsolute(relative) && fs.statSync(local, { throwIfNoEntry: false })?.isFile()) {
      return local;
    }
    // Manifests retain the original machine's absolute path when a session is copied.
    const copied = path.join(history, path.win32.basename(declared));
    if (fs.statSync(copied, { throwIfNoEntry: false })?.isFile()) return copied;
  }
  if (!fs.existsSync(history)) return undefined;
  return fs.readdirSync(history, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /\.jsonl$/i.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name))
    .map((file) => ({ file, mtime: fs.statSync(file).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime || b.file.localeCompare(a.file))[0]?.file;
}

/** The history file `decode` reads for this session folder: the one its manifest names, else the newest. */
export function altTheoryHistoryFile(root: string): string | undefined {
  return findHistory(root, readJson(path.join(root, "records", "assembly-manifest.json")));
}

function sidecarRows(recordsDir: string, filename: string): OpenFields[] {
  const file = path.join(recordsDir, filename);
  return fs.existsSync(file) ? readRows(file).map((row) => row.value) : [];
}

interface Entry extends JsonlRow {
  id: string;
  parent?: string;
}

function orderedEntries(entries: Entry[], runs: OpenFields[], imported: boolean): Entry[] {
  const latest = new Map<string, OpenFields>();
  for (const run of runs) {
    const id = str(run.runId);
    if (id) latest.set(id, run);
  }
  const inactive = new Set<string>();
  const active = new Set<string>();
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  let leaf: Entry | undefined;
  for (const run of latest.values()) {
    const ids = [run.userEntryId, ...array(run.assistantEntryIds)].flatMap((id) => str(id) ?? []);
    if (run.status === "deleted" || run.status === "superseded") {
      for (const id of ids) inactive.add(id);
    } else {
      for (const id of ids) active.add(id);
      leaf = ids.map((id) => byId.get(id)).findLast(Boolean) ?? leaf;
    }
  }
  for (const id of active) inactive.delete(id);
  for (const entry of entries) {
    if (entry.parent && inactive.has(entry.parent) && !active.has(entry.id)) inactive.add(entry.id);
  }

  const visible = entries.filter((entry) => !inactive.has(entry.id));
  let branch = visible;
  if (!imported && entries.some((entry) => "parentId" in entry.value)) {
    if (leaf) {
      const nextByParent = new Map<string, Entry>();
      for (const entry of visible) {
        const type = entry.value.type;
        const toolResult = type === "message" && role(record(entry.value.message).role) === "tool";
        if (entry.parent && !nextByParent.has(entry.parent) &&
          (toolResult || type === "compaction" || type === "custom_message" ||
            type === "context_edit" || type === "model_change" || type === "thinking_level_change")) {
          nextByParent.set(entry.parent, entry);
        }
      }
      let tail: Entry = leaf;
      let next = nextByParent.get(tail.id);
      while (next) {
        nextByParent.delete(tail.id);
        tail = next;
        next = nextByParent.get(tail.id);
      }
      leaf = tail;
    } else {
      leaf = visible.findLast((entry) => entry.ref.entry_id !== undefined && entry.value.type !== "session");
    }
    const ancestors = new Set<string>();
    for (let entry = leaf; entry && !ancestors.has(entry.id); entry = entry.parent ? byId.get(entry.parent) : undefined) {
      ancestors.add(entry.id);
    }
    branch = visible.filter((entry) =>
      ancestors.has(entry.id) || entry.value.type === "session" || entry.ref.entry_id === undefined,
    );
  }

  const ordered = [...branch];
  for (const entry of branch) {
    const target = record(entry.value.details).displayAfterEntryId;
    if (entry.value.type !== "compaction" || typeof target !== "string" || target === entry.id) continue;
    if (ordered.some((candidate) => candidate.id === target)) {
      ordered.splice(ordered.indexOf(entry), 1);
      ordered.splice(ordered.findIndex((candidate) => candidate.id === target) + 1, 0, entry);
    }
  }
  return ordered;
}

interface Settings {
  model?: string;
  thinking?: string;
}

function settings(value: OpenFields): Settings {
  return {
    model: str(value.model ?? value.modelId),
    thinking: str(value.thinkingLevel ?? value.thinking_level),
  };
}

function configTimeline(entries: Entry[], recordsDir: string, manifest: OpenFields) {
  const events = sidecarRows(recordsDir, "config-events.jsonl").flatMap((event) => {
    const at = timestamp(event.at);
    return at ? [{ at, effective: settings(record(event.effective)) }] : [];
  }).sort((a, b) => a.at.localeCompare(b.at));
  let last: Settings = {};
  for (const event of events) {
    last = { model: event.effective.model ?? last.model, thinking: event.effective.thinking ?? last.thinking };
    event.effective = last;
  }
  const base = settings(manifest);
  const treeById = new Map<string, Settings>();
  const byEntry = new Map<string, Settings>();
  let latestTree: Settings = {};
  const hasTree = entries.some((entry) => "parentId" in entry.value);
  for (const entry of entries) {
    const value = entry.value;
    const message = record(value.message);
    const tree = entry.parent ? treeById.get(entry.parent) ?? {} : hasTree ? {} : latestTree;
    latestTree = {
      model: value.type === "model_change" ? settings(value).model ?? tree.model : tree.model,
      thinking: value.type === "thinking_level_change" ? settings(value).thinking ?? tree.thinking : tree.thinking,
    };
    treeById.set(entry.id, latestTree);
    const at = timestamp(message.timestamp ?? value.timestamp);
    let eventSettings: Settings | undefined;
    if (at) {
      let low = 0;
      let high = events.length;
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (events[mid].at <= at) low = mid + 1;
        else high = mid;
      }
      eventSettings = events[low - 1]?.effective;
    }
    byEntry.set(entry.id, {
      model: settings(message).model ?? settings(value).model ?? latestTree.model ?? eventSettings?.model ?? base.model,
      thinking: settings(message).thinking ?? settings(value).thinking ?? latestTree.thinking ?? eventSettings?.thinking ?? base.thinking,
    });
  }
  return byEntry;
}

function project(entries: Entry[], config: Map<string, Settings>): NormalizedBlock[] {
  const blocks = new Blocks();
  const primaryByEntry = new Map<string, string>();
  const calls = new Map<string, string | null | undefined>();
  for (const entry of entries) {
    const value = entry.value;
    const message = record(value.message);
    const details = record(value.details);
    const base = `${entry.id}:0`;
    const provenance = { raw_ref: entry.ref, timestamp: timestamp(message.timestamp ?? value.timestamp) };
    const effective = config.get(entry.id);
    const common = { ...provenance, model: effective?.model ?? null, thinking_level: effective?.thinking ?? null };
    const start = blocks.items.length;
    const speaker = role(message.role);
    if (value.type === "message" && speaker === "assistant" && Array.isArray(message.content)) {
      let ordinal = 0;
      let words: string[] = [];
      let thoughts: string[] = [];
      const flush = () => {
        if (!words.length && !thoughts.length) return;
        const id = `${entry.id}:${ordinal++}`;
        if (thoughts.length) {
          blocks.add({
            ...common, block_id: `${id}#thinking`, kind: "thinking", role: "assistant", content: thoughts.join("\n"),
          });
        }
        if (words.length) {
          blocks.add({ ...common, block_id: id, kind: "message", role: "assistant", content: words.join("\n") });
        }
        words = [];
        thoughts = [];
      };
      for (const part of message.content) {
        const item = record(part);
        if (item.type === "thinking" || item.type === "reasoning") {
          const thinking = text(item.thinking ?? item.text ?? item.summary ?? item);
          if (thinking.trim()) thoughts.push(thinking);
        } else if (item.type === "toolCall") {
          flush();
          const id = `${entry.id}:${ordinal++}`;
          const tool = toolCall(item, id);
          if (tool.tool_call_id) calls.set(tool.tool_call_id, tool.tool_name);
          blocks.add({ ...common, ...tool, block_id: id, kind: "tool_call", role: "tool" });
        } else {
          const content = text(part);
          if (content !== "") words.push(content);
        }
      }
      flush();
    } else if (value.type === "message" && speaker === "tool") {
      const id = str(message.toolCallId ?? message.tool_call_id);
      blocks.add({
        ...common, block_id: base, kind: "tool_result", role: "tool", content: text(message.content),
        tool_call_id: id ?? null, tool_name: str(message.toolName) ?? (id ? calls.get(id) : null) ?? null,
        ok: toolStatus(message, record(message.details), record(message.content)),
      });
    } else if (value.type === "message" && speaker) {
      blocks.add({ ...common, block_id: base, kind: "message", role: speaker, content: text(message.content) });
    } else if (value.type === "custom_message") {
      blocks.add({
        ...provenance, block_id: base, kind: "message", role: role(details.sourceRole) ?? "system",
        content: text(value.content),
      });
    }

    if (blocks.items.length === start) {
      const kind = str(value.type) ?? "unknown_record";
      blocks.add({
        ...provenance, block_id: base, kind: "meta", role: "system", meta_kind: kind,
        content: entry.unparsed ?? text(value.summary ?? details.markerText ?? value.content ?? value),
      });
    }
    const primary = blocks.items.slice(start).find((block) => block.kind === "message") ?? blocks.items[start];
    primaryByEntry.set(entry.id, primary.block_id);
    const metaData = primary.kind === "meta" ? value : compactMeta(value);
    Object.assign(primary, metrics({ ...value, ...message }), metaData ? { meta_data: metaData } : {});
    const stop = str(message.stopReason ?? value.stopReason);
    if (stop && stop !== "stop" && stop !== "toolUse") {
      blocks.add({
        ...provenance, block_id: `${entry.id}:stop-reason`, kind: "meta", role: "system",
        meta_kind: "stop_reason", content: stop, parent_id: primary.block_id,
      });
    }
  }
  const parents = new Map(entries.map((entry) => [entry.id, entry.parent]));
  for (const block of blocks.items) {
    const parent = parents.get(block.raw_ref?.entry_id ?? "");
    if (parent && !block.parent_id) block.parent_id = primaryByEntry.get(parent) ?? parent;
  }
  return blocks.items;
}

function decodeMarks(doc: OpenFields, blocks: NormalizedBlock[]): AdapterDecodeResult["imported_marks"] {
  const marks: NonNullable<AdapterDecodeResult["imported_marks"]> = [];
  const byId = new Map(blocks.map((block) => [block.block_id, block]));
  const results = new Map<string, NormalizedBlock>();
  const calls = new Map<string, NormalizedBlock>();
  const counts = new Map<string, number>();
  for (const block of blocks) {
    if (!block.tool_call_id) continue;
    if (block.kind === "tool_call") calls.set(block.tool_call_id, block);
    if (block.kind === "tool_result") {
      const call = calls.get(block.tool_call_id);
      if (call) results.set(call.block_id, block);
    }
  }
  for (const raw of array(doc.marks)) {
    const mark = record(raw);
    const row = str(mark.row);
    const exact = str(mark.quote);
    const target = row ? byId.get(row) : undefined;
    if (!row || !exact || !target) continue;
    const result = results.get(row);
    const block = result && !target.content.includes(exact) ? result : target;
    const prefix = str(mark.prefix) ?? "";
    const suffix = str(mark.suffix) ?? "";
    const signature = [row, mark.kind, exact, prefix, suffix].join("\0");
    const occurrence = counts.get(signature) ?? 0;
    counts.set(signature, occurrence + 1);
    const digest = createHash("sha256").update(`${signature}\0${occurrence}`).digest("hex").slice(0, 12);
    const markFields: OpenFields = {};
    if (str(mark.kind)) markFields.mark_kind = mark.kind;
    if (mark.flagged === true) markFields.flagged = true;
    marks.push({
      origin_mark_id: str(mark.id) ?? `mk_${digest}`,
      turn_idx: block.turn_idx,
      target: { kind: "text_span", block_id: block.block_id, exact, prefix, suffix },
      tags: array(mark.tags).flatMap((tag) => str(tag) ?? []), memo: str(mark.note) ?? "",
      ...(Object.keys(markFields).length ? { fields: markFields } : {}),
    });
  }
  for (const raw of array(doc.bookmarks)) {
    const mark = record(raw);
    const row = str(mark.row);
    const target = row ? byId.get(row) : undefined;
    if (!target) continue;
    const bmFields: OpenFields = {};
    if (mark.flagged === true) bmFields.flagged = true;
    marks.push({
      origin_mark_id: `bookmark:${row}`,
      turn_idx: target.turn_idx,
      target: { kind: "block_range", start_block_id: target.block_id, end_block_id: target.block_id },
      tags: array(mark.tags).flatMap((tag) => str(tag) ?? []), memo: str(mark.note) ?? "",
      ...(Object.keys(bmFields).length ? { fields: bmFields } : {}),
    });
  }
  return marks;
}

export const altTheory: HarnessAdapter = {
  harness: "alt-theory",
  detect(inputPath) {
    const root = sessionRoot(inputPath);
    return (root === inputPath || /\.jsonl$/i.test(inputPath)) &&
      fs.statSync(path.join(root, "history"), { throwIfNoEntry: false })?.isDirectory() === true &&
      fs.statSync(path.join(root, "records"), { throwIfNoEntry: false })?.isDirectory() === true;
  },
  async decode(inputPath) {
    const root = sessionRoot(inputPath);
    const records = path.join(root, "records");
    const manifest = readJson(path.join(records, "assembly-manifest.json"));
    const header = readJson(path.join(records, "session.json"));
    const importFile = path.join(records, "session-import-source.json");
    const imported = fs.existsSync(importFile);
    const source = imported ? readJson(importFile) : {};
    const file = root === inputPath ? findHistory(root, manifest) : inputPath;
    // Alt Theory creates the session folder before its first message. Until a history file exists the
    // session is empty, not broken; a folder without `history/` is not a session at all.
    if (!file && !fs.statSync(path.join(root, "history"), { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`Alt Theory history not found: ${inputPath}`);
    }
    const entries = (file ? readRows(file) : []).map((row): Entry => {
      const entryId = str(row.value.id);
      return {
        ...row, id: entryId ?? `line-${contentId(row)}`, parent: str(row.value.parentId),
        ref: { ...row.ref, entry_id: entryId },
      };
    });
    const config = configTimeline(entries, records, manifest);
    const blocks = project(orderedEntries(entries, sidecarRows(records, "runs.jsonl"), imported), config);
    const fork = record(header.forkedFrom);
    const parent = str(fork.sessionId ?? source.sourceSessionId);
    const origin = str(fork.purpose ?? source.harness);
    const nativeId = str(header.sessionId ?? manifest.sessionId ?? entries.find(({ value }) => value.type === "session")?.value.id);
    const alias = readJson(path.join(records, "ui-alias.json"));
    return {
      harness: "alt-theory", source_identity_kind: nativeId ? "native" : "location",
      native_session_id: nativeId,
      title: str(alias.alias ?? header.title) ?? str(blocks.find((block) => block.role === "user")?.content.trim().slice(0, 80)) ?? path.basename(root),
      primary_model: blocks.findLast((block) => block.role === "assistant" && block.model)?.model ?? settings(manifest).model ?? null,
      lineage: parent || origin ? { parent_session_id: parent ?? null, origin: origin ?? null } : undefined,
      blocks, imported_marks: decodeMarks(readJson(path.join(records, "marks.json")), blocks),
      ...(file ? {} : { warnings: ["Alt Theory session has no history JSONL entries yet"] }),
    };
  },
};
