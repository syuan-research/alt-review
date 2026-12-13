/**
 * Canonical domain types for Tracecraft (T3 v3).
 * Plain files (JSONL / YAML / JSON) are the durable source of truth.
 */

export type OpenFields = Record<string, unknown>;

export type SourceIdentityKind = "native" | "location" | "content" | "synthetic";

export type ReviewState = "unreviewed" | "in_progress" | "reviewed" | "deferred";

export type SourceUpdatePolicy = "auto" | "append_in_progress" | "fork_new" | "fork_migrate" | "skip";
export type TrashedSourcePolicy = "restore" | "import_new";

export interface ForkMigrateReport {
  old_source_id: string;
  new_source_id: string;
  backup_snapshot_id: string;
  old_block_count: number;
  new_block_count: number;
  migrated_quotations: number;
  migrated_multi_span: number;
  unmatched_quotations: number;
  migrated_codings: number;
  migrated_exemplars: number;
  updated_memos: number;
  trashed_old_source: boolean;
}

export type BinaryVerdict = "pass" | "fail";

export type EvalMethod = "code" | "llm_judge";

export type BlockKind = "message" | "thinking" | "tool_call" | "tool_result" | "meta";

export type MessageRole = "system" | "user" | "assistant" | "tool";

export interface RawFileRef {
  path: string;
  line?: number;
  end_line?: number;
  entry_id?: string;
  /** Original machine-local path before optional raw-library archiving. */
  original_path?: string;
  /** Portable relative (or configured raw-library) path to the archived raw copy. */
  archived_path?: string;
  /** SHA-256 hex digest of the archived raw file. */
  sha256?: string;
}

/**
 * The 5 normalized adapter primitives emitted by any two-stage HarnessAdapter
 * and stored losslessly in `sources/<source-id>/blocks.jsonl`.
 */
export interface NormalizedBlock {
  block_id: string;
  turn_idx: number;
  kind: BlockKind;
  role: MessageRole;
  /** Full lossless text content (never truncated on disk). */
  content: string;
  parent_id?: string | null;
  timestamp?: string | null;
  model?: string | null;
  thinking_level?: string | null;
  duration_ms?: number | null;
  think_tokens?: number | null;
  output_tokens?: number | null;
  /** For tool_call / tool_result blocks. */
  tool_name?: string | null;
  tool_call_id?: string | null;
  tool_args?: unknown;
  /** Structured-only success/failure flag (never regex-guessed from text). */
  ok?: boolean | null;
  /** Meta subtype, e.g. "compaction", "context_edit", "unknown_record", "stop_reason". */
  meta_kind?: string | null;
  meta_data?: Record<string, unknown>;
  raw_ref?: RawFileRef;
  fields?: OpenFields;
}

export type SourceContentKind = "conversation" | "document";

export interface SourceMeta {
  source_id: string;
  project_slug: string;
  title: string;
  harness: string;
  content_kind?: SourceContentKind;
  source_identity_kind: SourceIdentityKind;
  /** Cross-machine idempotent dedupe key: `${harness}:${native_id}` or `${harness}:sha256:${hash}`. */
  dedupe_key: string;
  native_session_id?: string | null;
  content_hash: string;
  /** Raw byte version for a document whose rendered representation depends on the original. */
  raw_document_version?: string;
  canonical_version?: "legacy-v1" | "band-v2";
  raw_ref?: RawFileRef;
  primary_model?: string | null;
  lineage?: {
    parent_session_id?: string | null;
    origin?: string | null;
  };
  review_state: ReviewState;
  reviewed_at?: string | null;
  trashed_at?: string | null;
  append_markers?: Array<{ before_block_id: string; added_at: string; added_blocks: number }>;
  /** Optional whole-trajectory pass/fail verdict for EvalGen 2x2 alignment stats. */
  verdict?: BinaryVerdict | null;
  /** Set true if upstream source file was already truncated (e.g., agy transcript.jsonl without transcript_full). */
  source_truncated?: boolean;
  block_count: number;
  turn_count: number;
  imported_at: string;
  updated_at: string;
  fields: OpenFields;
}

