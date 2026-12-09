import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SourceMetricTotals } from "./calibration.js";
import type { MemoSearchHitDto, SearchHitDto } from "./dto.js";
import type { AnalyticalMemo, NormalizedBlock, SourceMeta } from "./types.js";

const FTS_MAX_CHARS_PER_BLOCK = 32_768;
const BASE64_DATA_URI_RE = /data:[a-z0-9/+.-]+;base64,[a-z0-9+/=\s]{128,}/gi;
const LONG_BASE64_RE = /[A-Za-z0-9+/]{512,}={0,2}/g;
const SEARCHABLE_META_KINDS = new Set(["compaction", "context_edit", "frontmatter"]);

function ftsTerms(query: string): string {
  return query.trim().split(/\s+/).filter(Boolean).map((term) => '"' + term.replace(/"/g, '""') + '"').join(" AND ");
}

/**
 * Strip huge base64 blobs and cap indexed text at 32KB per block so FTS5 stays fast and compact.
 * Note: disk truth (`blocks.jsonl`) is NEVER truncated — this applies strictly to the rebuildable FTS index.
 */
export function sanitizeForFts(text: string): string {
  if (!text) return "";
  const cleaned = text
    .replace(BASE64_DATA_URI_RE, "[base64-omitted]")
    .replace(LONG_BASE64_RE, "[blob-omitted]");
  return cleaned.length > FTS_MAX_CHARS_PER_BLOCK
    ? cleaned.slice(0, FTS_MAX_CHARS_PER_BLOCK)
    : cleaned;
}

export function computeBlockTotals(blocks: readonly NormalizedBlock[]): SourceMetricTotals {
  let durationSum = 0;
  let hasDuration = false;
  let thinkSum = 0;
  let hasThink = false;
  let toolCount = 0;

  for (const b of blocks) {
    if (typeof b.duration_ms === "number" && Number.isFinite(b.duration_ms)) {
      durationSum += b.duration_ms;
      hasDuration = true;
    }
    if (typeof b.think_tokens === "number" && Number.isFinite(b.think_tokens)) {
      thinkSum += b.think_tokens;
      hasThink = true;
    }
    if (b.kind === "tool_call") {
      toolCount++;
    }
  }

  return {
    duration_ms: hasDuration ? durationSum : null,
    think_tokens: hasThink ? thinkSum : null,
    tool_count: toolCount,
  };
}

export class LocalSqliteIndex {
  private db: DatabaseSync;
  public readonly dbPath: string;
  private discoveryReady?: boolean;

  private ensureDiscoveryCache(): boolean {
    if (this.discoveryReady !== undefined) return this.discoveryReady;
    if (this.dbPath !== ":memory:") {
      const configured = path.resolve(this.dbPath);
      const location = fs.existsSync(configured) ? fs.realpathSync.native(configured) : configured;
      const normalized = process.platform === "win32" ? location.toLowerCase() : location;
      const syncRoots = Object.entries(process.env).filter(([key, value]) =>
        /^onedrive(?:consumer|commercial)?$/i.test(key) && value);
      const oneDrivePath = /(?:^|[\\/])OneDrive(?:[- ][^\\/]*)?(?:[\\/]|$)/i;
      if (oneDrivePath.test(configured) || oneDrivePath.test(location) ||
          syncRoots.some(([, root]) => {
            const resolved = path.resolve(root!);
            const base = process.platform === "win32" ? resolved.toLowerCase() : resolved;
            const relative = path.relative(base, normalized);
            return relative === "" || (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative));
          })) return (this.discoveryReady = false);
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS discovery_cache_v1 (
        file_path TEXT PRIMARY KEY,
        fingerprint TEXT NOT NULL,
        payload TEXT NOT NULL
      );
    `);
    this.discoveryReady = true;
    return true;
  }

  readDiscoveryCache(filePath: string, fingerprint: string): unknown {
    try {
      if (!this.ensureDiscoveryCache()) return undefined;
      const row = this.db.prepare(
        "SELECT payload FROM discovery_cache_v1 WHERE file_path = ? AND fingerprint = ?",
      ).get(filePath, fingerprint) as { payload: string } | undefined;
      return row ? JSON.parse(row.payload) : undefined;
    } catch {
      return undefined;
    }
  }

  writeDiscoveryCache(filePath: string, fingerprint: string, value: unknown): void {
    try {
      if (!this.ensureDiscoveryCache()) return;
      this.db.prepare(`
        INSERT INTO discovery_cache_v1 (file_path, fingerprint, payload) VALUES (?, ?, ?)
        ON CONFLICT(file_path) DO UPDATE SET fingerprint = excluded.fingerprint, payload = excluded.payload
      `).run(filePath, fingerprint, JSON.stringify(value));
    } catch {
      // A cache write must not interrupt discovery.
    }
  }

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.ensureSchema();
  }

  private ensureSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sources_idx (
        project_slug TEXT NOT NULL,
        source_id TEXT NOT NULL,
        title TEXT NOT NULL,
        harness TEXT NOT NULL,
        review_state TEXT NOT NULL,
        verdict TEXT,
        duration_ms REAL,
        think_tokens REAL,
        tool_count INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (project_slug, source_id)
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS blocks_fts USING fts5(
        project_slug UNINDEXED,
        source_id UNINDEXED,
        source_title,
        harness UNINDEXED,
        block_id UNINDEXED,
        turn_idx UNINDEXED,
        role UNINDEXED,
        content
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS memos_fts USING fts5(
        project_slug UNINDEXED,
        memo_id UNINDEXED,
        updated_at UNINDEXED,
        title,
        markdown
      );
    `);
  }

  clearAll(): void {
    this.db.exec("DELETE FROM sources_idx;");
    this.db.exec("DELETE FROM blocks_fts;");
    this.db.exec("DELETE FROM memos_fts;");
  }

  deleteMemo(projectSlug: string, memoId: string): void {
    this.db.prepare("DELETE FROM memos_fts WHERE project_slug = ? AND memo_id = ?").run(projectSlug, memoId);
  }

  private insertMemo(projectSlug: string, memo: AnalyticalMemo): void {
    this.db.prepare("INSERT INTO memos_fts(project_slug, memo_id, updated_at, title, markdown) VALUES (?, ?, ?, ?, ?)")
      .run(projectSlug, memo.memo_id, memo.updated_at, memo.title, memo.markdown);
  }

  indexMemo(projectSlug: string, memo: AnalyticalMemo, inTransaction = false): void {
    const write = () => {
      this.deleteMemo(projectSlug, memo.memo_id);
      this.insertMemo(projectSlug, memo);
    };
    if (inTransaction) write();
    else this.runInTransaction(write);
  }

  replaceProjectMemos(projectSlug: string, memos: readonly AnalyticalMemo[], inTransaction = false): void {
    const write = () => {
      this.db.prepare("DELETE FROM memos_fts WHERE project_slug = ?").run(projectSlug);
      for (const memo of memos) this.insertMemo(projectSlug, memo);
    };
    if (inTransaction) write();
    else this.runInTransaction(write);
  }

  syncProjectMemos(projectSlug: string, memos: readonly AnalyticalMemo[]): void {
    const indexed = this.db.prepare("SELECT memo_id, updated_at FROM memos_fts WHERE project_slug = ?")
      .all(projectSlug) as Array<{ memo_id: string; updated_at: string }>;
    const versions = new Map(indexed.map((row) => [row.memo_id, row.updated_at]));
    const removed = new Set(versions.keys());
    const changed = memos.filter((memo) => {
      removed.delete(memo.memo_id);
      return versions.get(memo.memo_id) !== memo.updated_at;
    });
    if (!removed.size && !changed.length) return;
    this.runInTransaction(() => {
      for (const id of removed) this.deleteMemo(projectSlug, id);
      for (const memo of changed) this.indexMemo(projectSlug, memo, true);
    });
  }

  searchMemos(projectSlug: string, query: string, limit = 50): MemoSearchHitDto[] {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const max = Math.max(1, Math.min(200, limit));
    const hits = this.db.prepare(`
      SELECT project_slug, memo_id, title, snippet(memos_fts, -1, '[', ']', '…', 18) AS snippet
      FROM memos_fts WHERE memos_fts MATCH ? AND project_slug = ? ORDER BY rank LIMIT ?
    `).all(ftsTerms(trimmed), projectSlug, max) as unknown as MemoSearchHitDto[];
    if (hits.length) return hits;
    return this.db.prepare(`
      SELECT project_slug, memo_id, title,
        substr(markdown, MAX(1, instr(lower(markdown), lower(?)) - 24), 120) AS snippet
      FROM memos_fts WHERE project_slug = ? AND (instr(lower(markdown), lower(?)) > 0 OR instr(lower(title), lower(?)) > 0)
      LIMIT ?
    `).all(trimmed, projectSlug, trimmed, trimmed, max) as unknown as MemoSearchHitDto[];
  }

  deleteSource(projectSlug: string, sourceId: string): void {
    this.db
      .prepare("DELETE FROM sources_idx WHERE project_slug = ? AND source_id = ?")
      .run(projectSlug, sourceId);
    this.db
      .prepare("DELETE FROM blocks_fts WHERE project_slug = ? AND source_id = ?")
      .run(projectSlug, sourceId);
  }

  runInTransaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const result = fn();
      this.db.exec("COMMIT;");
      return result;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK;");
      } catch {
        // already rolled back
      }
      throw err;
    }
  }

  updateSourceMeta(meta: SourceMeta): void {
    this.db
      .prepare(
        `UPDATE sources_idx
         SET title = ?, review_state = ?, verdict = ?, updated_at = ?
         WHERE project_slug = ? AND source_id = ?`,
      )
      .run(
        meta.title,
        meta.review_state,
        meta.verdict ?? null,
        meta.updated_at,
        meta.project_slug,
        meta.source_id,
      );
  }

  indexSource(meta: SourceMeta, blocks: readonly NormalizedBlock[], inTransaction = false): void {
    const write = () => {
      this.deleteSource(meta.project_slug, meta.source_id);
      if (meta.trashed_at) return;
      const totals = computeBlockTotals(blocks);

      this.db
        .prepare(
          `INSERT INTO sources_idx (
            project_slug, source_id, title, harness, review_state, verdict,
            duration_ms, think_tokens, tool_count, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          meta.project_slug,
          meta.source_id,
          meta.title,
          meta.harness,
          meta.review_state,
          meta.verdict ?? null,
          totals.duration_ms,
          totals.think_tokens,
          totals.tool_count,
          meta.updated_at,
        );

      const insertBlock = this.db.prepare(
        `INSERT INTO blocks_fts (
          project_slug, source_id, source_title, harness, block_id, turn_idx, role, content
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      for (const b of blocks) {
        if (b.kind === "meta" && !SEARCHABLE_META_KINDS.has(b.meta_kind ?? "")) continue;
        const text = sanitizeForFts(b.content);
        if (!text) continue;
        insertBlock.run(
          meta.project_slug,
          meta.source_id,
          meta.title,
          meta.harness,
          b.block_id,
          String(b.turn_idx),
          b.role,
          text,
        );
      }
    };

    if (inTransaction) write();
    else this.runInTransaction(write);
  }

  getProjectMetricPopulation(projectSlug: string): SourceMetricTotals[] {
    const rows = this.db
      .prepare(
        "SELECT duration_ms, think_tokens, tool_count FROM sources_idx WHERE project_slug = ?",
      )
      .all(projectSlug) as Array<{
      duration_ms: number | null;
      think_tokens: number | null;
      tool_count: number;
    }>;

    return rows.map((r) => ({
      duration_ms: r.duration_ms ?? null,
      think_tokens: r.think_tokens ?? null,
      tool_count: Number(r.tool_count ?? 0),
    }));
  }

  search(
    query: string,
    opts: { project_slug?: string; role?: string; limit?: number } = {},
  ): SearchHitDto[] {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const limit = Math.max(1, Math.min(200, opts.limit ?? 50));

    // Escape raw FTS5 query into quoted phrase/token prefix terms so punctuation never crashes MATCH
    const ftsQuery = ftsTerms(trimmed);

    const clauses = ["blocks_fts MATCH ?"];
    const params: Array<string | number> = [ftsQuery];
    if (opts.project_slug) {
      clauses.push("project_slug = ?");
      params.push(opts.project_slug);
    }
    if (opts.role && opts.role !== "all") {
      clauses.push("role = ?");
      params.push(opts.role);
    }
    params.push(limit);

    const sql = `
      SELECT project_slug, source_id, source_title, harness, block_id, turn_idx, role,
             snippet(blocks_fts, 7, '[', ']', '…', 18) AS snippet
      FROM blocks_fts
      WHERE ${clauses.join(" AND ")}
      LIMIT ?
    `;

    try {
      const rows = this.db.prepare(sql).all(...params) as Array<{
        project_slug: string;
        source_id: string;
        source_title: string;
        harness: string;
        block_id: string;
        turn_idx: string;
        role: string;
        snippet: string;
      }>;
      if (rows.length > 0) {
        return rows.map((r) => ({
          project_slug: r.project_slug,
          source_id: r.source_id,
          source_title: r.source_title,
          harness: r.harness,
          block_id: r.block_id,
          turn_idx: Number(r.turn_idx),
          role: r.role,
          snippet: r.snippet,
        }));
      }
    } catch {
      // Fall through to LIKE substring fallback (handles CJK substrings where unicode61 tokenizer splits)
    }

    // Substring fallback for CJK phrases and special tokens
    const likeClauses = ["(content LIKE ? OR source_title LIKE ?)"];
    const likeParams: Array<string | number> = [`%${trimmed}%`, `%${trimmed}%`];
    if (opts.project_slug) {
      likeClauses.push("project_slug = ?");
      likeParams.push(opts.project_slug);
    }
    if (opts.role && opts.role !== "all") {
      likeClauses.push("role = ?");
      likeParams.push(opts.role);
    }
    likeParams.push(limit);

    const fallbackRows = this.db
      .prepare(
        `SELECT project_slug, source_id, source_title, harness, block_id, turn_idx, role, content
         FROM blocks_fts WHERE ${likeClauses.join(" AND ")} LIMIT ?`,
      )
      .all(...likeParams) as Array<{
      project_slug: string;
      source_id: string;
      source_title: string;
      harness: string;
      block_id: string;
      turn_idx: string;
      role: string;
      content: string;
    }>;

    return fallbackRows.map((r) => {
      const idx = r.content.toLowerCase().indexOf(trimmed.toLowerCase());
      const start = Math.max(0, idx >= 0 ? idx - 24 : 0);
      const snippet = r.content.slice(start, start + 120);
      return {
        project_slug: r.project_slug,
        source_id: r.source_id,
        source_title: r.source_title,
        harness: r.harness,
        block_id: r.block_id,
        turn_idx: Number(r.turn_idx),
        role: r.role,
        snippet,
      };
    });
  }

  close(): void {
    this.db.close();
  }
}
