import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { zstdDecompressSync } from "node:zlib";
import { altTheory, altTheoryHistoryFile } from "./alt-theory.js";
import { codex, codexUserText } from "./codex.js";
import { rolloutIds } from "./codex-history.js";
import { decodeSource, type AdapterDecodeResult } from "./index.js";
import { agy, genericJsonl } from "./jsonl.js";
import { documentAdapterName } from "./documents.js";
import { record } from "./shared.js";
import { zcode } from "./zcode.js";

export interface DiscoveredSession {
  /** Opaque target passed straight to `importPathIntoStore` (e.g. file/folder path or ZCode `db::id`). */
  import_target: string;
  harness: "alt-theory" | "codex" | "agy" | "zcode" | "markdown" | "text" | "docx" | "pdf" | "generic-jsonl";
  native_session_id: string | null;
  title: string;
  preview: string;
  updated_at: string;
  cwd: string | null;
  model: string | null;
  message_count: number | null;
  has_marks: boolean;
  size_bytes: number;
  /** Codex lineages only: every rollout this entry stands for, oldest first; `import_target` is the newest readable one. */
  segment_count?: number;
  segment_paths?: string[];
}

export interface DiscoveredHarnessSummary {
  harness: "alt-theory" | "codex" | "agy" | "zcode";
  label: string;
  count: number;
  roots: string[];
}

export interface DiscoveryResult {
  harnesses: DiscoveredHarnessSummary[];
  sessions: DiscoveredSession[];
}

export interface PreviewTurnDto {
  turn_idx: number;
  role: string;
  text: string;
  model: string | null;
  has_thinking: boolean;
  tool_count: number;
}

export interface ImportPreviewDto {
  import_target: string;
  title: string;
  harness: string;
  content_kind?: AdapterDecodeResult["content_kind"];
  primary_model: string | null;
  total_turns: number;
  total_blocks: number;
  source_truncated: boolean;
  has_marks: boolean;
  turns: PreviewTurnDto[];
}

export type LocalHarness = DiscoveredHarnessSummary["harness"];

export interface DiscoveryCache {
  readDiscoveryCache(key: string, stamp: string): unknown;
  writeDiscoveryCache(key: string, stamp: string, value: unknown): void;
}

export interface DiscoveryOptions {
  /** Sessions listed per harness. `0` or `Infinity` lists every one. Default 60. */
  limitPerHarness?: number;
  cache?: DiscoveryCache;
  /** Explicit locations replace the default locations for the named harness. ZCode takes DB files. */
  roots?: Partial<Record<LocalHarness, string[]>>;
  /** List a Codex thread once, at its newest rollout, instead of once per rollout file. Default true. */
  groupCodexLineage?: boolean;
}

function stamp(stat: fs.Stats | null): string {
  return stat ? stat.mtimeMs + ":" + stat.size : "-";
}

function isCachedSession(value: unknown): value is DiscoveredSession {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<DiscoveredSession>;
  return typeof item.import_target === "string" && typeof item.harness === "string" &&
    typeof item.title === "string" && typeof item.preview === "string" && typeof item.updated_at === "string" &&
    (item.native_session_id === null || typeof item.native_session_id === "string") &&
    (item.cwd === null || typeof item.cwd === "string") && (item.model === null || typeof item.model === "string") &&
    (item.message_count === null || typeof item.message_count === "number") &&
    typeof item.has_marks === "boolean" && typeof item.size_bytes === "number";
}

function cachedFile<T extends DiscoveredSession>(
  cache: DiscoveryCache | undefined, file: string, signature: string, harness: LocalHarness,
  read: () => T | null,
): T | null {
  const prior = cache?.readDiscoveryCache(file, signature);
  if (isCachedSession(prior) && prior.import_target === file && prior.harness === harness) return prior as T;
  let item: T | null;
  try {
    item = read();
  } catch {
    return null;
  }
  if (item) cache?.writeDiscoveryCache(file, signature, item);
  return item;
}

function cleanSnippet(raw: string | undefined | null, max = 140): string {
  if (!raw) return "";
  const compact = raw.replace(/\s+/g, " ").trim();
  return compact.length > max ? `${compact.slice(0, max)}…` : compact;
}

function safeStat(p: string): fs.Stats | null {
  try {
    return fs.statSync(p);
  } catch {
    return null;
  }
}

function uniqueExistingDirs(candidates: Array<string | undefined | null>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of candidates) {
    if (!c) continue;
    const resolved = path.resolve(c);
    const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) continue;
    if (safeStat(resolved)?.isDirectory()) {
      seen.add(key);
      out.push(resolved);
    }
  }
  return out;
}

