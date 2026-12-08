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
  MergeCodeRequest,
  PollCursorDto,
  ProjectProgressSummary,
  ProjectSummaryDto,
  RestoreCodingRequest,
  SearchHitDto,
  SourceAnnotationsDto,
  SourceDetailDto,
  SourceListItemDto,
  SplitCodeRequest,
  UpdateSourceStateRequest,
  UpsertCodingRequest,
} from "./dto.js";
import {
  SerializedWriteQueue,
  appendJsonlLineSync,
  atomicWriteTextSync,
  detectOneDriveConflictFiles,
  readJsonlSync,
  writeJsonlAtomicSync,
} from "./fs-io.js";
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
  if (!cleaned) throw new Error(`Invalid project slug: "${nameOrSlug}"`);
  return cleaned;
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

  constructor(opts: WorkspaceStoreOptions) {
    this.dataRoot = path.resolve(opts.dataRoot);
    fs.mkdirSync(path.join(this.dataRoot, "projects"), { recursive: true });
    this.index = new LocalSqliteIndex(opts.indexPath ?? resolveDefaultIndexPath());
  }

  close(): void {
    this.index.close();
  }

  /* ==================== PATH HELPERS ==================== */

  projectDir(slug: string): string {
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
    return path.join(this.sourcesDir(slug), sourceId, "meta.json");
  }
  private sourceBlocksPath(slug: string, sourceId: string): string {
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

  private assertProjectExists(slug: string): ProjectConfig {
    const pPath = this.projectYamlPath(slug);
    if (!fs.existsSync(pPath)) {
      throw new Error(`Project not found: ${slug}`);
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
      const mPath = this.sourceMetaPath(projectSlug, entry.name);
      if (!fs.existsSync(mPath)) continue;
      metas.push(JSON.parse(fs.readFileSync(mPath, "utf8")) as SourceMeta);
    }
    return metas.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }

  getSourceMeta(projectSlug: string, sourceId: string): SourceMeta {
    const mPath = this.sourceMetaPath(projectSlug, sourceId);
    if (!fs.existsSync(mPath)) {
      throw new Error(`Source not found: ${projectSlug}/${sourceId}`);
    }
    return JSON.parse(fs.readFileSync(mPath, "utf8")) as SourceMeta;
  }

  getSourceBlocks(projectSlug: string, sourceId: string): NormalizedBlock[] {
    return readJsonlSync<NormalizedBlock>(this.sourceBlocksPath(projectSlug, sourceId)).items;
  }

  /**
   * Idempotently persist a normalized source produced by WP2 adapters.
   * - Cross-machine dedupe key: `${harness}:${native_session_id}` when native ID exists, else `${harness}:sha256:${hash}`.
   * - Growing session support: if `source_identity_kind` is `native` or `location` and existing blocks are a prefix
   *   of the incoming blocks, appends only new blocks while preserving all existing `block_id`s and anchors.
   */
  async saveImportedSource(input: SaveImportedSourceInput): Promise<SaveImportedSourceResult> {
    this.assertProjectExists(input.project_slug);
    return this.writeQueue.enqueue(`sources:${input.project_slug}`, () => {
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
          throw new Error(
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
    return this.writeQueue.enqueue(`source:${projectSlug}:${sourceId}`, () => {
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
        fields: patch.fields ? { ...meta.fields, ...patch.fields } : meta.fields,
        updated_at: now,
      };
      atomicWriteTextSync(
        this.sourceMetaPath(projectSlug, sourceId),
        JSON.stringify(updated, null, 2) + "\n",
      );
      this.index.indexSource(updated, this.getSourceBlocks(projectSlug, sourceId));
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
    return this.writeQueue.enqueue(`codebook:${projectSlug}`, () => {
      const cb = this.getCodebook(projectSlug);
      const parent = input.parent_id
        ? cb.codes.find((c) => c.code_id === input.parent_id && !c.merged_into)
        : undefined;
      if (input.parent_id && !parent) {
        throw new Error(`Parent code not found: ${input.parent_id}`);
      }
      const now = nowIso();
      const activeCount = cb.codes.filter((c) => !c.merged_into).length;
      const node: CodeNode = {
        code_id: makeId("code"),
        name: input.name.trim(),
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
    patch: { name?: string; definition?: string; templates?: string[]; color?: string; eval_method?: EvalMethod | null },
  ): Promise<CodeNode> {
    return this.writeQueue.enqueue(`codebook:${projectSlug}`, () => {
      const cb = this.getCodebook(projectSlug);
      const node = cb.codes.find((c) => c.code_id === codeId && !c.merged_into);
      if (!node) throw new Error(`Code not found: ${codeId}`);
      if (patch.name !== undefined) node.name = patch.name.trim();
      if (patch.definition !== undefined) node.definition = patch.definition;
      if (patch.templates !== undefined) node.templates = patch.templates;
      if (patch.color !== undefined) node.color = patch.color;
      if (patch.eval_method !== undefined) node.eval_method = patch.eval_method;
      node.updated_at = nowIso();
      this.saveCodebookSync(projectSlug, cb);
      return node;
    });
  }

  async moveCode(projectSlug: string, codeId: string, newParentId: string | null): Promise<CodeNode> {
    return this.writeQueue.enqueue(`codebook:${projectSlug}`, () => {
      const cb = this.getCodebook(projectSlug);
      const node = cb.codes.find((c) => c.code_id === codeId && !c.merged_into);
      if (!node) throw new Error(`Code not found: ${codeId}`);
      if (newParentId === codeId) throw new Error("Cannot set a code as its own parent.");
      if (newParentId) {
        // Prevent cycles
        let cur: string | null = newParentId;
        while (cur) {
          if (cur === codeId) throw new Error("Cycle detected when moving code.");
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
    return this.writeQueue.enqueue(`annotations:${projectSlug}`, () => {
      const cb = this.getCodebook(projectSlug);
      const from = cb.codes.find((c) => c.code_id === req.from_code_id && !c.merged_into);
      const to = cb.codes.find((c) => c.code_id === req.to_code_id && !c.merged_into);
      if (!from || !to) throw new Error("Both from_code_id and to_code_id must exist and be active.");
      if (from.code_id === to.code_id) throw new Error("Cannot merge a code into itself.");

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
    return this.writeQueue.enqueue(`codebook:${projectSlug}`, () => {
      const cb = this.getCodebook(projectSlug);
      const orig = cb.codes.find((c) => c.code_id === req.source_code_id && !c.merged_into);
      if (!orig) throw new Error(`Code not found: ${req.source_code_id}`);

      const now = nowIso();
      orig.needs_review = true;
      orig.updated_at = now;

      const created: CodeNode[] = [];
      for (const name of req.new_names) {
        const trimmed = name.trim();
        if (!trimmed) continue;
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
    const { coding, quotation } = await this.writeCoding(projectSlug, req);
    return { coding, quotation };
  }

  private writeCoding(projectSlug: string, req: UpsertCodingRequest, appendCodes = false) {
    this.assertProjectExists(projectSlug);
    return this.writeQueue.enqueue(`annotations:${projectSlug}`, () => {
      const quotations = readJsonlSync<Quotation>(this.quotationsPath(projectSlug)).items;
      const codings = readJsonlSync<Coding>(this.codingsPath(projectSlug)).items;
      const now = nowIso();

      let quotation: Quotation | undefined;
      if (req.quotation_id) {
        quotation = quotations.find((q) => q.quotation_id === req.quotation_id);
        if (!quotation) throw new Error(`Quotation not found: ${req.quotation_id}`);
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
        throw new Error("Either quotation_id or target must be provided.");
      }

      let coding = codings.find(
        (c) => c.source_id === req.source_id && c.quotation_id === quotation!.quotation_id,
      );
      const previousCoding = appendCodes && coding ? { ...coding } : null;
      if (coding) {
        coding.code_ids = Array.from(new Set(appendCodes ? [...coding.code_ids, ...req.code_ids] : req.code_ids));
        if (!appendCodes && req.memo !== undefined) coding.memo = req.memo;
        if (req.fields !== undefined) coding.fields = { ...coding.fields, ...req.fields };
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
          fields: req.fields ?? {},
        };
        codings.push(coding);
      }

      writeJsonlAtomicSync(this.codingsPath(projectSlug), codings);
      return { coding, quotation, previousCoding };
    });
  }

  async deleteCoding(projectSlug: string, codingId: string): Promise<Coding | null> {
    return this.writeQueue.enqueue(`annotations:${projectSlug}`, () => {
      const codings = readJsonlSync<Coding>(this.codingsPath(projectSlug)).items;
      const idx = codings.findIndex((c) => c.coding_id === codingId);
      if (idx === -1) return null;
      const [removed] = codings.splice(idx, 1);
      writeJsonlAtomicSync(this.codingsPath(projectSlug), codings);
      return removed;
    });
  }

  /** Restore a previously deleted/overwritten Coding (and optional Quotation) for UI Undo. */
  async restoreCoding(projectSlug: string, req: RestoreCodingRequest): Promise<Coding> {
    return this.writeQueue.enqueue(`annotations:${projectSlug}`, () => {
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
        throw new Error(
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
   * NEVER mutates `staging.jsonl`! On approve/reassign, applies the confirmed code to the target quotation.
   */
  async decideStagingItem(
    projectSlug: string,
    stagingId: string,
    req: DecideStagingRequest,
  ): Promise<DecideStagingResponse> {
    const item = this.listStagingItems(projectSlug).find((s) => s.staging_id === stagingId);
    if (!item) throw new Error(`Staging item not found: ${stagingId}`);

    let appliedCoding: Coding | null = null;
    let appliedQuotation: Quotation | null = null;
    let previousCoding: Coding | null = null;
    const confirmedCodeId =
      req.action === "approve"
        ? (req.confirmed_code_id ?? item.suggested_code_id ?? null)
        : req.action === "reassign"
          ? (req.confirmed_code_id ?? null)
          : null;

    if ((req.action === "approve" || req.action === "reassign") && confirmedCodeId && item.target) {
      const qid = "quotation_id" in item.target ? item.target.quotation_id : undefined;
      const inlineTarget = "inline_target" in item.target ? item.target.inline_target : undefined;
      const res = await this.writeCoding(projectSlug, {
        source_id: item.source_id,
        quotation_id: qid,
        target: inlineTarget,
        code_ids: [confirmedCodeId],
        memo: req.rationale,
      }, true);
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
    return { event, applied_coding: appliedCoding, applied_quotation: appliedQuotation, previous_coding: previousCoding };
  }

  /** Undo a staging decision cleanly by appending a `retract` event to `calibration.jsonl`. */
  async retractCalibration(projectSlug: string, stagingId: string): Promise<CalibrationEvent> {
    const item = this.listStagingItems(projectSlug).find((s) => s.staging_id === stagingId);
    if (!item) throw new Error(`Staging item not found: ${stagingId}`);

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
    return this.writeQueue.enqueue(`criteria:${projectSlug}`, () => {
      const file = this.getCriteria(projectSlug);
      const now = nowIso();
      let cr = input.criterion_id
        ? file.criteria.find((c) => c.criterion_id === input.criterion_id)
        : undefined;
      if (cr) {
        cr.title = input.title.trim();
        cr.description = input.description;
        cr.eval_method = input.eval_method;
        if (input.linked_code_id !== undefined) cr.linked_code_id = input.linked_code_id;
        cr.updated_at = now;
      } else {
        cr = {
          criterion_id: input.criterion_id ?? makeId("crit"),
          title: input.title.trim(),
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
    return this.writeQueue.enqueue(`criteria:${projectSlug}`, () => {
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
    quotations: readonly Quotation[],
    codings: readonly Coding[],
    codebook: CodebookFile,
    resolvedStaging: readonly ResolvedStagingItem[],
  ): TurnOutlineEntry[] {
    const codeColorsById = new Map(codebook.codes.map((c) => [c.code_id, c.color]));
    const blockToTurn = new Map<string, number>();
    const turnsMap = new Map<number, NormalizedBlock[]>();

    for (const b of blocks) {
      blockToTurn.set(b.block_id, b.turn_idx);
      let list = turnsMap.get(b.turn_idx);
      if (!list) {
        list = [];
        turnsMap.set(b.turn_idx, list);
      }
      list.push(b);
    }

    const turnColors = new Map<number, Set<string>>();
    const quotById = new Map(quotations.map((q) => [q.quotation_id, q]));
    for (const cod of codings) {
      const q = quotById.get(cod.quotation_id);
      if (!q || q.target.kind === "whole_source") continue;
      const tIdx =
        q.target.kind === "text_span"
          ? blockToTurn.get(q.target.block_id)
          : q.target.kind === "block_range"
            ? blockToTurn.get(q.target.start_block_id)
            : undefined;
      if (tIdx === undefined) continue;
      let set = turnColors.get(tIdx);
      if (!set) {
        set = new Set();
        turnColors.set(tIdx, set);
      }
      for (const cid of cod.code_ids) {
        const col = codeColorsById.get(cid);
        if (col) set.add(col);
      }
    }

    const pendingAiByTurn = new Map<number, number>();
    for (const s of resolvedStaging) {
      if (s.status !== "pending" || !s.target) continue;
      const tTarget =
        "quotation_id" in s.target ? quotById.get(s.target.quotation_id)?.target : s.target.inline_target;
      if (!tTarget || tTarget.kind === "whole_source") continue;
      const tIdx =
        tTarget.kind === "text_span"
          ? blockToTurn.get(tTarget.block_id)
          : tTarget.kind === "block_range"
            ? blockToTurn.get(tTarget.start_block_id)
            : undefined;
      if (tIdx !== undefined) {
        pendingAiByTurn.set(tIdx, (pendingAiByTurn.get(tIdx) ?? 0) + 1);
      }
    }

    const sortedTurnIndices = Array.from(turnsMap.keys()).sort((a, b) => a - b);
    let lastModel: string | null = null;

    return sortedTurnIndices.map((turnIdx) => {
      const list = turnsMap.get(turnIdx)!;
      const primary =
        list.find((b) => b.kind === "message") ??
        list[0];
      let durationSum = 0;
      let hasDuration = false;
      let thinkSum = 0;
      let hasThink = false;
      let outSum = 0;
      let hasOut = false;
      let toolCount = 0;
      let toolErrorCount = 0;
      let hasCompaction = false;
      let modelChangedTo: string | null = null;

      for (const b of list) {
        if (typeof b.duration_ms === "number") {
          durationSum += b.duration_ms;
          hasDuration = true;
        }
        if (typeof b.think_tokens === "number") {
          thinkSum += b.think_tokens;
          hasThink = true;
        }
        if (typeof b.output_tokens === "number") {
          outSum += b.output_tokens;
          hasOut = true;
        }
        if (b.kind === "tool_call") toolCount++;
        if (b.kind === "tool_result" && b.ok === false) toolErrorCount++;
        if (b.kind === "meta" && b.meta_kind === "compaction") hasCompaction = true;
        if (b.model && b.model !== lastModel) {
          if (lastModel !== null) modelChangedTo = b.model;
          lastModel = b.model;
        }
      }

      return {
        turn_idx: turnIdx,
        turn_id: primary.block_id,
        role: primary.role,
        preview_60: primary.content.replace(/\s+/g, " ").trim().slice(0, 60),
        duration_ms: hasDuration ? durationSum : null,
        think_tokens: hasThink ? thinkSum : null,
        output_tokens: hasOut ? outSum : null,
        tool_count: toolCount,
        tool_error_count: toolErrorCount,
        has_compaction: hasCompaction,
        model_changed_to: modelChangedTo,
        code_colors: Array.from(turnColors.get(turnIdx) ?? []),
        pending_ai_count: pendingAiByTurn.get(turnIdx) ?? 0,
      };
    });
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
        blockMap ??= new Map((blocks ?? this.getSourceBlocks(projectSlug, sourceId)).map((b) => [b.block_id, b]));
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
    const blocks = this.getSourceBlocks(projectSlug, sourceId);
    const annotations = this.getSourceAnnotations(projectSlug, sourceId, blocks);
    const { quotations, codings, staging } = annotations;
    return {
      ...annotations,
      blocks,
      turn_outline: this.buildTurnOutline(blocks, quotations, codings, this.getCodebook(projectSlug), staging),
      outlier_flags: computeOutlierFlags(computeBlockTotals(blocks), this.index.getProjectMetricPopulation(projectSlug)),
    };
  }

  getProjectSummary(projectSlug: string): ProjectSummaryDto {
    const project = this.assertProjectExists(projectSlug);
    const metas = this.listSourceMetas(projectSlug);
    const codings = this.listCodings(projectSlug);
    const resolvedStaging = this.listStagingItems(projectSlug);
    const codebook = this.getCodebook(projectSlug);

    const latestCodeUpdate = codebook.codes.reduce(
      (max, c) => (c.created_at > max ? c.created_at : max),
      "",
    );

    const codingCountBySource = new Map<string, number>();
    for (const c of codings) {
      codingCountBySource.set(c.source_id, (codingCountBySource.get(c.source_id) ?? 0) + 1);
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
        Boolean(m.reviewed_at && latestCodeUpdate && latestCodeUpdate > m.reviewed_at) ||
        codebook.codes.some((c) => c.needs_review);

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
    if (!code) throw new Error(`Code not found: ${codeId}`);

    const metas = this.listSourceMetas(projectSlug);
    const metaById = new Map(metas.map((m) => [m.source_id, m]));
    const quotations = this.listQuotations(projectSlug);
    const quotById = new Map(quotations.map((q) => [q.quotation_id, q]));
    const codings = this.listCodings(projectSlug);

    const positive_examples: DriftContextDto["positive_examples"] = [];
    const codedSourceIds = new Set<string>();

    for (const c of codings) {
      if (!c.code_ids.includes(codeId)) continue;
      codedSourceIds.add(c.source_id);
      const q = quotById.get(c.quotation_id);
      const m = metaById.get(c.source_id);
      let excerpt = m?.title ?? c.source_id;
      if (q?.target.kind === "text_span") {
        excerpt = q.target.exact;
      } else if (q?.target.kind === "block_range") {
        const startId = q.target.start_block_id;
        const blks = this.getSourceBlocks(projectSlug, c.source_id);
        const startBlk = blks.find((b) => b.block_id === startId);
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

  /** Lightweight stat-based etag across ALL watched project files (serves 2s poll cleanly). */
  getPollCursor(projectSlug: string): PollCursorDto {
    this.assertProjectExists(projectSlug);
    const watched = [
      this.codebookYamlPath(projectSlug),
      this.criteriaYamlPath(projectSlug),
      this.criteriaGradesPath(projectSlug),
      this.quotationsPath(projectSlug),
      this.codingsPath(projectSlug),
      this.stagingPath(projectSlug),
      this.calibrationPath(projectSlug),
      this.sourcesDir(projectSlug),
    ];
    const h = crypto.createHash("sha1");
    const present: string[] = [];
    for (const f of watched) {
      if (fs.existsSync(f)) {
        const st = fs.statSync(f);
        h.update(`${path.basename(f)}:${st.size}:${st.mtimeMs};`);
        present.push(path.basename(f));
      }
    }
    return {
      project_slug: projectSlug,
      etag: h.digest("hex").slice(0, 16),
      updated_at: nowIso(),
      changed_files: present,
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
    this.index.clearAll();
    const warnings: string[] = [];
    const conflict_files = detectOneDriveConflictFiles(this.dataRoot);
    const projects = this.listProjects();
    let totalSources = 0;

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
        this.index.indexSource(m, blocks);
        totalSources++;
      }
    }

    return {
      projects: projects.length,
      sources: totalSources,
      warnings,
      conflict_files,
    };
  }
}
