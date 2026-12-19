import { codeGuid, codesByGuid, mergeRefiCodes, readQdc, type ImportQdcOptions } from "./refi-codebook.js";
import { quotationContext, resolveQuotationEvidence, targetState, type TargetState } from "./quotation-evidence.js";
import type { PdfLayout, PdfLayoutV2 } from "./pdf-layout.js";
import { hashSourceBlocks } from "./source-content.js";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import YAML from "yaml";
import { buildTextSpanAnchor, reanchorBlockSpan, reanchorTextSpan, textSpanSplitBoundary } from "./anchoring.js";
import { quotationSplitCodingPolicies } from "./dto.js";
import {
  computeCalibrationStats,
  computeOutlierFlags,
  resolveCriteriaGrades,
  resolveStagingItems,
} from "./calibration.js";
import type {
  AnchoredQuotationDto,
  SplitQuotationInput,
  SplitQuotationResult,
  CodebookStatsDto,
  CodeJudgeSliceDto,
  CreateMemoRequest,
  CalibrationStatsDto,
  DecideStagingRequest,
  DecideStagingResponse,
  DriftContextDto,
  ImportSnapshotRequest,
  ImportSnapshotResult,
  MergeCodeRequest,
  MergeCodePreview,
  MemoLinkDto,
  PurgeSourcePreview,
  PollCursorDto,
  ProjectProgressSummary,
  ProjectSummaryDto,
  RestoreCodingRequest,
  RestoreSnapshotResult,
  SearchHitDto,
  SnapshotDiffDto,
  SourceAnnotationsDto,
  SourceDetailDto,
  SourceListItemDto,
  SplitCodeRequest,
  UpdateSourceStateRequest,
  UpdateMemoRequest,
  UpsertCodingRequest,
  UpsertExemplarRequest,
} from "./dto.js";
import { changedRows, similarCodeNames, undoRows, type MergeOperation } from "./codebook-ops.js";
import { StoreError } from "./errors.js";
import {
  SerializedWriteQueue,
  appendJsonlLineSync,
  atomicWriteTextSync,
  detectOneDriveConflictFiles,
  jsonlText,
  mergeOpenFields,
  readJsonlSync,
  writeFileBatchSync,
  writeJsonlAtomicSync,
} from "./fs-io.js";
import { buildTurnOutline as projectTurnOutline } from "./outline.js";
import { memoFiles, quotedIds, readMemoFile, serializeMemo } from "./memos.js";
import { computeSnapshotDiff } from "./snapshots.js";
import { LocalSqliteIndex, computeBlockTotals } from "./sqlite-index.js";
import type {
  BinaryVerdict,
  AnalyticalMemo,
  CalibrationEvent,
  CodeNode,
  CodebookFile,
  CodeExemplar,
  Coding,
  CriteriaFile,
  Criterion,
  CriterionGradeEvent,
  EvalMethod,
  ExemplarRole,
  ForkMigrateReport,
  NormalizedBlock,
  OpenFields,
  ProjectConfig,
  Quotation,
  QuotationTarget,
  ResolvedStagingItem,
  ReviewState,
  SnapshotMeta,
  SourceIdentityKind,
  SourceMeta,
  SourceUpdatePolicy,
  StagingItem,
  StagingTarget,
  TextSpanTarget,
  TurnOutlineEntry,
  TrashedSourcePolicy,
} from "./types.js";

const DEFAULT_CODE_PALETTE = [
  "#466a94",
  "#3f7d52",
  "#a87a28",
  "#a84a42",
  "#6e5688",
  "#3a7a75",
];

const COLD_START_MIN_HUMAN_SOURCES = 5;

export interface ReadingRound {
  id: string;
  name: string;
  files: Record<string, "read" | "later" | "skip">;
}

export interface WorkspaceStoreOptions {
  dataRoot: string;
  indexPath?: string;
}

export interface SaveImportedSourceInput {
  project_slug: string;
  title: string;
  harness: string;
  content_kind?: SourceMeta["content_kind"];
  source_identity_kind: SourceIdentityKind;
  native_session_id?: string | null;
  raw_ref?: SourceMeta["raw_ref"];
  primary_model?: string | null;
  lineage?: SourceMeta["lineage"];
  source_truncated?: boolean;
  blocks: NormalizedBlock[];
  fields?: OpenFields;
  /** Create a separate Source even when dedupe_key matches an existing source. */
  as_new?: boolean;
  on_duplicate?: "reuse" | "skip" | "as_new";
  raw_document_version?: string;
  pdf_layout?: PdfLayout;
  target_source_id?: string;
  update_policy?: SourceUpdatePolicy;
  trashed_policy?: TrashedSourcePolicy;
  /** Used with `update_policy: "fork_migrate"`. Defaults to `true`. */
  rewrite_memo_links?: boolean;
  /** Used with `update_policy: "fork_migrate"`. Defaults to `true`. */
  trash_old_source?: boolean;
}

export interface SaveImportedSourceResult {
  meta: SourceMeta;
  action: "created" | "unchanged" | "appended" | "skipped";
  added_blocks: number;
  migration?: ForkMigrateReport;
}

export interface AddStagingItemInput {
  project_slug: string;
  source_id: string;
  kind: string;
  agent: string;
  target?: StagingTarget | null;
  suggested_code_id?: string | null;
  suggested_code_name?: string | null;
  code_id?: string;
  role?: ExemplarRole;
  rationale: string;
  fields?: OpenFields;
  /** Allow an explicit trial before five files have been coded. */
  force?: boolean;
}

export interface ReindexReport {
  projects: number;
  sources: number;
  warnings: string[];
  conflict_files: string[];
}

export function resolveDefaultIndexPath(): string {
  if (process.platform === "win32") {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    return path.join(base, "alt-review", "index.sqlite");
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "alt-review", "index.sqlite");
  }
  const xdg = process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache");
  return path.join(xdg, "alt-review", "index.sqlite");
}

export interface UserConfig {
  data_dir?: string;
}

export function resolveUserConfigPath(): string {
  return path.resolve(process.env.ALT_REVIEW_CONFIG_PATH || path.join(os.homedir(), ".alt-review", "config.json"));
}

export function resolveDefaultDataRoot(): string {
  return path.resolve(os.homedir(), ".alt-review", "data");
}

export function readUserConfig(configPath = resolveUserConfigPath()): UserConfig {
  try {
    if (!fs.existsSync(configPath)) return {};
    const parsed = JSON.parse(fs.readFileSync(configPath, "utf8")) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return {};
    const out: UserConfig = {};
    if (typeof parsed.data_dir === "string" && parsed.data_dir.trim()) {
      out.data_dir = parsed.data_dir.trim();
    }
    return out;
  } catch {
    return {};
  }
}

export function writeUserConfig(
  patch: { data_dir?: string | null },
  configPath = resolveUserConfigPath(),
): { config_path: string; config: UserConfig } {
  const current = readUserConfig(configPath);
  const next: UserConfig = { ...current };
  if (patch.data_dir !== undefined) {
    if (patch.data_dir === null || !patch.data_dir.trim()) {
      delete next.data_dir;
    } else {
      next.data_dir = path.resolve(patch.data_dir.trim());
    }
  }
  atomicWriteTextSync(configPath, JSON.stringify(next, null, 2) + "\n");
  return { config_path: configPath, config: next };
}

export function resolveWorkspacePaths(opts?: {
  dataDir?: string;
  indexPath?: string;
  configPath?: string;
}): {
  dataRoot: string;
  indexPath: string;
  configPath: string;
  source: "flag" | "env" | "config" | "default";
} {
  const configPath = opts?.configPath ? path.resolve(opts.configPath) : resolveUserConfigPath();
  const defaultRoot = resolveDefaultDataRoot();
  const cfg = readUserConfig(configPath);
  let dataRoot: string;
  let source: "flag" | "env" | "config" | "default";
  if (opts?.dataDir && opts.dataDir.trim()) {
    dataRoot = path.resolve(opts.dataDir.trim());
    source = "flag";
  } else if (process.env.ALT_REVIEW_DATA_DIR && process.env.ALT_REVIEW_DATA_DIR.trim()) {
    dataRoot = path.resolve(process.env.ALT_REVIEW_DATA_DIR.trim());
    source = "env";
  } else if (cfg.data_dir) {
    dataRoot = path.resolve(cfg.data_dir);
    source = "config";
  } else {
    dataRoot = defaultRoot;
    source = "default";
  }
  const defaultIndex = resolveDefaultIndexPath();
  const rootKey = crypto.createHash("sha256").update(dataRoot).digest("hex").slice(0, 16);
  const indexPath = opts?.indexPath
    ? path.resolve(opts.indexPath)
    : process.env.ALT_REVIEW_INDEX_PATH
      ? path.resolve(process.env.ALT_REVIEW_INDEX_PATH)
      : dataRoot === defaultRoot
        ? defaultIndex
        : path.join(path.dirname(defaultIndex), `index-${rootKey}.sqlite`);
  return { dataRoot, indexPath, configPath, source };
}

function nowIso(): string {
  return new Date().toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}

function slugifyProject(nameOrSlug: string): string {
  const cleaned = nameOrSlug
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!cleaned) throw new StoreError("INVALID_INPUT", `Invalid project slug: "${nameOrSlug}"`);
  return cleaned;
}

function assertSafeSlug(slug: string): void {
  if (!slug || !/^[a-z0-9\u4e00-\u9fff_-]+$/.test(slug)) {
    throw new StoreError("INVALID_INPUT", `Invalid project slug: "${slug}"`);
  }
}

function assertSafeSourceId(sourceId: string): void {
  if (!sourceId || !/^[a-zA-Z0-9_-]+$/.test(sourceId)) {
    throw new StoreError("INVALID_INPUT", `Invalid source ID: "${sourceId}"`);
  }
}

function assertCodable(codes: readonly CodeNode[], ids: readonly string[]): void {
  const category = codes.find((code) => code.is_codable === false && ids.includes(code.code_id));
  if (category) {
    throw new StoreError("INVALID_INPUT", "Cannot assign a Coding to non-codable category " +
      category.name + " (" + category.code_id + "). Choose a child Code or enable direct coding.");
  }
}

function assertSafeSnapshotId(snapshotId: string): void {
  if (!snapshotId || !/^[a-zA-Z0-9._-]+$/.test(snapshotId) || snapshotId.includes("..")) {
    throw new StoreError("INVALID_INPUT", `Invalid snapshot ID: "${snapshotId}"`);
  }
}

function sameStringSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  if (setA.size !== b.length) return false;
  for (const x of b) if (!setA.has(x)) return false;
  return true;
}

interface BlocksCacheEntry {
  filePath: string;
  mtimeMs: number;
  size: number;
  blocks: NormalizedBlock[];
  byId: Map<string, NormalizedBlock>;
}

interface ImportedMarkKey {
  source_id: string;
  origin_mark_id: string;
}

function sameImportedBlock(a: NormalizedBlock, b: NormalizedBlock | undefined): boolean {
  return !!b && a.block_id === b.block_id && a.content === b.content && a.kind === b.kind &&
    a.role === b.role && a.turn_idx === b.turn_idx && a.parent_id === b.parent_id &&
    a.tool_name === b.tool_name && a.tool_call_id === b.tool_call_id &&
    a.meta_kind === b.meta_kind && isDeepStrictEqual(a.tool_args, b.tool_args);
}

function targetsEqual(a: QuotationTarget, b: QuotationTarget): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "pdf_region") return isDeepStrictEqual(a, b);
  if (a.kind === "whole_source") return true;
  if (a.kind === "block_range" && b.kind === "block_range") {
    return a.start_block_id === b.start_block_id && a.end_block_id === b.end_block_id;
  }
  if (a.kind === "text_span" && b.kind === "text_span") {
    return (
      a.block_id === b.block_id &&
      a.exact === b.exact &&
      a.prefix === b.prefix &&
      a.suffix === b.suffix &&
      (a.occurrence ?? 0) === (b.occurrence ?? 0)
    );
  }
  if (a.kind === "multi_span" && b.kind === "multi_span") {
    return (
      a.segments.length === b.segments.length &&
      a.segments.every((seg, idx) => targetsEqual(seg, b.segments[idx]))
    );
  }
  return false;
}

function applyTargetState(quote: Quotation, state: TargetState) {
  quote.target = state.target;
  quote.fields = { ...quote.fields };
  delete quote.fields.migration_needs_reanchor;
  delete quote.fields.migration_unmatched_segments;
  if (state.migration_needs_reanchor) quote.fields.migration_needs_reanchor = true;
  if (state.migration_unmatched_segments.length)
    quote.fields.migration_unmatched_segments = state.migration_unmatched_segments;
  quote.updated_at = nowIso();
}

function checkExpected(quote: Quotation, expected: TargetState) {
  if (!isDeepStrictEqual(targetState(quote), expected))
    throw new StoreError("CONFLICT", "Quotation evidence changed. Refresh before applying this edit.");
}

interface JoinedBlockEntry {
  block: NormalizedBlock;
  index: number;
  start: number;
  end: number;
}

interface JoinedBlocks {
  text: string;
  entries: JoinedBlockEntry[];
  byId: Map<string, JoinedBlockEntry>;
  pdf: boolean;
}

function buildJoinedBlocks(blocks: readonly NormalizedBlock[]): JoinedBlocks {
  let text = "";
  const pdf = blocks.some((block) => typeof block.fields?.page_number === "number");
  const entries: JoinedBlockEntry[] = [];
  const byId = new Map<string, JoinedBlockEntry>();
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (pdf && i > 0) text += "\n";
    const start = text.length;
    text += block.content;
    const entry: JoinedBlockEntry = { block, index: i, start, end: text.length };
    entries.push(entry);
    byId.set(block.block_id, entry);
  }
  return { text, entries, byId, pdf };
}

function scoreJoinedContext(
  haystack: string,
  start: number,
  end: number,
  prefix: string,
  suffix: string,
): number {
  let score = 0;
  if (prefix) {
    const before = haystack.slice(Math.max(0, start - prefix.length), start);
    const minLen = Math.min(before.length, prefix.length);
    for (let i = 1; i <= minLen; i++) {
      if (before[before.length - i] === prefix[prefix.length - i]) score++;
      else break;
    }
  }
  if (suffix) {
    const after = haystack.slice(end, Math.min(haystack.length, end + suffix.length));
    const minLen = Math.min(after.length, suffix.length);
    for (let i = 0; i < minLen; i++) {
      if (after[i] === suffix[i]) score++;
      else break;
    }
  }
  return score;
}

function sliceJoinedRangeToSegments(
  joinedNew: JoinedBlocks,
  absStart: number,
  absEnd: number,
): TextSpanTarget[] {
  const segs: TextSpanTarget[] = [];
  for (const entry of joinedNew.entries) {
    if (entry.end <= absStart) continue;
    if (entry.start >= absEnd) break;
    let ls = Math.max(0, absStart - entry.start);
    let le = Math.min(entry.block.content.length, absEnd - entry.start);
    while (ls < le && /\s/.test(entry.block.content[ls])) ls++;
    while (le > ls && /\s/.test(entry.block.content[le - 1])) le--;
    if (le > ls) {
      segs.push(buildTextSpanAnchor(entry.block.content, ls, le, entry.block.block_id));
    }
  }
  return segs;
}

function migrateSingleTextSpan(
  span: TextSpanTarget,
  joinedOld: JoinedBlocks,
  joinedNew: JoinedBlocks,
): { segments: TextSpanTarget[]; matched: boolean } {
  const original = joinedOld.byId.get(span.block_id)?.block;
  if (original && original.content === joinedNew.byId.get(span.block_id)?.block.content &&
      reanchorBlockSpan(original, span).matched) return { segments: [span], matched: true };
  // Pass 0: pure re-segmentation (identical concatenated raw text) — map exact absolute offsets directly
  // so duplicate sentences elsewhere in the document can NEVER steal the coding.
  if (joinedOld.text === joinedNew.text && joinedNew.entries.length > 0) {
    const oldEntry = joinedOld.byId.get(span.block_id);
    if (oldEntry) {
      const oldAnchor = reanchorBlockSpan(oldEntry.block, span);
      if (oldAnchor.matched) {
        const segs = sliceJoinedRangeToSegments(
          joinedNew,
          oldEntry.start + oldAnchor.start_offset,
          oldEntry.start + oldAnchor.end_offset,
        );
        if (segs.length > 0) {
          return { segments: segs, matched: true };
        }
      }
    }
  }

  // Pass 1 + Pass 2 unified context-scored comparison: evaluate BOTH single-block candidates
  // (every exact occurrence in each block, plus fuzzy fallback) AND cross-block joined candidates,
  // choosing by joined-document prefix/suffix context score FIRST so a split sentence with matching
  // context always beats an unrelated duplicate sentence sitting inside a single block.
  interface Candidate {
    segments: TextSpanTarget[];
    ctx: number;
    tier: number;
    singleBlock: number;
    sameId: number;
  }
  const isBetter = (a: Candidate, b: Candidate | null): boolean => {
    if (!b) return true;
    if (a.ctx !== b.ctx) return a.ctx > b.ctx;
    if (a.tier !== b.tier) return a.tier > b.tier;
    if (a.singleBlock !== b.singleBlock) return a.singleBlock > b.singleBlock;
    return a.sameId > b.sameId;
  };

  let best: Candidate | null = null;
  for (const entry of joinedNew.entries) {
    const content = entry.block.content;
    const sameId = entry.block.block_id === span.block_id ? 1 : 0;
    const preferred = sameId ? reanchorBlockSpan(entry.block, span) : undefined;
    let foundExactInBlock = false;
    if (span.exact) {
      let from = 0;
      while (from <= content.length - span.exact.length) {
        const pos = content.indexOf(span.exact, from);
        if (pos < 0) break;
        foundExactInBlock = true;
        const end = pos + span.exact.length;
        const cand: Candidate = {
          segments: [buildTextSpanAnchor(content, pos, end, entry.block.block_id)],
          ctx: scoreJoinedContext(joinedNew.text, entry.start + pos, entry.start + end, span.prefix, span.suffix),
          tier: 2,
          singleBlock: 1,
          sameId: preferred?.start_offset === pos ? 2 : sameId,
        };
        if (isBetter(cand, best)) best = cand;
        from = pos + 1;
      }
    }
    if (!foundExactInBlock) {
      const anchor = reanchorBlockSpan(entry.block, span);
      if (anchor.matched) {
        const cand: Candidate = {
          segments: [buildTextSpanAnchor(content, anchor.start_offset, anchor.end_offset, entry.block.block_id)],
          ctx: scoreJoinedContext(
            joinedNew.text,
            entry.start + anchor.start_offset,
            entry.start + anchor.end_offset,
            span.prefix,
            span.suffix,
          ),
          tier: anchor.strategy === "normalized_fuzzy" ? 1 : 2,
          singleBlock: 1,
          sameId,
        };
        if (isBetter(cand, best)) best = cand;
      }
    }
  }

  // Evaluate joined-document candidates (captures spans split across new chunk boundaries,
  // including when a paragraph gained/lost blank lines while a verbatim duplicate exists elsewhere).
  const evalJoinedWindow = (winStart: number, winEnd: number) => {
    const slice = joinedNew.text.slice(winStart, winEnd);
    const hit = reanchorTextSpan(slice, span, !joinedNew.pdf);
    if (!hit.matched) return;
    const absS = winStart + hit.start_offset;
    const absE = winStart + hit.end_offset;
    const segs = sliceJoinedRangeToSegments(joinedNew, absS, absE);
    if (segs.length === 0) return;
    const cand: Candidate = {
      segments: segs,
      ctx: scoreJoinedContext(joinedNew.text, absS, absE, span.prefix, span.suffix),
      tier: hit.strategy === "normalized_fuzzy" ? 1 : 2,
      singleBlock: segs.length === 1 ? 1 : 0,
      sameId: segs.some((s) => s.block_id === span.block_id) ? 1 : 0,
    };
    if (isBetter(cand, best)) best = cand;
  };

  let foundJoinedExact = false;
  if (span.exact) {
    let from = 0;
    while (from <= joinedNew.text.length - span.exact.length) {
      const pos = joinedNew.text.indexOf(span.exact, from);
      if (pos < 0) break;
      foundJoinedExact = true;
      const end = pos + span.exact.length;
      const segs = sliceJoinedRangeToSegments(joinedNew, pos, end);
      if (segs.length > 0) {
        const cand: Candidate = {
          segments: segs,
          ctx: scoreJoinedContext(joinedNew.text, pos, end, span.prefix, span.suffix),
          tier: 2,
          singleBlock: segs.length === 1 ? 1 : 0,
          sameId: segs.some((s) => s.block_id === span.block_id) ? 1 : 0,
        };
        if (isBetter(cand, best)) best = cand;
      }
      from = pos + 1;
    }
  }
  if (!foundJoinedExact) {
    evalJoinedWindow(0, joinedNew.text.length);
  } else {
    // Also probe tight context-anchored windows so an edited/split original occurrence (e.g. inserted blank line)
    // still competes against an unrelated verbatim duplicate elsewhere in the document.
    const prefProbe = span.prefix.trim().slice(-24);
    if (prefProbe.length >= 4) {
      let from = 0;
      while (from <= joinedNew.text.length - prefProbe.length) {
        const pos = joinedNew.text.indexOf(prefProbe, from);
        if (pos < 0) break;
        const wStart = Math.max(0, pos - 4);
        const wEnd = Math.min(joinedNew.text.length, pos + prefProbe.length + span.exact.length + 20);
        evalJoinedWindow(wStart, wEnd);
        from = pos + 1;
      }
    }
    const suffProbe = span.suffix.trim().slice(0, 24);
    if (suffProbe.length >= 4) {
      let from = 0;
      while (from <= joinedNew.text.length - suffProbe.length) {
        const pos = joinedNew.text.indexOf(suffProbe, from);
        if (pos < 0) break;
        const wStart = Math.max(0, pos - span.exact.length - 20);
        const wEnd = Math.min(joinedNew.text.length, pos + suffProbe.length + 4);
        evalJoinedWindow(wStart, wEnd);
        from = pos + 1;
      }
    }
  }

  if (best) {
    return { segments: best.segments, matched: true };
  }

  // Missing evidence keeps its original identity, never a free block on another page.
  return { segments: [span], matched: false };
}

