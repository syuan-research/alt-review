import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { zstdDecompressSync } from "node:zlib";
import { altTheory } from "./alt-theory.js";
import { codex } from "./codex.js";
import { decodeSource } from "./index.js";
import { agy, genericJsonl } from "./jsonl.js";
import { markdown } from "./markdown.js";
import { zcode } from "./zcode.js";

export interface DiscoveredSession {
  /** Opaque target passed straight to `importPathIntoStore` (e.g. file/folder path or ZCode `db::id`). */
  import_target: string;
  harness: "alt-theory" | "codex" | "agy" | "zcode" | "markdown" | "generic-jsonl";
  native_session_id: string | null;
  title: string;
  preview: string;
  updated_at: string;
  cwd: string | null;
  model: string | null;
  message_count: number | null;
  has_marks: boolean;
  size_bytes: number;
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
  primary_model: string | null;
  total_turns: number;
  total_blocks: number;
  source_truncated: boolean;
  has_marks: boolean;
  turns: PreviewTurnDto[];
}

interface CacheEntry<T> {
  sig: string;
  value: T;
}

const metaCache = new Map<string, CacheEntry<DiscoveredSession>>();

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

function inspectAltTheoryDir(sessionDir: string): DiscoveredSession | null {
  const stat = safeStat(sessionDir);
  if (!stat?.isDirectory()) return null;
  const manifestPath = path.join(sessionDir, "manifest.json");
  const sessionJsonPath = path.join(sessionDir, "records", "session.json");
  const runsPath = path.join(sessionDir, "records", "runs.jsonl");
  const historyDir = path.join(sessionDir, "history");
  if (!safeStat(manifestPath) && !safeStat(sessionJsonPath) && !safeStat(historyDir)) {
    return null;
  }

  let updatedMs = stat.mtimeMs;
  for (const p of [sessionJsonPath, runsPath, manifestPath]) {
    const st = safeStat(p);
    if (st && st.mtimeMs > updatedMs) updatedMs = st.mtimeMs;
  }

  const sig = `at:${sessionDir}:${updatedMs}`;
  const cached = metaCache.get(sig);
  if (cached) return cached.value;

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

  // Grab quick first-user-message preview from history jsonl
  let sizeBytes = 0;
  if (safeStat(historyDir)?.isDirectory()) {
    try {
      const files = fs
        .readdirSync(historyDir)
        .filter((f) => f.endsWith(".jsonl"))
        .map((f) => path.join(historyDir, f))
        .map((f) => ({ f, st: safeStat(f) }))
        .filter((x) => x.st?.isFile())
        .sort((a, b) => (b.st!.mtimeMs ?? 0) - (a.st!.mtimeMs ?? 0));
      if (files[0]) {
        sizeBytes = files[0].st!.size;
        if (files[0].st!.mtimeMs > updatedMs) updatedMs = files[0].st!.mtimeMs;
        const head = readHeadUtf8(files[0].f, 64 * 1024);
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
    } catch {
      // ignore
    }
  }

  const hasMarks =
    Boolean(safeStat(path.join(sessionDir, "records", "marks.json"))?.isFile()) ||
    Boolean(safeStat(path.join(sessionDir, "marks.json"))?.isFile());

  const item: DiscoveredSession = {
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
    size_bytes: sizeBytes,
  };
  metaCache.set(sig, { sig, value: item });
  return item;
}

function discoverAltTheory(limit: number): { roots: string[]; sessions: DiscoveredSession[] } {
  const roots = getAltTheoryRoots();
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
  const sessions: DiscoveredSession[] = [];
  for (const c of candidates) {
    if (sessions.length >= limit) break;
    const item = inspectAltTheoryDir(c.dir);
    if (item) sessions.push(item);
  }
  return { roots, sessions };
}

/* ==================== 2. CODEX DISCOVERY ==================== */

function getCodexRoots(): string[] {
  const home = os.homedir();
  const candidates: Array<string | undefined> = [];
  if (process.env.CODEX_HOME) candidates.push(path.join(process.env.CODEX_HOME, "sessions"));
  candidates.push(path.join(home, ".codex", "sessions"));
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
  return parts.join(" ");
}

function isBoilerplateCodexUser(text: string): boolean {
  const t = text.trim();
  return (
    t.startsWith("<environment_context>") ||
    t.startsWith("<permissions instructions>") ||
    t.startsWith("# AGENTS.md instructions") ||
    t.startsWith("<AGENTS.md") ||
    t.startsWith("<INSTRUCTIONS>")
  );
}

function inspectCodexFile(file: string, mtime: number, size: number): DiscoveredSession | null {
  const sig = `codex:${file}:${mtime}:${size}`;
  const cached = metaCache.get(sig);
  if (cached) return cached.value;

  let head = "";
  try {
    head = readJsonlHeadText(file, 160 * 1024);
  } catch {
    return null;
  }

  let sessionId: string | null = null;
  let cwd: string | null = null;
  let model: string | null = null;
  let firstUser = "";
  let fallbackUser = "";

  for (const line of head.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as Record<string, unknown>;
      if (row.type === "session_meta" && row.payload && typeof row.payload === "object") {
        const p = row.payload as Record<string, unknown>;
        if (typeof p.id === "string") sessionId = p.id;
        if (typeof p.cwd === "string") cwd = p.cwd;
        if (typeof p.model === "string") model = p.model;
      } else if (row.type === "turn_context" && row.payload && typeof row.payload === "object") {
        const p = row.payload as Record<string, unknown>;
        if (!cwd && typeof p.cwd === "string") cwd = p.cwd;
        if (!model && typeof p.model === "string") model = p.model;
      } else if (row.type === "response_item" && row.payload && typeof row.payload === "object") {
        const p = row.payload as Record<string, unknown>;
        if (p.type === "message" && p.role === "user") {
          const txt = extractCodexText(p.content).trim();
          if (txt) {
            if (!fallbackUser) fallbackUser = txt;
            if (!firstUser && !isBoilerplateCodexUser(txt)) {
              firstUser = txt;
            }
          }
        }
      } else if (row.type === "event_msg" && row.payload && typeof row.payload === "object") {
        const p = row.payload as Record<string, unknown>;
        if (p.type === "user_message" && typeof p.message === "string" && p.message.trim()) {
          if (!firstUser && !isBoilerplateCodexUser(p.message)) {
            firstUser = p.message.trim();
          }
        }
      }
      if (sessionId && firstUser && model) break;
    } catch {
      // ignore truncated tail line
    }
  }

  const chosen = firstUser || fallbackUser;
  const baseName = path.basename(file).replace(/\.jsonl(\.zst)?$/i, "");
  const item: DiscoveredSession = {
    import_target: file,
    harness: "codex",
    native_session_id: sessionId,
    title: cleanSnippet(chosen, 72) || baseName,
    preview: cleanSnippet(chosen, 140) || baseName,
    updated_at: new Date(mtime).toISOString(),
    cwd,
    model,
    message_count: null,
    has_marks: false,
    size_bytes: size,
  };
  metaCache.set(sig, { sig, value: item });
  return item;
}