function readHeadUtf8(filePath: string, maxBytes = 96 * 1024): string {
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.allocUnsafe(maxBytes);
    const read = fs.readSync(fd, buf, 0, maxBytes, 0);
    return buf.subarray(0, read).toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}

function readJsonlHeadText(filePath: string, maxBytes = 128 * 1024): string {
  if (filePath.toLowerCase().endsWith(".zst")) {
    const raw = fs.readFileSync(filePath);
    const full = Buffer.from(zstdDecompressSync(raw));
    return full.subarray(0, Math.min(full.length, maxBytes)).toString("utf8");
  }
  return readHeadUtf8(filePath, maxBytes);
}

/* ==================== 1. ALT THEORY DISCOVERY ==================== */

function getAltTheoryRoots(): string[] {
  const home = os.homedir();
  const candidates: Array<string | undefined> = [];
  if (process.env.ALT_THEORY_DATA_DIR) {
    candidates.push(path.join(process.env.ALT_THEORY_DATA_DIR, "sessions"));
  }
  candidates.push(path.join(home, ".alt-theory", "data", "sessions"), path.join(home, ".alt-theory", "sessions"));
  if (process.platform === "win32") {
    if (process.env.APPDATA) candidates.push(path.join(process.env.APPDATA, "alt-theory", "sessions"));
    if (process.env.LOCALAPPDATA) candidates.push(path.join(process.env.LOCALAPPDATA, "alt-theory", "sessions"));
  } else if (process.platform === "darwin") {
    candidates.push(path.join(home, "Library", "Application Support", "alt-theory", "sessions"));
  } else {
    candidates.push(path.join(home, ".config", "alt-theory", "sessions"));
    candidates.push(path.join(home, ".local", "share", "alt-theory", "sessions"));
  }
  return uniqueExistingDirs(candidates);
}

function inspectAltTheoryDir(sessionDir: string, cache?: DiscoveryCache): DiscoveredSession | null {
  const stat = safeStat(sessionDir);
  if (!stat?.isDirectory()) return null;
  const manifestPath = path.join(sessionDir, "manifest.json");
  const sessionJsonPath = path.join(sessionDir, "records", "session.json");
  const runsPath = path.join(sessionDir, "records", "runs.jsonl");
  const historyDir = path.join(sessionDir, "history");
  const manifest = safeStat(manifestPath);
  const sessionJson = safeStat(sessionJsonPath);
  const runs = safeStat(runsPath);
  const history = safeStat(historyDir);
  if (!manifest && !sessionJson && !history) return null;

  const head = history?.isDirectory()
    ? collectFilesRecursive(historyDir, (name) => /\.jsonl$/i.test(name)).sort((a, b) => b.mtime - a.mtime)[0]
    : undefined;
  const marks = safeStat(path.join(sessionDir, "records", "marks.json"));
  const legacyMarks = safeStat(path.join(sessionDir, "marks.json"));
  const signature = JSON.stringify([
    ...[stat, manifest, sessionJson, runs, history, marks, legacyMarks].map(stamp), head,
  ]);
  return cachedFile(cache, sessionDir, signature, "alt-theory", () =>
    readAltTheoryMetadata(sessionDir, sessionJsonPath, manifestPath, head,
      Math.max(stat.mtimeMs, manifest?.mtimeMs ?? 0, sessionJson?.mtimeMs ?? 0, runs?.mtimeMs ?? 0, head?.mtime ?? 0),
      !!(marks?.isFile() || legacyMarks?.isFile())));
}