function migrateTargetToBlocks(
  oldTarget: QuotationTarget,
  oldBlocks: readonly NormalizedBlock[],
  joinedOld: JoinedBlocks,
  joinedNew: JoinedBlocks,
  rawSha?: string,
): { target: QuotationTarget; matched: boolean; unmatchedExcerpts?: string[] } {
  if (joinedNew.entries.length === 0) {
    return { target: oldTarget, matched: false };
  }
  switch (oldTarget.kind) {
    case "whole_source": {
      return { target: { kind: "whole_source" }, matched: true };
    }
    case "text_span": {
      const res = migrateSingleTextSpan(oldTarget, joinedOld, joinedNew);
      const target: QuotationTarget =
        res.segments.length >= 2 ? { kind: "multi_span", segments: res.segments } : res.segments[0];
      return { target, matched: res.matched };
    }
    case "pdf_region": {
      return { target: oldTarget, matched: rawSha === oldTarget.raw_sha256 && joinedNew.byId.has(oldTarget.block_id) };
    }
    case "multi_span": {
      const hits: Array<{ segment: TextSpanTarget; start: number; end: number }> = [];
      const unmatchedExcerpts: string[] = [];
      for (const span of oldTarget.segments) {
        const result = migrateSingleTextSpan(span, joinedOld, joinedNew);
        if (!result.matched) { unmatchedExcerpts.push(span.exact); continue; }
        for (const segment of result.segments) {
          const entry = joinedNew.byId.get(segment.block_id)!;
          const hit = reanchorBlockSpan(entry.block, segment);
          if (!hit.matched) { unmatchedExcerpts.push(segment.exact); continue; }
          hits.push({ segment, start: entry.start + hit.start_offset, end: entry.start + hit.end_offset });
        }
      }
      const segments: TextSpanTarget[] = [];
      let end = -1;
      for (const hit of hits.sort((a, b) => a.start - b.start)) {
        if (hit.start < end) { unmatchedExcerpts.push(hit.segment.exact); continue; }
        segments.push(hit.segment);
        end = hit.end;
      }
      return {
        target: segments.length > 1 ? { kind: "multi_span", segments } : segments[0] ?? oldTarget,
        matched: unmatchedExcerpts.length === 0, unmatchedExcerpts,
      };
    }
    case "block_range": break;
    default: throw new StoreError("INVALID_INPUT", "Unknown quotation target.");
  }
  if (
    oldBlocks.length > 0 &&
    oldTarget.start_block_id === oldBlocks[0].block_id &&
    oldTarget.end_block_id === oldBlocks[oldBlocks.length - 1].block_id
  ) {
    return {
      target: {
        kind: "block_range",
        start_block_id: joinedNew.entries[0].block.block_id,
        end_block_id: joinedNew.entries[joinedNew.entries.length - 1].block.block_id,
      },
      matched: true,
    };
  }
  const oldStartEntry = joinedOld.byId.get(oldTarget.start_block_id);
  const oldEndEntry = joinedOld.byId.get(oldTarget.end_block_id);

  // Pure re-segmentation: map exact old character span [oldStart.start, oldEnd.end] to covering new blocks.
  // If re-segmentation merged adjacent blocks so the old boundaries now sit INSIDE a new block,
  // convert to exact character-level span(s) so unselected neighbor text is NEVER silently absorbed.
  if (joinedOld.text === joinedNew.text && oldStartEntry && oldEndEntry && oldStartEntry.index <= oldEndEntry.index) {
    const first = joinedNew.entries.find((e) => e.end > oldStartEntry.start);
    let last: JoinedBlockEntry | undefined;
    for (const e of joinedNew.entries) {
      if (e.start < oldEndEntry.end) last = e;
    }
    if (first && last && first.index <= last.index) {
      if (first.start === oldStartEntry.start && last.end === oldEndEntry.end) {
        return {
          target: { kind: "block_range", start_block_id: first.block.block_id, end_block_id: last.block.block_id },
          matched: true,
        };
      }
      const segs = sliceJoinedRangeToSegments(joinedNew, oldStartEntry.start, oldEndEntry.end);
      if (segs.length > 0) {
        return {
          target: segs.length >= 2 ? { kind: "multi_span", segments: segs } : segs[0],
          matched: true,
        };
      }
    }
  }

  const oldStart = oldStartEntry?.block;
  const oldEnd = oldEndEntry?.block;
  const sameStart = joinedNew.byId.get(oldTarget.start_block_id);
  const sameEnd = joinedNew.byId.get(oldTarget.end_block_id);
  if (
    sameStart &&
    sameEnd &&
    sameStart.index <= sameEnd.index &&
    (!oldStart || sameStart.block.content === oldStart.content) &&
    (!oldEnd || sameEnd.block.content === oldEnd.content)
  ) {
    return { target: oldTarget, matched: true };
  }
  const locateEdge = (blk: NormalizedBlock | undefined, edge: "start" | "end"): JoinedBlockEntry | undefined => {
    if (!blk) return undefined;
    const trimmed = blk.content.trim();
    if (!trimmed) return undefined;
    const probe = edge === "start" ? trimmed.slice(0, 120) : trimmed.slice(-120);
    const probeSpan: TextSpanTarget = { kind: "text_span", block_id: blk.block_id, exact: probe, prefix: "", suffix: "" };
    const hit = migrateSingleTextSpan(probeSpan, joinedOld, joinedNew);
    if (!hit.matched || hit.segments.length === 0) return undefined;
    const seg = edge === "start" ? hit.segments[0] : hit.segments[hit.segments.length - 1];
    return joinedNew.byId.get(seg.block_id);
  };
  const newStart = locateEdge(oldStart, "start");
  const newEnd = locateEdge(oldEnd, "end");
  if (newStart && newEnd && newStart.index <= newEnd.index) {
    return {
      target: {
        kind: "block_range",
        start_block_id: newStart.block.block_id,
        end_block_id: newEnd.block.block_id,
      },
      matched: true,
    };
  }
  // Never broaden an unmatched block_range into whole_source; keep the unanchored block_range
  // so getSourceAnnotations persistently reports matched: false for re-anchoring.
  return { target: oldTarget, matched: false };
}

/**
 * Deep module owning all durable plain-file reads/writes under `<dataRoot>/projects/<slug>/`
 * and the local rebuildable `node:sqlite` FTS5 + P90 baseline index.
 */
export class WorkspaceStore {
  public readonly dataRoot: string;
  public readonly index: LocalSqliteIndex;
  private readonly writeQueue = new SerializedWriteQueue();
  private blocksCache: BlocksCacheEntry | null = null;

  constructor(opts: WorkspaceStoreOptions) {
    this.dataRoot = path.resolve(opts.dataRoot);
    fs.mkdirSync(path.join(this.dataRoot, "projects"), { recursive: true });
    this.index = new LocalSqliteIndex(opts.indexPath ?? resolveDefaultIndexPath());
  }

  close(): void {
    this.blocksCache = null;
    this.index.close();
  }

  private projectLock(slug: string): string {
    return `project:${slug}`;
  }

  /* ==================== PATH HELPERS ==================== */

  projectDir(slug: string): string {
    assertSafeSlug(slug);
    return path.join(this.dataRoot, "projects", slug);
  }
  private projectYamlPath(slug: string): string {
    return path.join(this.projectDir(slug), "project.yaml");
  }
  private codebookYamlPath(slug: string): string {
    return path.join(this.projectDir(slug), "codebook.yaml");
  }
  private criteriaYamlPath(slug: string): string {
    return path.join(this.projectDir(slug), "criteria.yaml");
  }
  private criteriaGradesPath(slug: string): string {
    return path.join(this.projectDir(slug), "criteria-grades.jsonl");
  }
  private sourcesDir(slug: string): string {
    return path.join(this.projectDir(slug), "sources");
  }
  private sourceMetaPath(slug: string, sourceId: string): string {
    assertSafeSourceId(sourceId);
    return path.join(this.sourcesDir(slug), sourceId, "meta.json");
  }
  private sourceBlocksPath(slug: string, sourceId: string): string {
    assertSafeSourceId(sourceId);
    return path.join(this.sourcesDir(slug), sourceId, "blocks.jsonl");
  }
  private pdfLayoutPath(slug: string, sourceId: string): string {
    return path.join(this.sourcesDir(slug), sourceId, "pdf-layout.json");
  }

  getSourcePdfLayout(projectSlug: string, sourceId: string): PdfLayout {
    const meta = this.getSourceMeta(projectSlug, sourceId);
    const file = this.pdfLayoutPath(projectSlug, sourceId);
    if (!fs.existsSync(file)) throw new StoreError("NOT_FOUND", "PDF layout is unavailable.");
    const layout = JSON.parse(fs.readFileSync(file, "utf8")) as PdfLayout;
    if (layout.raw_sha256 !== meta.raw_ref?.sha256) {
      throw new StoreError("CONFLICT", "PDF layout and original file versions differ.");
    }
    return layout;
  }

  /** Called after asynchronous extraction, inside the same project queue as imports. */
  async publishPdfLayout(expected: SourceMeta, blocks: NormalizedBlock[], layout: PdfLayoutV2) {
    const { project_slug: slug, source_id: id } = expected;
    return this.writeQueue.enqueue(this.projectLock(slug), () => {
      const current = this.getSourceMeta(slug, id);
      const fresh = readJsonlSync<NormalizedBlock>(this.sourceBlocksPath(slug, id)).items;
      if (current.content_hash !== expected.content_hash || current.raw_ref?.sha256 !== layout.raw_sha256 ||
          (current.canonical_version ?? "legacy-v1") !== layout.canonical_version || current.trashed_at !== expected.trashed_at ||
          !isDeepStrictEqual(fresh, blocks)) throw new StoreError("CONFLICT", "Source changed during layout extraction.");
      atomicWriteTextSync(this.pdfLayoutPath(slug, id), JSON.stringify(layout) + "\n");
      return layout;
    });
  }

  getArchivedSourceFile(projectSlug: string, sourceId: string): string {
    const archived = this.getSourceMeta(projectSlug, sourceId).raw_ref?.archived_path;
    const file = archived && path.resolve(this.dataRoot, archived);
    if (!file || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
      throw new StoreError("NOT_FOUND", "Archived original is unavailable.");
    }
    return file;
  }

  private readonly verifiedArchives = new Map<string, { key: string; verified: Promise<void> }>();

  async verifiedOriginal(slug: string, id: string) {
    const file = this.getArchivedSourceFile(slug, id);
    const sha = this.getSourceMeta(slug, id).raw_ref?.sha256;
    const stat = fs.statSync(file, { bigint: true });
    const key = [sha, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
    let cached = this.verifiedArchives.get(file);
    if (cached?.key !== key) {
      const verified = (async () => {
        if (!sha) return;
        const hash = crypto.createHash("sha256");
        for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
        if (hash.digest("hex") !== sha) throw new StoreError("CONFLICT", "Archived original SHA-256 mismatch.");
      })();
      cached = { key, verified };
      this.verifiedArchives.set(file, cached);
    }
    await cached.verified;
    return file;
  }

  private annotationsDir(slug: string): string {
    return path.join(this.projectDir(slug), "annotations");
  }
  private quotationsPath(slug: string): string {
    return path.join(this.annotationsDir(slug), "quotations.jsonl");
  }
  private codingsPath(slug: string): string {
    return path.join(this.annotationsDir(slug), "codings.jsonl");
  }
  private stagingPath(slug: string): string {
    return path.join(this.annotationsDir(slug), "staging.jsonl");
  }
  private calibrationPath(slug: string): string {
    return path.join(this.annotationsDir(slug), "calibration.jsonl");
  }
  private exemplarsPath(slug: string): string {
    return path.join(this.annotationsDir(slug), "exemplars.jsonl");
  }
  private importedMarksPath(slug: string): string {
    return path.join(this.annotationsDir(slug), "imported-marks.jsonl");
  }
  private memosDir(slug: string): string {
    return path.join(this.projectDir(slug), "memos");
  }
  private snapshotsDir(slug: string): string {
    return path.join(this.projectDir(slug), "snapshots");
  }
  private snapshotDir(slug: string, snapshotId: string): string {
    assertSafeSnapshotId(snapshotId);
    return path.join(this.snapshotsDir(slug), snapshotId);
  }

  /* ==================== PROJECTS ==================== */

  async initProject(name: string, opts: { slug?: string; description?: string } = {}): Promise<ProjectConfig> {
    const slug = slugifyProject(opts.slug ?? name);
    return this.writeQueue.enqueue(`project:${slug}`, () => {
      const pDir = this.projectDir(slug);
      fs.mkdirSync(this.sourcesDir(slug), { recursive: true });
      fs.mkdirSync(this.annotationsDir(slug), { recursive: true });

      const pPath = this.projectYamlPath(slug);
      if (fs.existsSync(pPath)) {
        return YAML.parse(fs.readFileSync(pPath, "utf8")) as ProjectConfig;
      }

      const now = nowIso();
      const config: ProjectConfig = {
        slug,
        name: name.trim() || slug,
        description: opts.description,
        created_at: now,
        updated_at: now,
        fields: {},
      };
      atomicWriteTextSync(pPath, YAML.stringify(config));

      if (!fs.existsSync(this.codebookYamlPath(slug))) {
        const emptyCodebook: CodebookFile = { version: 1, updated_at: now, codes: [] };
        atomicWriteTextSync(this.codebookYamlPath(slug), YAML.stringify(emptyCodebook));
      }
      if (!fs.existsSync(this.criteriaYamlPath(slug))) {
        const emptyCriteria: CriteriaFile = { version: 1, updated_at: now, criteria: [] };
        atomicWriteTextSync(this.criteriaYamlPath(slug), YAML.stringify(emptyCriteria));
      }
      return config;
    });
  }

  listProjects(): ProjectConfig[] {
    const root = path.join(this.dataRoot, "projects");
    if (!fs.existsSync(root)) return [];
    const out: ProjectConfig[] = [];
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pPath = this.projectYamlPath(entry.name);
      if (!fs.existsSync(pPath)) continue;
      out.push(YAML.parse(fs.readFileSync(pPath, "utf8")) as ProjectConfig);
    }
    return out.sort((a, b) => a.slug.localeCompare(b.slug));
  }

  getProject(slug: string): ProjectConfig {
    return this.assertProjectExists(slug);
  }

  async updateProject(
    slug: string,
    patch: { name?: string; description?: string | null; fields?: OpenFields },
  ): Promise<ProjectConfig> {
    return this.writeQueue.enqueue(this.projectLock(slug), () => {
      const current = this.assertProjectExists(slug);
      const next: ProjectConfig = {
        ...current,
        name: patch.name !== undefined && patch.name.trim() ? patch.name.trim() : current.name,
        description:
          patch.description === undefined
            ? current.description
            : patch.description === null
              ? undefined
              : patch.description,
        fields: patch.fields ? mergeOpenFields(current.fields ?? {}, patch.fields) : (current.fields ?? {}),
        updated_at: nowIso(),
      };
      atomicWriteTextSync(this.projectYamlPath(slug), YAML.stringify(next));
      return next;
    });
  }

  private assertProjectExists(slug: string): ProjectConfig {
    const pPath = this.projectYamlPath(slug);
    if (!fs.existsSync(pPath)) {
      throw new StoreError("NOT_FOUND", `Project not found: ${slug}`);
    }
    return YAML.parse(fs.readFileSync(pPath, "utf8")) as ProjectConfig;
  }

  /* ==================== SOURCES ==================== */