function discoverCodex(limit: number): { roots: string[]; sessions: DiscoveredSession[] } {
  const roots = getCodexRoots();
  const files: Array<{ file: string; mtime: number; size: number }> = [];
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
  const sessions: DiscoveredSession[] = [];
  for (const f of files.slice(0, limit)) {
    const item = inspectCodexFile(f.file, f.mtime, f.size);
    if (item) sessions.push(item);
  }
  return { roots, sessions };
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
  const sig = `agy:${file}:${mtime}:${size}`;
  const cached = metaCache.get(sig);
  if (cached) return cached.value;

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
  metaCache.set(sig, { sig, value: item });
  return item;
}

function discoverAgy(limit: number): { roots: string[]; sessions: DiscoveredSession[] } {
  const roots = getAgyRoots();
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
  const sessions: DiscoveredSession[] = [];
  for (const c of candidates.slice(0, limit)) {
    const item = inspectAgyFile(c.file, c.convId, c.mtime, c.size);
    if (item) sessions.push(item);
  }
  return { roots, sessions };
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

function discoverZcodeFromDb(dbPath: string, limit: number): DiscoveredSession[] {
  const st = safeStat(dbPath);
  if (!st?.isFile()) return [];
  const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 });
  try {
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
          : st.mtimeMs;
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
  } catch {
    return [];
  } finally {
    db.close();
  }
}

function discoverZcode(limit: number): { roots: string[]; sessions: DiscoveredSession[] } {
  const dbs = getZcodeDbs();
  const sessions: DiscoveredSession[] = [];
  for (const dbPath of dbs) {
    sessions.push(...discoverZcodeFromDb(dbPath, limit));
  }
  return { roots: dbs.map((d) => path.dirname(d)), sessions: sessions.slice(0, limit) };
}

/* ==================== PUBLIC DISCOVERY, FOLDER SCAN & PREVIEW ==================== */

export function discoverLocalSessions(opts?: { limitPerHarness?: number }): DiscoveryResult {
  const limit = opts?.limitPerHarness ?? 60;
  const at = discoverAltTheory(limit);
  const cx = discoverCodex(limit);
  const ag = discoverAgy(limit);
  const zc = discoverZcode(limit);

  const sessions = [...at.sessions, ...cx.sessions, ...ag.sessions, ...zc.sessions].sort((a, b) =>
    b.updated_at.localeCompare(a.updated_at),
  );

  return {
    harnesses: [
      { harness: "alt-theory", label: "Alt Theory", count: at.sessions.length, roots: at.roots },
      { harness: "codex", label: "Codex", count: cx.sessions.length, roots: cx.roots },
      { harness: "agy", label: "Antigravity", count: ag.sessions.length, roots: ag.roots },
      { harness: "zcode", label: "ZCode", count: zc.sessions.length, roots: zc.roots },
    ],
    sessions,
  };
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

      if (lower.endsWith(".md") || lower.endsWith(".markdown")) {
        if (markdown.detect(full)) {
          let preview = "";
          try {
            preview = cleanSnippet(readHeadUtf8(full, 4096), 140);
          } catch {
            // ignore
          }
          found.push({
            import_target: full,
            harness: "markdown",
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
        }
      } else if (lower.endsWith(".jsonl") || lower.endsWith(".jsonl.zst")) {
        if (agy.detect(full)) {
          const item = inspectAgyFile(full, path.basename(path.dirname(full)), fst.mtimeMs, fst.size);
          if (item) found.push(item);
        } else if (codex.detect(full)) {
          const item = inspectCodexFile(full, fst.mtimeMs, fst.size);
          if (item) found.push(item);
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
export function previewImportTarget(targetPath: string, maxTurns = 16): ImportPreviewDto {
  const decoded = decodeSource(targetPath);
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
    primary_model: decoded.primary_model ?? null,
    total_turns: allTurns.length,
    total_blocks: decoded.blocks.length,
    source_truncated: Boolean(decoded.source_truncated),
    has_marks: Boolean(decoded.imported_marks && decoded.imported_marks.length > 0),
    turns,
  };
}