function readAltTheoryMetadata(
  sessionDir: string, sessionJsonPath: string, manifestPath: string,
  history: { file: string; size: number } | undefined, updatedMs: number, hasMarks: boolean,
): DiscoveredSession | null {
  let title = "";
  let preview = "";
  let cwd: string | null = null;
  let model: string | null = null;
  let nativeId: string | null = path.basename(sessionDir);

  if (safeStat(sessionJsonPath)?.isFile()) {
    try {
      const s = JSON.parse(fs.readFileSync(sessionJsonPath, "utf8")) as Record<string, unknown>;
      if (typeof s.title === "string" && s.title.trim()) title = s.title.trim();
      if (typeof s.sessionId === "string" && s.sessionId.trim()) nativeId = s.sessionId.trim();
      if (typeof s.workspaceDir === "string") cwd = s.workspaceDir;
      else if (typeof s.cwd === "string") cwd = s.cwd;
      if (typeof s.model === "string") model = s.model;
      else if (typeof s.modelId === "string") model = s.modelId;
    } catch {
      // ignore
    }
  }

  if (safeStat(manifestPath)?.isFile()) {
    try {
      const m = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
      if (!title && typeof m.title === "string" && m.title.trim()) title = m.title.trim();
      if (!cwd && typeof m.cwd === "string") cwd = m.cwd;
      if (!model && typeof m.model === "string") model = m.model;
    } catch {
      // ignore
    }
  }
  // Alt Theory creates the session folder before its first message. Nothing is listed until a history file exists.
  if (!history && !altTheoryHistoryFile(sessionDir)) return null;

  if (history) {
    const head = readHeadUtf8(history.file, 64 * 1024);
    for (const line of head.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line) as Record<string, unknown>;
        if (row.type === "message") {
          const msg = row.message as Record<string, unknown> | undefined;
          if (msg?.role === "user") {
            const content = msg.content;
            const txt =
              typeof content === "string"
                ? content
                : Array.isArray(content)
                  ? content
                      .map((p) => (p && typeof p === "object" && typeof (p as Record<string, unknown>).text === "string" ? (p as Record<string, unknown>).text : ""))
                      .join(" ")
                  : "";
            if (txt.trim()) {
              preview = cleanSnippet(txt);
              if (!title) title = cleanSnippet(txt, 64);
              break;
            }
          }
        }
      } catch {
        // partial final line
      }
    }
  }

  return {
    import_target: sessionDir,
    harness: "alt-theory",
    native_session_id: nativeId,
    title: title || path.basename(sessionDir),
    preview: preview || title || path.basename(sessionDir),
    updated_at: new Date(updatedMs).toISOString(),
    cwd,
    model,
    message_count: null,
    has_marks: hasMarks,
    size_bytes: history?.size ?? 0,
  };
}

function* discoverAltTheory(roots: string[], cache?: DiscoveryCache): Generator<DiscoveredSession> {
  const candidates: Array<{ dir: string; mtime: number }> = [];
  for (const root of roots) {
    try {
      for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const full = path.join(root, ent.name);
        const st = safeStat(full);
        if (st) candidates.push({ dir: full, mtime: st.mtimeMs });
      }
    } catch {
      // ignore
    }
  }
  candidates.sort((a, b) => b.mtime - a.mtime);
  for (const c of candidates) {
    const item = inspectAltTheoryDir(c.dir, cache);
    if (item) yield item;
  }
}

/* ==================== 2. CODEX DISCOVERY ==================== */

function getCodexRoots(): string[] {
  const home = os.homedir();
  const candidates: Array<string | undefined> = [];
  if (process.env.CODEX_HOME) {
    candidates.push(path.join(process.env.CODEX_HOME, "sessions"), path.join(process.env.CODEX_HOME, "archived_sessions"));
  }
  candidates.push(path.join(home, ".codex", "sessions"), path.join(home, ".codex", "archived_sessions"));
  return uniqueExistingDirs(candidates);
}

function collectFilesRecursive(
  dir: string,
  predicate: (name: string) => boolean,
  maxDepth = 5,
): Array<{ file: string; mtime: number; size: number }> {
  const out: Array<{ file: string; mtime: number; size: number }> = [];
  const walk = (cur: string, depth: number) => {
    if (depth > maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile() && predicate(ent.name)) {
        const st = safeStat(full);
        if (st) out.push({ file: full, mtime: st.mtimeMs, size: st.size });
      }
    }
  };
  walk(dir, 0);
  return out;
}

function extractCodexText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const item of content) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.text === "string" && obj.text.trim()) parts.push(obj.text);
  }
  // One part per line, as `decode` joins them, so a context block always starts a line.
  return parts.join("\n");
}

interface CodexFile {
  file: string;
  mtime: number;
  size: number;
}

/** A cached rollout row. `history_base` only joins lineages and is dropped before the row is yielded. */
type CodexRow = DiscoveredSession & { history_base: string | null };

function codexBaseName(file: string): string {
  return path.basename(file).replace(/\.jsonl(\.zst)?$/i, "");
}