export interface ProjectConfig {
  slug: string;
  name: string;
  created_at: string;
  updated_at: string;
  description?: string;
  fields: OpenFields;
}

/* ==================== 3-LEVEL UNIFIED QUOTATION TARGET ==================== */

export interface WholeSourceTarget {
  kind: "whole_source";
}

export interface BlockRangeTarget {
  kind: "block_range";
  /** Always persisted as stable block IDs, never numeric indices. */
  start_block_id: string;
  end_block_id: string;
}

export interface TextSpanTarget {
  kind: "text_span";
  block_id: string;
  exact: string;
  prefix: string;
  suffix: string;
  /** 0-based occurrence index inside the block to disambiguate repeated phrases. */
  occurrence?: number;
}

export interface MultiSpanTarget {
  kind: "multi_span";
  /** 2+ spans ordered by block, then by non-overlapping resolved UTF-16 ranges. */
  segments: TextSpanTarget[];
}

export interface PdfRegionTarget {
  kind: "pdf_region";
  block_id: string;
  page_number: number;
  /** Unrotated PDF points relative to the bottom left of view_box, scaled by UserUnit. */
  rect_pt: { x: number; y: number; width: number; height: number };
  raw_sha256: string;
  excerpt?: string;
}

export type QuotationTarget =
  | PdfRegionTarget
  | WholeSourceTarget
  | BlockRangeTarget
  | TextSpanTarget
  | MultiSpanTarget;

export interface Quotation {
  quotation_id: string;
  source_id: string;
  target: QuotationTarget;
  /** Optional deterministic origin key (e.g., imported Alt Theory mark ID) for idempotent import. */
  origin_mark_id?: string | null;
  created_at: string;
  updated_at: string;
  fields: OpenFields;
}

/* ==================== RECURSIVE CODEBOOK ==================== */

export interface CodeNode {
  code_id: string;
  name: string;
  refi_guid?: string;
  is_codable?: boolean;
  parent_id: string | null;
  color: string;
  /** Formal finalized definition (optional, typically distilled later in coding). */
  definition: string;
  /** Ongoing analytical Code Memo (process doubts, boundary comparisons, early thinking). */
  memo?: string;
  /** Contextual quick-select memo phrases (Chapter 10 Feedback Templates). */
  templates: string[];
  eval_method?: EvalMethod | null;
  /** Soft-archive target when this code was merged into another code (preserves calibration history). */
  merged_into?: string | null;
  /** Set true after a split so early trajectories can be surfaced for Criteria Drift re-review. */
  needs_review?: boolean;
  created_at: string;
  updated_at: string;
}

export interface CodebookFile {
  version: 1;
  updated_at: string;
  codes: CodeNode[];
}

/* ==================== HUMAN CONFIRMED CODING ==================== */

export interface Coding {
  coding_id: string;
  source_id: string;
  quotation_id: string;
  code_ids: string[];
  memo: string;
  created_at: string;
  updated_at: string;
  fields: OpenFields;
}

export interface AnalyticalMemo {
  memo_id: string;
  scope: "code" | "free";
  code_id?: string | null;
  title: string;
  created_at: string;
  updated_at: string;
  markdown: string;
}

export type ExemplarRole = "typical" | "atypical" | "close_but_no";

export interface CodeExemplar {
  exemplar_id: string;
  code_id: string;
  quotation_id: string;
  source_id: string;
  role: ExemplarRole;
  rationale: string;
  created_at: string;
  updated_at: string;
  fields: OpenFields;
}

/* ==================== IMMUTABLE AI STAGING & CALIBRATION ==================== */

export type StagingTarget =
  | { quotation_id: string }
  | { inline_target: QuotationTarget };

export type EffectiveStagingStatus = "pending" | "approved" | "reassigned" | "dismissed";

