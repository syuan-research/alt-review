import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";
import { reanchorTextSpan } from "./anchoring.js";
import {
  computeCalibrationStats,
  computeOutlierFlags,
  resolveCriteriaGrades,
  resolveStagingItems,
} from "./calibration.js";
import type {
  AnchoredQuotationDto,
  CalibrationStatsDto,
  DecideStagingRequest,
  DecideStagingResponse,
  DriftContextDto,
  ImportSnapshotRequest,
  ImportSnapshotResult,
  MergeCodeRequest,
  PollCursorDto,
  ProjectProgressSummary,
  ProjectSummaryDto,
  RestoreCodingRequest,
  SearchHitDto,
  SnapshotDiffDto,
  SourceAnnotationsDto,
  SourceDetailDto,
  SourceListItemDto,
  SplitCodeRequest,
  UpdateSourceStateRequest,
  UpsertCodingRequest,
} from "./dto.js";
import { StoreError } from "./errors.js";
import {
  SerializedWriteQueue,
  appendJsonlLineSync,
  atomicWriteTextSync,
  detectOneDriveConflictFiles,
  mergeOpenFields,
  readJsonlSync,
  writeJsonlAtomicSync,
} from "./fs-io.js";
import { buildTurnOutline as projectTurnOutline } from "./outline.js";
import { computeSnapshotDiff } from "./snapshots.js";
import { LocalSqliteIndex, computeBlockTotals } from "./sqlite-index.js";
import type {
  BinaryVerdict,
  CalibrationEvent,
  CodeNode,
  CodebookFile,
  Coding,
  CriteriaFile,
  Criterion,
  CriterionGradeEvent,
  EvalMethod,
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
  StagingItem,
  StagingTarget,
  TurnOutlineEntry,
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

export interface WorkspaceStoreOptions {
  dataRoot: string;
  indexPath?: string;
}

export interface SaveImportedSourceInput {
  project_slug: string;
  title: string;
  harness: string;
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
}

export interface SaveImportedSourceResult {
  meta: SourceMeta;
  action: "created" | "unchanged" | "appended";
  added_blocks: number;
}

export interface AddStagingItemInput {
  project_slug: string;
  source_id: string;
  kind: string;
  agent: string;
  target?: StagingTarget | null;
  suggested_code_id?: string | null;
  suggested_code_name?: string | null;
  rationale: string;
  fields?: OpenFields;
  /** Bypass the >= 5 human-coded sources cold-start gate when user explicitly asks. */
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
    return path.join(base, "tracecraft", "index.sqlite");
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "tracecraft", "index.sqlite");
  }
  const xdg = process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache");
  return path.join(xdg, "tracecraft", "index.sqlite");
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

function hashBlocks(blocks: readonly NormalizedBlock[]): string {
  const h = crypto.createHash("sha256");
  for (const b of blocks) {
    h.update(`${b.kind}|${b.role}|${b.content}\n`);
  }
  return h.digest("hex");
}