function inspectCodexFile(file: string, mtime: number, size: number): CodexRow | null {
  let head = "";
  try {
    head = readJsonlHeadText(file, 160 * 1024);
  } catch {
    return null;
  }

  let sessionId: string | null = null;
  let historyBase: string | null = null;
  let cwd: string | null = null;
  let model: string | null = null;
  let firstUser = "";

  for (const line of head.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as Record<string, unknown>;
      if (row.type === "session_meta" && row.payload && typeof row.payload === "object") {
        const p = row.payload as Record<string, unknown>;
        if (typeof p.id === "string") sessionId = p.id;
        if (typeof p.cwd === "string") cwd = p.cwd;
        if (typeof p.model === "string") model = p.model;
        const thread = record(p.history_base).thread_id;
        if (typeof thread === "string") historyBase = thread.toLowerCase();
      } else if (row.type === "turn_context" && row.payload && typeof row.payload === "object") {
        const p = row.payload as Record<string, unknown>;
        if (!cwd && typeof p.cwd === "string") cwd = p.cwd;
        if (!model && typeof p.model === "string") model = p.model;
      } else if (row.type === "response_item" && row.payload && typeof row.payload === "object") {
        const p = row.payload as Record<string, unknown>;
        // Titles come from what the user typed, never from the context Codex injects alongside it.
        if (p.type === "message" && p.role === "user" && !firstUser) {
          firstUser = codexUserText(extractCodexText(p.content));
        }
      } else if (row.type === "event_msg" && row.payload && typeof row.payload === "object") {
        const p = row.payload as Record<string, unknown>;
        if (p.type === "user_message" && !firstUser && typeof p.message === "string") {
          firstUser = codexUserText(p.message);
        }
      }
      if (sessionId && firstUser && model) break;
    } catch {
      // ignore truncated tail line
    }
  }

  const baseName = codexBaseName(file);
  const item: CodexRow = {
    import_target: file,
    harness: "codex",
    native_session_id: sessionId,
    title: cleanSnippet(firstUser, 72) || baseName,
    preview: cleanSnippet(firstUser, 140) || baseName,
    updated_at: new Date(mtime).toISOString(),
    cwd,
    model,
    message_count: null,
    has_marks: false,
    size_bytes: size,
    history_base: historyBase,
  };
  return item;
}

function readCodexRow(file: CodexFile, cache?: DiscoveryCache): CodexRow | null {
  // The suffix retires rows cached before `history_base` was recorded.
  return cachedFile(cache, file.file, `${file.mtime}:${file.size}:lineage`, "codex", () =>
    inspectCodexFile(file.file, file.mtime, file.size));
}

/** The first rollout in `files`, tried in order, that reads and satisfies `accept`. */
function findCodexRow(
  files: CodexFile[], accept: (row: CodexRow) => boolean = () => true, cache?: DiscoveryCache,
): CodexRow | undefined {
  for (const file of files) {
    const row = readCodexRow(file, cache);
    if (row && accept(row)) return row;
  }
  return undefined;
}

/** Codex stamps each rollout with its UTC creation time; later compression rewrites the file's mtime. */
function rolloutCreatedAt(file: string): number {
  const stamp = /^rollout-(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d)-/.exec(path.basename(file));
  return stamp ? Date.parse(`${stamp[1]}:${stamp[2]}:${stamp[3]}Z`) || 0 : 0;
}

function codexSession({ history_base: _historyBase, ...session }: CodexRow): DiscoveredSession {
  return session;
}

