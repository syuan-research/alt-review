import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { NormalizedBlock, OpenFields } from "@tracecraft/core";
import type { AdapterDecodeResult, HarnessAdapter } from "./index.js";
import { Blocks, compactMeta, num, record, str, text, timestamp } from "./shared.js";

interface SessionRow {
  id: string;
  title: string | null;
  parent_id: string | null;
  revert: string | null;
}

interface MessageRow {
  id: string;
  time_created: number;
  data: string;
}

interface PartRow extends MessageRow {
  message_id: string;
}

interface Part {
  id: string;
  timestamp: string | null;
  data: OpenFields;
}

type Block = Omit<NormalizedBlock, "turn_idx">;

export function zcodeInput(inputPath: string): { storePath: string; sessionId?: string } {
  const separator = inputPath.lastIndexOf("::");
  return separator < 0 || fs.existsSync(inputPath)
    ? { storePath: inputPath }
    : { storePath: inputPath.slice(0, separator), sessionId: inputPath.slice(separator + 2) };
}

function findDatabase(storePath: string): string | undefined {
  const stat = fs.statSync(storePath, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (stat.isFile()) {
    return path.basename(storePath) === "tasks-index.sqlite"
      ? findDatabase(path.join(path.dirname(storePath), "..", "cli", "db", "db.sqlite"))
      : storePath;
  }
  if (!stat.isDirectory()) return undefined;
  const candidates = [
    path.join(storePath, "cli", "db", "db.sqlite"),
    path.join(storePath, "db", "db.sqlite"),
    path.join(storePath, "db.sqlite"),
  ];
  if (path.basename(storePath) === "v2") {
    candidates.push(path.join(storePath, "..", "cli", "db", "db.sqlite"));
  }
  return candidates.find((candidate) => fs.statSync(candidate, { throwIfNoEntry: false })?.isFile());
}

function hasSqliteHeader(file: string): boolean {
  const signature = Buffer.from("SQLite format 3\0");
  const buffer = Buffer.alloc(signature.length);
  const fd = fs.openSync(file, "r");
  try {
    return fs.readSync(fd, buffer) === signature.length && buffer.equals(signature);
  } finally {
    fs.closeSync(fd);
  }
}

function isZcode(db: DatabaseSync): boolean {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map((row) => row.name));
  return ["session", "message", "part"].every((table) => tables.has(table))
    && (tables.has("zcode_database_identity") || (tables.has("session_task_link") && tables.has("session_target")));
}

function selectSession(db: DatabaseSync, sessionId?: string): SessionRow {
  if (sessionId) {
    const session = db.prepare("SELECT id, title, parent_id, revert FROM session WHERE id = ?").get(sessionId) as SessionRow | undefined;
    if (!session) throw new Error(`ZCode session not found: ${sessionId}`);
    return session;
  }
  const sessions = db.prepare(`
    SELECT id, title, parent_id, revert
    FROM session
    WHERE EXISTS (SELECT 1 FROM message WHERE message.session_id = session.id)
    ORDER BY time_updated DESC, id LIMIT 10
  `).all() as unknown as SessionRow[];
  if (!sessions.length) throw new Error("No ZCode sessions with messages found");
  if (sessions.length === 1) return sessions[0];
  const recent = sessions.map(({ id, title }) => `  ${id}  ${title ?? ""}`).join("\n");
  throw new Error(`ZCode database contains multiple sessions. Use "<store-path>::<session-id>". Recent sessions:\n${recent}`);
}

function parseRow(row: MessageRow): OpenFields {
  try {
    return record(JSON.parse(row.data));
  } catch {
    throw new Error(`Invalid JSON in ZCode record ${row.id}`);
  }
}

// Match ZCode cold hydration: keep the recorded prefix and the rows added after the rewind cut.
function activeBranch(rows: MessageRow[], revert: SessionRow["revert"]): MessageRow[] {
  if (!revert) return rows;
  const state = record(JSON.parse(revert));
  const target = str(state.targetMessageID);
  if (!target) return rows;
  const indices = new Map(rows.map((row, index) => [row.id, index]));
  const targetIndex = indices.get(target);
  const kept = Array.isArray(state.keptMessageIDs)
    ? state.keptMessageIDs.flatMap((id) => {
      const index = indices.get(str(id) ?? "");
      return index === undefined ? [] : [rows[index]];
    })
    : targetIndex === undefined ? rows : rows.slice(0, targetIndex);
  const cut = str(state.branchCutAfterMessageID);
  const created = str(state.createdMessageID);
  const resumeIndex = indices.get(cut ?? created ?? "");
  return resumeIndex === undefined ? kept : [...kept, ...rows.slice(resumeIndex + (cut ? 1 : 0))];
}

function readParts(db: DatabaseSync, sessionId: string): Map<string, Part[]> {
  const rows = db.prepare(`
    SELECT id, message_id, time_created, data FROM part WHERE session_id = ?
    ORDER BY message_id, sequence IS NULL, sequence, time_created, id
  `).all(sessionId) as unknown as PartRow[];
  const byMessage = new Map<string, Part[]>();
  for (const row of rows) {
    const parts = byMessage.get(row.message_id) ?? [];
    const data = parseRow(row);
    parts.push({ id: row.id, timestamp: timestamp(record(data.time).start ?? row.time_created), data });
    byMessage.set(row.message_id, parts);
  }
  return byMessage;
}

