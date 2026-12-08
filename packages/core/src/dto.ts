/**
 * Shared REST & CLI DTO contract locked in `@tracecraft/core` so WP3 (CLI/HTTP)
 * and WP4 (Workbench UI) compile against one single truth.
 */

import type {
  BinaryVerdict,
  CalibrationEvent,
  CodeNode,
  Coding,
  Criterion,
  EvalMethod,
  NormalizedBlock,
  OpenFields,
  OutlierFlag,
  ProjectConfig,
  Quotation,
  QuotationTarget,
  ReanchorResult,
  ResolvedStagingItem,
  ReviewState,
  SnapshotMeta,
  SourceMeta,
  TurnOutlineEntry,
} from "./types.js";

export interface ProjectProgressSummary {
  total: number;
  unreviewed: number;
  reviewed: number;
  deferred: number;
  /** Human-annotated distinct sources (excludes deferred; drives the >= 5 cold-start gate). */
  human_coded_sources: number;
  pending_staging: number;
}

export interface ProjectSummaryDto {
  project: ProjectConfig;
  progress: ProjectProgressSummary;
  sources: SourceListItemDto[];
}

export interface SourceListItemDto {
  source_id: string;
  project_slug: string;
  title: string;
  harness: string;
  primary_model?: string | null;
  review_state: ReviewState;
  verdict?: BinaryVerdict | null;
  turn_count: number;
  block_count: number;
  coding_count: number;
  pending_ai_count: number;
  needs_drift_rereview: boolean;
  updated_at: string;
}

export interface AnchoredQuotationDto extends Quotation {
  anchor: ReanchorResult;
}

export interface SourceAnnotationsDto {
  meta: SourceMeta;
  quotations: AnchoredQuotationDto[];
  codings: Coding[];
  staging: ResolvedStagingItem[];
  criteria_grades: Record<string, BinaryVerdict | null>;
}

export interface SourceDetailDto extends SourceAnnotationsDto {
  blocks: NormalizedBlock[];
  turn_outline: TurnOutlineEntry[];
  outlier_flags: OutlierFlag[];
}

export interface SourceBlockPreviewDto extends Omit<NormalizedBlock, "meta_data"> {
  content_truncated?: true;
  /** Full UTF-8 byte count when content is a preview. */
  content_length?: number;
}

export interface WorkbenchSourceDetailDto extends Omit<SourceDetailDto, "blocks"> {
  blocks: SourceBlockPreviewDto[];
}

export interface SearchHitDto {
  project_slug: string;
  source_id: string;
  source_title: string;
  harness: string;
  block_id: string;
  turn_idx: number;
  role: string;
  snippet: string;
}

export interface ConfusionMatrixDto {
  true_pass: number;
  true_fail: number;
  false_pass: number;
  false_fail: number;
  failure_coverage: number | null;
  false_failure_rate: number | null;
  f1: number | null;
}

export interface CriterionAlignmentDto {
  criterion_id: string;
  title: string;
  eval_method: EvalMethod;
  graded_count: number;
  pass_count: number;
  fail_count: number;
  alignment: ConfusionMatrixDto;
}

export interface CalibrationStatsDto {
  project_slug: string;
  staging_total: number;
  pending: number;
  approved: number;
  reassigned: number;
  dismissed: number;
  agreement_rate: number | null;
  criteria_alignment: CriterionAlignmentDto[];
}

export interface DriftContextDto {
  project_slug: string;
  code: CodeNode;
  positive_examples: Array<{
    source_id: string;
    source_title: string;
    quotation_id: string;
    excerpt: string;
    memo: string;
  }>;
  dismissed_noise_notes: Array<{
    staging_id: string;
    rationale: string;
    dismiss_reason: string;
  }>;
  candidate_rereview_sources: Array<{
    source_id: string;
    title: string;
    reviewed_at: string | null;
  }>;
}

export interface PollCursorDto {
  project_slug: string;
  etag: string;
  /** Lightweight ETag for the focused source's `blocks.jsonl` so UI knows whether blocks grew. */
  blocks_etag: string | null;
  updated_at: string;
  watched_files: string[];
}

/* ==================== REST MUTATION PAYLOADS ==================== */

export interface UpsertCodingRequest {
  source_id: string;
  quotation_id?: string;
  target?: QuotationTarget;
  code_ids: string[];
  memo?: string;
  fields?: OpenFields;
}

export interface RestoreCodingRequest {
  coding: Coding;
  quotation?: Quotation;
}

export interface DecideStagingRequest {
  action: "approve" | "reassign" | "dismiss";
  confirmed_code_id?: string;
  rationale?: string;
}

export interface DecideStagingResponse {
  event: CalibrationEvent;
  applied_coding?: Coding | null;
  applied_quotation?: Quotation | null;
  previous_coding?: Coding | null;
}

export interface UpdateSourceStateRequest {
  review_state?: ReviewState;
  verdict?: BinaryVerdict | null;
  fields?: OpenFields;
}

export interface MergeCodeRequest {
  from_code_id: string;
  to_code_id: string;
}

export interface SplitCodeRequest {
  source_code_id: string;
  new_names: string[];
  as_children?: boolean;
}

/* ==================== SNAPSHOT DIFF & CHERRY-PICK DTOs ==================== */

export interface SnapshotDiffDto {
  project_slug: string;
  from_snapshot_id: string;
  to_snapshot_id: string;
  codes: {
    added: Array<{ code_id: string; name: string }>;
    removed: Array<{ code_id: string; name: string }>;
    modified: Array<{ code_id: string; from_name: string; to_name: string; changes: string[] }>;
  };
  codings: {
    added: number;
    removed: number;
    modified: number;
    by_source: Array<{
      source_id: string;
      source_title: string;
      added: number;
      removed: number;
      modified: number;
    }>;
  };
}

export type SnapshotConflictPolicy = "stage" | "skip" | "overwrite";

export interface ImportSnapshotRequest {
  snapshot_id: string;
  /** Optional filter: only import annotations belonging to these sources. */
  source_ids?: string[];
  /** Optional filter: only import codings using these codes (includes descendants & ancestors). */
  code_ids?: string[];
  /** Default "stage": conflicts on the same quotation are emitted to staging.jsonl as merge_conflict. */
  conflict_policy?: SnapshotConflictPolicy;
}

export interface ImportSnapshotResult {
  snapshot: SnapshotMeta;
  backup: SnapshotMeta;
  imported_codes: number;
  imported_codings: number;
  overwritten_codings: number;
  skipped_identical: number;
  skipped_conflicts: number;
  staged_conflicts: number;
}