function* discoverCodex(
  roots: string[], cache?: DiscoveryCache, groupLineage = true,
): Generator<DiscoveredSession> {
  const files: CodexFile[] = [];
  for (const r of roots) {
    files.push(
      ...collectFilesRecursive(
        r,
        (name) => /\.(jsonl|jsonl\.zst)$/i.test(name),
        5,
      ),
    );
  }
  files.sort((a, b) => b.mtime - a.mtime);
  if (!groupLineage) {
    for (const f of files) {
      const row = readCodexRow(f, cache);
      if (row) yield codexSession(row);
    }
    return;
  }
  // Resumes and reverts of one thread repeat its id in the file name, so joining them reads no file.
  const older = (a: CodexFile, b: CodexFile) =>
    (rolloutCreatedAt(a.file) || a.mtime) - (rolloutCreatedAt(b.file) || b.mtime);
  const byThread = new Map<string, CodexFile[]>();
  const threadOf = new Map<string, string>();
  for (const f of files) {
    const ids = rolloutIds(f.file);
    const key = ids?.thread ?? f.file;
    byThread.set(key, [...(byThread.get(key) ?? []), f]);
    for (const id of ids ? [ids.thread, ids.rollout] : []) threadOf.set(id, key);
  }
  // Threads that are already part of a yielded entry are not listed on their own.
  const listed = new Set<string>();
  const conversations = new Set<string>();
  for (const f of files) {
    const key = rolloutIds(f.file)?.thread ?? f.file;
    if (listed.has(key)) continue;
    listed.add(key);
    const lineage = (byThread.get(key) ?? [f]).sort(older);
    const newest = findCodexRow([...lineage].reverse(), () => true, cache);
    // A rollout whose conversation id is already listed is an earlier copy of it.
    if (!newest || (newest.native_session_id && conversations.has(newest.native_session_id))) continue;
    if (newest.native_session_id) conversations.add(newest.native_session_id);
    // A fork names the thread it continues in `history_base`; that thread's rollouts join this lineage.
    const walked = new Set([key]);
    const hops: CodexRow[] = [];
    const read = (members: CodexFile[]) => {
      for (const end of [findCodexRow([...members].reverse(), () => true, cache), findCodexRow(members, () => true, cache)]) {
        if (end) hops.push(end);
      }
    };
    read(lineage);
    for (let row = hops.pop(); row; row = hops.pop()) {
      const parent = row.history_base ? threadOf.get(row.history_base) : undefined;
      if (!parent || walked.has(parent)) continue;
      walked.add(parent);
      listed.add(parent);
      const members = byThread.get(parent) ?? [];
      lineage.unshift(...members);
      read(members);
    }
    lineage.sort(older);
    const session = codexSession(newest);
    if (lineage.length === 1) {
      yield session;
      continue;
    }
    // The oldest rollout that carries user words holds the conversation's opening.
    const opening = findCodexRow(lineage, (row) => row.title !== codexBaseName(row.import_target), cache) ?? newest;
    yield {
      ...session,
      // The newest-mtime rollout placed this lineage here; compression may have rewritten older members' mtimes.
      updated_at: new Date(f.mtime).toISOString(),
      title: opening.title,
      preview: opening.preview,
      size_bytes: lineage.reduce((total, member) => total + member.size, 0),
      segment_count: lineage.length,
      segment_paths: lineage.map((member) => member.file),
    };
  }
}

/* ==================== 3. ANTIGRAVITY (AGY) DISCOVERY ==================== */

function getAgyRoots(): string[] {
  const home = os.homedir();
  const candidates: Array<string | undefined> = [];
  if (process.env.AGY_HOME) candidates.push(path.join(process.env.AGY_HOME, "brain"));
  candidates.push(path.join(home, ".gemini", "antigravity-cli", "brain"));
  return uniqueExistingDirs(candidates);
}

function stripAgyWrappers(raw: string): string {
  const withoutMeta = raw.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, "");
  const withoutCtx = withoutMeta.replace(/<CONTEXT_SUMMARY>[\s\S]*?<\/CONTEXT_SUMMARY>/gi, "");
  const matchReq = withoutCtx.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  const inner = matchReq ? matchReq[1] : withoutCtx.replace(/<\/?USER_REQUEST>/gi, "");
  return inner.trim();
}

function inspectAgyFile(file: string, convId: string, mtime: number, size: number): DiscoveredSession | null {
  let head = "";
  try {
    head = readHeadUtf8(file, 96 * 1024);
  } catch {
    return null;
  }

  let firstUser = "";
  let fallbackUser = "";
  for (const line of head.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as Record<string, unknown>;
      if (row.type === "USER_INPUT") {
        const ui = (row.user_input ?? row.userInput) as Record<string, unknown> | undefined;
        const rawTxt =
          (typeof ui?.user_response === "string" && ui.user_response) ||
          (typeof ui?.text === "string" && ui.text) ||
          (typeof row.content === "string" && row.content) ||
          "";
        const cleaned = stripAgyWrappers(rawTxt);
        if (cleaned) {
          if (!fallbackUser) fallbackUser = cleaned;
          if (!/^\/[a-z-]+$/i.test(cleaned)) {
            firstUser = cleaned;
            break;
          }
        }
      }
    } catch {
      // ignore truncated last line
    }
  }
  const chosen = firstUser || fallbackUser;

  const item: DiscoveredSession = {
    import_target: file,
    harness: "agy",
    native_session_id: convId,
    title: cleanSnippet(chosen, 72) || `Antigravity ${convId.slice(0, 8)}`,
    preview: cleanSnippet(chosen, 140) || convId,
    updated_at: new Date(mtime).toISOString(),
    cwd: null,
    model: null,
    message_count: null,
    has_marks: false,
    size_bytes: size,
  };
  return item;
}