function targetsEqual(a: QuotationTarget, b: QuotationTarget): boolean {
  if (a.kind !== b.kind) return false;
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
  return false;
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

  listSourceMetas(projectSlug: string): SourceMeta[] {
    const sDir = this.sourcesDir(projectSlug);
    if (!fs.existsSync(sDir)) return [];
    const metas: SourceMeta[] = [];
    for (const entry of fs.readdirSync(sDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const mPath = path.join(sDir, entry.name, "meta.json");
      if (!fs.existsSync(mPath)) continue;
      metas.push(JSON.parse(fs.readFileSync(mPath, "utf8")) as SourceMeta);
    }
    return metas.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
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
    this.assertProjectExists(input.project_slug);
    return this.writeQueue.enqueue(this.projectLock(input.project_slug), () => {
      const contentHash = hashBlocks(input.blocks);
      const dedupeKey = input.native_session_id
        ? `${input.harness}:${input.native_session_id}`
        : `${input.harness}:sha256:${contentHash}`;

      const turnIndices = new Set(input.blocks.map((b) => b.turn_idx));
      const existing = !input.as_new
        ? this.listSourceMetas(input.project_slug).find((m) => m.dedupe_key === dedupeKey)
        : undefined;

      const now = nowIso();

      if (existing) {
        if (existing.content_hash === contentHash) {
          return { meta: existing, action: "unchanged", added_blocks: 0 };
        }
        const oldBlocks = this.getSourceBlocks(input.project_slug, existing.source_id);
        const canAppendInPlace =
          (input.source_identity_kind === "native" || input.source_identity_kind === "location") &&
          input.blocks.length > oldBlocks.length &&
          oldBlocks.every(
            (ob, i) =>
              input.blocks[i]?.block_id === ob.block_id && input.blocks[i]?.content === ob.content,
          );

        if (!canAppendInPlace) {
          throw new StoreError(
            "CONFLICT",
            `Source "${existing.source_id}" (${dedupeKey}) changed non-appendably; re-import with as_new=true to avoid breaking existing anchors.`,
          );
        }

        const added = input.blocks.slice(oldBlocks.length);
        for (const b of added) {
          appendJsonlLineSync(this.sourceBlocksPath(input.project_slug, existing.source_id), b);
        }
        const updatedMeta: SourceMeta = {
          ...existing,
          title: input.title || existing.title,
          content_hash: contentHash,
          primary_model: input.primary_model ?? existing.primary_model,
          source_truncated: input.source_truncated ?? existing.source_truncated,
          block_count: input.blocks.length,
          turn_count: turnIndices.size,
          updated_at: now,
        };
        atomicWriteTextSync(
          this.sourceMetaPath(input.project_slug, existing.source_id),
          JSON.stringify(updatedMeta, null, 2) + "\n",
        );
        this.blocksCache = null;
        this.index.indexSource(updatedMeta, input.blocks);
        return { meta: updatedMeta, action: "appended", added_blocks: added.length };
      }

      const sourceId = makeId("src");
      const meta: SourceMeta = {
        source_id: sourceId,
        project_slug: input.project_slug,
        title: input.title,
        harness: input.harness,
        source_identity_kind: input.source_identity_kind,
        dedupe_key: dedupeKey,
        native_session_id: input.native_session_id ?? null,
        content_hash: contentHash,
        raw_ref: input.raw_ref,
        primary_model: input.primary_model ?? null,
        lineage: input.lineage,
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

      writeJsonlAtomicSync(this.sourceBlocksPath(input.project_slug, sourceId), input.blocks);
      atomicWriteTextSync(
        this.sourceMetaPath(input.project_slug, sourceId),
        JSON.stringify(meta, null, 2) + "\n",
      );
      this.index.indexSource(meta, input.blocks);
      return { meta, action: "created", added_blocks: input.blocks.length };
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
            : patch.review_state === "unreviewed"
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

  async addCode(
    projectSlug: string,
    input: {
      name: string;
      parent_id?: string | null;
      color?: string;
      definition?: string;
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
      templates?: string[];
      color?: string;
      eval_method?: EvalMethod | null;
      needs_review?: boolean;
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
      if (patch.templates !== undefined) node.templates = patch.templates;
      if (patch.color !== undefined) node.color = patch.color;
      if (patch.eval_method !== undefined) node.eval_method = patch.eval_method;
      if (patch.needs_review !== undefined) node.needs_review = patch.needs_review;
      const onlyClearingReview =
        patch.needs_review === false &&
        patch.name === undefined &&
        patch.definition === undefined &&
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

  /**
   * Merge `from_code_id` into `to_code_id`:
   * 1. Soft-archives `from_code_id` with `merged_into: to_code_id` so historical `calibration.jsonl` never dangles.
   * 2. Re-parents any active children of `from_code_id` to `to_code_id`.
   * 3. Migrates all codings referencing `from_code_id` to `to_code_id` (deduplicating `code_ids` and preserving memos).
   */
  async mergeCode(projectSlug: string, req: MergeCodeRequest): Promise<{ migrated_codings: number }> {
    this.assertProjectExists(projectSlug);
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      const cb = this.getCodebook(projectSlug);
      const from = cb.codes.find((c) => c.code_id === req.from_code_id && !c.merged_into);
      const to = cb.codes.find((c) => c.code_id === req.to_code_id && !c.merged_into);
      if (!from || !to) {
        throw new StoreError("NOT_FOUND", "Both from_code_id and to_code_id must exist and be active.");
      }
      if (from.code_id === to.code_id) {
        throw new StoreError("INVALID_INPUT", "Cannot merge a code into itself.");
      }

      const now = nowIso();
      from.merged_into = to.code_id;
      from.updated_at = now;
      for (const child of cb.codes) {
        if (!child.merged_into && child.parent_id === from.code_id) {
          child.parent_id = to.code_id;
          child.updated_at = now;
        }
      }
      this.saveCodebookSync(projectSlug, cb);

      const codings = readJsonlSync<Coding>(this.codingsPath(projectSlug)).items;
      let migrated = 0;
      for (const c of codings) {
        if (c.code_ids.includes(from.code_id)) {
          c.code_ids = Array.from(
            new Set(c.code_ids.map((id) => (id === from.code_id ? to.code_id : id))),
          );
          c.updated_at = now;
          migrated++;
        }
      }
      if (migrated > 0) {
        writeJsonlAtomicSync(this.codingsPath(projectSlug), codings);
      }
      return { migrated_codings: migrated };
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

  async upsertCoding(
    projectSlug: string,
    req: UpsertCodingRequest,
  ): Promise<{ coding: Coding; quotation: Quotation }> {
    this.assertProjectExists(projectSlug);
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      const { coding, quotation } = this.writeCodingSync(projectSlug, req, false);
      return { coding, quotation };
    });
  }

  private writeCodingSync(projectSlug: string, req: UpsertCodingRequest, appendCodes = false) {
    const quotations = readJsonlSync<Quotation>(this.quotationsPath(projectSlug)).items;
    const codings = readJsonlSync<Coding>(this.codingsPath(projectSlug)).items;
    const now = nowIso();

    let quotation: Quotation | undefined;
    if (req.quotation_id) {
      quotation = quotations.find((q) => q.quotation_id === req.quotation_id);
      if (!quotation) throw new StoreError("NOT_FOUND", `Quotation not found: ${req.quotation_id}`);
    } else if (req.target) {
      // Dedupe identical whole_source or block_range targets cleanly
      if (req.target.kind === "whole_source" || req.target.kind === "block_range") {
        quotation = quotations.find(
          (q) => q.source_id === req.source_id && targetsEqual(q.target, req.target!),
        );
      }
      if (!quotation) {
        quotation = {
          quotation_id: makeId("quot"),
          source_id: req.source_id,
          target: req.target,
          created_at: now,
          updated_at: now,
          fields: {},
        };
        quotations.push(quotation);
        writeJsonlAtomicSync(this.quotationsPath(projectSlug), quotations);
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

    writeJsonlAtomicSync(this.codingsPath(projectSlug), codings);
    return { coding, quotation, previousCoding };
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
      writeJsonlAtomicSync(this.codingsPath(projectSlug), codings);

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
          if (!pendingRef) {
            quotations.splice(qIdx, 1);
            writeJsonlAtomicSync(this.quotationsPath(projectSlug), quotations);
          }
        }
      }
      return removed;
    });
  }

  /** Restore a previously deleted/overwritten Coding (and optional Quotation) for UI Undo. */
  async restoreCoding(projectSlug: string, req: RestoreCodingRequest): Promise<Coding> {
    this.assertProjectExists(projectSlug);
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      if (req.quotation) {
        const quotations = readJsonlSync<Quotation>(this.quotationsPath(projectSlug)).items;
        if (!quotations.some((q) => q.quotation_id === req.quotation!.quotation_id)) {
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
      const { byId } = this.loadBlocksCached(projectSlug, sourceId);
      const quotations = readJsonlSync<Quotation>(this.quotationsPath(projectSlug)).items;
      const codings = readJsonlSync<Coding>(this.codingsPath(projectSlug)).items;
      const seen = new Set(
        quotations
          .filter((q) => q.source_id === sourceId && q.origin_mark_id)
          .map((q) => q.origin_mark_id!),
      );
      const now = nowIso();
      let imported = 0;

      for (const mark of marks) {
        if (seen.has(mark.origin_mark_id)) continue;
        const target = mark.target;
        if (target.kind === "text_span" && !byId.has(target.block_id)) continue;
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
        seen.add(mark.origin_mark_id);
        imported++;
      }

      if (imported > 0) {
        writeJsonlAtomicSync(this.quotationsPath(projectSlug), quotations);
        writeJsonlAtomicSync(this.codingsPath(projectSlug), codings);
      }
      return imported;
    });
  }

  /* ==================== STAGING (APPEND-ONLY) & CALIBRATION ==================== */

  countHumanCodedSources(projectSlug: string): number {
    const metas = this.listSourceMetas(projectSlug);
    const codedIds = new Set(this.listCodings(projectSlug).map((c) => c.source_id));
    let count = 0;
    for (const m of metas) {
      if (m.review_state === "deferred") continue;
      if (m.review_state === "reviewed" || codedIds.has(m.source_id)) {
        count++;
      }
    }
    return count;
  }

  /**
   * Append an immutable AI proposal to `staging.jsonl`.
   * Enforces the >= 5 human-coded sources cold-start guard (from EvalGen / evals-skills)
   * unless `force: true` is explicitly passed by the user.
   */
  addStagingItem(input: AddStagingItemInput): StagingItem {
    this.assertProjectExists(input.project_slug);
    if (!input.force) {
      const humanCount = this.countHumanCodedSources(input.project_slug);
      if (humanCount < COLD_START_MIN_HUMAN_SOURCES) {
        throw new StoreError(
          "CONFLICT",
          `Cold-start guard: project "${input.project_slug}" has only ${humanCount}/${COLD_START_MIN_HUMAN_SOURCES} human-coded trajectories. Annotate at least ${COLD_START_MIN_HUMAN_SOURCES} distinct sources first (or pass force=true for a single-trace trial).`,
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
      rationale: input.rationale,
      created_at: nowIso(),
      fields: input.fields ?? {},
    };
    appendJsonlLineSync(this.stagingPath(input.project_slug), item);
    return item;
  }

  listStagingItems(
    projectSlug: string,
    opts: { source_id?: string; status?: ResolvedStagingItem["status"] } = {},
  ): ResolvedStagingItem[] {
    const staging = readJsonlSync<StagingItem>(this.stagingPath(projectSlug)).items;
    const cal = readJsonlSync<CalibrationEvent>(this.calibrationPath(projectSlug)).items;
    let resolved = resolveStagingItems(staging, cal);
    if (opts.source_id) resolved = resolved.filter((r) => r.source_id === opts.source_id);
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
      const item = this.listStagingItems(projectSlug).find((s) => s.staging_id === stagingId);
      if (!item) throw new StoreError("NOT_FOUND", `Staging item not found: ${stagingId}`);
      if (item.status !== "pending") {
        throw new StoreError("CONFLICT", `Staging item "${stagingId}" is already ${item.status}.`);
      }

      const confirmedCodeId =
        req.action === "approve"
          ? (req.confirmed_code_id ?? item.suggested_code_id ?? null)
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

      let appliedCoding: Coding | null = null;
      let appliedQuotation: Quotation | null = null;
      let previousCoding: Coding | null = null;

      if (item.kind === "merge_conflict" && req.action === "approve" && item.target) {
        const incomingCodesRaw = Array.isArray(item.fields.incoming_code_ids)
          ? item.fields.incoming_code_ids.filter((id): id is string => typeof id === "string" && id.length > 0)
          : confirmedCodeId
            ? [confirmedCodeId]
            : [];
        const activeCodeIds = new Set(
          this.getCodebook(projectSlug).codes.filter((c) => !c.merged_into).map((c) => c.code_id),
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
        original_code_id: item.suggested_code_id ?? null,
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
      const item = this.listStagingItems(projectSlug).find((s) => s.staging_id === stagingId);
      if (!item) throw new StoreError("NOT_FOUND", `Staging item not found: ${stagingId}`);

      const event: CalibrationEvent = {
        event_id: makeId("cal"),
        staging_id: stagingId,
        source_id: item.source_id,
        action: "retract",
        original_code_id: item.suggested_code_id ?? null,
        confirmed_code_id: null,
        applied_coding_id: item.latest_calibration?.applied_coding_id ?? null,
        rationale: "undo",
        created_at: nowIso(),
      };
      appendJsonlLineSync(this.calibrationPath(projectSlug), event);
      return event;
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

    let blockMap: Map<string, NormalizedBlock> | undefined;
    const anchoredQuotations: AnchoredQuotationDto[] = quotations.map((q) => {
      if (q.target.kind === "text_span") {
        blockMap ??= blocks
          ? new Map(blocks.map((b) => [b.block_id, b]))
          : this.loadBlocksCached(projectSlug, sourceId).byId;
        const blk = blockMap.get(q.target.block_id);
        const anchor = blk
          ? reanchorTextSpan(blk.content, q.target)
          : { matched: false, start_offset: 0, end_offset: 0, strategy: "fallback_block" as const };
        return { ...q, anchor };
      }
      return {
        ...q,
        anchor: { matched: true, start_offset: 0, end_offset: 0, strategy: "exact" as const },
      };
    });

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

  getProjectSummary(projectSlug: string): ProjectSummaryDto {
    const project = this.assertProjectExists(projectSlug);
    const metas = this.listSourceMetas(projectSlug);
    const codings = this.listCodings(projectSlug);
    const resolvedStaging = this.listStagingItems(projectSlug);
    const codebook = this.getCodebook(projectSlug);

    const activeCodes = codebook.codes.filter((c) => !c.merged_into);
    const latestCodeUpdate = activeCodes.reduce(
      (max, c) => (c.updated_at > max ? c.updated_at : max),
      "",
    );
    const needsReviewCodeIds = new Set(
      activeCodes.filter((c) => c.needs_review).map((c) => c.code_id),
    );

    const codingCountBySource = new Map<string, number>();
    const sourcesWithNeedsReviewCode = new Set<string>();
    for (const c of codings) {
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
    let reviewed = 0;
    let deferred = 0;
    let humanCoded = 0;
    let totalPending = 0;

    const sources: SourceListItemDto[] = metas.map((m) => {
      if (m.review_state === "reviewed") reviewed++;
      else if (m.review_state === "deferred") deferred++;
      else unreviewed++;

      const cc = codingCountBySource.get(m.source_id) ?? 0;
      if (m.review_state !== "deferred" && (m.review_state === "reviewed" || cc > 0)) {
        humanCoded++;
      }
      const pendingAi = pendingAiBySource.get(m.source_id) ?? 0;
      totalPending += pendingAi;

      const needsDriftRereview =
        m.review_state === "reviewed" &&
        (Boolean(m.reviewed_at && latestCodeUpdate && latestCodeUpdate > m.reviewed_at) ||
          sourcesWithNeedsReviewCode.has(m.source_id));

      return {
        source_id: m.source_id,
        project_slug: m.project_slug,
        title: m.title,
        harness: m.harness,
        primary_model: m.primary_model,
        review_state: m.review_state,
        verdict: m.verdict,
        turn_count: m.turn_count,
        block_count: m.block_count,
        coding_count: cc,
        pending_ai_count: pendingAi,
        needs_drift_rereview: needsDriftRereview,
        updated_at: m.updated_at,
      };
    });

    const progress: ProjectProgressSummary = {
      total: metas.length,
      unreviewed,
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
    const criteria = this.getCriteria(projectSlug).criteria;
    const grades = readJsonlSync<CriterionGradeEvent>(this.criteriaGradesPath(projectSlug)).items;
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
      if (!c.code_ids.includes(codeId)) continue;
      codedSourceIds.add(c.source_id);
      const q = quotById.get(c.quotation_id);
      const m = metaById.get(c.source_id);
      let excerpt = m?.title ?? c.source_id;
      if (q?.target.kind === "text_span") {
        excerpt = q.target.exact;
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
      .filter(
        (m) =>
          m.review_state === "reviewed" &&
          !codedSourceIds.has(m.source_id) &&
          (!m.reviewed_at || m.reviewed_at < code.updated_at || Boolean(code.needs_review)),
      )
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
      { label: "sources", filePath: this.sourcesDir(projectSlug) },
      { label: "snapshots", filePath: this.snapshotsDir(projectSlug) },
    ];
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
    return this.index.search(query, opts);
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
    input: { name: string; note?: string; auto?: boolean },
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

    const meta: SnapshotMeta = {
      snapshot_id: snapshotId,
      project_slug: projectSlug,
      name: trimmed,
      note: input.note?.trim() ?? "",
      auto: Boolean(input.auto),
      created_at: now,
      source_count: this.listSourceMetas(projectSlug).length,
      code_count: this.getCodebook(projectSlug).codes.filter((c) => !c.merged_into).length,
      coding_count: this.listCodings(projectSlug).length,
      staging_count: this.listStagingItems(projectSlug, { status: "pending" }).length,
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
  ): Promise<{ restored: SnapshotMeta; backup: SnapshotMeta }> {
    this.assertProjectExists(projectSlug);
    return this.writeQueue.enqueue(this.projectLock(projectSlug), () => {
      const target = this.readSnapshotMeta(projectSlug, snapshotId);
      const backup = this.saveSnapshotSync(projectSlug, {
        name: `before-restore-${target.name}`,
        note: `Automatic safety backup before restoring snapshot ${snapshotId}`,
        auto: true,
      });

      const snapDir = this.snapshotDir(projectSlug, snapshotId);
      const pDir = this.projectDir(projectSlug);
      for (const rel of WorkspaceStore.SNAPSHOT_FILES) {
        const src = path.join(snapDir, rel);
        const dst = path.join(pDir, rel);
        if (fs.existsSync(src)) {
          atomicWriteTextSync(dst, fs.readFileSync(src, "utf8"));
        } else if (fs.existsSync(dst)) {
          if (rel.endsWith(".jsonl")) atomicWriteTextSync(dst, "");
          else fs.unlinkSync(dst);
        }
      }
      return { restored: target, backup };
    });
  }

  private loadStateFromSnapshotOrLive(projectSlug: string, id: string) {
    if (id === "current") {
      return {
        codes: this.getCodebook(projectSlug).codes,
        quotations: this.listQuotations(projectSlug),
        codings: this.listCodings(projectSlug),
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
      source_metas: this.listSourceMetas(projectSlug),
    });
  }

  /**
   * Cherry-pick a subset of codes/sources from a snapshot into the live workspace.
   * Non-conflicting annotations merge losslessly; conflicting edits on the same quotation
   * default to staging a `merge_conflict` item for human review (bypassing cold-start guard).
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

      // Collect all needed code_ids (plus their ancestor chains) and merge missing codes into live codebook
      const neededCodeIds = new Set<string>();
      for (const c of selectedCodings) {
        for (const cid of c.code_ids) {
          if (allowedCodeIds && !allowedCodeIds.has(cid)) continue;
          let cur: string | null | undefined = cid;
          while (cur && !neededCodeIds.has(cur)) {
            neededCodeIds.add(cur);
            cur = snapCodeById.get(cur)?.parent_id;
          }
        }
      }
      if (allowedCodeIds) {
        for (const cid of allowedCodeIds) {
          let cur: string | null | undefined = cid;
          while (cur && !neededCodeIds.has(cur)) {
            neededCodeIds.add(cur);
            cur = snapCodeById.get(cur)?.parent_id;
          }
        }
      }

      const liveCb = this.getCodebook(projectSlug);
      const liveCodeIds = new Set(liveCb.codes.map((c) => c.code_id));
      let importedCodes = 0;
      for (const cid of neededCodeIds) {
        if (liveCodeIds.has(cid)) continue;
        const snapCode = snapCodeById.get(cid);
        if (snapCode) {
          liveCb.codes.push({ ...snapCode });
          liveCodeIds.add(cid);
          importedCodes++;
        }
      }
      if (importedCodes > 0) {
        this.saveCodebookSync(projectSlug, liveCb);
      }

      const liveQuotations = readJsonlSync<Quotation>(this.quotationsPath(projectSlug)).items;
      const liveCodings = readJsonlSync<Coding>(this.codingsPath(projectSlug)).items;
      const now = nowIso();

      let importedCodings = 0;
      let overwrittenCodings = 0;
      let skippedIdentical = 0;
      let skippedConflicts = 0;
      let stagedConflicts = 0;
      let quotationsDirty = false;
      let codingsDirty = false;

      for (const snapCod of selectedCodings) {
        const snapQuot = snapQuotById.get(snapCod.quotation_id);
        if (!snapQuot) continue;

        const filteredCodeIds = allowedCodeIds
          ? snapCod.code_ids.filter((id) => allowedCodeIds!.has(id))
          : [...snapCod.code_ids];

        let liveQuot =
          liveQuotations.find((q) => q.quotation_id === snapQuot.quotation_id) ??
          liveQuotations.find(
            (q) => q.source_id === snapQuot.source_id && targetsEqual(q.target, snapQuot.target),
          );
        if (!liveQuot) {
          liveQuot = { ...snapQuot };
          liveQuotations.push(liveQuot);
          quotationsDirty = true;
        }

        const existingCod = liveCodings.find(
          (c) => c.source_id === snapCod.source_id && c.quotation_id === liveQuot!.quotation_id,
        );
        if (!existingCod) {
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
        const existingInScope = allowedCodeIds
          ? existingCod.code_ids.filter((id) => allowedCodeIds!.has(id))
          : existingCod.code_ids;
        const existingOutOfScope = allowedCodeIds
          ? existingCod.code_ids.filter((id) => !allowedCodeIds!.has(id))
          : [];
        const mergedCodeIds = Array.from(new Set([...existingOutOfScope, ...filteredCodeIds]));
        const targetMemo = allowedCodeIds && existingCod.memo ? existingCod.memo : snapCod.memo;
        const identical =
          sameStringSet(existingInScope, filteredCodeIds) && existingCod.memo === targetMemo;
        if (identical) {
          skippedIdentical++;
          continue;
        }

        if (policy === "skip") {
          skippedConflicts++;
          continue;
        }
        if (policy === "overwrite") {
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
          rationale: `Snapshot "${snapshot.name}" (${snapshot.snapshot_id}) has different coding/memo for this quotation.`,
          created_at: now,
          fields: {
            from_snapshot_id: snapshot.snapshot_id,
            from_snapshot_name: snapshot.name,
            incoming_code_ids: mergedCodeIds,
            incoming_memo: targetMemo,
            incoming_fields: snapCod.fields,
            existing_code_ids: existingCod.code_ids,
            existing_memo: existingCod.memo,
          },
        };
        appendJsonlLineSync(this.stagingPath(projectSlug), stagingItem);
        stagedConflicts++;
      }

      if (quotationsDirty) writeJsonlAtomicSync(this.quotationsPath(projectSlug), liveQuotations);
      if (codingsDirty) writeJsonlAtomicSync(this.codingsPath(projectSlug), liveCodings);

      return {
        snapshot,
        backup,
        imported_codes: importedCodes,
        imported_codings: importedCodings,
        overwritten_codings: overwrittenCodings,
        skipped_identical: skippedIdentical,
        skipped_conflicts: skippedConflicts,
        staged_conflicts: stagedConflicts,
      };
    });
  }
}