function messageSettings(info: OpenFields) {
  const selection = record(info.modelSelection);
  const legacy = record(info.model);
  return {
    model: str(selection.modelId ?? info.modelId ?? info.modelID ?? legacy.modelId ?? legacy.modelID) ?? null,
    thinking_level: str(record(selection.options).reasoningLevel ?? info.reasoningLevel ?? info.variant ?? legacy.variant) ?? null,
  };
}

function isInternalUser(info: OpenFields, parts: Part[]): boolean {
  const semantics = record(info.semantics);
  if (info.summary !== undefined || info.synthetic === true || info.visibility === "model-only") return true;
  if (semantics.origin === "real_user") return false;
  if (semantics.origin === "agent_runtime" || semantics.providerVisibility === "visible"
    || semantics.transcriptVisibility === "hidden" || semantics.uiVisibility === "hidden"
    || semantics.kind === "timeline_event" || semantics.kind === "fork_notice") return true;
  return info.source === "fork" || record(info.metadata).source === "fork" || parts.some(({ data }) => {
    const metadata = record(data.metadata);
    return data.synthetic === true || data.type === "timeline" || data.type === "compaction"
      || metadata.visibility === "model-only" || metadata.source === "goal-continuation";
  });
}

function appendTool(entry: Block[], base: Pick<Block, "block_id" | "raw_ref" | "timestamp" | "model" | "thinking_level">, data: OpenFields): void {
  const { state: rawState, ...partMeta } = data;
  const { input, output, error, ...stateMeta } = record(rawState);
  const status = stateMeta.status;
  const time = record(stateMeta.time);
  const identity = { tool_name: str(data.tool) ?? null, tool_call_id: str(data.callID) ?? base.block_id };
  const call = {
    ...base, ...identity,
    block_id: `${base.block_id}:call`,
    timestamp: timestamp(time.start) ?? base.timestamp,
  };
  const terminal = status === "completed" || status === "error";
  // Drop only the state fields already projected into tool_args or the result content.
  const result = status === "completed" ? output : error;
  const remaining = {
    ...stateMeta,
    ...(output !== undefined && status !== "completed" ? { output } : {}),
    ...(error !== undefined && status !== "error" ? { error } : {}),
  };
  entry.push({
    ...call, kind: "tool_call", role: "tool", tool_args: input, content: text(input ?? data.tool),
    meta_data: terminal ? partMeta : { ...partMeta, state: remaining },
  });
  if (terminal) {
    entry.push({
      ...base, ...identity, block_id: `${base.block_id}:result`, parent_id: call.block_id,
      timestamp: timestamp(time.end) ?? base.timestamp,
      kind: "tool_result", role: "tool", ok: status === "completed",
      content: result == null ? "" : typeof result === "string" ? result : JSON.stringify(result),
      meta_data: { state: remaining },
    });
  }
}

function partMetadata(parts: Part[], projected: (data: OpenFields) => boolean) {
  return parts.map(({ id, data }) => {
    if (!projected(data)) return { id, ...data };
    const { text: _projected, ...rest } = data;
    return { id, ...rest };
  });
}