function* discoverAgy(roots: string[], cache?: DiscoveryCache): Generator<DiscoveredSession> {
  const candidates: Array<{ file: string; convId: string; mtime: number; size: number }> = [];
  for (const root of roots) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const logDir = path.join(root, ent.name, ".system_generated", "logs");
      const full = path.join(logDir, "transcript_full.jsonl");
      const compact = path.join(logDir, "transcript.jsonl");
      const stFull = safeStat(full);
      const stCompact = safeStat(compact);
      if (stFull?.isFile()) {
        candidates.push({ file: full, convId: ent.name, mtime: stFull.mtimeMs, size: stFull.size });
      } else if (stCompact?.isFile()) {
        candidates.push({ file: compact, convId: ent.name, mtime: stCompact.mtimeMs, size: stCompact.size });
      }
    }
  }
  candidates.sort((a, b) => b.mtime - a.mtime);
  for (const c of candidates) {
    const item = cachedFile(cache, c.file, c.mtime + ":" + c.size, "agy", () => inspectAgyFile(c.file, c.convId, c.mtime, c.size));
    if (item) yield item;
  }
}

/* ==================== 4. ZCODE DISCOVERY ==================== */

function getZcodeDbs(): string[] {
  const home = os.homedir();
  const candidates = [
    process.env.ZCODE_HOME ? path.join(process.env.ZCODE_HOME, "cli", "db", "db.sqlite") : undefined,
    path.join(home, ".zcode", "cli", "db", "db.sqlite"),
    path.join(home, ".zcode", "db", "db.sqlite"),
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of candidates) {
    if (!c) continue;
    const resolved = path.resolve(c);
    const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) continue;
    if (safeStat(resolved)?.isFile()) {
      seen.add(key);
      out.push(resolved);
    }
  }
  return out;
}

function discoverZcodeFromDb(dbPath: string, limit: number, cache?: DiscoveryCache): DiscoveredSession[] {
  const st = safeStat(dbPath);
  if (!st?.isFile()) return [];
  // WAL writes can change sessions while the main DB file keeps the same stat.
  const signature = stamp(st) + ":" + stamp(safeStat(dbPath + "-wal"));
  const key = dbPath + "::discovery:" + limit;
  const prior = cache?.readDiscoveryCache(key, signature);
  if (Array.isArray(prior) && prior.every((item) => isCachedSession(item) &&
    item.harness === "zcode" && item.import_target.startsWith(dbPath + "::"))) return prior;
  try {
    const sessions = readZcodeMetadata(dbPath, st.mtimeMs, limit);
    cache?.writeDiscoveryCache(key, signature, sessions);
    return sessions;
  } catch {
    return [];
  }
}

function readZcodeMetadata(dbPath: string, mtimeMs: number, limit: number): DiscoveredSession[] {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("BEGIN");
    const tables = new Set(
      (db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all() as Array<{ name: string }>).map(
        (r) => r.name,
      ),
    );
    if (!tables.has("session") || !tables.has("message")) return [];

    const cols = new Set(
      (db.prepare("PRAGMA table_info(session)").all() as Array<{ name: string }>).map((r) => r.name),
    );
    const dirCol = cols.has("directory") ? "s.directory" : "NULL";

    const rows = db
      .prepare(
        `
        SELECT
          s.id AS id,
          s.title AS title,
          s.time_updated AS time_updated,
          ${dirCol} AS directory,
          (SELECT COUNT(*) FROM message m WHERE m.session_id = s.id) AS msg_count
        FROM session s
        WHERE EXISTS (SELECT 1 FROM message m WHERE m.session_id = s.id)
        ORDER BY s.time_updated DESC
        LIMIT ?
      `,
      )
      .all(limit) as Array<{
      id: string;
      title: string | null;
      time_updated: number | null;
      directory: string | null;
      msg_count: number;
    }>;

    return rows.map((row) => {
      const updatedMs =
        typeof row.time_updated === "number"
          ? row.time_updated > 1e12
            ? row.time_updated
            : row.time_updated * 1000
          : mtimeMs;
      const title = cleanSnippet(row.title, 72) || `ZCode ${row.id.slice(0, 10)}`;
      return {
        import_target: `${dbPath}::${row.id}`,
        harness: "zcode" as const,
        native_session_id: row.id,
        title,
        preview: title,
        updated_at: new Date(updatedMs).toISOString(),
        cwd: row.directory ?? null,
        model: null,
        message_count: Number(row.msg_count ?? 0),
        has_marks: false,
        size_bytes: 0,
      };
    });
  } finally {
    db.close();
  }
}