  listSourceMetas(projectSlug: string, opts: { include_trashed?: boolean } = {}): SourceMeta[] {
    const sDir = this.sourcesDir(projectSlug);
    if (!fs.existsSync(sDir)) return [];
    const metas: SourceMeta[] = [];
    for (const entry of fs.readdirSync(sDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const mPath = path.join(sDir, entry.name, "meta.json");
      if (!fs.existsSync(mPath)) continue;
      const meta = JSON.parse(fs.readFileSync(mPath, "utf8")) as SourceMeta;
      if (opts.include_trashed || !meta.trashed_at) metas.push(meta);
    }
    return metas.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }

  listSources(projectSlug: string, opts: { include_trashed?: boolean } = {}): SourceListItemDto[] {
    return this.getProjectSummary(projectSlug, opts).sources;
  }

  getSourceMeta(projectSlug: string, sourceId: string): SourceMeta {
    const mPath = this.sourceMetaPath(projectSlug, sourceId);
    if (!fs.existsSync(mPath)) {
      throw new StoreError("NOT_FOUND", `Source not found: ${projectSlug}/${sourceId}`);
    }
    return JSON.parse(fs.readFileSync(mPath, "utf8")) as SourceMeta;
  }

  private loadBlocksCached(projectSlug: string, sourceId: string): BlocksCacheEntry {
    const filePath = this.sourceBlocksPath(projectSlug, sourceId);
    const stat = fs.statSync(filePath, { throwIfNoEntry: false });
    if (!stat) {
      return { filePath, mtimeMs: 0, size: 0, blocks: [], byId: new Map() };
    }
    if (
      this.blocksCache &&
      this.blocksCache.filePath === filePath &&
      this.blocksCache.mtimeMs === stat.mtimeMs &&
      this.blocksCache.size === stat.size
    ) {
      return this.blocksCache;
    }
    const blocks = readJsonlSync<NormalizedBlock>(filePath).items;
    const byId = new Map(blocks.map((b) => [b.block_id, b]));
    const entry: BlocksCacheEntry = { filePath, mtimeMs: stat.mtimeMs, size: stat.size, blocks, byId };
    this.blocksCache = entry;
    return entry;
  }

  getSourceBlocks(projectSlug: string, sourceId: string): NormalizedBlock[] {
    return this.loadBlocksCached(projectSlug, sourceId).blocks.slice();
  }

  /**
   * Idempotently persist a normalized source produced by WP2 adapters.
   * - Cross-machine dedupe key: `${harness}:${native_session_id}` when native ID exists, else `${harness}:sha256:${hash}`.
   * - Growing session support: if `source_identity_kind` is `native` or `location` and existing blocks are a prefix
   *   of the incoming blocks, appends only new blocks while preserving all existing `block_id`s and anchors.
   */
  async saveImportedSource(input: SaveImportedSourceInput): Promise<SaveImportedSourceResult> {
    const slug = input.project_slug;
    this.assertProjectExists(slug);
    return this.writeQueue.enqueue(this.projectLock(slug), () => {
      const contentHash = hashSourceBlocks(input.blocks, input.raw_document_version);
      const asNew = input.as_new || input.on_duplicate === "as_new";
      const dedupeKey = input.native_session_id
        ? `${input.harness}:${input.native_session_id}`
        : `${input.harness}:sha256:${contentHash}`;

      const turnIndices = new Set(input.blocks.map((b) => b.turn_idx));
      const samePdf = (m: SourceMeta) => input.harness === "pdf" && m.harness === "pdf" &&
        !!input.raw_ref?.sha256 && input.raw_ref.sha256 === m.raw_ref?.sha256;
      const target = input.target_source_id === undefined ? undefined : this.getSourceMeta(slug, input.target_source_id);
      if (target) {
        if (asNew) throw new StoreError("INVALID_INPUT", "Choose an import target or as_new to create a separate Source.");
        const isFork = Boolean(input.native_session_id) && target.native_session_id === input.native_session_id &&
          target.dedupe_key.startsWith(`${dedupeKey}:fork:`);
        const targetPath = target.raw_ref?.original_path ?? target.raw_ref?.path;
        const incomingPath = input.raw_ref?.original_path ?? input.raw_ref?.path;
        const sameFileUpdate = !target.native_session_id && !input.native_session_id &&
          target.harness === input.harness && Boolean(targetPath && incomingPath && path.resolve(targetPath) === path.resolve(incomingPath));
        // An explicitly selected binary document can be replaced by a new upload or a renamed revision.
        const documentRevision = Boolean(input.raw_document_version && target.raw_document_version &&
          input.harness === target.harness && input.update_policy === "fork_migrate");
        if (target.dedupe_key !== dedupeKey && !isFork && !sameFileUpdate && !documentRevision && !samePdf(target)) {
          throw new StoreError("INVALID_INPUT", "The import does not belong to the selected Source.", {
            target_source_id: target.source_id,
          });
        }
      }
      const allMetas = target ? [target] : this.listSourceMetas(slug, { include_trashed: true });
      let matches = target ? [target] : allMetas.filter((m) => m.dedupe_key === dedupeKey || samePdf(m));
      // Explicit fork_migrate on an edited content-hashed file (e.g. Markdown) without target_source_id:
      // resolve by recorded original path rather than silently creating a blank unmigrated copy.
      if (!target && matches.length === 0 && input.update_policy === "fork_migrate") {
        const incomingPath = input.raw_ref?.original_path ?? input.raw_ref?.path;
        if (incomingPath) {
          const resolvedIn = path.resolve(incomingPath);
          matches = allMetas.filter((m) => {
            if (m.trashed_at || m.harness !== input.harness) return false;
            const mp = m.raw_ref?.original_path ?? m.raw_ref?.path;
            return Boolean(mp && path.resolve(mp) === resolvedIn);
          });
        }
        if (matches.length === 0) {
          throw new StoreError(
            "NOT_FOUND",
            "No matching Source found for fork_migrate. Pass target_source_id explicitly.",
          );
        }
      }
      const active = matches.filter((m) => !m.trashed_at);
      const trashed = matches.filter((m) => m.trashed_at);
      if (active.length === 0 && trashed.length > 0 && !input.trashed_policy) {
        const match = trashed[0];
        throw new StoreError("TRASHED_DUPLICATE", "This Source is in the trash. Restore it or import a new Source.", {
          existing_source_id: match.source_id,
          trashed_at: match.trashed_at,
          coding_count: this.listCodings(slug, match.source_id).length,
        });
      }
      const candidates = trashed.length > 0 && input.trashed_policy === "restore"
        ? trashed
        : asNew || (trashed.length > 0 && input.trashed_policy === "import_new") ? [] : active;
      if (candidates.length > 1) {
        throw new StoreError("AMBIGUOUS_IMPORT_TARGET", "Several Sources match this import. Choose a Source to update.", {
          candidates: candidates.map(({ source_id, title, imported_at, review_state, block_count }) =>
            ({ source_id, title, imported_at, review_state, block_count })),
        });
      }
      const existing = candidates[0];
      const now = nowIso();
      let forkParent: SourceMeta | undefined;
      if (existing) {
        if (input.update_policy === "skip" || (input.on_duplicate === "skip" && (existing.content_hash === contentHash || samePdf(existing)))) {
          return { meta: existing, action: "skipped", added_blocks: 0 };
        }
        const oldBlocks = this.getSourceBlocks(slug, existing.source_id);
        const documentChanged = input.raw_document_version !== existing.raw_document_version;
        const differentAt = documentChanged ? 0 : oldBlocks.findIndex((block, i) => !sameImportedBlock(block, input.blocks[i]));
        if (oldBlocks.length !== existing.block_count && input.update_policy !== "fork_new") {
          throw new StoreError("CONFLICT", "Stored blocks are incomplete. Let the Source finish syncing before updating it.", {
            existing_source_id: existing.source_id,
          });
        }
        if (samePdf(existing) || (differentAt === -1 && input.blocks.length === oldBlocks.length && oldBlocks.length === existing.block_count)) {
          const meta = existing.trashed_at ? this.setSourceTrashSync(slug, existing, null) : existing;
          return { meta, action: "unchanged", added_blocks: 0 };
        }
        if (input.update_policy === "fork_migrate") {
          return this.performForkMigrateSync(slug, existing, input);
        }
        if (input.update_policy === "fork_new") {
          forkParent = existing;
        } else {
          if (differentAt !== -1) {
            throw new StoreError("HISTORY_DIVERGED", "Source history changed. Import a fork or skip the update.", {
              existing_source_id: existing.source_id,
              first_divergence: {
                block_index: differentAt + 1,
                existing_block_id: oldBlocks[differentAt].block_id,
                incoming_block_id: input.blocks[differentAt]?.block_id ?? null,
              },
            });
          }
          const added = input.blocks.slice(oldBlocks.length);
          if (existing.review_state === "reviewed" && input.update_policy !== "append_in_progress") {
            throw new StoreError("REVIEWED_APPEND_CONFIRM", "This reviewed Source has new blocks. Confirm the append, import a fork, or skip.", {
              existing_source_id: existing.source_id,
              added_blocks: added.length,
              before_block_id: added[0].block_id,
            });
          }
          const restartReview = existing.review_state === "reviewed";
          const meta: SourceMeta = {
            ...existing,
            title: input.title || existing.title,
            dedupe_key: existing.native_session_id ? existing.dedupe_key : dedupeKey,
            content_hash: contentHash,
            primary_model: input.primary_model ?? existing.primary_model,
            source_truncated: input.source_truncated ?? existing.source_truncated,
            block_count: input.blocks.length,
            turn_count: turnIndices.size,
            updated_at: now,
            ...(existing.trashed_at ? { trashed_at: null } : {}),
            ...(restartReview ? { review_state: "in_progress", reviewed_at: null } : {}),
            append_markers: [...(existing.append_markers ?? []), {
              before_block_id: added[0].block_id, added_at: now, added_blocks: added.length,
            }],
          };
          const blocks = [...oldBlocks, ...added];
          this.blocksCache = null;
          writeFileBatchSync(new Map([
            [this.sourceBlocksPath(slug, meta.source_id), jsonlText(blocks)],
            [this.sourceMetaPath(slug, meta.source_id), JSON.stringify(meta, null, 2) + "\n"],
          ]), () => this.index.indexSource(meta, blocks));
          return { meta, action: "appended", added_blocks: added.length };
        }
      }

      const sourceId = makeId("src");
      const meta: SourceMeta = {
        source_id: sourceId,
        project_slug: input.project_slug,
        title: input.title,
        harness: input.harness,
        ...(input.content_kind ? { content_kind: input.content_kind } : {}),
        source_identity_kind: input.source_identity_kind,
        dedupe_key: forkParent ? `${dedupeKey}:fork:${sourceId}` : dedupeKey,
        native_session_id: input.native_session_id ?? null,
        content_hash: contentHash,
        raw_ref: input.raw_ref,
        ...(input.pdf_layout?.version === 2 ? { canonical_version: input.pdf_layout.canonical_version } : {}),
        ...(input.raw_document_version ? { raw_document_version: input.raw_document_version } : {}),
        primary_model: input.primary_model ?? null,
        lineage: forkParent ? {
          ...input.lineage, parent_session_id: forkParent.native_session_id ?? forkParent.source_id,
        } : input.lineage,
        review_state: "unreviewed",
        reviewed_at: null,
        verdict: null,
        source_truncated: input.source_truncated ?? false,
        block_count: input.blocks.length,
        turn_count: turnIndices.size,
        imported_at: now,
        updated_at: now,
        fields: input.fields ?? {},
      };

      const files = new Map([
        [this.sourceBlocksPath(slug, sourceId), jsonlText(input.blocks)],
        [this.sourceMetaPath(slug, sourceId), JSON.stringify(meta, null, 2) + "\n"],
      ]);
      const restored = forkParent?.trashed_at ? { ...forkParent, trashed_at: null, updated_at: now } : undefined;
      if (input.pdf_layout) files.set(this.pdfLayoutPath(slug, sourceId), JSON.stringify(input.pdf_layout) + "\n");
      if (restored) {
        files.set(this.sourceMetaPath(slug, restored.source_id), JSON.stringify(restored, null, 2) + "\n");
      }
      writeFileBatchSync(files, () => this.index.runInTransaction(() => {
        this.index.indexSource(meta, input.blocks, true);
        if (restored) this.index.indexSource(restored, this.getSourceBlocks(slug, restored.source_id), true);
      }));
      return { meta, action: "created", added_blocks: input.blocks.length };
    });
  }

  private performForkMigrateSync(
    slug: string,
    existing: SourceMeta,
    incoming: {
      title?: string;
      harness?: string;
      content_kind?: SourceMeta["content_kind"];
      source_identity_kind?: SourceIdentityKind;
      native_session_id?: string | null;
      raw_ref?: SourceMeta["raw_ref"];
      raw_document_version?: string;
      pdf_layout?: PdfLayout;
      primary_model?: string | null;
      lineage?: SourceMeta["lineage"];
      source_truncated?: boolean;
      blocks: NormalizedBlock[];
      fields?: OpenFields;
      rewrite_memo_links?: boolean;
      trash_old_source?: boolean;
    },
  ): SaveImportedSourceResult {
    if (incoming.blocks.length === 0) {
      throw new StoreError("INVALID_INPUT", "Cannot migrate into an empty Source.");
    }
    const newSourceId = makeId("src");
    const backup = this.saveSnapshotSync(slug, {
      name: `auto-before-migrate-${existing.title.slice(0, 20)}`,
      note: `Before Fork & Migrate of ${existing.source_id}`,
      auto: true,
      migration_rollback: {
        old_source_id: existing.source_id,
        new_source_id: newSourceId,
        old_trashed_at: existing.trashed_at ?? null,
      },
    });
    const oldBlocks = this.getSourceBlocks(slug, existing.source_id);
    const joinedOld = buildJoinedBlocks(oldBlocks);
    const joinedNew = buildJoinedBlocks(incoming.blocks);
    const now = nowIso();
    const harness = incoming.harness ?? existing.harness;
    const nativeSessionId = incoming.native_session_id !== undefined ? incoming.native_session_id : existing.native_session_id ?? null;
    const contentHash = hashSourceBlocks(incoming.blocks, incoming.raw_document_version);
    const baseKey = nativeSessionId ? `${harness}:${nativeSessionId}` : `${harness}:sha256:${contentHash}`;
    const shouldTrashOld = incoming.trash_old_source !== false;
    const otherActiveWithKey = this.listSourceMetas(slug).some(
      (m) => m.dedupe_key === baseKey && (!shouldTrashOld || m.source_id !== existing.source_id),
    );
    const dedupeKey = otherActiveWithKey ? `${baseKey}:fork:${newSourceId}` : baseKey;
    const turnIndices = new Set(incoming.blocks.map((b) => b.turn_idx));

    const newMeta: SourceMeta = {
      source_id: newSourceId,
      project_slug: slug,
      title: incoming.title || existing.title,
      harness,
      ...(incoming.content_kind ?? existing.content_kind
        ? { content_kind: incoming.content_kind ?? existing.content_kind }
        : {}),
      source_identity_kind: incoming.source_identity_kind ?? existing.source_identity_kind,
      dedupe_key: dedupeKey,
      native_session_id: nativeSessionId,
      content_hash: contentHash,
      raw_ref: incoming.raw_ref ?? existing.raw_ref,
      ...(incoming.pdf_layout?.version === 2 ? { canonical_version: incoming.pdf_layout.canonical_version } : {}),
      ...(incoming.raw_document_version ? { raw_document_version: incoming.raw_document_version } : {}),
      primary_model: incoming.primary_model !== undefined ? incoming.primary_model : existing.primary_model ?? null,
      lineage: {
        ...incoming.lineage,
        parent_session_id: existing.source_id,
        origin: "fork_migrate",
      },
      review_state: existing.review_state === "reviewed" ? "in_progress" : existing.review_state,
      reviewed_at: null,
      verdict: existing.verdict ?? null,
      source_truncated: incoming.source_truncated ?? existing.source_truncated ?? false,
      block_count: incoming.blocks.length,
      turn_count: turnIndices.size,
      imported_at: now,
      updated_at: now,
      fields: incoming.fields ? mergeOpenFields(existing.fields ?? {}, incoming.fields) : { ...(existing.fields ?? {}) },
    };

    const allQuotations = this.listQuotations(slug);
    const oldQuotations = allQuotations.filter((q) => q.source_id === existing.source_id);
    const qidMap = new Map<string, string>();
    const migratedQuotations: Quotation[] = [];
    let migratedMultiSpan = 0;
    let unmatchedQuotations = 0;

    for (const q of oldQuotations) {
      const migrated = migrateTargetToBlocks(q.target, oldBlocks, joinedOld, joinedNew, (incoming.raw_ref ?? existing.raw_ref)?.sha256);
      const newQid = makeId("quot");
      qidMap.set(q.quotation_id, newQid);
      if (migrated.target.kind === "multi_span") migratedMultiSpan++;
      const prevNeedsReanchor = q.fields?.migration_needs_reanchor === true;
      const prevUnmatched = Array.isArray(q.fields?.migration_unmatched_segments)
        ? q.fields.migration_unmatched_segments.filter((x): x is string => typeof x === "string" && x.length > 0)
        : [];
      const carriedUnmatched = Array.from(new Set([...prevUnmatched, ...(migrated.unmatchedExcerpts ?? [])]));
      const stillNeedsReanchor = !migrated.matched || prevNeedsReanchor || carriedUnmatched.length > 0;
      if (stillNeedsReanchor) unmatchedQuotations++;
      const nextFields: OpenFields = { ...(q.fields ?? {}) };
      if (stillNeedsReanchor) {
        nextFields.migration_needs_reanchor = true;
        if (carriedUnmatched.length > 0) {
          nextFields.migration_unmatched_segments = carriedUnmatched;
        }
      } else {
        delete nextFields.migration_needs_reanchor;
        delete nextFields.migration_unmatched_segments;
      }
      migratedQuotations.push({
        ...q,
        quotation_id: newQid,
        source_id: newSourceId,
        target: migrated.target,
        fields: nextFields,
        updated_at: now,
      });
    }

    const allCodings = this.listCodings(slug);
    const oldCodings = allCodings.filter((c) => c.source_id === existing.source_id);
    const migratedCodings: Coding[] = [];
    for (const c of oldCodings) {
      const mappedQid = qidMap.get(c.quotation_id);
      if (!mappedQid) continue;
      migratedCodings.push({
        ...c,
        coding_id: makeId("cod"),
        source_id: newSourceId,
        quotation_id: mappedQid,
        updated_at: now,
      });
    }

    const allExemplars = this.readExemplars(slug);
    const oldExemplars = allExemplars.filter((e) => e.source_id === existing.source_id);
    const migratedExemplars: CodeExemplar[] = [];
    for (const ex of oldExemplars) {
      const mappedQid = qidMap.get(ex.quotation_id);
      if (!mappedQid) continue;
      migratedExemplars.push({
        ...ex,
        exemplar_id: makeId("ex"),
        source_id: newSourceId,
        quotation_id: mappedQid,
        updated_at: now,
      });
    }

    const files = new Map<string, string>([
      [this.sourceBlocksPath(slug, newSourceId), jsonlText(incoming.blocks)],
      [this.sourceMetaPath(slug, newSourceId), JSON.stringify(newMeta, null, 2) + "\n"],
    ]);
    if (incoming.pdf_layout) files.set(this.pdfLayoutPath(slug, newSourceId), JSON.stringify(incoming.pdf_layout) + "\n");
    if (migratedQuotations.length > 0) {
      files.set(this.quotationsPath(slug), jsonlText([...allQuotations, ...migratedQuotations]));
    }
    if (migratedCodings.length > 0) {
      files.set(this.codingsPath(slug), jsonlText([...allCodings, ...migratedCodings]));
    }
    if (migratedExemplars.length > 0) {
      files.set(this.exemplarsPath(slug), jsonlText([...allExemplars, ...migratedExemplars]));
    }
    // Carry over imported-mark tombstones from oldSourceId to newSourceId so previously excluded
    // Alt Theory marks are never resurrected on subsequent imports against the migrated Source.
    const ledgerPath = this.importedMarksPath(slug);
    const existingLedger = readJsonlSync<ImportedMarkKey>(ledgerPath).items;
    const oldMarkIds = new Set(
      existingLedger.filter((entry) => entry.source_id === existing.source_id).map((entry) => entry.origin_mark_id),
    );
    for (const q of oldQuotations) {
      if (q.origin_mark_id) oldMarkIds.add(q.origin_mark_id);
    }
    if (oldMarkIds.size > 0) {
      const ledgerKey = (m: ImportedMarkKey) => JSON.stringify([m.source_id, m.origin_mark_id]);
      const seenLedger = new Set(existingLedger.map(ledgerKey));
      const nextLedger = [...existingLedger];
      for (const originMarkId of oldMarkIds) {
        const mapped: ImportedMarkKey = { source_id: newSourceId, origin_mark_id: originMarkId };
        const key = ledgerKey(mapped);
        if (!seenLedger.has(key)) {
          seenLedger.add(key);
          nextLedger.push(mapped);
        }
      }
      if (nextLedger.length !== existingLedger.length) {
        files.set(ledgerPath, jsonlText(nextLedger));
      }
    }

    const updatedMemos: AnalyticalMemo[] = [];
    if (incoming.rewrite_memo_links !== false && qidMap.size > 0) {
      for (const file of memoFiles(this.memosDir(slug))) {
        let memo: AnalyticalMemo;
        try {
          memo = readMemoFile(file);
        } catch {
          continue;
        }
        let changed = false;
        const nextMd = memo.markdown.replace(/\[\[quote:([a-zA-Z0-9_-]+)\]\]/g, (full, qid: string) => {
          const replacement = qidMap.get(qid);
          if (!replacement) return full;
          changed = true;
          return `[[quote:${replacement}]]`;
        });
        if (changed) {
          const updatedMemo: AnalyticalMemo = { ...memo, markdown: nextMd, updated_at: now };
          files.set(file, serializeMemo(updatedMemo));
          updatedMemos.push(updatedMemo);
        }
      }
    }

    const trashedOld = shouldTrashOld && !existing.trashed_at
      ? { ...existing, trashed_at: now, updated_at: now }
      : null;
    if (trashedOld) {
      files.set(this.sourceMetaPath(slug, existing.source_id), JSON.stringify(trashedOld, null, 2) + "\n");
    }

    this.blocksCache = null;
    writeFileBatchSync(files, () => this.index.runInTransaction(() => {
      this.index.indexSource(newMeta, incoming.blocks, true);
      for (const memo of updatedMemos) {
        this.index.indexMemo(slug, memo, true);
      }
      if (trashedOld) {
        this.index.deleteSource(slug, existing.source_id);
      }
    }));

    const migration: ForkMigrateReport = {
      old_source_id: existing.source_id,
      new_source_id: newSourceId,
      backup_snapshot_id: backup.snapshot_id,
      old_block_count: oldBlocks.length,
      new_block_count: incoming.blocks.length,
      migrated_quotations: migratedQuotations.length,
      migrated_multi_span: migratedMultiSpan,
      unmatched_quotations: unmatchedQuotations,
      migrated_codings: migratedCodings.length,
      migrated_exemplars: migratedExemplars.length,
      updated_memos: updatedMemos.length,
      trashed_old_source: Boolean(trashedOld),
    };
    return { meta: newMeta, action: "created", added_blocks: incoming.blocks.length, migration };
  }

  /**
   * Snapshot-safe Fork & Migrate for re-segmenting or replacing an existing Source's blocks
   * without mutating `sources/<oldId>/blocks.jsonl` in place.
   */
  async upgradePdfCanonical(expected: SourceMeta, blocks: NormalizedBlock[], pdf_layout: PdfLayoutV2) {
    const { project_slug: slug, source_id: id } = expected;
    return this.writeQueue.enqueue(this.projectLock(slug), () => {
      const current = this.getSourceMeta(slug, id);
      if (current.harness !== "pdf" || current.trashed_at || current.content_hash !== expected.content_hash ||
          current.raw_ref?.sha256 !== pdf_layout.raw_sha256 || pdf_layout.canonical_version !== "band-v2")
        throw new StoreError("CONFLICT", "PDF changed during canonical upgrade.");
      if (current.canonical_version === "band-v2") return { meta: current, action: "unchanged" as const, added_blocks: 0 };
      return this.performForkMigrateSync(slug, current, {
        blocks, pdf_layout, raw_ref: current.raw_ref, raw_document_version: pdf_layout.raw_sha256,
      });
    });
  }

  async forkMigrateSourceBlocks(
    projectSlug: string,
    oldSourceId: string,
    input: {
      blocks: NormalizedBlock[];
      title?: string;
      content_kind?: SourceMeta["content_kind"];
      raw_ref?: SourceMeta["raw_ref"];
      fields?: OpenFields;
      rewrite_memo_links?: boolean;
      trash_old_source?: boolean;
    },
  ): Promise<SaveImportedSourceResult> {
    this.assertProjectExists(projectSlug);
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      const existing = this.getSourceMeta(projectSlug, oldSourceId);
      return this.performForkMigrateSync(projectSlug, existing, input);
    });
  }

  listReadingRounds(slug: string) {
    this.assertProjectExists(slug);
    return readJsonlSync<ReadingRound>(path.join(this.projectDir(slug), "reading-rounds.jsonl")).items;
  }

  async recordReading(slug: string, change: { name: string } | {
    round_id: string; source_id: string; status: "read" | "later" | "skip" | "clear";
  }) {
    this.assertProjectExists(slug);
    return this.writeQueue.enqueue(this.projectLock(slug), () => {
      const rounds = this.listReadingRounds(slug);
      if ("name" in change) {
        if (!change.name.trim()) throw new StoreError("INVALID_INPUT", "请填写轮次名称");
        rounds.unshift({ id: makeId("round"), name: change.name.trim(), files: {} });
      } else {
        const round = rounds.find(r => r.id === change.round_id);
        if (!round) throw new StoreError("NOT_FOUND", "找不到该轮次");
        this.getSourceMeta(slug, change.source_id);
        if (change.status === "clear") delete round.files[change.source_id];
        else round.files[change.source_id] = change.status;
      }
      writeJsonlAtomicSync(path.join(this.projectDir(slug), "reading-rounds.jsonl"), rounds);
      return rounds;
    });
  }

  async updateSourceState(
    projectSlug: string,
    sourceId: string,
    patch: UpdateSourceStateRequest,
  ): Promise<SourceMeta> {
    this.assertProjectExists(projectSlug);
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      const meta = this.getSourceMeta(projectSlug, sourceId);
      const now = nowIso();
      const nextReviewState: ReviewState = patch.review_state ?? meta.review_state;
      const updated: SourceMeta = {
        ...meta,
        review_state: nextReviewState,
        reviewed_at:
          patch.review_state === "reviewed"
            ? now
            : patch.review_state === "unreviewed" || patch.review_state === "in_progress"
              ? null
              : meta.reviewed_at,
        verdict: patch.verdict !== undefined ? patch.verdict : meta.verdict,
        fields: patch.fields ? mergeOpenFields(meta.fields, patch.fields) : meta.fields,
        updated_at: now,
      };
      atomicWriteTextSync(
        this.sourceMetaPath(projectSlug, sourceId),
        JSON.stringify(updated, null, 2) + "\n",
      );
      this.index.updateSourceMeta(updated);
      return updated;
    });
  }

  private setSourceTrashSync(projectSlug: string, meta: SourceMeta, trashedAt: string | null): SourceMeta {
    const next = { ...meta, trashed_at: trashedAt, updated_at: nowIso() };
    const file = this.sourceMetaPath(projectSlug, meta.source_id);
    return writeFileBatchSync(new Map([[file, JSON.stringify(next, null, 2) + "\n"]]), () => {
      if (trashedAt) this.index.runInTransaction(() => this.index.deleteSource(projectSlug, meta.source_id));
      else this.index.indexSource(next, this.getSourceBlocks(projectSlug, meta.source_id));
      return next;
    });
  }

  async trashSource(projectSlug: string, sourceId: string): Promise<SourceMeta> {
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      const meta = this.getSourceMeta(projectSlug, sourceId);
      return meta.trashed_at ? meta : this.setSourceTrashSync(projectSlug, meta, nowIso());
    });
  }

  async restoreSource(projectSlug: string, sourceId: string): Promise<SourceMeta> {
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      const meta = this.getSourceMeta(projectSlug, sourceId);
      return meta.trashed_at ? this.setSourceTrashSync(projectSlug, meta, null) : meta;
    });
  }

  previewPurgeSource(projectSlug: string, sourceId: string): PurgeSourcePreview {
    this.getSourceMeta(projectSlug, sourceId);
    const quotationIds = new Set(this.listQuotations(projectSlug, sourceId).map((q) => q.quotation_id));
    const broken_memo_refs = this.listMemos(projectSlug).flatMap(({ memo_id, title, markdown }) => {
      const count = quotedIds(markdown).filter((id) => quotationIds.has(id)).length;
      return count ? [{ memo_id, title, count }] : [];
    });
    return {
      coding_count: this.listCodings(projectSlug, sourceId).length,
      exemplar_count: this.readExemplars(projectSlug).filter((e) => e.source_id === sourceId).length,
      broken_memo_refs,
    };
  }

  async purgeSource(projectSlug: string, sourceId: string, opts: { confirm?: boolean } = {}): Promise<PurgeSourcePreview> {
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      if (opts.confirm !== true) throw new StoreError("INVALID_INPUT", "Permanent purge requires confirm: true.");
      const meta = this.getSourceMeta(projectSlug, sourceId);
      if (!meta.trashed_at) throw new StoreError("CONFLICT", "Move this Source to the trash before purging it.");
      const preview = this.previewPurgeSource(projectSlug, sourceId);
      const files = new Map<string, string>();
      for (const file of [
        this.quotationsPath(projectSlug), this.codingsPath(projectSlug), this.exemplarsPath(projectSlug),
        this.stagingPath(projectSlug), this.importedMarksPath(projectSlug),
      ]) {
        if (!fs.existsSync(file)) continue;
        const records = readJsonlSync<{ source_id: string }>(file).items;
        if (records.some((item) => item.source_id === sourceId)) {
          files.set(file, jsonlText(records.filter((item) => item.source_id !== sourceId)));
        }
      }
      const sourceDir = path.dirname(this.sourceMetaPath(projectSlug, sourceId));
      const pendingDelete = path.join(this.projectDir(projectSlug), makeId(".purge"));
      fs.renameSync(sourceDir, pendingDelete);
      this.blocksCache = null;
      try {
        writeFileBatchSync(files, () => this.index.runInTransaction(() => this.index.deleteSource(projectSlug, sourceId)));
      } catch (error) {
        fs.renameSync(pendingDelete, sourceDir);
        throw error;
      }
      fs.rmSync(pendingDelete, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      return preview;
    });
  }

  /* ==================== CODEBOOK (RECURSIVE + MERGE/SPLIT) ==================== */

  getCodebook(projectSlug: string): CodebookFile {
    const cPath = this.codebookYamlPath(projectSlug);
    if (!fs.existsSync(cPath)) {
      return { version: 1, updated_at: nowIso(), codes: [] };
    }
    return YAML.parse(fs.readFileSync(cPath, "utf8")) as CodebookFile;
  }

  private saveCodebookSync(projectSlug: string, cb: CodebookFile): void {
    cb.updated_at = nowIso();
    atomicWriteTextSync(this.codebookYamlPath(projectSlug), YAML.stringify(cb));
  }

  async importQdc(projectSlug: string, xml: string, options: ImportQdcOptions = {}) {
    this.assertProjectExists(projectSlug);
    const imported = readQdc(xml);
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      const codebook = this.getCodebook(projectSlug);
      const result = mergeRefiCodes(codebook.codes, imported, () => makeId("code"), DEFAULT_CODE_PALETTE[0], nowIso(), options);
      if (!options.dry_run && (result.added || result.updated)) this.saveCodebookSync(projectSlug, codebook);
      return result;
    });
  }

  async addCode(
    projectSlug: string,
    input: {
      name: string;
      parent_id?: string | null;
      color?: string;
      definition?: string;
      memo?: string;
      templates?: string[];
      eval_method?: EvalMethod | null;
    },
  ): Promise<CodeNode> {
    this.assertProjectExists(projectSlug);
    const trimmedName = input.name.trim();
    if (!trimmedName) throw new StoreError("INVALID_INPUT", "Code name cannot be empty.");
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      const cb = this.getCodebook(projectSlug);
      const parent = input.parent_id
        ? cb.codes.find((c) => c.code_id === input.parent_id && !c.merged_into)
        : undefined;
      if (input.parent_id && !parent) {
        throw new StoreError("NOT_FOUND", `Parent code not found: ${input.parent_id}`);
      }
      const now = nowIso();
      const activeCount = cb.codes.filter((c) => !c.merged_into).length;
      const node: CodeNode = {
        code_id: makeId("code"),
        name: trimmedName,
        parent_id: input.parent_id ?? null,
        color:
          input.color ??
          parent?.color ??
          DEFAULT_CODE_PALETTE[activeCount % DEFAULT_CODE_PALETTE.length],
        definition: input.definition ?? "",
        ...(input.memo !== undefined ? { memo: input.memo } : {}),
        templates: input.templates ?? [],
        eval_method: input.eval_method ?? null,
        merged_into: null,
        needs_review: false,
        created_at: now,
        updated_at: now,
      };
      cb.codes.push(node);
      this.saveCodebookSync(projectSlug, cb);
      return node;
    });
  }

  async renameCode(
    projectSlug: string,
    codeId: string,
    patch: {
      name?: string;
      definition?: string;
      memo?: string;
      templates?: string[];
      color?: string;
      eval_method?: EvalMethod | null;
      needs_review?: boolean;
      is_codable?: boolean;
    },
  ): Promise<CodeNode> {
    this.assertProjectExists(projectSlug);
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      const cb = this.getCodebook(projectSlug);
      const node = cb.codes.find((c) => c.code_id === codeId && !c.merged_into);
      if (!node) throw new StoreError("NOT_FOUND", `Code not found: ${codeId}`);
      if (patch.name !== undefined) {
        const trimmed = patch.name.trim();
        if (!trimmed) throw new StoreError("INVALID_INPUT", "Code name cannot be empty.");
        node.name = trimmed;
      }
      if (patch.definition !== undefined) node.definition = patch.definition;
      if (patch.memo !== undefined) node.memo = patch.memo;
      if (patch.templates !== undefined) node.templates = patch.templates;
      if (patch.color !== undefined) node.color = patch.color;
      if (patch.eval_method !== undefined) node.eval_method = patch.eval_method;
      if (patch.is_codable !== undefined) node.is_codable = patch.is_codable;
      if (patch.needs_review !== undefined) node.needs_review = patch.needs_review;
      const onlyClearingReview =
        patch.needs_review === false && patch.is_codable === undefined &&
        patch.name === undefined &&
        patch.definition === undefined &&
        patch.memo === undefined &&
        patch.templates === undefined &&
        patch.color === undefined &&
        patch.eval_method === undefined;
      if (!onlyClearingReview) {
        node.updated_at = nowIso();
      }
      this.saveCodebookSync(projectSlug, cb);
      return node;
    });
  }

  async moveCode(projectSlug: string, codeId: string, newParentId: string | null): Promise<CodeNode> {
    this.assertProjectExists(projectSlug);
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      const cb = this.getCodebook(projectSlug);
      const node = cb.codes.find((c) => c.code_id === codeId && !c.merged_into);
      if (!node) throw new StoreError("NOT_FOUND", `Code not found: ${codeId}`);
      if (newParentId === codeId) {
        throw new StoreError("INVALID_INPUT", "Cannot set a code as its own parent.");
      }
      if (newParentId) {
        const parentNode = cb.codes.find((c) => c.code_id === newParentId && !c.merged_into);
        if (!parentNode) throw new StoreError("NOT_FOUND", `Parent code not found: ${newParentId}`);
        // Prevent cycles
        let cur: string | null = newParentId;
        while (cur) {
          if (cur === codeId) throw new StoreError("INVALID_INPUT", "Cycle detected when moving code.");
          cur = cb.codes.find((c) => c.code_id === cur)?.parent_id ?? null;
        }
      }
      node.parent_id = newParentId;
      node.updated_at = nowIso();
      this.saveCodebookSync(projectSlug, cb);
      return node;
    });
  }

  private codeQuotationSets(projectSlug: string, sourceIds?: ReadonlySet<string>): Map<string, Set<string>> {
    const active = new Set(this.listSourceMetas(projectSlug).map((m) => m.source_id));
    const byCode = new Map<string, Set<string>>();
    for (const coding of this.listCodings(projectSlug)) {
      if (!active.has(coding.source_id)) continue;
      if (sourceIds && !sourceIds.has(coding.source_id)) continue;
      for (const id of coding.code_ids) {
        const quotes = byCode.get(id) ?? new Set<string>();
        quotes.add(coding.quotation_id);
        byCode.set(id, quotes);
      }
    }
    return byCode;
  }

  getCodebookStats(projectSlug: string, opts?: { source_ids?: string[] }): CodebookStatsDto {
    this.assertProjectExists(projectSlug);
    const codes = this.getCodebook(projectSlug).codes.filter((code) => !code.merged_into);
    const byId = new Map(codes.map((code) => [code.code_id, code]));
    const scoped = opts?.source_ids ? new Set(opts.source_ids) : undefined;
    const own = this.codeQuotationSets(projectSlug, scoped);
    const branch = new Map<string, Set<string>>();
    for (const code of codes) {
      const visited = new Set<string>();
      let current: CodeNode | undefined = code;
      while (current && !visited.has(current.code_id)) {
        const id = current.code_id;
        visited.add(id);
        const quotes = branch.get(id) ?? new Set<string>();
        for (const quote of own.get(code.code_id) ?? []) quotes.add(quote);
        branch.set(id, quotes);
        current = current.parent_id ? byId.get(current.parent_id) : undefined;
      }
    }
    const parents = new Set(codes.map((code) => code.parent_id));
    return {
      codes: codes.map(({ code_id }) => ({
        code_id, own_count: own.get(code_id)?.size ?? 0, branch_total_count: branch.get(code_id)?.size ?? 0,
      })),
      health: {
        unused_leaf_code_ids: codes.filter((code) => !parents.has(code.code_id) && !own.get(code.code_id)?.size)
          .map((code) => code.code_id),
        undefined_code_ids: codes.filter((code) => !code.definition.trim()).map((code) => code.code_id),
        similar_names: similarCodeNames(codes),
      },
    };
  }

  previewMergeCode(projectSlug: string, fromCodeId: string, toCodeId: string): MergeCodePreview {
    this.activeCode(projectSlug, fromCodeId);
    this.activeCode(projectSlug, toCodeId);
    if (fromCodeId === toCodeId) throw new StoreError("INVALID_INPUT", "Cannot merge a code into itself.");
    const sets = this.codeQuotationSets(projectSlug);
    const from = sets.get(fromCodeId) ?? new Set<string>();
    const to = sets.get(toCodeId) ?? new Set<string>();
    return {
      from_count: from.size,
      to_count: to.size,
      overlap_count: [...from].filter((id) => to.has(id)).length,
      union_count: new Set([...from, ...to]).size,
      moved_children: this.getCodebook(projectSlug).codes.filter((c) => !c.merged_into && c.parent_id === fromCodeId).length,
      migrated_memos: this.listMemos(projectSlug, { code_id: fromCodeId }).length,
      migrated_exemplars: this.listExemplars(projectSlug, { code_id: fromCodeId }).length,
      updated_criteria: this.getCriteria(projectSlug).criteria.filter((c) => c.linked_code_id === fromCodeId).length,
    };
  }

  private codebookOpPath(projectSlug: string, opId: string): string {
    if (!/^op_[a-f0-9]+$/.test(opId)) throw new StoreError("INVALID_INPUT", "Invalid Codebook operation ID.");
    return path.join(this.annotationsDir(projectSlug), "codebook-ops", opId + ".json");
  }

  async mergeCode(projectSlug: string, req: MergeCodeRequest): Promise<{ migrated_codings: number; op_id: string }> {
    this.assertProjectExists(projectSlug);
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      const cb = this.getCodebook(projectSlug);
      const from = cb.codes.find((c) => c.code_id === req.from_code_id && !c.merged_into);
      const to = cb.codes.find((c) => c.code_id === req.to_code_id && !c.merged_into);
      if (!from || !to) {
        throw new StoreError("NOT_FOUND", "Both from_code_id and to_code_id must exist and be active.");
      }
      assertCodable([to], [to.code_id]);
      if (from.code_id === to.code_id) {
        throw new StoreError("INVALID_INPUT", "Cannot merge a code into itself.");
      }

      const byId = new Map(cb.codes.map((code) => [code.code_id, code]));
      const visited = new Set<string>();
      let targetIsDescendant = false;
      for (let parent = to.parent_id; parent && !visited.has(parent); parent = byId.get(parent)?.parent_id ?? null) {
        if (parent === from.code_id) {
          targetIsDescendant = true;
          break;
        }
        visited.add(parent);
      }
      const now = nowIso();
      const codes = cb.codes.map((c) => {
        if (c === from) return { ...c, merged_into: to.code_id, updated_at: now };
        if (c === to && targetIsDescendant) return { ...c, parent_id: from.parent_id, updated_at: now };
        if (!c.merged_into && c.parent_id === from.code_id) return { ...c, parent_id: to.code_id, updated_at: now };
        return c;
      });
      const oldCodings = this.listCodings(projectSlug);
      const codings = oldCodings.map((c) => c.code_ids.includes(from.code_id) ? {
        ...c, code_ids: [...new Set(c.code_ids.map((id) => id === from.code_id ? to.code_id : id))], updated_at: now,
      } : c);
      const criteriaFile = this.getCriteria(projectSlug);
      const criteria = criteriaFile.criteria.map((c) => c.linked_code_id === from.code_id ? {
        ...c, linked_code_id: to.code_id, updated_at: now,
      } : c);
      const oldExemplars = this.readExemplars(projectSlug);
      const destinationQuotes = new Set(oldExemplars.filter((e) => e.code_id === to.code_id).map((e) => e.quotation_id));
      const exemplars = oldExemplars.flatMap((e) => {
        if (e.code_id !== from.code_id) return [e];
        return destinationQuotes.has(e.quotation_id) ? [] : [{ ...e, code_id: to.code_id, updated_at: now }];
      });
      const op: MergeOperation = {
        op_id: makeId("op"), from_code_id: from.code_id, to_code_id: to.code_id, created_at: now,
        codes: changedRows(cb.codes, codes, "code_id"),
        codings: changedRows(oldCodings, codings, "coding_id"),
        criteria: changedRows(criteriaFile.criteria, criteria, "criterion_id"),
        exemplars: changedRows(oldExemplars, exemplars, "exemplar_id"),
        memos: [],
      };
      const files = new Map<string, string>();
      for (const memo of this.listMemos(projectSlug, { code_id: from.code_id })) {
        const file = this.memoPath(projectSlug, memo.memo_id);
        const before = fs.readFileSync(file, "utf8");
        const after = serializeMemo({ ...memo, code_id: to.code_id, updated_at: now });
        op.memos.push({ memo_id: memo.memo_id, before, after });
        files.set(file, after);
      }
      files.set(this.codebookOpPath(projectSlug, op.op_id), JSON.stringify(op, null, 2) + "\n");
      files.set(this.codebookYamlPath(projectSlug), YAML.stringify({ ...cb, codes, updated_at: now }));
      if (op.codings.length) files.set(this.codingsPath(projectSlug), jsonlText(codings));
      if (op.criteria.length) files.set(this.criteriaYamlPath(projectSlug), YAML.stringify({ ...criteriaFile, criteria, updated_at: now }));
      if (op.exemplars.length) files.set(this.exemplarsPath(projectSlug), jsonlText(exemplars));
      return writeFileBatchSync(files, () => {
        if (op.memos.length) this.index.replaceProjectMemos(projectSlug, this.listMemos(projectSlug));
        return { migrated_codings: op.codings.length, op_id: op.op_id };
      });
    });
  }

  async undoCodebookOp(projectSlug: string, opId: string): Promise<{ op_id: string; undone: true }> {
    this.assertProjectExists(projectSlug);
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      const file = this.codebookOpPath(projectSlug, opId);
      if (!fs.existsSync(file)) throw new StoreError("NOT_FOUND", "Codebook operation not found: " + opId);
      const op = JSON.parse(fs.readFileSync(file, "utf8")) as MergeOperation;
      if (op.undone_at) return { op_id: opId, undone: true };
      const cb = this.getCodebook(projectSlug);
      const criteria = this.getCriteria(projectSlug);
      const now = nowIso();
      const codes = undoRows(cb.codes, op.codes, "code_id");
      // A subsequent move outside the affected rows can make the old parent path cyclic.
      const byId = new Map(codes.map((code) => [code.code_id, code]));
      for (const { before } of op.codes) {
        const visited = new Set([before.code_id]);
        for (let parent = before.parent_id; parent; parent = byId.get(parent)?.parent_id ?? null) {
          if (visited.has(parent)) throw new StoreError("CONFLICT", "The Code tree changed after this merge.");
          visited.add(parent);
        }
      }
      const files = new Map<string, string>([
        [file, JSON.stringify({ ...op, undone_at: now }, null, 2) + "\n"],
        [this.codebookYamlPath(projectSlug), YAML.stringify({ ...cb, codes, updated_at: now })],
      ]);
      if (op.codings.length) {
        const restored = undoRows(this.listCodings(projectSlug), op.codings, "coding_id");
        for (const { before, after } of op.codings) {
          if (before) assertCodable(codes, before.code_ids.filter((id) => !after?.code_ids.includes(id)));
        }
        files.set(this.codingsPath(projectSlug), jsonlText(restored));
      }
      if (op.criteria.length) files.set(this.criteriaYamlPath(projectSlug), YAML.stringify({
        ...criteria, updated_at: now, criteria: undoRows(criteria.criteria, op.criteria, "criterion_id"),
      }));
      if (op.exemplars.length) files.set(this.exemplarsPath(projectSlug),
        jsonlText(undoRows(this.readExemplars(projectSlug), op.exemplars, "exemplar_id")));
      for (const memo of op.memos) {
        const memoFile = this.memoPath(projectSlug, memo.memo_id);
        if (!fs.existsSync(memoFile) || fs.readFileSync(memoFile, "utf8") !== memo.after) {
          throw new StoreError("CONFLICT", "A Memo affected by this merge has changed: " + memo.memo_id);
        }
        files.set(memoFile, memo.before);
      }
      return writeFileBatchSync(files, () => {
        if (op.memos.length) this.index.replaceProjectMemos(projectSlug, this.listMemos(projectSlug));
        return { op_id: opId, undone: true };
      });
    });
  }

  /**
   * Split `source_code_id`: creates new child (or sibling) codes and flags the original code
   * with `needs_review: true` so `getDriftContext` surfaces prior codings for human re-review.
   */
  async splitCode(projectSlug: string, req: SplitCodeRequest): Promise<CodeNode[]> {
    this.assertProjectExists(projectSlug);
    const cleanedNames = req.new_names.map((n) => n.trim()).filter(Boolean);
    if (cleanedNames.length === 0) {
      throw new StoreError("INVALID_INPUT", "At least one non-empty new code name is required to split.");
    }
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      const cb = this.getCodebook(projectSlug);
      const orig = cb.codes.find((c) => c.code_id === req.source_code_id && !c.merged_into);
      if (!orig) throw new StoreError("NOT_FOUND", `Code not found: ${req.source_code_id}`);

      const now = nowIso();
      orig.needs_review = true;
      orig.updated_at = now;

      const created: CodeNode[] = [];
      for (const trimmed of cleanedNames) {
        const node: CodeNode = {
          code_id: makeId("code"),
          name: trimmed,
          parent_id: req.as_children ? orig.code_id : orig.parent_id,
          color: orig.color,
          definition: "",
          templates: [],
          eval_method: orig.eval_method ?? null,
          merged_into: null,
          needs_review: false,
          created_at: now,
          updated_at: now,
        };
        cb.codes.push(node);
        created.push(node);
      }
      this.saveCodebookSync(projectSlug, cb);
      return created;
    });
  }

  /* ==================== 3-LEVEL QUOTATIONS & CODINGS ==================== */

  listQuotations(projectSlug: string, sourceId?: string): Quotation[] {
    const items = readJsonlSync<Quotation>(this.quotationsPath(projectSlug)).items;
    return sourceId ? items.filter((q) => q.source_id === sourceId) : items;
  }

  listCodings(projectSlug: string, sourceId?: string): Coding[] {
    const items = readJsonlSync<Coding>(this.codingsPath(projectSlug)).items;
    return sourceId ? items.filter((c) => c.source_id === sourceId) : items;
  }

  private validateQuotationTarget(projectSlug: string, sourceId: string, target: QuotationTarget): void {
    this.getSourceMeta(projectSlug, sourceId);
    const { blocks, byId } = this.loadBlocksCached(projectSlug, sourceId);
    switch (target?.kind) {
      case "whole_source":
        return;
      case "block_range": {
        const start = blocks.findIndex((b) => b.block_id === target.start_block_id);
        const end = blocks.findIndex((b) => b.block_id === target.end_block_id);
        if (start >= 0 && end >= start) return;
        break;
      }
      case "pdf_region": {
        const meta = this.getSourceMeta(projectSlug, sourceId);
        if (meta.harness !== "pdf" || !target.raw_sha256 || target.raw_sha256 !== meta.raw_ref?.sha256 ||
            !Number.isSafeInteger(target.page_number) || target.block_id !== "page-" + target.page_number ||
            !byId.has(target.block_id) || !target.rect_pt ||
            (target.excerpt !== undefined && typeof target.excerpt !== "string")) break;
        const page = this.getSourcePdfLayout(projectSlug, sourceId).pages[target.page_number - 1];
        const { x, y, width, height } = target.rect_pt;
        if (page?.block_id === target.block_id && page.page_number === target.page_number &&
            [x, y, width, height].every(Number.isFinite) && x >= 0 && y >= 0 && width > 0 && height > 0 &&
            x + width <= page.width_pt && y + height <= page.height_pt) return;
        break;
      }
      case "text_span": {
        const block = byId.get(target.block_id);
        if (block && typeof target.exact === "string" && target.exact.trim() &&
            typeof target.prefix === "string" && typeof target.suffix === "string" &&
            (target.occurrence === undefined || (Number.isSafeInteger(target.occurrence) && target.occurrence >= 0)) &&
            reanchorBlockSpan(block, target).matched) return;
        break;
      }
      case "multi_span": {
        if (Array.isArray(target.segments) && target.segments.length >= 2) {
          const posById = new Map(blocks.map((b, idx) => [b.block_id, idx]));
          let prevIdx = -1, prevEnd = 0;
          let allOk = true;
          for (const seg of target.segments) {
            if (!seg || seg.kind !== "text_span") {
              allOk = false;
              break;
            }
            const idx = posById.get(seg.block_id);
            const block = byId.get(seg.block_id);
            if (
              idx === undefined ||
              idx < prevIdx ||
              !block ||
              typeof seg.exact !== "string" ||
              !seg.exact.trim() ||
              typeof seg.prefix !== "string" ||
              typeof seg.suffix !== "string" ||
              (seg.occurrence !== undefined && (!Number.isSafeInteger(seg.occurrence) || seg.occurrence < 0))
            ) {
              allOk = false;
              break;
            }
            const hit = reanchorBlockSpan(block, seg);
            if (!hit.matched || (idx === prevIdx && hit.start_offset < prevEnd)) { allOk = false; break; }
            prevIdx = idx;
            prevEnd = hit.end_offset;
          }
          if (allOk) return;
        }
        break;
      }
    }
    throw new StoreError("INVALID_INPUT", "Quotation target does not match a valid selection in this Source.");
  }

  private validateTargetState(slug: string, source: string, state: TargetState) {
    // Historical unmatched regions can refer to a removed page or a different original.
    if (state.migration_needs_reanchor && state.target.kind === "pdf_region") {
      const { rect_pt: r, page_number, block_id, raw_sha256 } = state.target;
      if (this.getSourceMeta(slug, source).harness === "pdf" && r && [r.x, r.y, r.width, r.height].every(Number.isFinite) &&
          r.x >= 0 && r.y >= 0 && r.width > 0 && r.height > 0 && Number.isSafeInteger(page_number) &&
          page_number > 0 && block_id === "page-" + page_number && /^[a-f0-9]{64}$/.test(raw_sha256)) return;
    }
    if (state.migration_needs_reanchor && (state.target.kind === "text_span" || state.target.kind === "multi_span")) return;
    this.validateQuotationTarget(slug, source, state.target);
  }

  async updateQuotationTarget(projectSlug: string, quotationId: string, target: QuotationTarget,
    options: { expected?: TargetState; restore?: TargetState } = {}): Promise<Quotation> {
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      const all = this.listQuotations(projectSlug);
      const quote = all.find((q) => q.quotation_id === quotationId);
      if (!quote) throw new StoreError("NOT_FOUND", "Quotation not found: " + quotationId);
      if (options.expected) checkExpected(quote, options.expected);
      if (options.restore && !options.expected) throw new StoreError("INVALID_INPUT", "Undo requires expected state.");
      const next = options.restore ?? targetState({ target, fields: {} });
      this.validateTargetState(projectSlug, quote.source_id, next);
      if (isDeepStrictEqual(targetState(quote), next)) return quote;
      applyTargetState(quote, next);
      writeJsonlAtomicSync(this.quotationsPath(projectSlug), all);
      return quote;
    });
  }

  async splitQuotation(projectSlug: string, quotationId: string, input: SplitQuotationInput): Promise<SplitQuotationResult> {
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      const quotations = this.listQuotations(projectSlug);
      const index = quotations.findIndex((quote) => quote.quotation_id === quotationId);
      const original = quotations[index];
      if (!original) throw new StoreError("NOT_FOUND", "Quotation not found: " + quotationId);
      const policy = input.coding_policy ?? "duplicate";
      if (!quotationSplitCodingPolicies.includes(policy)) throw new StoreError("INVALID_INPUT", "Invalid Coding policy.");
      this.getSourceMeta(projectSlug, original.source_id);
      const { blocks, byId } = this.loadBlocksCached(projectSlug, original.source_id);
      const target = original.target;
      if (target.kind === "pdf_region") throw new StoreError("INVALID_INPUT", "PDF regions cannot be split.");
      let parts: QuotationTarget[];
      if (target.kind === "text_span" && input.split_before_block_id === undefined && input.split_offset !== undefined) {
        const offset = input.split_offset;
        if (!Number.isSafeInteger(offset) || offset <= 0 || offset >= target.exact.length) {
          throw new StoreError("INVALID_INPUT", "The split offset must fall inside the exact text.");
        }
        const block = byId.get(target.block_id);
        if (!block) throw new StoreError("CONFLICT", "The Quotation's block is unavailable.");
        const anchor = reanchorBlockSpan(block, target);
        const cut = textSpanSplitBoundary(block.content, target, offset, anchor);
        if (!anchor.matched || cut <= anchor.start_offset || cut >= anchor.end_offset ||
            /[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(block.content.slice(cut - 1, cut + 1))) {
          throw new StoreError("INVALID_INPUT", "The split must fall between characters within the anchored text.");
        }
        if (!block.content.slice(anchor.start_offset, cut).trim() || !block.content.slice(cut, anchor.end_offset).trim()) {
          throw new StoreError("INVALID_INPUT", "Each split half must contain non-whitespace text.");
        }
        parts = [[anchor.start_offset, cut], [cut, anchor.end_offset]].map(([start, end]) =>
          buildTextSpanAnchor(block.content, start, end, block.block_id));
      } else if (target.kind === "block_range" && input.split_offset === undefined && input.split_before_block_id !== undefined) {
        const start = blocks.findIndex((block) => block.block_id === target.start_block_id);
        const end = blocks.findIndex((block) => block.block_id === target.end_block_id);
        const cut = blocks.findIndex((block) => block.block_id === input.split_before_block_id);
        if (start < 0 || cut <= start || cut > end) {
          throw new StoreError("INVALID_INPUT", "The split block must follow the first block and be inside the range.");
        }
        parts = [[start, cut - 1], [cut, end]].map(([first, last]) => ({
          kind: "block_range", start_block_id: blocks[first].block_id, end_block_id: blocks[last].block_id,
        }));
      } else if (target.kind === "multi_span" && input.split_offset === undefined) {
        const cutIdx = input.split_before_segment_index ?? target.segments.findIndex((seg) => seg.block_id === input.split_before_block_id);
        if (!Number.isSafeInteger(cutIdx) || cutIdx <= 0 || cutIdx >= target.segments.length) {
          throw new StoreError("INVALID_INPUT", "The split block must follow the first segment and be inside the multi-span.");
        }
        const halves = [target.segments.slice(0, cutIdx), target.segments.slice(cutIdx)];
        parts = halves.map(segments => segments.length === 1 ? segments[0] : { kind: "multi_span", segments });
      } else {
        throw new StoreError("INVALID_INPUT", "Use a text offset for a text span or a block ID for a block range / multi-span.");
      }

      const now = nowIso();
      const leftQuote = { ...original, target: parts[0], updated_at: now };
      const rightQuote: Quotation = {
        quotation_id: makeId("quot"), source_id: original.source_id, target: parts[1],
        created_at: now, updated_at: now, fields: { ...original.fields },
      };
      // Historical missing excerpts belong to the original ID. The new half resolves independently.
      delete rightQuote.fields.migration_needs_reanchor;
      delete rightQuote.fields.migration_unmatched_segments;
      quotations.splice(index, 1, leftQuote, rightQuote);

      const codings = this.listCodings(projectSlug);
      const codingIndex = codings.findIndex((coding) => coding.quotation_id === quotationId);
      const originalCoding = codings[codingIndex] ?? null;
      const leftCoding = policy === "keep_right" ? null : originalCoding;
      const rightCoding = originalCoding && policy !== "keep_left" ? {
        ...originalCoding, quotation_id: rightQuote.quotation_id, updated_at: now,
        ...(policy === "duplicate" ? { coding_id: makeId("cod"), created_at: now } : {}),
      } : null;
      const files = new Map([[this.quotationsPath(projectSlug), jsonlText(quotations)]]);
      if (rightCoding) {
        assertCodable(this.getCodebook(projectSlug).codes, rightCoding.code_ids);
        if (leftCoding) codings.splice(codingIndex + 1, 0, rightCoding);
        else codings[codingIndex] = rightCoding;
        files.set(this.codingsPath(projectSlug), jsonlText(codings));
      }
      return writeFileBatchSync(files, () => ({
        left: { ...leftQuote, ...resolveQuotationEvidence(leftQuote, byId) },
        right: { ...rightQuote, ...resolveQuotationEvidence(rightQuote, byId) },
        codings: { left: leftCoding, right: rightCoding },
        undo_record: {
          quotation: original,
          coding: originalCoding,
          right_quotation_id: rightQuote.quotation_id,
          split_updated_at: now,
          left_state: targetState(leftQuote),
          right_state: targetState(rightQuote),
          left_target: leftQuote.target,
          right_target: rightQuote.target,
          right_coding_id: rightCoding?.coding_id ?? null,
          left_coding_id: leftCoding?.coding_id ?? null,
          left_coding_updated_at: leftCoding?.updated_at ?? null,
        },
      }));
    });
  }

  async undoSplitQuotation(
    projectSlug: string,
    record: SplitQuotationResult["undo_record"],
  ): Promise<{ quotation: Quotation; coding: Coding | null; removed_right_quotation_id: string }> {
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      const original = record.quotation;
      const rightId = record.right_quotation_id;
      if (!original?.quotation_id || !rightId || original.quotation_id === rightId) {
        throw new StoreError("INVALID_INPUT", "Invalid split undo record.");
      }
      const quotations = this.listQuotations(projectSlug);
      const leftIdx = quotations.findIndex((q) => q.quotation_id === original.quotation_id);
      if (leftIdx < 0) throw new StoreError("NOT_FOUND", "Original Quotation not found: " + original.quotation_id);
      const rightQuote = quotations.find((q) => q.quotation_id === rightId);
      if (!rightQuote) {
        throw new StoreError("CONFLICT", "Split undo is stale because the right half no longer exists.");
      }
      const leftQuote = quotations[leftIdx];
      if (record.split_updated_at) {
        if (leftQuote.updated_at !== record.split_updated_at || rightQuote.updated_at !== record.split_updated_at) {
          throw new StoreError("CONFLICT", "Cannot undo split because one of the split Quotations was modified later.");
        }
      }
      if (record.left_state) checkExpected(leftQuote, record.left_state);
      if (record.right_state) checkExpected(rightQuote, record.right_state);
      if (record.left_target && !targetsEqual(leftQuote.target, record.left_target)) {
        throw new StoreError("CONFLICT", "Cannot undo split because the left Quotation target changed.");
      }
      if (record.right_target && !targetsEqual(rightQuote.target, record.right_target)) {
        throw new StoreError("CONFLICT", "Cannot undo split because the right Quotation target changed.");
      }

      // Guard against clobbering later Key Cases, Memo links, or new/edited Codings attached to the right half.
      const rightExemplar = this.readExemplars(projectSlug).find((e) => e.quotation_id === rightId);
      if (rightExemplar) {
        throw new StoreError("CONFLICT", "Cannot undo split because the right half is now marked as a Key Case.");
      }
      const quoteLinkRe = new RegExp(`\\[\\[quote:${rightId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\]\\]`);
      for (const file of memoFiles(this.memosDir(projectSlug))) {
        try {
          if (quoteLinkRe.test(fs.readFileSync(file, "utf8"))) {
            throw new StoreError("CONFLICT", "Cannot undo split because a Memo now references the right half.");
          }
        } catch (err) {
          if (err instanceof StoreError) throw err;
        }
      }
      const allCodings = this.listCodings(projectSlug);
      const leftCodingNow = allCodings.find((c) => c.quotation_id === original.quotation_id);
      const rightCoding = allCodings.find((c) => c.quotation_id === rightId);
      if (record.split_updated_at) {
        if (record.left_coding_id !== undefined) {
          if (record.left_coding_id === null && leftCodingNow) {
            throw new StoreError("CONFLICT", "Cannot undo split because a new Coding was added to the left half.");
          }
          if (
            record.left_coding_id !== null &&
            (!leftCodingNow ||
              leftCodingNow.coding_id !== record.left_coding_id ||
              (record.left_coding_updated_at !== undefined &&
                leftCodingNow.updated_at !== record.left_coding_updated_at))
          ) {
            throw new StoreError("CONFLICT", "Cannot undo split because the left half Coding was modified later.");
          }
        }
        if (record.right_coding_id === null && rightCoding) {
          throw new StoreError("CONFLICT", "Cannot undo split because a new Coding was added to the right half.");
        }
        if (
          rightCoding &&
          record.right_coding_id &&
          (rightCoding.coding_id !== record.right_coding_id || rightCoding.updated_at !== record.split_updated_at)
        ) {
          throw new StoreError("CONFLICT", "Cannot undo split because the right half Coding was modified later.");
        }
      } else if (!record.coding && rightCoding) {
        throw new StoreError("CONFLICT", "Cannot undo split because a new Coding was added to the right half.");
      }

      quotations[leftIdx] = original;
      const nextQuotations = quotations.filter((q) => q.quotation_id !== rightId);

      const codings = allCodings.filter((c) => c.quotation_id !== rightId);
      if (record.coding) {
        const restored = record.coding;
        assertCodable(this.getCodebook(projectSlug).codes, restored.code_ids);
        const existingIdx = codings.findIndex(
          (c) => c.coding_id === restored.coding_id || c.quotation_id === restored.quotation_id,
        );
        if (existingIdx >= 0) codings[existingIdx] = restored;
        else codings.push(restored);
      }

      const files = new Map<string, string>([
        [this.quotationsPath(projectSlug), jsonlText(nextQuotations)],
        [this.codingsPath(projectSlug), jsonlText(codings)],
      ]);
      return writeFileBatchSync(files, () => ({
        quotation: original,
        coding: record.coding,
        removed_right_quotation_id: rightId,
      }));
    });
  }

  /** One write for the entire selection. Memo edits are independent of code membership. */
  async changeCodingCodes(slug: string, changes: {coding_id:string; before:string[]; after:string[]}[]) {
    this.assertProjectExists(slug);
    return this.writeQueue.enqueue(this.projectLock(slug), () => {
      const codes = this.getCodebook(slug).codes;
      const codings = this.listCodings(slug);
      const byId = new Map(codings.map(c => [c.coding_id, c]));
      const now = nowIso();
      for (const change of changes) {
        const c = byId.get(change.coding_id);
        if (!c || JSON.stringify(c.code_ids) !== JSON.stringify(change.before)) {
          throw new StoreError("CONFLICT", "选段编码已变化，请刷新后再操作");
        }
        const added = change.after.filter(id => !c.code_ids.includes(id));
        if (added.some(id => !codes.some(code => code.code_id === id && !code.merged_into))) {
          throw new StoreError("INVALID_INPUT", "编码已不存在或已合并");
        }
        assertCodable(codes, added);
        c.code_ids = [...new Set(change.after)];
        c.updated_at = now;
      }
      writeJsonlAtomicSync(this.codingsPath(slug), codings);
      return { updated: changes.length };
    });
  }

  async upsertCoding(
    projectSlug: string,
    req: UpsertCodingRequest,
  ): Promise<{ coding: Coding; quotation: Quotation; action: "created" | "updated"; coexisting_on_target: number }> {
    this.assertProjectExists(projectSlug);
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      const { coding, quotation, action, coexisting_on_target } = this.writeCodingSync(projectSlug, req, false);
      return { coding, quotation, action, coexisting_on_target };
    });
  }

  async upsertCodingsBatch(
    projectSlug: string,
    reqs: UpsertCodingRequest[],
  ): Promise<Array<{ coding: Coding; quotation: Quotation; action: "created" | "updated"; coexisting_on_target: number }>> {
    this.assertProjectExists(projectSlug);
    if (!Array.isArray(reqs) || reqs.length === 0) {
      throw new StoreError("INVALID_INPUT", "Expected a non-empty array of annotations.");
    }
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      const batchState = {
        quotations: readJsonlSync<Quotation>(this.quotationsPath(projectSlug)).items,
        codings: readJsonlSync<Coding>(this.codingsPath(projectSlug)).items,
        quotationsDirty: false,
        codingsDirty: false,
      };
      const results: Array<{ coding: Coding; quotation: Quotation; action: "created" | "updated"; coexisting_on_target: number }> = [];
      for (const req of reqs) {
        const { coding, quotation, action, coexisting_on_target } = this.writeCodingSync(projectSlug, req, false, batchState);
        results.push({ coding, quotation, action, coexisting_on_target });
      }
      const files = new Map<string, string>();
      if (batchState.quotationsDirty) {
        files.set(
          this.quotationsPath(projectSlug),
          batchState.quotations.map((item) => JSON.stringify(item)).join("\n") + (batchState.quotations.length ? "\n" : ""),
        );
      }
      if (batchState.codingsDirty) {
        files.set(
          this.codingsPath(projectSlug),
          batchState.codings.map((item) => JSON.stringify(item)).join("\n") + (batchState.codings.length ? "\n" : ""),
        );
      }
      if (files.size > 0) writeFileBatchSync(files, () => undefined);
      return results;
    });
  }

  private writeCodingSync(
    projectSlug: string,
    req: UpsertCodingRequest,
    appendCodes = false,
    batchState?: { quotations: Quotation[]; codings: Coding[]; quotationsDirty: boolean; codingsDirty: boolean },
  ) {
    assertCodable(this.getCodebook(projectSlug).codes, req.code_ids);
    const quotations = batchState ? batchState.quotations : readJsonlSync<Quotation>(this.quotationsPath(projectSlug)).items;
    const codings = batchState ? batchState.codings : readJsonlSync<Coding>(this.codingsPath(projectSlug)).items;
    const now = nowIso();

    let quotation: Quotation | undefined;
    let action: "created" | "updated" = "created";
    let coexistingOnTarget = 0;

    if (req.quotation_id) {
      quotation = quotations.find((q) => q.quotation_id === req.quotation_id);
      if (!quotation) throw new StoreError("NOT_FOUND", `Quotation not found: ${req.quotation_id}`);
      action = "updated";
      coexistingOnTarget = quotations.filter(
        (q) => q.source_id === req.source_id && q.quotation_id !== quotation!.quotation_id && targetsEqual(q.target, quotation!.target),
      ).length;
    } else if (req.target) {
      switch (req.target.kind) {
        case "text_span": // Older clients can submit an unresolved selector for manual repair.
        case "block_range":
        case "whole_source": break;
        case "multi_span":
        case "pdf_region": this.validateQuotationTarget(projectSlug, req.source_id, req.target); break;
        default: throw new StoreError("INVALID_INPUT", "Unknown quotation target.");
      }
      const matchingExisting = quotations.filter(
        (q) => q.source_id === req.source_id && targetsEqual(q.target, req.target!),
      );
      if (req.reuse_existing_target && (req.target.kind === "whole_source" || req.target.kind === "block_range")) {
        quotation = matchingExisting[0];
        if (quotation) {
          action = "updated";
          coexistingOnTarget = Math.max(0, matchingExisting.length - 1);
        }
      }
      if (!quotation) {
        action = "created";
        coexistingOnTarget = matchingExisting.length;
        quotation = {
          quotation_id: makeId("quot"),
          source_id: req.source_id,
          target: req.target,
          created_at: now,
          updated_at: now,
          fields: {},
        };
        quotations.push(quotation);
        if (batchState) batchState.quotationsDirty = true;
        else writeJsonlAtomicSync(this.quotationsPath(projectSlug), quotations);
      }
    } else {
      throw new StoreError("INVALID_INPUT", "Either quotation_id or target must be provided.");
    }

    let coding = codings.find(
      (c) => c.source_id === req.source_id && c.quotation_id === quotation!.quotation_id,
    );
    const previousCoding = coding
      ? { ...coding, code_ids: [...coding.code_ids], fields: { ...coding.fields } }
      : null;
    if (coding) {
      action = "updated";
      coding.code_ids = Array.from(
        new Set(appendCodes ? [...coding.code_ids, ...req.code_ids] : req.code_ids),
      );
      if (!appendCodes && req.memo !== undefined) coding.memo = req.memo;
      if (req.fields !== undefined) coding.fields = mergeOpenFields(coding.fields, req.fields);
      coding.updated_at = now;
    } else {
      coding = {
        coding_id: makeId("cod"),
        source_id: req.source_id,
        quotation_id: quotation.quotation_id,
        code_ids: Array.from(new Set(req.code_ids)),
        memo: req.memo ?? "",
        created_at: now,
        updated_at: now,
        fields: req.fields ? mergeOpenFields({}, req.fields) : {},
      };
      codings.push(coding);
    }

    if (batchState) batchState.codingsDirty = true;
    else writeJsonlAtomicSync(this.codingsPath(projectSlug), codings);
    return { coding, quotation, previousCoding, action, coexisting_on_target: coexistingOnTarget };
  }

  /**
   * Delete a Coding and opportunistically garbage-collect its Quotation if orphaned
   * (no `origin_mark_id`, no other Codings, and no pending StagingItems referencing it).
   */
  async deleteCoding(projectSlug: string, codingId: string): Promise<Coding | null> {
    this.assertProjectExists(projectSlug);
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      const codings = readJsonlSync<Coding>(this.codingsPath(projectSlug)).items;
      const idx = codings.findIndex((c) => c.coding_id === codingId);
      if (idx === -1) return null;
      const [removed] = codings.splice(idx, 1);
      const files = new Map([[this.codingsPath(projectSlug), jsonlText(codings)]]);

      const stillCoded = codings.some((c) => c.quotation_id === removed.quotation_id);
      if (!stillCoded) {
        const quotations = readJsonlSync<Quotation>(this.quotationsPath(projectSlug)).items;
        const qIdx = quotations.findIndex((q) => q.quotation_id === removed.quotation_id);
        if (qIdx >= 0 && !quotations[qIdx].origin_mark_id) {
          const pendingRef = this.listStagingItems(projectSlug, {
            source_id: removed.source_id,
            status: "pending",
          }).some(
            (s) => s.target && "quotation_id" in s.target && s.target.quotation_id === removed.quotation_id,
          );
          const evidenceRef = this.readExemplars(projectSlug).some((e) => e.quotation_id === removed.quotation_id) ||
            this.listMemos(projectSlug).some((memo) => quotedIds(memo.markdown).includes(removed.quotation_id));
          if (!pendingRef && !evidenceRef) {
            quotations.splice(qIdx, 1);
            files.set(this.quotationsPath(projectSlug), jsonlText(quotations));
          }
        }
      }
      return writeFileBatchSync(files, () => removed);
    });
  }

  /* ==================== ANALYTICAL MEMOS & KEY CASES ==================== */

  private memoPath(projectSlug: string, memoId: string): string {
    if (!/^[a-zA-Z0-9_-]+$/.test(memoId)) throw new StoreError("INVALID_INPUT", "Invalid Memo ID.");
    const dir = this.memosDir(projectSlug);
    const file = path.join(dir, memoId + ".md");
    return fs.existsSync(file) ? file : memoFiles(dir).find((entry) => path.basename(entry) === memoId + ".md") ?? file;
  }

  listMemos(projectSlug: string, opts: { scope?: AnalyticalMemo["scope"]; code_id?: string } = {}): AnalyticalMemo[] {
    this.assertProjectExists(projectSlug);
    return memoFiles(this.memosDir(projectSlug)).map((file) => readMemoFile(file, true))
      .filter((memo) => (!opts.scope || memo.scope === opts.scope) && (!opts.code_id || memo.code_id === opts.code_id))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }

  getMemo(projectSlug: string, memoId: string): AnalyticalMemo {
    const file = this.memoPath(projectSlug, memoId);
    if (!fs.existsSync(file)) throw new StoreError("NOT_FOUND", "Memo not found: " + memoId);
    return readMemoFile(file, true);
  }

  private validateMemo(projectSlug: string, memo: AnalyticalMemo): void {
    this.assertProjectExists(projectSlug);
    if (typeof memo.title !== "string" || !memo.title.trim() || typeof memo.markdown !== "string") {
      throw new StoreError("INVALID_INPUT", "A Memo requires a title and Markdown body.");
    }
    if (memo.scope === "free") memo.code_id = null;
    else if (memo.scope === "code" && memo.code_id) this.activeCode(projectSlug, memo.code_id);
    else throw new StoreError("INVALID_INPUT", "Select free scope or supply an active Code for code scope.");
  }

  private writeMemoSync(projectSlug: string, file: string, memo: AnalyticalMemo, inTransaction = false): AnalyticalMemo {
    return writeFileBatchSync(new Map([[file, serializeMemo(memo)]]), () => {
      const latest = readMemoFile(file, true);
      this.index.indexMemo(projectSlug, latest, inTransaction);
      return latest;
    });
  }

  async createMemo(projectSlug: string, input: CreateMemoRequest): Promise<AnalyticalMemo> {
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      const now = nowIso();
      const memo = { ...input, memo_id: makeId("memo"), created_at: now, updated_at: now };
      this.validateMemo(projectSlug, memo);
      return this.writeMemoSync(projectSlug, this.memoPath(projectSlug, memo.memo_id), memo);
    });
  }

  async updateMemo(projectSlug: string, memoId: string, input: UpdateMemoRequest): Promise<AnalyticalMemo> {
    // CLI and the workbench share this local SQLite write lock for the version check and save.
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => this.index.runInTransaction(() => {
      const current = this.getMemo(projectSlug, memoId);
      const { expected_updated_at } = input;
      if (expected_updated_at !== undefined && current.updated_at !== expected_updated_at) {
        throw new StoreError("CONFLICT", "Memo changed on disk.", { current });
      }
      const previousTime = Date.parse(current.updated_at);
      const nextTime = Math.max(Date.now(), (Number.isFinite(previousTime) ? previousTime : 0) + 1);
      const memo = {
        ...current,
        scope: input.scope ?? current.scope,
        code_id: input.code_id === undefined ? current.code_id : input.code_id,
        title: input.title ?? current.title,
        markdown: input.markdown ?? current.markdown,
        updated_at: new Date(nextTime).toISOString(),
      };
      this.validateMemo(projectSlug, memo);
      return this.writeMemoSync(projectSlug, this.memoPath(projectSlug, memoId), memo, true);
    }));
  }

  async deleteMemo(projectSlug: string, memoId: string): Promise<boolean> {
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      const file = this.memoPath(projectSlug, memoId);
      if (!fs.existsSync(file)) return false;
      return writeFileBatchSync(new Map([[file, null]]), () => {
        this.index.deleteMemo(projectSlug, memoId);
        return true;
      });
    });
  }

  searchMemos(projectSlug: string, query: string, limit?: number) {
    // Memo files may be edited in another app. Refresh the local projection before searching.
    this.index.syncProjectMemos(projectSlug, this.listMemos(projectSlug));
    return this.index.searchMemos(projectSlug, query, limit);
  }

  resolveMemoLinks(projectSlug: string, markdown: string): MemoLinkDto[] {
    const ids = [...new Set(quotedIds(markdown))];
    if (!ids.length) return [];
    const quotes = new Map(this.listQuotations(projectSlug).map((q) => [q.quotation_id, q]));
    const sources = new Map(this.listSourceMetas(projectSlug, { include_trashed: true }).map((m) => [m.source_id, m]));
    return ids.map((quotation_id) => {
      const quote = quotes.get(quotation_id);
      const meta = quote && sources.get(quote.source_id);
      if (!quote || !meta) return { quotation_id, status: "purged", ...(quote && { source_id: quote.source_id }) };
      const { excerpt, block_id } = quotationContext(quote, this.loadBlocksCached(projectSlug, meta.source_id).blocks);
      return {
        quotation_id, status: meta.trashed_at ? "trashed" : "active", source_id: meta.source_id,
        source_title: meta.title, excerpt: excerpt.slice(0, 500), block_id,
      };
    });
  }

  private activeCode(projectSlug: string, codeId: string): CodeNode {
    const code = this.getCodebook(projectSlug).codes.find((c) => c.code_id === codeId && !c.merged_into);
    if (!code) throw new StoreError("NOT_FOUND", "Active Code not found: " + codeId);
    return code;
  }

  private readExemplars(projectSlug: string): CodeExemplar[] {
    return readJsonlSync<CodeExemplar>(this.exemplarsPath(projectSlug)).items;
  }

  listExemplars(projectSlug: string, opts: { code_id?: string; include_trashed?: boolean } = {}): CodeExemplar[] {
    const sources = new Set(this.listSourceMetas(projectSlug, opts).map((m) => m.source_id));
    return this.readExemplars(projectSlug).filter((item) =>
      sources.has(item.source_id) && (!opts.code_id || item.code_id === opts.code_id));
  }

  private applyExemplar(items: CodeExemplar[], quote: Quotation, input: UpsertExemplarRequest) {
    if (!["typical", "atypical", "close_but_no"].includes(input.role)) {
      throw new StoreError("INVALID_INPUT", "Invalid Exemplar role.");
    }
    const index = items.findIndex((e) => e.code_id === input.code_id && e.quotation_id === input.quotation_id);
    const previous = items[index] ?? null;
    const now = nowIso();
    const exemplar: CodeExemplar = {
      exemplar_id: previous?.exemplar_id ?? makeId("ex"),
      code_id: input.code_id,
      quotation_id: quote.quotation_id,
      source_id: quote.source_id,
      role: input.role,
      rationale: input.rationale ?? previous?.rationale ?? "",
      created_at: previous?.created_at ?? now,
      updated_at: now,
      fields: input.fields ? mergeOpenFields(previous?.fields ?? {}, input.fields) : previous?.fields ?? {},
    };
    if (index === -1) items.push(exemplar);
    else items[index] = exemplar;
    return { exemplar, previous };
  }

  async upsertExemplar(projectSlug: string, input: UpsertExemplarRequest): Promise<CodeExemplar> {
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      this.activeCode(projectSlug, input.code_id);
      const quote = this.listQuotations(projectSlug).find((q) => q.quotation_id === input.quotation_id);
      if (!quote) throw new StoreError("NOT_FOUND", "Quotation not found: " + input.quotation_id);
      this.getSourceMeta(projectSlug, quote.source_id);
      const items = this.readExemplars(projectSlug);
      const { exemplar } = this.applyExemplar(items, quote, input);
      writeJsonlAtomicSync(this.exemplarsPath(projectSlug), items);
      return exemplar;
    });
  }

  async deleteExemplar(projectSlug: string, exemplarId: string): Promise<boolean> {
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      const items = this.readExemplars(projectSlug);
      const kept = items.filter((item) => item.exemplar_id !== exemplarId);
      if (kept.length === items.length) return false;
      writeJsonlAtomicSync(this.exemplarsPath(projectSlug), kept);
      return true;
    });
  }

  exportCodeJudgeSlice(projectSlug: string, codeId: string): CodeJudgeSliceDto {
    const code = this.activeCode(projectSlug, codeId);
    const metaById = new Map(this.listSourceMetas(projectSlug).map((m) => [m.source_id, m]));
    const quotes = new Map(this.listQuotations(projectSlug).map((q) => [q.quotation_id, q]));
    const samples: CodeJudgeSliceDto["samples"] = { typical: [], atypical: [], close_but_no: [] };
    for (const exemplar of this.listExemplars(projectSlug, { code_id: codeId })) {
      const quotation = quotes.get(exemplar.quotation_id);
      const meta = metaById.get(exemplar.source_id);
      if (!quotation || !meta) continue;
      const { excerpt, context } = quotationContext(quotation, this.loadBlocksCached(projectSlug, exemplar.source_id).blocks);
      samples[exemplar.role].push({ exemplar, quotation, source_title: meta.title, excerpt, context });
    }
    const counts = { typical: samples.typical.length, atypical: samples.atypical.length, close_but_no: samples.close_but_no.length };
    const warnings: CodeJudgeSliceDto["warnings"] = [];
    if (!counts.close_but_no) warnings.push({ code: "MISSING_CLOSE_BUT_NO", counts });
    const positives = counts.typical + counts.atypical;
    const negatives = counts.close_but_no;
    const least = Math.min(...Object.values(counts));
    if ((negatives > 0 && (positives === 0 || Math.max(positives, negatives) >= 4 * Math.min(positives, negatives))) ||
        Math.max(...Object.values(counts)) >= 4 * Math.max(1, least)) {
      warnings.push({ code: "IMBALANCED_ROLES", counts });
    }
    return { code, samples, warnings };
  }

  /** Restore a previously deleted/overwritten Coding (and optional Quotation) for UI Undo. */
  async restoreCoding(projectSlug: string, req: RestoreCodingRequest): Promise<Coding> {
    this.assertProjectExists(projectSlug);
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      assertCodable(this.getCodebook(projectSlug).codes, req.coding.code_ids);
      if (req.quotation) {
        const quotations = readJsonlSync<Quotation>(this.quotationsPath(projectSlug)).items;
        if (!quotations.some((q) => q.quotation_id === req.quotation!.quotation_id)) {
          if (req.quotation.target.kind === "pdf_region") this.validateTargetState(projectSlug, req.quotation.source_id, targetState(req.quotation));
          quotations.push(req.quotation);
          writeJsonlAtomicSync(this.quotationsPath(projectSlug), quotations);
        }
      }
      const codings = readJsonlSync<Coding>(this.codingsPath(projectSlug)).items;
      const idx = codings.findIndex((c) => c.coding_id === req.coding.coding_id);
      if (idx >= 0) codings[idx] = req.coding;
      else codings.push(req.coding);
      writeJsonlAtomicSync(this.codingsPath(projectSlug), codings);
      return req.coding;
    });
  }

  /**
   * Atomically import external marks (e.g., Alt Theory `marks.json`) in a single write pass,
   * skipping any `origin_mark_id` already present in `quotations.jsonl` (so deleted marks stay deleted).
   */
  async importMarksBatch(
    projectSlug: string,
    sourceId: string,
    marks: ReadonlyArray<{
      origin_mark_id: string;
      target: QuotationTarget;
      tags: string[];
      memo: string;
      fields?: OpenFields;
    }>,
  ): Promise<number> {
    this.assertProjectExists(projectSlug);
    if (!marks.length) return 0;
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      this.getSourceMeta(projectSlug, sourceId);
      const { byId } = this.loadBlocksCached(projectSlug, sourceId);
      const quotations = readJsonlSync<Quotation>(this.quotationsPath(projectSlug)).items;
      const codings = readJsonlSync<Coding>(this.codingsPath(projectSlug)).items;
      const ledger = readJsonlSync<ImportedMarkKey>(this.importedMarksPath(projectSlug)).items;
      const seen = new Set([
        ...ledger.filter((q) => q.source_id === sourceId).map((q) => q.origin_mark_id),
        ...quotations.filter((q) => q.source_id === sourceId && q.origin_mark_id).map((q) => q.origin_mark_id!),
      ]);
      const now = nowIso();
      let imported = 0;

      for (const mark of marks) {
        if (seen.has(mark.origin_mark_id)) continue;
        const target = mark.target;
        if (target.kind === "pdf_region") this.validateQuotationTarget(projectSlug, sourceId, target);
        if (target.kind === "text_span" && !byId.has(target.block_id)) continue;
        if (target.kind === "multi_span" && (!target.segments.length || !target.segments.every((s) => byId.has(s.block_id)))) {
          continue;
        }
        if (target.kind === "block_range" && !(byId.has(target.start_block_id) && byId.has(target.end_block_id))) {
          continue;
        }
        const digest = crypto
          .createHash("sha256")
          .update(`${sourceId}\0${mark.origin_mark_id}`)
          .digest("hex")
          .slice(0, 16);
        const quotation: Quotation = {
          quotation_id: `quot_${digest}`,
          source_id: sourceId,
          target,
          origin_mark_id: mark.origin_mark_id,
          created_at: now,
          updated_at: now,
          fields: {},
        };
        const coding: Coding = {
          coding_id: `cod_${digest}`,
          quotation_id: quotation.quotation_id,
          source_id: sourceId,
          code_ids: [],
          memo: mark.memo,
          fields: { ...(mark.fields ?? {}), tags: mark.tags },
          created_at: now,
          updated_at: now,
        };
        quotations.push(quotation);
        codings.push(coding);
        ledger.push({ source_id: sourceId, origin_mark_id: mark.origin_mark_id });
        seen.add(mark.origin_mark_id);
        imported++;
      }

      if (imported > 0) {
        writeFileBatchSync(new Map([
          [this.quotationsPath(projectSlug), jsonlText(quotations)],
          [this.codingsPath(projectSlug), jsonlText(codings)],
          [this.importedMarksPath(projectSlug), jsonlText(ledger)],
        ]), () => {});
      }
      return imported;
    });
  }

  /* ==================== STAGING (APPEND-ONLY) & CALIBRATION ==================== */

  countHumanCodedSources(projectSlug: string): number {
    const coded = new Set(this.listCodings(projectSlug).filter(c => c.code_ids.length > 0).map(c => c.source_id));
    return this.listSourceMetas(projectSlug).filter(m => coded.has(m.source_id)).length;
  }

  /**
   * Append an immutable AI proposal to `staging.jsonl`.
   */
  addStagingItem(input: AddStagingItemInput): StagingItem {
    this.assertProjectExists(input.project_slug);
    if (input.target && "inline_target" in input.target && input.kind !== "exemplar_proposal") {
      this.validateQuotationTarget(input.project_slug, input.source_id, input.target.inline_target);
    }
    if (input.kind === "exemplar_proposal") {
      const codeId = input.code_id ?? input.suggested_code_id;
      if (!codeId || !input.target || !input.role || !["typical", "atypical", "close_but_no"].includes(input.role)) {
        throw new StoreError("INVALID_INPUT", "Exemplar proposals require a Code, role, and Quotation target.");
      }
      this.activeCode(input.project_slug, codeId);
      if ("quotation_id" in input.target) {
        const quotationId = input.target.quotation_id;
        if (!this.listQuotations(input.project_slug, input.source_id).some((q) => q.quotation_id === quotationId)) {
          throw new StoreError("NOT_FOUND", "Quotation not found on this Source.");
        }
      } else {
        this.validateQuotationTarget(input.project_slug, input.source_id, input.target.inline_target);
      }
    }
    if (!input.force) {
      const humanCount = this.countHumanCodedSources(input.project_slug);
      if (humanCount < COLD_START_MIN_HUMAN_SOURCES) {
        throw new StoreError(
          "CONFLICT",
          `Cold-start guard: project "${input.project_slug}" has only ${humanCount}/${COLD_START_MIN_HUMAN_SOURCES} coded files. Annotate at least ${COLD_START_MIN_HUMAN_SOURCES} distinct sources first (or pass force=true for a single-file trial).`,
        );
      }
    }

    const item: StagingItem = {
      staging_id: makeId("stg"),
      source_id: input.source_id,
      kind: input.kind,
      agent: input.agent,
      target: input.target ?? null,
      suggested_code_id: input.suggested_code_id ?? null,
      suggested_code_name: input.suggested_code_name ?? null,
      ...(input.kind === "exemplar_proposal" && { code_id: input.code_id ?? input.suggested_code_id!, role: input.role }),
      rationale: input.rationale,
      created_at: nowIso(),
      fields: input.fields ?? {},
    };
    appendJsonlLineSync(this.stagingPath(input.project_slug), item);
    return item;
  }

  listCalibrationEvents(projectSlug: string): CalibrationEvent[] {
    return readJsonlSync<CalibrationEvent>(this.calibrationPath(projectSlug)).items;
  }

  listStagingItems(
    projectSlug: string,
    opts: { source_id?: string; status?: ResolvedStagingItem["status"]; include_trashed?: boolean } = {},
  ): ResolvedStagingItem[] {
    const staging = readJsonlSync<StagingItem>(this.stagingPath(projectSlug)).items;
    const cal = this.listCalibrationEvents(projectSlug);
    let resolved = resolveStagingItems(staging, cal);
    if (opts.source_id) resolved = resolved.filter((r) => r.source_id === opts.source_id);
    else if (!opts.include_trashed) {
      const active = new Set(this.listSourceMetas(projectSlug).map((meta) => meta.source_id));
      resolved = resolved.filter((item) => active.has(item.source_id));
    }
    if (opts.status) resolved = resolved.filter((r) => r.status === opts.status);
    return resolved;
  }

  /**
   * Record human decision (`approve` | `reassign` | `dismiss`) into append-only `calibration.jsonl`.
   * NEVER mutates `staging.jsonl`! Runs inside the project write queue to prevent double-click races.
   */
  async decideStagingItem(
    projectSlug: string,
    stagingId: string,
    req: DecideStagingRequest,
  ): Promise<DecideStagingResponse> {
    this.assertProjectExists(projectSlug);
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      const item = this.listStagingItems(projectSlug, { include_trashed: true }).find((s) => s.staging_id === stagingId);
      if (!item) throw new StoreError("NOT_FOUND", `Staging item not found: ${stagingId}`);
      if (item.status !== "pending") {
        throw new StoreError("CONFLICT", `Staging item "${stagingId}" is already ${item.status}.`);
      }

      const confirmedCodeId =
        req.action === "approve"
          ? (req.confirmed_code_id ?? item.code_id ?? item.suggested_code_id ?? null)
          : req.action === "reassign"
            ? (req.confirmed_code_id ?? null)
            : null;

      if (req.action === "reassign" && !confirmedCodeId) {
        throw new StoreError("INVALID_INPUT", "confirmed_code_id is required when reassigning a Staging item.");
      }
      if (req.action === "approve" && item.target && item.suggested_code_name && !confirmedCodeId) {
        throw new StoreError(
          "INVALID_INPUT",
          "Select an existing Code or create one first, then pass confirmed_code_id to adopt this candidate Code.",
        );
      }
      if (confirmedCodeId) {
        const active = this.getCodebook(projectSlug).codes.some(
          (c) => c.code_id === confirmedCodeId && !c.merged_into,
        );
        if (!active) throw new StoreError("NOT_FOUND", `Active Code not found: ${confirmedCodeId}`);
      }

      if (item.kind === "exemplar_proposal" && req.action !== "dismiss") {
        if (!confirmedCodeId || !item.role || !item.target) {
          throw new StoreError("INVALID_INPUT", "Exemplar proposals require a Code, role, and Quotation target.");
        }
        this.getSourceMeta(projectSlug, item.source_id);
        const quotations = this.listQuotations(projectSlug);
        const now = nowIso();
        let quotation: Quotation;
        const files = new Map<string, string>();
        if ("quotation_id" in item.target) {
          const quotationId = item.target.quotation_id;
          const existing = quotations.find((q) => q.quotation_id === quotationId && q.source_id === item.source_id);
          if (!existing) throw new StoreError("NOT_FOUND", "Quotation not found on this Source.");
          quotation = existing;
        } else {
          const target = item.target.inline_target;
          this.validateQuotationTarget(projectSlug, item.source_id, target);
          const existing = quotations.find((q) => q.source_id === item.source_id && targetsEqual(q.target, target));
          quotation = existing ?? {
            source_id: item.source_id, target, quotation_id: makeId("quot"), fields: {},
            created_at: now, updated_at: now,
          };
          if (!existing) files.set(this.quotationsPath(projectSlug), jsonlText([...quotations, quotation]));
        }
        const items = this.readExemplars(projectSlug);
        const { exemplar, previous } = this.applyExemplar(items, quotation, {
          code_id: confirmedCodeId, quotation_id: quotation.quotation_id,
          role: item.role, rationale: req.rationale ?? item.rationale,
        });
        const event: CalibrationEvent = {
          event_id: makeId("cal"), staging_id: stagingId, source_id: item.source_id, action: req.action,
          original_code_id: item.code_id ?? item.suggested_code_id ?? null, confirmed_code_id: confirmedCodeId,
          applied_exemplar_id: exemplar.exemplar_id, applied_exemplar: exemplar, previous_exemplar: previous,
          rationale: req.rationale ?? null, created_at: now,
        };
        files.set(this.exemplarsPath(projectSlug), jsonlText(items));
        return writeFileBatchSync(files, () => {
          appendJsonlLineSync(this.calibrationPath(projectSlug), event);
          return { event, applied_exemplar: exemplar, previous_exemplar: previous, applied_quotation: quotation };
        });
      }

      let appliedCoding: Coding | null = null;
      let appliedQuotation: Quotation | null = null;
      let previousCoding: Coding | null = null;

      if (item.kind === "merge_conflict" && req.action === "approve" && item.target) {
        const incomingCodesRaw = Array.isArray(item.fields.incoming_code_ids)
          ? item.fields.incoming_code_ids.filter((id): id is string => typeof id === "string" && id.length > 0)
          : confirmedCodeId
            ? [confirmedCodeId]
            : [];
        const codes = this.getCodebook(projectSlug).codes;
        assertCodable(codes, incomingCodesRaw);
        const activeCodeIds = new Set(
          codes.filter((c) => !c.merged_into).map((c) => c.code_id),
        );
        for (const cid of incomingCodesRaw) {
          if (!activeCodeIds.has(cid)) {
            throw new StoreError("NOT_FOUND", `Active Code not found: ${cid}`);
          }
        }
        const incomingMemo =
          typeof item.fields.incoming_memo === "string" ? item.fields.incoming_memo : req.rationale;
        const incomingFields =
          item.fields.incoming_fields &&
          typeof item.fields.incoming_fields === "object" &&
          !Array.isArray(item.fields.incoming_fields)
            ? (item.fields.incoming_fields as OpenFields)
            : undefined;
        const qid = "quotation_id" in item.target ? item.target.quotation_id : undefined;
        const inlineTarget = "inline_target" in item.target ? item.target.inline_target : undefined;
        const incomingTarget =
          item.fields.incoming_target &&
          typeof item.fields.incoming_target === "object" &&
          !Array.isArray(item.fields.incoming_target)
            ? (item.fields.incoming_target as QuotationTarget)
            : undefined;
        if (qid && item.fields.expected_state && item.fields.incoming_state) {
          const quotes = this.listQuotations(projectSlug);
          const codings = this.listCodings(projectSlug);
          const quote = quotes.find(q => q.quotation_id === qid && q.source_id === item.source_id);
          const coding = codings.find(c => c.quotation_id === qid && c.source_id === item.source_id);
          if (!quote || !coding || !isDeepStrictEqual(coding, item.fields.existing_coding))
            throw new StoreError("CONFLICT", "Snapshot conflict is stale. Compare the snapshot again.");
          checkExpected(quote, item.fields.expected_state as TargetState);
          const state = item.fields.incoming_state as TargetState;
          this.validateTargetState(projectSlug, item.source_id, state);
          const before = { ...quote }, previous = { ...coding };
          applyTargetState(quote, state);
          coding.code_ids = incomingCodesRaw;
          coding.memo = incomingMemo ?? coding.memo;
          coding.fields = mergeOpenFields(coding.fields, incomingFields ?? {});
          coding.updated_at = nowIso();
          const event: CalibrationEvent = {
            event_id: makeId("cal"), staging_id: stagingId, source_id: item.source_id, action: req.action,
            original_code_id: item.suggested_code_id, confirmed_code_id: confirmedCodeId,
            applied_coding_id: coding.coding_id, rationale: req.rationale ?? null, created_at: nowIso(),
            snapshot_edit: { before, after: quote, previous, applied: coding },
          };
          return writeFileBatchSync(new Map([
            [this.quotationsPath(projectSlug), jsonlText(quotes)], [this.codingsPath(projectSlug), jsonlText(codings)],
          ]), () => {
            appendJsonlLineSync(this.calibrationPath(projectSlug), event);
            return { event, applied_coding: coding, applied_quotation: quote, previous_coding: previous };
          });
        }
        if (qid && incomingTarget) {
          this.validateQuotationTarget(projectSlug, item.source_id, incomingTarget);
          const allQuots = this.listQuotations(projectSlug);
          const targetQuot = allQuots.find((q) => q.quotation_id === qid);
          if (!targetQuot || targetQuot.source_id !== item.source_id ||
              (item.fields.existing_target && !isDeepStrictEqual(item.fields.existing_target, targetQuot.target)))
            throw new StoreError("CONFLICT", "The staged target has changed.");
          if (!targetsEqual(targetQuot.target, incomingTarget)) {
            applyTargetState(targetQuot, targetState({ target: incomingTarget, fields: {} }));
            writeJsonlAtomicSync(this.quotationsPath(projectSlug), allQuots);
          }
        }
        const res = this.writeCodingSync(
          projectSlug,
          {
            source_id: item.source_id,
            quotation_id: qid,
            target: inlineTarget,
            code_ids: incomingCodesRaw,
            memo: incomingMemo,
            fields: incomingFields,
          },
          false,
        );
        appliedCoding = res.coding;
        appliedQuotation = res.quotation;
        previousCoding = res.previousCoding;
      } else if ((req.action === "approve" || req.action === "reassign") && confirmedCodeId && item.target) {
        const qid = "quotation_id" in item.target ? item.target.quotation_id : undefined;
        const inlineTarget = "inline_target" in item.target ? item.target.inline_target : undefined;
        const res = this.writeCodingSync(
          projectSlug,
          {
            source_id: item.source_id,
            quotation_id: qid,
            target: inlineTarget,
            code_ids: [confirmedCodeId],
            memo: req.rationale,
            reuse_existing_target: true,
          },
          true,
        );
        appliedCoding = res.coding;
        appliedQuotation = res.quotation;
        previousCoding = res.previousCoding;
      }

      const event: CalibrationEvent = {
        event_id: makeId("cal"),
        staging_id: item.staging_id,
        source_id: item.source_id,
        action: req.action,
        original_code_id: item.code_id ?? item.suggested_code_id ?? null,
        confirmed_code_id: confirmedCodeId,
        applied_coding_id: appliedCoding?.coding_id ?? null,
        rationale: req.rationale ?? null,
        created_at: nowIso(),
      };
      appendJsonlLineSync(this.calibrationPath(projectSlug), event);
      return {
        event,
        applied_coding: appliedCoding,
        applied_quotation: appliedQuotation,
        previous_coding: previousCoding,
      };
    });
  }

  /** Undo a staging decision cleanly by appending a `retract` event to `calibration.jsonl`. */
  async retractCalibration(projectSlug: string, stagingId: string): Promise<CalibrationEvent> {
    this.assertProjectExists(projectSlug);
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      const item = this.listStagingItems(projectSlug, { include_trashed: true }).find((s) => s.staging_id === stagingId);
      if (!item) throw new StoreError("NOT_FOUND", `Staging item not found: ${stagingId}`);

      const event: CalibrationEvent = {
        event_id: makeId("cal"),
        staging_id: stagingId,
        source_id: item.source_id,
        action: "retract",
        original_code_id: item.code_id ?? item.suggested_code_id ?? null,
        confirmed_code_id: null,
        applied_coding_id: item.latest_calibration?.applied_coding_id ?? null,
        rationale: "undo",
        created_at: nowIso(),
      };
      const applied = item.latest_calibration?.applied_exemplar;
      const files = new Map<string, string>();
      const edit = item.latest_calibration?.snapshot_edit;
      if (edit) {
        const quotes = this.listQuotations(projectSlug), codings = this.listCodings(projectSlug);
        const quote = quotes.find(q => q.quotation_id === edit.after.quotation_id);
        const index = codings.findIndex(c => c.coding_id === edit.applied.coding_id);
        if (!quote || !isDeepStrictEqual(codings[index], edit.applied))
          throw new StoreError("CONFLICT", "The approved snapshot coding changed.");
        checkExpected(quote, targetState(edit.after));
        applyTargetState(quote, targetState(edit.before));
        codings[index] = edit.previous;
        files.set(this.quotationsPath(projectSlug), jsonlText(quotes));
        files.set(this.codingsPath(projectSlug), jsonlText(codings));
      }
      if (applied) {
        const exemplars = this.readExemplars(projectSlug);
        const index = exemplars.findIndex((e) => e.exemplar_id === applied.exemplar_id);
        if (!isDeepStrictEqual(exemplars[index], applied)) {
          throw new StoreError("CONFLICT", "The approved Exemplar has changed.");
        }
        const previous = item.latest_calibration?.previous_exemplar;
        exemplars.splice(index, 1, ...(previous ? [previous] : []));
        files.set(this.exemplarsPath(projectSlug), jsonlText(exemplars));
      }
      return writeFileBatchSync(files, () => {
        appendJsonlLineSync(this.calibrationPath(projectSlug), event);
        return event;
      });
    });
  }

  /* ==================== EVALGEN CRITERIA & GRADES ==================== */

  getCriteria(projectSlug: string): CriteriaFile {
    const cPath = this.criteriaYamlPath(projectSlug);
    if (!fs.existsSync(cPath)) {
      return { version: 1, updated_at: nowIso(), criteria: [] };
    }
    return YAML.parse(fs.readFileSync(cPath, "utf8")) as CriteriaFile;
  }

  async upsertCriterion(
    projectSlug: string,
    input: {
      criterion_id?: string;
      title: string;
      description: string;
      eval_method: EvalMethod;
      linked_code_id?: string | null;
    },
  ): Promise<Criterion> {
    this.assertProjectExists(projectSlug);
    const trimmedTitle = input.title.trim();
    if (!trimmedTitle) throw new StoreError("INVALID_INPUT", "Criterion title cannot be empty.");
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      const file = this.getCriteria(projectSlug);
      const now = nowIso();
      let cr = input.criterion_id
        ? file.criteria.find((c) => c.criterion_id === input.criterion_id)
        : undefined;
      if (cr) {
        cr.title = trimmedTitle;
        cr.description = input.description;
        cr.eval_method = input.eval_method;
        if (input.linked_code_id !== undefined) cr.linked_code_id = input.linked_code_id;
        cr.updated_at = now;
      } else {
        cr = {
          criterion_id: input.criterion_id ?? makeId("crit"),
          title: trimmedTitle,
          description: input.description,
          eval_method: input.eval_method,
          linked_code_id: input.linked_code_id ?? null,
          created_at: now,
          updated_at: now,
        };
        file.criteria.push(cr);
      }
      file.updated_at = now;
      atomicWriteTextSync(this.criteriaYamlPath(projectSlug), YAML.stringify(file));
      return cr;
    });
  }

  async deleteCriterion(projectSlug: string, criterionId: string): Promise<boolean> {
    this.assertProjectExists(projectSlug);
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      const file = this.getCriteria(projectSlug);
      const before = file.criteria.length;
      file.criteria = file.criteria.filter((c) => c.criterion_id !== criterionId);
      if (file.criteria.length === before) return false;
      file.updated_at = nowIso();
      atomicWriteTextSync(this.criteriaYamlPath(projectSlug), YAML.stringify(file));
      return true;
    });
  }

  gradeCriterion(
    projectSlug: string,
    input: { criterion_id: string; source_id: string; grade: BinaryVerdict | null; note?: string | null },
  ): CriterionGradeEvent {
    this.assertProjectExists(projectSlug);
    const ev: CriterionGradeEvent = {
      grade_id: makeId("grd"),
      criterion_id: input.criterion_id,
      source_id: input.source_id,
      grade: input.grade,
      note: input.note ?? null,
      created_at: nowIso(),
    };
    appendJsonlLineSync(this.criteriaGradesPath(projectSlug), ev);
    return ev;
  }

  /* ==================== PROJECTIONS, STATS, DRIFT, POLL & REINDEX ==================== */

  buildTurnOutline(
    blocks: readonly NormalizedBlock[],
    quotations: readonly Quotation[] = [],
    codings: readonly Coding[] = [],
    codebook: CodebookFile = { version: 1, updated_at: "", codes: [] },
    resolvedStaging: readonly ResolvedStagingItem[] = [],
  ): TurnOutlineEntry[] {
    return projectTurnOutline(blocks, quotations, codings, codebook, resolvedStaging);
  }

  getSourceAnnotations(
    projectSlug: string,
    sourceId: string,
    blocks?: readonly NormalizedBlock[],
  ): SourceAnnotationsDto {
    const meta = this.getSourceMeta(projectSlug, sourceId);
    const quotations = this.listQuotations(projectSlug, sourceId);
    const codings = this.listCodings(projectSlug, sourceId);
    const staging = this.listStagingItems(projectSlug, { source_id: sourceId });
    const gradeEvents = readJsonlSync<CriterionGradeEvent>(this.criteriaGradesPath(projectSlug)).items;
    const gradesBySource = resolveCriteriaGrades(gradeEvents);

    const needsBlocks = quotations.some((quote) => quote.target.kind !== "whole_source");
    const blockMap = !needsBlocks ? new Map<string, NormalizedBlock>()
      : blocks ? new Map(blocks.map((block) => [block.block_id, block]))
        : this.loadBlocksCached(projectSlug, sourceId).byId;
    const anchoredQuotations: AnchoredQuotationDto[] = quotations.map((quote) => ({
      ...quote, ...resolveQuotationEvidence(quote, blockMap),
    }));

    return {
      meta,
      quotations: anchoredQuotations,
      codings,
      staging,
      criteria_grades: gradesBySource.get(sourceId) ?? {},
    };
  }

  getSourceDetail(projectSlug: string, sourceId: string): SourceDetailDto {
    const { blocks } = this.loadBlocksCached(projectSlug, sourceId);
    const annotations = this.getSourceAnnotations(projectSlug, sourceId, blocks);
    const { quotations, codings, staging } = annotations;
    return {
      ...annotations,
      blocks: blocks.slice(),
      turn_outline: projectTurnOutline(blocks, quotations, codings, this.getCodebook(projectSlug), staging),
      outlier_flags: computeOutlierFlags(computeBlockTotals(blocks), this.index.getProjectMetricPopulation(projectSlug)),
    };
  }

  getProjectSummary(projectSlug: string, opts: { include_trashed?: boolean } = {}): ProjectSummaryDto {
    const project = this.assertProjectExists(projectSlug);
    const metas = this.listSourceMetas(projectSlug, opts);
    const codings = this.listCodings(projectSlug);
    const resolvedStaging = this.listStagingItems(projectSlug, opts);
    const codebook = this.getCodebook(projectSlug);

    const activeCodes = codebook.codes.filter((c) => !c.merged_into);
    const needsReviewCodeIds = new Set(
      activeCodes.filter((c) => c.needs_review).map((c) => c.code_id),
    );

    const codingCountBySource = new Map<string, number>();
    const tagged = new Map<string, number>();
    const sourcesWithNeedsReviewCode = new Set<string>();
    for (const c of codings) {
      if (c.code_ids.length) tagged.set(c.source_id, (tagged.get(c.source_id) ?? 0) + 1);
      codingCountBySource.set(c.source_id, (codingCountBySource.get(c.source_id) ?? 0) + 1);
      if (c.code_ids.some((id) => needsReviewCodeIds.has(id))) {
        sourcesWithNeedsReviewCode.add(c.source_id);
      }
    }

    const pendingAiBySource = new Map<string, number>();
    for (const s of resolvedStaging) {
      if (s.status === "pending") {
        pendingAiBySource.set(s.source_id, (pendingAiBySource.get(s.source_id) ?? 0) + 1);
      }
    }

    let unreviewed = 0;
    let inProgress = 0;
    let reviewed = 0;
    let deferred = 0;
    let humanCoded = 0;
    let totalPending = 0;

    const sources: SourceListItemDto[] = metas.map((m) => {
      if (m.review_state === "reviewed") reviewed++;
      else if (m.review_state === "deferred") deferred++;
      else if (m.review_state === "in_progress") inProgress++;
      else unreviewed++;

      const cc = codingCountBySource.get(m.source_id) ?? 0;
      if (tagged.has(m.source_id)) {
        humanCoded++;
      }
      const pendingAi = pendingAiBySource.get(m.source_id) ?? 0;
      totalPending += pendingAi;

      const needsDriftRereview = sourcesWithNeedsReviewCode.has(m.source_id);

      return {
        source_id: m.source_id,
        project_slug: m.project_slug,
        title: m.title,
        harness: m.harness,
        ...(m.content_kind ? { content_kind: m.content_kind } : {}),
        ...(typeof m.fields?.group === "string" && m.fields.group.trim()
          ? { group: m.fields.group.trim() }
          : { group: null }),
        primary_model: m.primary_model,
        review_state: m.review_state,
        ...(m.trashed_at !== undefined && { trashed_at: m.trashed_at }),
        verdict: m.verdict,
        turn_count: m.turn_count,
        block_count: m.block_count,
        coding_count: cc,
        coded_segment_count: tagged.get(m.source_id) ?? 0,
        pending_ai_count: pendingAi,
        needs_drift_rereview: needsDriftRereview,
        updated_at: m.updated_at,
      };
    });

    const progress: ProjectProgressSummary = {
      total: metas.length,
      unreviewed,
      in_progress: inProgress,
      reviewed,
      deferred,
      human_coded_sources: humanCoded,
      pending_staging: totalPending,
    };

    return { project, progress, sources };
  }

  getCalibrationStats(projectSlug: string): CalibrationStatsDto {
    this.assertProjectExists(projectSlug);
    const resolved = this.listStagingItems(projectSlug);
    const metas = this.listSourceMetas(projectSlug);
    const active = new Set(metas.map((m) => m.source_id));
    const criteria = this.getCriteria(projectSlug).criteria;
    const grades = readJsonlSync<CriterionGradeEvent>(this.criteriaGradesPath(projectSlug)).items
      .filter((grade) => active.has(grade.source_id));
    return computeCalibrationStats(projectSlug, resolved, metas, criteria, grades);
  }

  getDriftContext(projectSlug: string, codeId: string): DriftContextDto {
    this.assertProjectExists(projectSlug);
    const codebook = this.getCodebook(projectSlug);
    const code = codebook.codes.find((c) => c.code_id === codeId);
    if (!code) throw new StoreError("NOT_FOUND", `Code not found: ${codeId}`);

    const metas = this.listSourceMetas(projectSlug);
    const metaById = new Map(metas.map((m) => [m.source_id, m]));
    const quotations = this.listQuotations(projectSlug);
    const quotById = new Map(quotations.map((q) => [q.quotation_id, q]));
    const codings = this.listCodings(projectSlug);

    const positive_examples: DriftContextDto["positive_examples"] = [];
    const codedSourceIds = new Set<string>();
    const blocksBySource = new Map<string, Map<string, NormalizedBlock>>();

    for (const c of codings) {
      if (!c.code_ids.includes(codeId) || !metaById.has(c.source_id)) continue;
      codedSourceIds.add(c.source_id);
      const q = quotById.get(c.quotation_id);
      const m = metaById.get(c.source_id);
      let excerpt = m?.title ?? c.source_id;
      if (q?.target.kind === "pdf_region") excerpt = q.target.excerpt || "PDF p." + q.target.page_number;
      else if (q?.target.kind === "text_span") {
        excerpt = q.target.exact;
      } else if (q?.target.kind === "multi_span") {
        excerpt = q.target.segments.map((s) => s.exact).join(" … ").slice(0, 240);
      } else if (q?.target.kind === "block_range") {
        let map = blocksBySource.get(c.source_id);
        if (!map) {
          map = this.loadBlocksCached(projectSlug, c.source_id).byId;
          blocksBySource.set(c.source_id, map);
        }
        const startBlk = map.get(q.target.start_block_id);
        if (startBlk) excerpt = startBlk.content.slice(0, 240);
      }
      positive_examples.push({
        source_id: c.source_id,
        source_title: m?.title ?? c.source_id,
        quotation_id: c.quotation_id,
        excerpt,
        memo: c.memo,
      });
    }

    const dismissed = this.listStagingItems(projectSlug, { status: "dismissed" });
    const dismissed_noise_notes = dismissed.map((d) => ({
      staging_id: d.staging_id,
      rationale: d.rationale,
      dismiss_reason: d.latest_calibration?.rationale ?? "",
    }));

    const candidate_rereview_sources = metas
      .filter(m => code.needs_review && codedSourceIds.has(m.source_id))
      .map((m) => ({
        source_id: m.source_id,
        title: m.title,
        reviewed_at: m.reviewed_at ?? null,
      }));

    return {
      project_slug: projectSlug,
      code,
      positive_examples,
      dismissed_noise_notes,
      candidate_rereview_sources,
    };
  }

  /**
   * Lightweight stat-based etag across watched project files and optional focused source (O(1)).
   * Exposes a separate `blocks_etag` so the UI knows whether to light-refresh `/annotations`
   * or reload `/sources/:id` when a session grows.
   */
  getPollCursor(projectSlug: string, sourceId?: string): PollCursorDto {
    this.assertProjectExists(projectSlug);
    const watched: Array<{ label: string; filePath: string }> = [
      { label: "codebook.yaml", filePath: this.codebookYamlPath(projectSlug) },
      { label: "criteria.yaml", filePath: this.criteriaYamlPath(projectSlug) },
      { label: "criteria-grades.jsonl", filePath: this.criteriaGradesPath(projectSlug) },
      { label: "quotations.jsonl", filePath: this.quotationsPath(projectSlug) },
      { label: "codings.jsonl", filePath: this.codingsPath(projectSlug) },
      { label: "staging.jsonl", filePath: this.stagingPath(projectSlug) },
      { label: "calibration.jsonl", filePath: this.calibrationPath(projectSlug) },
      { label: "exemplars.jsonl", filePath: this.exemplarsPath(projectSlug) },
      { label: "memos", filePath: this.memosDir(projectSlug) },
      { label: "sources", filePath: this.sourcesDir(projectSlug) },
      { label: "snapshots", filePath: this.snapshotsDir(projectSlug) },
    ];
    for (const memoFile of memoFiles(this.memosDir(projectSlug))) {
      watched.push({ label: `memos/${path.basename(memoFile)}`, filePath: memoFile });
    }
    if (sourceId) {
      watched.push(
        { label: `sources/${sourceId}/meta.json`, filePath: this.sourceMetaPath(projectSlug, sourceId) },
        { label: `sources/${sourceId}/blocks.jsonl`, filePath: this.sourceBlocksPath(projectSlug, sourceId) },
      );
    }

    const h = crypto.createHash("sha1");
    const present: string[] = [];
    let blocksEtag: string | null = null;
    for (const item of watched) {
      const st = fs.statSync(item.filePath, { throwIfNoEntry: false });
      if (st) {
        const stamp = `${item.label}:${st.size}:${st.mtimeMs};`;
        h.update(stamp);
        present.push(item.label);
        if (sourceId && item.label === `sources/${sourceId}/blocks.jsonl`) {
          blocksEtag = crypto.createHash("sha1").update(stamp).digest("hex").slice(0, 12);
        }
      }
    }
    return {
      project_slug: projectSlug,
      etag: h.digest("hex").slice(0, 16),
      blocks_etag: blocksEtag,
      updated_at: nowIso(),
      watched_files: present,
    };
  }

  search(
    query: string,
    opts: { project_slug?: string; role?: string; limit?: number } = {},
  ): SearchHitDto[] {
    const active = new Map<string, boolean>();
    return this.index.search(query, opts).filter(({ project_slug, source_id }) => {
      // Another machine may have trashed the Source since this local index was built.
      const file = this.sourceMetaPath(project_slug, source_id);
      const cached = active.get(file);
      if (cached !== undefined) return cached;
      let isActive: boolean;
      try {
        isActive = !this.getSourceMeta(project_slug, source_id).trashed_at;
      } catch (error) {
        if (!(error instanceof StoreError && error.code === "NOT_FOUND") &&
            (error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
        isActive = false;
      }
      active.set(file, isActive);
      return isActive;
    });
  }

  /** Rebuild the entire local SQLite FTS5 & P90 index strictly from plain files on disk. */
  reindex(): ReindexReport {
    const warnings: string[] = [];
    const conflict_files = detectOneDriveConflictFiles(this.dataRoot);
    const projects = this.listProjects();
    let totalSources = 0;

    this.index.runInTransaction(() => {
      this.index.clearAll();
      for (const p of projects) {
        for (const file of [
          this.quotationsPath(p.slug),
          this.codingsPath(p.slug),
          this.stagingPath(p.slug),
          this.calibrationPath(p.slug),
          this.criteriaGradesPath(p.slug),
          this.exemplarsPath(p.slug),
          this.importedMarksPath(p.slug),
        ]) {
          warnings.push(...readJsonlSync(file).warnings);
        }

        const metas = this.listSourceMetas(p.slug);
        for (const m of metas) {
          const { items: blocks, warnings: bw } = readJsonlSync<NormalizedBlock>(
            this.sourceBlocksPath(p.slug, m.source_id),
          );
          warnings.push(...bw);
          this.index.indexSource(m, blocks, true);
          totalSources++;
        }
        for (const file of memoFiles(this.memosDir(p.slug))) {
          let memo: AnalyticalMemo;
          try {
            memo = readMemoFile(file, true);
          } catch (error) {
            warnings.push(`${p.slug}/memos/${path.basename(file)}: ${String(error)}`);
            continue;
          }
          this.index.indexMemo(p.slug, memo, true);
        }
      }
    });

    return {
      projects: projects.length,
      sources: totalSources,
      warnings,
      conflict_files,
    };
  }

  /* ==================== LIGHTWEIGHT QDA VERSION SNAPSHOTS ==================== */

  private static readonly SNAPSHOT_FILES = [
    "codebook.yaml",
    "criteria.yaml",
    "criteria-grades.jsonl",
    path.join("annotations", "quotations.jsonl"),
    path.join("annotations", "codings.jsonl"),
    path.join("annotations", "staging.jsonl"),
    path.join("annotations", "calibration.jsonl"),
    path.join("annotations", "exemplars.jsonl"),
  ] as const;

  private readSnapshotMeta(projectSlug: string, snapshotId: string): SnapshotMeta {
    const metaPath = path.join(this.snapshotDir(projectSlug, snapshotId), "snapshot.json");
    if (!fs.existsSync(metaPath)) {
      throw new StoreError("NOT_FOUND", `Snapshot not found: ${projectSlug}/${snapshotId}`);
    }
    return JSON.parse(fs.readFileSync(metaPath, "utf8")) as SnapshotMeta;
  }

  private saveSnapshotSync(
    projectSlug: string,
    input: {
      name: string;
      note?: string;
      auto?: boolean;
      migration_rollback?: SnapshotMeta["migration_rollback"];
    },
  ): SnapshotMeta {
    const trimmed = input.name.trim();
    if (!trimmed) throw new StoreError("INVALID_INPUT", "Snapshot name cannot be empty.");
    const now = nowIso();
    const stamp = now.replace(/[-:]/g, "").replace(/\..+$/, "").replace("T", "-");
    const slugPart = trimmed
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32);
    const suffix = crypto.randomBytes(2).toString("hex");
    const snapshotId = `${stamp}-${slugPart || "snap"}-${suffix}`;
    const snapDir = this.snapshotDir(projectSlug, snapshotId);
    fs.mkdirSync(path.join(snapDir, "annotations"), { recursive: true });

    const pDir = this.projectDir(projectSlug);
    for (const rel of WorkspaceStore.SNAPSHOT_FILES) {
      const src = path.join(pDir, rel);
      const dst = path.join(snapDir, rel);
      if (fs.existsSync(src)) {
        atomicWriteTextSync(dst, fs.readFileSync(src, "utf8"));
      }
    }
    for (const file of memoFiles(this.memosDir(projectSlug))) {
      atomicWriteTextSync(path.join(snapDir, path.relative(pDir, file)), fs.readFileSync(file, "utf8"));
    }

    const meta: SnapshotMeta = {
      snapshot_id: snapshotId,
      project_slug: projectSlug,
      name: trimmed,
      note: input.note?.trim() ?? "",
      auto: Boolean(input.auto),
      created_at: now,
      source_count: this.listSourceMetas(projectSlug, { include_trashed: true }).length,
      code_count: this.getCodebook(projectSlug).codes.filter((c) => !c.merged_into).length,
      coding_count: this.listCodings(projectSlug).length,
      staging_count: this.listStagingItems(projectSlug, { status: "pending", include_trashed: true }).length,
      ...(input.migration_rollback ? { migration_rollback: input.migration_rollback } : {}),
    };
    atomicWriteTextSync(path.join(snapDir, "snapshot.json"), JSON.stringify(meta, null, 2) + "\n");
    return meta;
  }

  listSnapshots(projectSlug: string): SnapshotMeta[] {
    this.assertProjectExists(projectSlug);
    const root = this.snapshotsDir(projectSlug);
    if (!fs.existsSync(root)) return [];
    const list: SnapshotMeta[] = [];
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const metaPath = path.join(root, entry.name, "snapshot.json");
      if (!fs.existsSync(metaPath)) continue;
      list.push(JSON.parse(fs.readFileSync(metaPath, "utf8")) as SnapshotMeta);
    }
    return list.sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  async saveSnapshot(
    projectSlug: string,
    input: { name: string; note?: string; auto?: boolean },
  ): Promise<SnapshotMeta> {
    this.assertProjectExists(projectSlug);
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () =>
      this.saveSnapshotSync(projectSlug, input),
    );
  }

  /**
   * Restore a project's codebook, criteria, and annotations from a snapshot.
   * Always creates an automatic backup snapshot of the current workspace first so no work is lost.
   */
  async restoreSnapshot(
    projectSlug: string,
    snapshotId: string,
    opts: { also_restore_trashed_sources?: string[] } = {},
  ): Promise<RestoreSnapshotResult> {
    this.assertProjectExists(projectSlug);
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      const target = this.readSnapshotMeta(projectSlug, snapshotId);
      const state = this.loadStateFromSnapshotOrLive(projectSlug, snapshotId);
      const sourceMetas = this.listSourceMetas(projectSlug, { include_trashed: true });
      const byId = new Map(sourceMetas.map((meta) => [meta.source_id, meta]));
      const restoreIds = new Set(opts.also_restore_trashed_sources ?? []);
      const rollback = target.migration_rollback;
      const now = nowIso();
      const revived: SourceMeta[] = [];
      const trashedOnRollback: SourceMeta[] = [];
      for (const meta of sourceMetas) {
        if (rollback && meta.source_id === rollback.old_source_id) {
          const desiredTrashedAt = rollback.old_trashed_at ?? null;
          if ((meta.trashed_at ?? null) !== desiredTrashedAt) {
            if (desiredTrashedAt === null) {
              revived.push({ ...meta, trashed_at: null, updated_at: now });
            } else {
              trashedOnRollback.push({ ...meta, trashed_at: desiredTrashedAt, updated_at: now });
            }
          }
          continue;
        }
        if (rollback && meta.source_id === rollback.new_source_id) {
          if (!meta.trashed_at) {
            trashedOnRollback.push({ ...meta, trashed_at: now, updated_at: now });
          }
          continue;
        }
        if (meta.trashed_at && restoreIds.has(meta.source_id)) {
          revived.push({ ...meta, trashed_at: null, updated_at: now });
        }
      }
      const revivedIds = new Set(revived.map((meta) => meta.source_id));
      const trashedIds = new Set(trashedOnRollback.map((meta) => meta.source_id));
      const referencedIds = new Set(
        [...state.quotations, ...state.codings, ...state.exemplars].map((item) => item.source_id),
      );
      const backup = this.saveSnapshotSync(projectSlug, {
        name: `before-restore-${target.name}`,
        note: `Automatic safety backup before restoring snapshot ${snapshotId}`,
        auto: true,
        ...(rollback
          ? {
              migration_rollback: {
                old_source_id: rollback.new_source_id,
                new_source_id: rollback.old_source_id,
                old_trashed_at: byId.get(rollback.new_source_id)?.trashed_at ?? null,
              },
            }
          : {}),
      });

      const snapDir = this.snapshotDir(projectSlug, snapshotId);
      const pDir = this.projectDir(projectSlug);
      const files = new Map<string, string | null>();
      for (const rel of WorkspaceStore.SNAPSHOT_FILES) {
        const src = path.join(snapDir, rel);
        const dst = path.join(pDir, rel);
        if (fs.existsSync(src)) {
          const content = fs.readFileSync(src, "utf8");
          files.set(dst, content);
          if (path.basename(rel) === "staging.jsonl") {
            for (const entry of readJsonlSync<{ source_id: string }>(src).items) referencedIds.add(entry.source_id);
          }
        } else if (fs.existsSync(dst)) {
          files.set(dst, rel.endsWith(".jsonl") ? "" : null);
        }
      }
      for (const file of memoFiles(this.memosDir(projectSlug))) files.set(file, null);
      for (const file of memoFiles(path.join(snapDir, "memos"))) {
        files.set(path.join(pDir, path.relative(snapDir, file)), fs.readFileSync(file, "utf8"));
      }
      const ledgerPath = this.importedMarksPath(projectSlug);
      const ledger = readJsonlSync<ImportedMarkKey>(ledgerPath).items;
      const ledgerSize = ledger.length;
      const originKey = (mark: ImportedMarkKey) => JSON.stringify([mark.source_id, mark.origin_mark_id]);
      const seen = new Set(ledger.map(originKey));
      for (const quote of [...this.listQuotations(projectSlug), ...state.quotations]) {
        if (!quote.origin_mark_id || !byId.has(quote.source_id)) continue;
        const mark = { source_id: quote.source_id, origin_mark_id: quote.origin_mark_id };
        const key = originKey(mark);
        if (seen.has(key)) continue;
        seen.add(key);
        ledger.push(mark);
      }
      if (ledger.length !== ledgerSize) files.set(ledgerPath, jsonlText(ledger));
      for (const meta of revived) {
        files.set(this.sourceMetaPath(projectSlug, meta.source_id), JSON.stringify(meta, null, 2) + "\n");
      }
      for (const meta of trashedOnRollback) {
        files.set(this.sourceMetaPath(projectSlug, meta.source_id), JSON.stringify(meta, null, 2) + "\n");
      }
      writeFileBatchSync(files, () => this.index.runInTransaction(() => {
        this.index.replaceProjectMemos(projectSlug, this.listMemos(projectSlug), true);
        for (const meta of revived) this.index.indexSource(meta, this.getSourceBlocks(projectSlug, meta.source_id), true);
        for (const meta of trashedOnRollback) this.index.deleteSource(projectSlug, meta.source_id);
      }));
      const ids = [...referencedIds].sort();
      return {
        restored: target, backup,
        trashed_referenced_sources: ids.filter(
          (id) => (Boolean(byId.get(id)?.trashed_at) || trashedIds.has(id)) && !revivedIds.has(id),
        ),
        deleted_referenced_sources: ids.filter((id) => !byId.has(id)),
      };
    });
  }

  private loadStateFromSnapshotOrLive(projectSlug: string, id: string) {
    if (id === "current") {
      return {
        codes: this.getCodebook(projectSlug).codes,
        quotations: this.listQuotations(projectSlug),
        codings: this.listCodings(projectSlug),
        memos: this.listMemos(projectSlug),
        exemplars: this.readExemplars(projectSlug),
      };
    }
    this.readSnapshotMeta(projectSlug, id);
    const snapDir = this.snapshotDir(projectSlug, id);
    const cbPath = path.join(snapDir, "codebook.yaml");
    const cb: CodebookFile = fs.existsSync(cbPath)
      ? (YAML.parse(fs.readFileSync(cbPath, "utf8")) as CodebookFile)
      : { version: 1, updated_at: "", codes: [] };
    return {
      codes: cb.codes,
      quotations: readJsonlSync<Quotation>(path.join(snapDir, "annotations", "quotations.jsonl")).items,
      codings: readJsonlSync<Coding>(path.join(snapDir, "annotations", "codings.jsonl")).items,
      memos: memoFiles(path.join(snapDir, "memos")).map((file) => readMemoFile(file)),
      exemplars: readJsonlSync<CodeExemplar>(path.join(snapDir, "annotations", "exemplars.jsonl")).items,
    };
  }

  diffSnapshots(projectSlug: string, fromId: string, toId = "current"): SnapshotDiffDto {
    this.assertProjectExists(projectSlug);
    const fromState = this.loadStateFromSnapshotOrLive(projectSlug, fromId);
    const toState = this.loadStateFromSnapshotOrLive(projectSlug, toId);
    return computeSnapshotDiff({
      project_slug: projectSlug,
      from_snapshot_id: fromId,
      to_snapshot_id: toId,
      from_codes: fromState.codes,
      to_codes: toState.codes,
      from_codings: fromState.codings,
      to_codings: toState.codings,
      from_quotations: fromState.quotations,
      to_quotations: toState.quotations,
      from_memos: fromState.memos,
      to_memos: toState.memos,
      from_exemplars: fromState.exemplars,
      to_exemplars: toState.exemplars,
      source_metas: this.listSourceMetas(projectSlug, { include_trashed: true }),
    });
  }

  /**
   * Cherry-pick a subset of codes/sources from a snapshot into the live workspace.
   * Non-conflicting annotations merge losslessly; conflicting edits on the same quotation
   * default to staging a `merge_conflict` item for human review.
   */
  async importFromSnapshot(
    projectSlug: string,
    req: ImportSnapshotRequest,
  ): Promise<ImportSnapshotResult> {
    this.assertProjectExists(projectSlug);
    const policy = req.conflict_policy ?? "stage";
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      const snapshot = this.readSnapshotMeta(projectSlug, req.snapshot_id);
      const snapState = this.loadStateFromSnapshotOrLive(projectSlug, req.snapshot_id);
      const backup = this.saveSnapshotSync(projectSlug, {
        name: `before-import-${snapshot.name}`,
        note: `Automatic safety backup before importing from snapshot ${req.snapshot_id}`,
        auto: true,
      });

      const snapCodeById = new Map(snapState.codes.map((c) => [c.code_id, c]));
      const snapQuotById = new Map(snapState.quotations.map((q) => [q.quotation_id, q]));

      // Expand requested code_ids to include descendants so selecting a parent branch works naturally
      let allowedCodeIds: Set<string> | null = null;
      if (req.code_ids && req.code_ids.length > 0) {
        allowedCodeIds = new Set(req.code_ids);
        let grew = true;
        while (grew) {
          grew = false;
          for (const c of snapState.codes) {
            if (c.parent_id && allowedCodeIds.has(c.parent_id) && !allowedCodeIds.has(c.code_id)) {
              allowedCodeIds.add(c.code_id);
              grew = true;
            }
          }
        }
      }
      const allowedSourceIds =
        req.source_ids && req.source_ids.length > 0 ? new Set(req.source_ids) : null;

      const selectedCodings = snapState.codings.filter((c) => {
        if (allowedSourceIds && !allowedSourceIds.has(c.source_id)) return false;
        if (allowedCodeIds && !c.code_ids.some((id) => allowedCodeIds!.has(id))) return false;
        return true;
      });

      const selectedExemplars = snapState.exemplars.filter((item) =>
        (!allowedSourceIds || allowedSourceIds.has(item.source_id)) &&
        (!allowedCodeIds || allowedCodeIds.has(item.code_id)));
      const neededCodeIds = new Set<string>();
      const includeCode = (id: string) => {
        for (let cur: string | null = id; cur && !neededCodeIds.has(cur); cur = snapCodeById.get(cur)?.parent_id ?? null) {
          neededCodeIds.add(cur);
        }
      };
      for (const id of allowedCodeIds ?? []) includeCode(id);
      for (const coding of selectedCodings) {
        for (const id of coding.code_ids) if (!allowedCodeIds || allowedCodeIds.has(id)) includeCode(id);
      }
      for (const item of selectedExemplars) includeCode(item.code_id);
      if (!allowedCodeIds && !allowedSourceIds) {
        for (const memo of snapState.memos) if (memo.code_id) includeCode(memo.code_id);
      }

      // Resolve all identities before copying children: snapshot order need not be parent-first.
      const liveCb = this.getCodebook(projectSlug);
      const byGuid = codesByGuid(liveCb.codes);
      const liveById = new Map(liveCb.codes.map((code) => [code.code_id, code]));
      const mapped = new Map<string, string>();
      const additions: CodeNode[] = [];
      for (const id of neededCodeIds) {
        const code = snapCodeById.get(id);
        if (!code) continue;
        let match = liveById.get(id) ?? byGuid.get(codeGuid(code));
        if (!match) {
          match = { ...code };
          additions.push(match);
          byGuid.set(codeGuid(match), match);
          liveById.set(id, match);
        }
        const visited = new Set<string>();
        while (match.merged_into && !visited.has(match.code_id)) {
          visited.add(match.code_id);
          const next = liveById.get(match.merged_into);
          if (!next) break;
          match = next;
        }
        mapped.set(id, match.code_id);
      }
      const localId = (id: string) => mapped.get(id) ?? id;
      const localScope = allowedCodeIds && new Set([...allowedCodeIds].map(localId));
      for (const node of additions) {
        if (node.parent_id) node.parent_id = localId(node.parent_id);
        if (node.merged_into) node.merged_into = localId(node.merged_into);
        liveCb.codes.push(node);
      }

      const liveQuotations = readJsonlSync<Quotation>(this.quotationsPath(projectSlug)).items;
      const liveCodings = readJsonlSync<Coding>(this.codingsPath(projectSlug)).items;
      const now = nowIso();

      let importedCodings = 0;
      let overwrittenCodings = 0;
      let skippedIdentical = 0;
      let skippedConflicts = 0;
      const conflicts: StagingItem[] = [];
      const quoteIds = new Map<string, string>();
      let quotationsDirty = false;
      const resolveQuote = (quote: Quotation) => {
        let current = liveQuotations.find((q) => q.quotation_id === quote.quotation_id) ??
          liveQuotations.find((q) => q.source_id === quote.source_id && targetsEqual(q.target, quote.target));
        if (!current) {
          current = { ...quote };
          liveQuotations.push(current);
          quotationsDirty = true;
        }
        quoteIds.set(quote.quotation_id, current.quotation_id);
        return current;
      };
      let codingsDirty = false;

      for (const snapCod of selectedCodings) {
        const snapQuot = snapQuotById.get(snapCod.quotation_id);
        if (!snapQuot) continue;

        const filteredCodeIds = [...new Set(snapCod.code_ids
          .filter((id) => !allowedCodeIds || allowedCodeIds.has(id)).map(localId))];

        const liveQuot = resolveQuote(snapQuot);
        const existingCod = liveCodings.find(
          (c) => c.source_id === snapCod.source_id && c.quotation_id === liveQuot.quotation_id,
        );
        if (!existingCod) {
          assertCodable(liveCb.codes, filteredCodeIds);
          liveCodings.push({
            ...snapCod,
            quotation_id: liveQuot.quotation_id,
            code_ids: filteredCodeIds,
            updated_at: now,
          });
          codingsDirty = true;
          importedCodings++;
          continue;
        }

        // When importing a scoped `--codes` subset, compare and merge only within that scope
        // so existing codes outside the selected subset are never treated as conflicts or dropped.
        const existingInScope = localScope
          ? existingCod.code_ids.filter((id) => localScope.has(id))
          : existingCod.code_ids;
        const existingOutOfScope = localScope
          ? existingCod.code_ids.filter((id) => !localScope.has(id))
          : [];
        const mergedCodeIds = Array.from(new Set([...existingOutOfScope, ...filteredCodeIds]));
        const targetMemo = allowedCodeIds && existingCod.memo ? existingCod.memo : snapCod.memo;
        const targetSame = isDeepStrictEqual(targetState(liveQuot), targetState(snapQuot));
        const identical =
          targetSame && sameStringSet(existingInScope, filteredCodeIds) && existingCod.memo === targetMemo;
        if (identical) {
          skippedIdentical++;
          continue;
        }

        if (policy === "skip") {
          skippedConflicts++;
          continue;
        }
        if (policy === "overwrite") {
          assertCodable(liveCb.codes, filteredCodeIds);
          if (!targetSame) {
            applyTargetState(liveQuot, targetState(snapQuot));
            quotationsDirty = true;
          }
          existingCod.code_ids = mergedCodeIds;
          existingCod.memo = targetMemo;
          existingCod.fields = mergeOpenFields(existingCod.fields, snapCod.fields);
          existingCod.updated_at = now;
          codingsDirty = true;
          overwrittenCodings++;
          continue;
        }

        // Default "stage": surface the conflict in staging.jsonl without overwriting human work
        const stagingItem: StagingItem = {
          staging_id: makeId("stg"),
          source_id: snapCod.source_id,
          kind: "merge_conflict",
          agent: "snapshot-import",
          target: { quotation_id: liveQuot.quotation_id },
          suggested_code_id: mergedCodeIds[0] ?? null,
          suggested_code_name: null,
          rationale: `Snapshot "${snapshot.name}" (${snapshot.snapshot_id}) has different ${targetSame ? "coding/memo" : "quotation target/coding"} for this quotation.`,
          created_at: now,
          fields: {
            from_snapshot_id: snapshot.snapshot_id,
            from_snapshot_name: snapshot.name,
            incoming_code_ids: mergedCodeIds,
            incoming_memo: targetMemo,
            incoming_fields: snapCod.fields,
            expected_state: targetState(liveQuot),
            incoming_state: targetState(snapQuot),
            existing_coding: existingCod,
            existing_code_ids: existingCod.code_ids,
            existing_memo: existingCod.memo,
            ...(!targetSame
              ? { incoming_target: snapQuot.target, existing_target: liveQuot.target }
              : {}),
          },
        };
        conflicts.push(stagingItem);
      }

      const files = new Map<string, string>();
      const exemplars = this.readExemplars(projectSlug);
      const initialCount = exemplars.length;
      for (const item of selectedExemplars) {
        const code_id = localId(item.code_id);
        const quote = snapQuotById.get(item.quotation_id);
        if (!quote) continue;
        if (exemplars.some((e) => e.exemplar_id === item.exemplar_id)) continue;
        const { quotation_id } = resolveQuote(quote);
        if (exemplars.some((e) => e.code_id === code_id && e.quotation_id === quotation_id)) continue;
        exemplars.push({ ...item, code_id, quotation_id });
      }
      const importedExemplars = exemplars.length - initialCount;
      if (importedExemplars) files.set(this.exemplarsPath(projectSlug), jsonlText(exemplars));
      const existingMemos = new Set(this.listMemos(projectSlug).map((memo) => memo.memo_id));
      let importedMemos = 0;
      for (const memo of snapState.memos) {
        if (existingMemos.has(memo.memo_id)) continue;
        if (memo.code_id && !neededCodeIds.has(memo.code_id)) continue;
        const references = quotedIds(memo.markdown);
        // A Free Memo may be the only remaining reference after a Coding was removed.
        if (!allowedCodeIds) {
          for (const id of references) {
            const quote = snapQuotById.get(id);
            if (quote && (!allowedSourceIds || allowedSourceIds.has(quote.source_id))) resolveQuote(quote);
          }
        }
        const linked = references.some((id) => quoteIds.has(id));
        if (!memo.code_id && (allowedCodeIds || allowedSourceIds) && !linked) continue;
        const markdown = memo.markdown.replace(/\[\[quote:([a-zA-Z0-9_-]+)\]\]/g,
          (original, id: string) => quoteIds.has(id) ? "[[quote:" + quoteIds.get(id) + "]]" : original);
        files.set(this.memoPath(projectSlug, memo.memo_id), serializeMemo({
          ...memo, code_id: memo.code_id ? localId(memo.code_id) : null, markdown,
        }));
        importedMemos++;
      }
      if (additions.length) files.set(this.codebookYamlPath(projectSlug), YAML.stringify({ ...liveCb, updated_at: now }));
      if (quotationsDirty) files.set(this.quotationsPath(projectSlug), jsonlText(liveQuotations));
      if (codingsDirty) files.set(this.codingsPath(projectSlug), jsonlText(liveCodings));
      writeFileBatchSync(files, () => this.index.runInTransaction(() => {
        if (importedMemos) this.index.replaceProjectMemos(projectSlug, this.listMemos(projectSlug), true);
        if (conflicts.length) fs.appendFileSync(this.stagingPath(projectSlug), jsonlText(conflicts));
      }));

      return {
        snapshot,
        backup,
        imported_codes: additions.length,
        imported_memos: importedMemos,
        imported_exemplars: importedExemplars,
        imported_codings: importedCodings,
        overwritten_codings: overwrittenCodings,
        skipped_identical: skippedIdentical,
        skipped_conflicts: skippedConflicts,
        staged_conflicts: conflicts.length,
      };
    });
  }
}
