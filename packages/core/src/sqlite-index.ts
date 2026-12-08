import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SourceMetricTotals } from "./calibration.js";
import type { SearchHitDto } from "./dto.js";
import type { NormalizedBlock, SourceMeta } from "./types.js";

const FTS_MAX_CHARS_PER_BLOCK = 32_768;
const BASE64_DATA_URI_RE = /data:[a-z0-9/+.-]+;base64,[a-z0-9+/=\s]{128,}/gi;
const LONG_BASE64_RE = /[A-Za-z0-9+/]{512,}={0,2}/g;
const SEARCHABLE_META_KINDS = new Set(["compaction", "context_edit", "frontmatter"]);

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
    `);
  }

  clearAll(): void {
    this.db.exec("DELETE FROM sources_idx;");
    this.db.exec("DELETE FROM blocks_fts;");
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
      const totals = computeBlockTotals(blocks);
      this.deleteSource(meta.project_slug, meta.source_id);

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
    const tokens = trimmed
      .split(/\s+/)
      .filter(Boolean)
      .map((t) => `"${t.replace(/"/g, '""')}"`);
    if (tokens.length === 0) return [];
    const ftsQuery = tokens.join(" AND ");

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