const harnessLabels = {
  "alt-theory": "Alt Theory", codex: "Codex", agy: "Antigravity", zcode: "ZCode",
} satisfies Record<LocalHarness, string>;

function localRoots(harness: LocalHarness, overrides: DiscoveryOptions["roots"]): string[] {
  const roots = overrides?.[harness];
  if (roots) return harness === "zcode" ? roots.map((file) => path.resolve(file)) : uniqueExistingDirs(roots);
  switch (harness) {
    case "alt-theory": return getAltTheoryRoots();
    case "codex": return getCodexRoots();
    case "agy": return getAgyRoots();
    case "zcode": return getZcodeDbs();
  }
}

function* harnessSessions(
  harness: LocalHarness, roots: string[], cache?: DiscoveryCache, limit = -1, groupLineage = true,
): Generator<DiscoveredSession> {
  switch (harness) {
    case "alt-theory": yield* discoverAltTheory(roots, cache); break;
    case "codex": yield* discoverCodex(roots, cache, groupLineage); break;
    case "agy": yield* discoverAgy(roots, cache); break;
    case "zcode":
      yield* roots.flatMap((db) => discoverZcodeFromDb(db, limit, cache))
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
      break;
  }
}

export function* iterateLocalSessions(opts: DiscoveryOptions & { harness?: LocalHarness } = {}): Generator<DiscoveredSession> {
  const harnesses = opts.harness ? [opts.harness] : (Object.keys(harnessLabels) as LocalHarness[]);
  if (harnesses.length === 1) {
    yield* harnessSessions(harnesses[0], localRoots(harnesses[0], opts.roots), opts.cache, -1, opts.groupCodexLineage);
    return;
  }
  // K-way merge across harnesses by updated_at descending so cross-harness search
  // stays lazy (early-exit) without starving Codex/Antigravity/ZCode behind Alt Theory.
  const heads: Array<{ iter: Generator<DiscoveredSession>; value: DiscoveredSession }> = [];
  for (const harness of harnesses) {
    const iter = harnessSessions(harness, localRoots(harness, opts.roots), opts.cache, -1, opts.groupCodexLineage);
    const first = iter.next();
    if (!first.done) heads.push({ iter, value: first.value });
  }
  while (heads.length > 0) {
    let bestIdx = 0;
    for (let i = 1; i < heads.length; i++) {
      if (heads[i].value.updated_at > heads[bestIdx].value.updated_at) bestIdx = i;
    }
    const chosen = heads[bestIdx];
    yield chosen.value;
    const next = chosen.iter.next();
    if (next.done) heads.splice(bestIdx, 1);
    else chosen.value = next.value;
  }
}

export function discoverLocalSessions(opts: DiscoveryOptions = {}): DiscoveryResult {
  const result: DiscoveryResult = { harnesses: [], sessions: [] };
  const requested = opts.limitPerHarness ?? 60;
  // `0` and `Infinity` list every session. ZCode runs its own SQL LIMIT, where -1 is unbounded.
  const limit = requested === 0 || requested === Infinity ? Infinity : requested;
  for (const harness of Object.keys(harnessLabels) as LocalHarness[]) {
    const roots = localRoots(harness, opts.roots);
    let count = 0;
    if (limit > 0) {
      for (const item of harnessSessions(
        harness, roots, opts.cache, limit === Infinity ? -1 : limit, opts.groupCodexLineage,
      )) {
        result.sessions.push(item);
        if (++count >= limit) break;
      }
    }
    result.harnesses.push({
      harness, label: harnessLabels[harness], count,
      roots: harness === "zcode" ? roots.map((file) => path.dirname(file)) : roots,
    });
  }
  result.sessions.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  return result;
}

/**
 * Scan any user-selected local folder (e.g. from native folder picker) and return
 * all importable Alt Theory sessions, Codex/agy/generic JSONL files, Markdown notes, or ZCode DB sessions.
 */