/**
 * Written strictly append-only by local Coding Agents into `staging.jsonl`.
 * Effective status is NEVER mutated in place; it is derived by folding `calibration.jsonl`.
 */
export interface StagingItem {
  staging_id: string;
  source_id: string;
  /** Open string: e.g. "code_suggestion" | "span_proposal" | "drift_rescan" | "criteria_proposal" | future kinds. */
  kind: string;
  agent: string;
  target?: StagingTarget | null;
  suggested_code_id?: string | null;
  suggested_code_name?: string | null;
  code_id?: string;
  role?: ExemplarRole;
  rationale: string;
  created_at: string;
  fields: OpenFields;
}

export interface ResolvedStagingItem extends StagingItem {
  status: EffectiveStagingStatus;
  latest_calibration?: CalibrationEvent | null;
}

export type CalibrationAction = "approve" | "reassign" | "dismiss" | "retract";

/**
 * Written strictly append-only by humans into `calibration.jsonl` upon explicit confirmation/undo.
 */
export interface CalibrationEvent {
  event_id: string;
  staging_id: string;
  source_id: string;
  action: CalibrationAction;
  original_code_id?: string | null;
  confirmed_code_id?: string | null;
  /** Created or updated coding_id when approved/reassigned (used for Undo). */
  applied_coding_id?: string | null;
  snapshot_edit?: { before: Quotation; after: Quotation; previous: Coding; applied: Coding };
  applied_exemplar_id?: string | null;
  previous_exemplar?: CodeExemplar | null;
  applied_exemplar?: CodeExemplar;
  rationale?: string | null;
  created_at: string;
}

/* ==================== EVALGEN CRITERIA & GRADES ==================== */

export interface Criterion {
  criterion_id: string;
  title: string;
  description: string;
  eval_method: EvalMethod;
  linked_code_id?: string | null;
  created_at: string;
  updated_at: string;
}

export interface CriteriaFile {
  version: 1;
  updated_at: string;
  criteria: Criterion[];
}

export interface CriterionGradeEvent {
  grade_id: string;
  criterion_id: string;
  source_id: string;
  /** null clears a prior pass/fail grade back to ungraded. */
  grade: BinaryVerdict | null;
  note?: string | null;
  created_at: string;
}

/* ==================== PROJECTIONS & OUTLIERS ==================== */

export interface TurnOutlineEntry {
  turn_idx: number;
  turn_id: string;
  role: MessageRole;
  preview_60: string;
  /** Null when source lacks timing/token telemetry (never 0, so P90 stats stay unbiased). */
  duration_ms: number | null;
  think_tokens: number | null;
  output_tokens: number | null;
  tool_count: number;
  tool_error_count: number;
  has_compaction: boolean;
  model_changed_to?: string | null;
  code_colors: string[];
  pending_ai_count: number;
}

export interface OutlierFlag {
  metric: "duration_ms" | "think_tokens" | "tool_count";
  value: number;
  p90_threshold: number;
  percentile: number;
  label: string;
}

export interface ReanchorResult {
  matched: boolean;
  start_offset: number;
  end_offset: number;
  strategy: "exact" | "occurrence" | "context" | "normalized_fuzzy" | "fallback_block";
}

/* ==================== LIGHTWEIGHT QDA VERSION SNAPSHOTS ==================== */

/**
 * Lightweight project-level snapshot stored under `projects/<slug>/snapshots/<snapshot_id>/`.
 * Copies only codebook, criteria, and annotations (never duplicating read-only `sources/`).
 */
export interface SnapshotMeta {
  snapshot_id: string;
  project_slug: string;
  name: string;
  note: string;
  auto: boolean;
  created_at: string;
  source_count: number;
  code_count: number;
  coding_count: number;
  staging_count: number;
  /** Recorded ONLY on auto-backups taken before Fork & Migrate so restoring rolls back source visibility too. */
  migration_rollback?: {
    old_source_id: string;
    new_source_id: string;
    old_trashed_at: string | null;
  };
}