function projectEntry(row: MessageRow, info: OpenFields, rawParts: Part[], dbPath: string): Block[] {
  const parts = rawParts.filter(({ data }) => data.type !== "step-start" && data.type !== "step-finish");
  if (!parts.length && rawParts.length && info.role === "assistant" && !info.error) return [];
  const settings = messageSettings(info);
  const time = record(info.time);
  const common = {
    ...settings, raw_ref: { path: dbPath, entry_id: row.id },
    timestamp: timestamp(time.created ?? row.time_created),
  };
  const entry: Block[] = [];
  const semanticKind = str(record(info.semantics).kind);
  if (semanticKind === "compact_summary" || info.summary === true) {
    const { body, ...summaryMeta } = record(info.summary);
    const isText = (data: OpenFields) => data.type === "text" && typeof data.text === "string";
    const content = str(body) ?? parts.flatMap(({ data }) => isText(data) ? str(data.text) ?? [] : []).join("\n\n");
    return [{
      ...common, block_id: row.id, kind: "meta", role: "system", meta_kind: "compaction", content,
      meta_data: { ...compactMeta(info), summary: summaryMeta, parts: partMetadata(parts, isText) },
    }];
  }
  if (info.role === "user" && !isInternalUser(info, parts)) {
    const chunks = parts.flatMap(({ data }) => {
      if (data.type === "text" && data.ignored !== true) return str(data.text) ?? [];
      if (data.type === "file") return `[Attached file: ${str(data.filename ?? data.mime) ?? "file"}]`;
      if (data.type === "agent") return `[Selected agent: ${str(data.name) ?? "agent"}]`;
      return [];
    });
    if (chunks.length) {
      entry.push({
        ...common, block_id: row.id, kind: "message", role: "user", content: chunks.join("\n\n"),
        meta_data: {
          ...compactMeta(info),
          parts: partMetadata(parts, (data) => data.type === "text" && data.ignored !== true && typeof data.text === "string"),
        },
      });
    }
  } else if (info.role === "assistant" && semanticKind !== "timeline_event") {
    let firstBody: number | undefined;
    for (const { id, timestamp: at, data } of parts) {
      const base = { ...common, block_id: id, raw_ref: { path: dbPath, entry_id: id }, timestamp: at };
      const content = str(data.text);
      if (data.type === "tool") {
        appendTool(entry, base, data);
        firstBody = undefined;
      } else if ((data.type === "text" || data.type === "reasoning") && data.ignored !== true && content) {
        const { text: _projected, ...meta_data } = data;
        if (data.type === "reasoning") {
          const thinking: Block = { ...base, kind: "thinking", role: "assistant", content, meta_data };
          if (firstBody === undefined) {
            entry.push(thinking);
          } else {
            entry.splice(firstBody, 0, thinking);
            firstBody++;
          }
        } else {
          firstBody ??= entry.length;
          entry.push({ ...base, kind: "message", role: "assistant", content, meta_data });
        }
      } else {
        entry.push({
          ...base, kind: "meta", role: "system", content: str(data.type) ?? "ZCode part",
          meta_kind: str(data.type) ?? "zcode_part", meta_data: data,
        });
      }
    }
  }

  if (!entry.length) {
    const kind = semanticKind ?? "zcode_context";
    entry.push({
      ...common, block_id: row.id, kind: "meta", role: "system", content: kind, meta_kind: kind,
      meta_data: { ...compactMeta(info), parts: parts.map(({ id, data }) => ({ id, ...data })) },
    });
  }
  return entry;
}

function readSession(db: DatabaseSync, dbPath: string, requestedId?: string): AdapterDecodeResult {
  const session = selectSession(db, requestedId);
  const rows = db.prepare(`
    SELECT id, time_created, data FROM message WHERE session_id = ?
    ORDER BY sequence IS NULL, sequence, time_created, rowid
  `).all(session.id) as unknown as MessageRow[];
  if (!rows.length) throw new Error(`ZCode session has no messages: ${session.id}`);
  const parts = readParts(db, session.id);
  const blocks = new Blocks();
  const activeRows = activeBranch(rows, session.revert);
  if (!activeRows.length) throw new Error(`ZCode session has no messages in its active branch: ${session.id}`);
  const entries = activeRows.flatMap((row) => {
    const info = parseRow(row);
    const entry = projectEntry(row, info, parts.get(row.id) ?? [], dbPath);
    if (!entry.length) return [];
    const primary = entry.find((block) => block.kind === "message")
      ?? entry.find((block) => block.kind !== "meta") ?? entry[0];
    return [{ id: row.id, info, entry, primary }];
  });
  if (!entries.length) throw new Error(`ZCode session has no transcript blocks: ${session.id}`);
  const primaryIds = new Map(entries.map(({ id, primary }) => [id, primary.block_id]));
  let model: string | undefined;
  for (const { id, info, entry, primary } of entries) {
    const parent = str(info.parentID);
    const time = record(info.time);
    const created = num(time.created);
    const completed = num(time.completed);
    const tokens = record(info.tokens);
    if (info.role === "assistant") {
      Object.assign(primary, {
        duration_ms: created !== null && completed !== null ? completed - created : null,
        think_tokens: num(tokens.reasoning),
        output_tokens: num(tokens.output),
      });
      if (primary.kind !== "meta") model = str(primary.model) ?? model;
    }
    if (primary.raw_ref?.entry_id !== id) {
      primary.meta_data = { ...primary.meta_data, message: compactMeta(info) };
    }
    for (const block of entry) {
      block.parent_id ??= block === primary ? (parent ? primaryIds.get(parent) ?? null : null) : primary.block_id;
      blocks.add(block);
    }
  }
  return {
    title: session.title || session.id, harness: "zcode", source_identity_kind: "native",
    native_session_id: session.id, primary_model: model ?? null,
    ...(session.parent_id ? { lineage: { parent_session_id: session.parent_id } } : {}),
    blocks: blocks.items,
  };
}

export const zcode: HarnessAdapter = {
  harness: "zcode",
  detect(inputPath) {
    const file = findDatabase(zcodeInput(inputPath).storePath);
    if (!file || !hasSqliteHeader(file)) return false;
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      db.exec("PRAGMA busy_timeout = 5000");
      return isZcode(db);
    } finally {
      db.close();
    }
  },
  async decode(inputPath) {
    const { storePath, sessionId } = zcodeInput(inputPath);
    const file = findDatabase(storePath);
    if (!file || !hasSqliteHeader(file)) throw new Error(`ZCode session database not found: ${storePath}`);
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      db.exec("PRAGMA busy_timeout = 5000");
      db.exec("BEGIN");
      if (!isZcode(db)) throw new Error(`Not a ZCode session database: ${file}`);
      return readSession(db, file, sessionId);
    } finally {
      db.close();
    }
  },
};