export function scanFolderForImportables(folderPath: string, limit = 120): DiscoveredSession[] {
  const resolved = path.resolve(folderPath);
  const st = safeStat(resolved);
  if (!st) throw new Error(`Folder not found: ${resolved}`);
  if (!st.isDirectory()) {
    throw new Error(`Not a directory: ${resolved}`);
  }

  // Case 1: The selected folder itself is a single Alt Theory session folder
  if (altTheory.detect(resolved)) {
    const one = inspectAltTheoryDir(resolved);
    return one ? [one] : [];
  }

  const found: DiscoveredSession[] = [];

  const walk = (dir: string, depth: number) => {
    if (depth > 3 || found.length >= limit) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const ent of entries) {
      if (found.length >= limit) break;
      if (ent.name === "node_modules" || ent.name === ".git") continue;
      const full = path.join(dir, ent.name);

      if (ent.isDirectory()) {
        if (altTheory.detect(full)) {
          const item = inspectAltTheoryDir(full);
          if (item) found.push(item);
          continue;
        }
        walk(full, depth + 1);
        continue;
      }

      if (!ent.isFile()) continue;
      const lower = ent.name.toLowerCase();
      const fst = safeStat(full);
      if (!fst) continue;

      const documentAdapter = documentAdapterName(full);
      if (documentAdapter) {
        let preview = "";
        if (documentAdapter === "markdown" || documentAdapter === "text") {
          try { preview = cleanSnippet(readHeadUtf8(full, 4096), 140); } catch { /* unreadable preview */ }
        }
        found.push({
          import_target: full,
          harness: documentAdapter,
          native_session_id: null,
          title: path.basename(full, path.extname(full)),
          preview: preview || path.basename(full),
          updated_at: new Date(fst.mtimeMs).toISOString(),
          cwd: path.dirname(full),
          model: null,
          message_count: null,
          has_marks: false,
          size_bytes: fst.size,
        });
      } else if (lower.endsWith(".jsonl") || lower.endsWith(".jsonl.zst")) {
        if (agy.detect(full)) {
          const item = inspectAgyFile(full, path.basename(path.dirname(full)), fst.mtimeMs, fst.size);
          if (item) found.push(item);
        } else if (codex.detect(full)) {
          const item = inspectCodexFile(full, fst.mtimeMs, fst.size);
          if (item) found.push(codexSession(item));
        } else if (genericJsonl.detect(full)) {
          found.push({
            import_target: full,
            harness: "generic-jsonl",
            native_session_id: null,
            title: path.basename(full, path.extname(full)),
            preview: cleanSnippet(readHeadUtf8(full, 2048), 120) || path.basename(full),
            updated_at: new Date(fst.mtimeMs).toISOString(),
            cwd: path.dirname(full),
            model: null,
            message_count: null,
            has_marks: false,
            size_bytes: fst.size,
          });
        }
      } else if (lower.endsWith(".sqlite") || lower.endsWith(".db")) {
        if (zcode.detect(full)) {
          found.push(...discoverZcodeFromDb(full, Math.max(10, limit - found.length)));
        }
      }
    }
  };

  walk(resolved, 0);
  found.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  return found;
}

/**
 * Decode a discovered or browsed target on demand to show a rich multi-turn conversation preview.
 */
export async function previewImportTarget(targetPath: string, maxTurns = 16): Promise<ImportPreviewDto> {
  const decoded = await decodeSource(targetPath);
  const byTurn = new Map<number, PreviewTurnDto>();

  for (const b of decoded.blocks) {
    let entry = byTurn.get(b.turn_idx);
    if (!entry) {
      entry = {
        turn_idx: b.turn_idx,
        role: b.role,
        text: "",
        model: b.model ?? null,
        has_thinking: false,
        tool_count: 0,
      };
      byTurn.set(b.turn_idx, entry);
    }
    if (!entry.model && b.model) entry.model = b.model;
    if (b.kind === "thinking") entry.has_thinking = true;
    if (b.kind === "tool_call") entry.tool_count++;
    if (b.kind === "message" && b.content.trim()) {
      entry.role = b.role;
      entry.text = entry.text
        ? `${entry.text}\n${b.content}`
        : b.content;
    }
  }

  const allTurns = Array.from(byTurn.values()).sort((a, b) => a.turn_idx - b.turn_idx);
  const turns = allTurns.slice(0, maxTurns).map((t) => ({
    ...t,
    text: t.text.length > 600 ? `${t.text.slice(0, 600)}…` : t.text,
  }));

  return {
    import_target: targetPath,
    title: decoded.title,
    harness: decoded.harness,
    ...(decoded.content_kind ? { content_kind: decoded.content_kind } : {}),
    primary_model: decoded.primary_model ?? null,
    total_turns: allTurns.length,
    total_blocks: decoded.blocks.length,
    source_truncated: Boolean(decoded.source_truncated),
    has_marks: Boolean(decoded.imported_marks && decoded.imported_marks.length > 0),
    turns,
  };
}
