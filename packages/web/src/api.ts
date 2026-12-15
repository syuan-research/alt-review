import { targetState } from "@tracecraft/core/evidence";
import type {
  AnalyticalMemo,
  BinaryVerdict,
  CalibrationEvent,
  CalibrationStatsDto,
  CodebookFile,
  CodebookStatsDto,
  CodeExemplar,
  CodeJudgeSliceDto,
  CodeNode,
  Coding,
  CreateMemoRequest,
  CriteriaFile,
  Criterion,
  CriterionGradeEvent,
  DecideStagingRequest,
  DecideStagingResponse,
  DriftContextDto,
  EvalMethod,
  ForkMigrateReport,
  ImportSnapshotRequest,
  ImportSnapshotResult,
  MemoLinkDto,
  MemoSearchHitDto,
  MergeCodePreview,
  MergeCodeRequest,
  OpenFields,
  PdfLayout,
  PollCursorDto,
  ProjectConfig,
  ProjectSummaryDto,
  PurgeSourcePreview,
  Quotation,
  QuotationTarget,
  ResolvedStagingItem,
  RestoreCodingRequest,
  RestoreSnapshotResult,
  SearchHitDto,
  SnapshotDiffDto,
  SnapshotMeta,
  SourceAnnotationsDto,
  SourceBlockPreviewDto,
  SourceListItemDto,
  SourceMeta,
  SourceUpdatePolicy,
  SplitCodeRequest,
  SplitQuotationInput,
  SplitQuotationResult,
  TrashedSourcePolicy,
  UpdateMemoRequest,
  UpdateSourceStateRequest,
  UpsertCodingRequest,
  UpsertExemplarRequest,
  WorkbenchSourceDetailDto,
  ImportQdcOptions,
  QdcImportReport,
  QdpxExportReport,
} from "@tracecraft/core";

export type ImportConflictCode =
  | "REVIEWED_APPEND_CONFIRM"
  | "HISTORY_DIVERGED"
  | "TRASHED_DUPLICATE"
  | "AMBIGUOUS_IMPORT_TARGET";

export function isImportConflictError(
  err: unknown,
): err is ApiError & { code: ImportConflictCode } {
  return (
    err instanceof ApiError &&
    (err.code === "REVIEWED_APPEND_CONFIRM" ||
      err.code === "HISTORY_DIVERGED" ||
      err.code === "TRASHED_DUPLICATE" ||
      err.code === "AMBIGUOUS_IMPORT_TARGET")
  );
}

export class ApiError extends Error {
  status: number;
  code?: string;
  details?: Record<string, unknown>;
  constructor(message: string, status: number, code?: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {};
  if (init?.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch(path, {
    ...init,
    headers: { ...headers, ...(init?.headers as Record<string, string> | undefined) },
  });
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    let code: string | undefined;
    let details: Record<string, unknown> | undefined;
    try {
      const data = (await res.json()) as Record<string, unknown>;
      if (typeof data?.error === "string" && data.error) message = data.error;
      if (typeof data?.code === "string") code = data.code;
      details = data;
    } catch {
      // ignore non-json error body
    }
    throw new ApiError(message, res.status, code, details);
  }
  return (await res.json()) as T;
}

export type SegmentLocation = { first:number; last:number; excerpt?:string };
export type CodeChange = {coding_id:string; before:string[]; after:string[]};

export interface DiscoveredSessionDto {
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
  already_imported: boolean;
}

export interface DiscoveredHarnessDto {
  harness: "alt-theory" | "codex" | "agy" | "zcode";
  label: string;
  count: number;
  roots: string[];
}

export interface DiscoveryResponseDto {
  harnesses: DiscoveredHarnessDto[];
  sessions: DiscoveredSessionDto[];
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
  turns: Array<{
    turn_idx: number;
    role: string;
    text: string;
    model: string | null;
    has_thinking: boolean;
    tool_count: number;
  }>;
}

export interface UploadImportResultDto {
  imported: Array<{ meta: SourceMeta; created: boolean; appended_blocks?: number }>;
  errors: Array<{ file: string; error: string }>;
}

export interface SourceUpdateStatusDto {
  source_id: string;
  title: string;
  harness: string;
  import_target: string | null;
  status: "updated" | "unchanged" | "inaccessible";
  change?: "append" | "content_changed";
  new_turns?: number;
  reason?: string;
}

export type AgentProviderId = "alt-theory" | "codex";

export type AgentWorkspaceDto = { project_id: string } | { cwd: string };

export interface AgentProviderInfoDto {
  provider: AgentProviderId;
  status: "ready" | "not_running" | "auth_error" | "unreachable";
  capabilities?: Record<string, unknown>;
  workspace?: AgentWorkspaceDto;
  detail?: string;
}

export interface AgentEvidenceRefDto {
  source_id: string;
  turn_idx?: number;
  quotation_id?: string;
  blind?: boolean;
}

export interface AgentThreadConfigDto {
  model?: string | { provider: string; id: string };
  reasoning_effort?: string;
  approval_mode?: string;
  visibility?: "visible" | "background";
}

export interface AgentThreadDto {
  thread_id: string;
  project_slug: string;
  provider: AgentProviderId;
  native_id: string;
  title: string;
  visibility: "visible" | "background";
  updated_at: string;
  evidence_refs: AgentEvidenceRefDto[];
  config: AgentThreadConfigDto;
}

export interface AgentStartedRunDto {
  run_id?: string;
  turn_id?: string;
  delivery: "started" | "steering" | "queued";
  native: unknown;
}

const enc = encodeURIComponent;

export const api = {
  readingRounds(slug: string, change?: { name: string } | {
    round_id: string; source_id: string; status: "read" | "skip" | "later" | "clear"
  }) {
    return request<import("@tracecraft/core").ReadingRound[]>(`/api/projects/${enc(slug)}/reading-rounds`,
      change ? { method: "POST", body: JSON.stringify(change) } : undefined);
  },
  // Global routes
  listProjects(): Promise<ProjectConfig[]> {
    return request("/api/projects");
  },
  createProject(body: { name: string; slug?: string; description?: string }): Promise<ProjectConfig> {
    return request("/api/projects", { method: "POST", body: JSON.stringify(body) });
  },
  updateProject(
    slug: string,
    body: { name?: string; description?: string | null; fields?: OpenFields },
  ): Promise<ProjectConfig> {
    return request(`/api/projects/${enc(slug)}`, { method: "PATCH", body: JSON.stringify(body) });
  },
  getWorkingDoc(
    slug: string,
  ): Promise<{ path: string | null; exists: boolean; content: string; truncated: boolean; size_bytes: number }> {
    return request(`/api/projects/${enc(slug)}/working-doc`);
  },
  search(
    q: string,
    opts?: { project?: string; role?: string; limit?: number },
  ): Promise<SearchHitDto[]> {
    const sp = new URLSearchParams({ q });
    if (opts?.project) sp.set("project", opts.project);
    if (opts?.role) sp.set("role", opts.role);
    if (opts?.limit) sp.set("limit", String(opts.limit));
    return request(`/api/search?${sp.toString()}`);
  },
  reindex(): Promise<{ projects: number; sources: number; conflict_files?: string[] }> {
    return request("/api/reindex", { method: "POST", body: "{}" });
  },

  // Project-scoped reads
  getSummary(slug: string): Promise<ProjectSummaryDto> {
    return request(`/api/projects/${enc(slug)}/summary`);
  },
  listSources(slug: string, opts?: { include_trashed?: boolean }): Promise<SourceListItemDto[]> {
    const qs = opts?.include_trashed ? "?include_trashed=true" : "";
    return request(`/api/projects/${enc(slug)}/sources${qs}`);
  },
  getProjectAnnotations(
    slug: string,
    opts?: { include_trashed?: boolean; locations?: boolean },
  ): Promise<{ quotations: Quotation[]; codings: Coding[]; exemplars: CodeExemplar[];
    locations?:Record<string, SegmentLocation> }> {
    const qs = new URLSearchParams();
    if (opts?.include_trashed) qs.set("include_trashed", "true");
    if (opts?.locations) qs.set("locations", "true");
    return request(`/api/projects/${enc(slug)}/annotations?${qs}`);
  },
  changeCodingCodes(slug:string, changes:CodeChange[]): Promise<{updated:number}> {
    return request(`/api/projects/${enc(slug)}/codings/codes`, {
      method:"POST", body:JSON.stringify({changes}),
    });
  },
  trashSource(slug: string, sourceId: string): Promise<SourceMeta> {
    return request(`/api/projects/${enc(slug)}/sources/${enc(sourceId)}/trash`, {
      method: "POST",
      body: "{}",
    });
  },
  restoreSource(slug: string, sourceId: string): Promise<SourceMeta> {
    return request(`/api/projects/${enc(slug)}/sources/${enc(sourceId)}/restore`, {
      method: "POST",
      body: "{}",
    });
  },
  previewPurgeSource(slug: string, sourceId: string): Promise<PurgeSourcePreview> {
    return request(`/api/projects/${enc(slug)}/sources/${enc(sourceId)}/purge-preview`);
  },
  purgeSource(slug: string, sourceId: string): Promise<PurgeSourcePreview> {
    return request(`/api/projects/${enc(slug)}/sources/${enc(sourceId)}/purge`, {
      method: "POST",
      body: JSON.stringify({ confirm: true }),
    });
  },
  forkResegmentSource(
    slug: string,
    sourceId: string,
    opts?: { rewrite_memo_links?: boolean; trash_old_source?: boolean },
  ): Promise<{ meta: SourceMeta; action: "created"; added_blocks: number; migration?: ForkMigrateReport }> {
    return request(`/api/projects/${enc(slug)}/sources/${enc(sourceId)}/fork-resegment`, {
      method: "POST",
      body: JSON.stringify(opts ?? {}),
    });
  },
  forkUpgradePdfSource(
    slug: string,
    sourceId: string,
  ): Promise<{ meta: SourceMeta; action: "created" | "unchanged"; added_blocks: number; migration?: ForkMigrateReport }> {
    return request(`/api/projects/${enc(slug)}/sources/${enc(sourceId)}/fork-upgrade-pdf`, {
      method: "POST",
      body: "{}",
    });
  },
  importPath(
    slug: string,
    body: {
      path: string;
      adapter?: string;
      as_new?: boolean;
      import_marks?: boolean;
      archive_raw?: boolean;
      raw_library_dir?: string;
      target_source_id?: string;
      update_policy?: SourceUpdatePolicy;
      trashed_policy?: TrashedSourcePolicy;
      rewrite_memo_links?: boolean;
      trash_old_source?: boolean;
    },
  ): Promise<{
    meta: SourceMeta;
    action?: "created" | "unchanged" | "appended" | "skipped";
    added_blocks?: number;
    created?: boolean;
    appended_blocks?: number;
    migration?: ForkMigrateReport;
    raw_archive?: { archived_path?: string; sha256?: string; skipped_reason?: string };
  }> {
    return request(`/api/projects/${enc(slug)}/import`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },
  discoverLocalSessions(slug: string, limit?: number): Promise<DiscoveryResponseDto> {
    const qs = limit ? `?limit=${limit}` : "";
    return request(`/api/projects/${enc(slug)}/import/discover${qs}`);
  },
  searchLocalSessions(
    slug: string,
    q: string,
    opts?: { harness?: string; limit?: number; signal?: AbortSignal },
  ): Promise<{
    sessions: Array<
      DiscoveredSessionDto & {
        match?: { block_id: string; turn_idx: number; snippet: string };
      }
    >;
  }> {
    const sp = new URLSearchParams({ q });
    if (opts?.harness && opts.harness !== "all") sp.set("harness", opts.harness);
    if (opts?.limit) sp.set("limit", String(opts.limit));
    return request(`/api/projects/${enc(slug)}/import/search?${sp.toString()}`, {
      signal: opts?.signal,
    });
  },
  checkSourceUpdates(slug: string, source?: string): Promise<{ sources: SourceUpdateStatusDto[] }> {
    return request(`/api/projects/${enc(slug)}/sources/check-updates` + (source ? "?source_id=" + enc(source) : ""));
  },
  previewImportTarget(slug: string, target: string): Promise<ImportPreviewDto> {
    return request(`/api/projects/${enc(slug)}/import/preview?target=${enc(target)}`);
  },
  scanImportFolder(
    slug: string,
    folderPath: string,
  ): Promise<{ folder: string; sessions: DiscoveredSessionDto[] }> {
    return request(`/api/projects/${enc(slug)}/import/scan-folder`, {
      method: "POST",
      body: JSON.stringify({ path: folderPath }),
    });
  },
  uploadImportFiles(
    slug: string,
    body: {
      files: Array<{ relative_path: string; content_base64: string }>;
      import_marks?: boolean;
      archive_raw?: boolean;
    },
  ): Promise<UploadImportResultDto> {
    return request(`/api/projects/${enc(slug)}/import/upload`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },
  pickLocalFolder(): Promise<{ path: string | null; cancelled: boolean }> {
    return request("/api/system/pick-folder", { method: "POST", body: "{}" });
  },
  pickLocalFiles(): Promise<{ paths: string[]; cancelled: boolean }> {
    return request("/api/system/pick-files", { method: "POST", body: "{}" });
  },
  getSourceDetail(slug: string, sourceId: string): Promise<WorkbenchSourceDetailDto> {
    return request(`/api/projects/${enc(slug)}/sources/${enc(sourceId)}`);
  },
  getSourceAnnotations(slug: string, sourceId: string): Promise<SourceAnnotationsDto> {
    return request(`/api/projects/${enc(slug)}/sources/${enc(sourceId)}/annotations`);
  },
  sourceOriginalUrl(slug: string, sourceId: string): string {
    return `/api/projects/${enc(slug)}/sources/${enc(sourceId)}/original`;
  },
  getSourcePdfLayout(slug: string, sourceId: string): Promise<PdfLayout> {
    return request(`/api/projects/${enc(slug)}/sources/${enc(sourceId)}/pdf-layout`);
  },
  getFullBlock(slug: string, sourceId: string, blockId: string): Promise<SourceBlockPreviewDto> {
    return request(
      `/api/projects/${enc(slug)}/sources/${enc(sourceId)}/blocks/${enc(blockId)}`,
    );
  },
  updateSourceState(
    slug: string,
    sourceId: string,
    body: UpdateSourceStateRequest,
  ): Promise<SourceMeta> {
    return request(`/api/projects/${enc(slug)}/sources/${enc(sourceId)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    });
  },
  async poll(
    slug: string,
    opts?: { sourceId?: string | null; etag?: string | null },
  ): Promise<{ changed: false } | { changed: true; cursor: PollCursorDto; etagHeader: string }> {
    const sp = new URLSearchParams();
    if (opts?.sourceId) sp.set("source_id", opts.sourceId);
    const qs = sp.toString();
    const url = `/api/projects/${enc(slug)}/poll${qs ? `?${qs}` : ""}`;
    const headers: Record<string, string> = {};
    if (opts?.etag) headers["If-None-Match"] = opts.etag;
    const res = await fetch(url, { headers });
    if (res.status === 304) return { changed: false };
    if (!res.ok) {
      let message = `HTTP ${res.status}`;
      try {
        const data = (await res.json()) as { error?: string };
        if (data?.error) message = data.error;
      } catch {
        // ignore
      }
      throw new ApiError(message, res.status);
    }
    const cursor = (await res.json()) as PollCursorDto;
    const etagHeader = res.headers.get("ETag") ?? `"${cursor.etag}"`;
    return { changed: true, cursor, etagHeader };
  },

  // Codebook
  getCodes(slug: string): Promise<CodebookFile> {
    return request(`/api/projects/${enc(slug)}/codes`);
  },
  addCode(
    slug: string,
    body: {
      name: string;
      parent_id?: string | null;
      color?: string;
      definition?: string;
      memo?: string;
      templates?: string[];
      eval_method?: EvalMethod | null;
    },
  ): Promise<CodeNode> {
    return request(`/api/projects/${enc(slug)}/codes`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },
  patchCode(
    slug: string,
    codeId: string,
    body: {
      name?: string;
      color?: string;
      definition?: string;
      memo?: string;
      templates?: string[];
      eval_method?: EvalMethod | null;
      needs_review?: boolean;
      is_codable?: boolean;
    },
  ): Promise<CodeNode> {
    return request(`/api/projects/${enc(slug)}/codes/${enc(codeId)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    });
  },
  importQdc(
    slug: string,
    body: { xml: string } & ImportQdcOptions,
  ): Promise<QdcImportReport> {
    return request(`/api/projects/${enc(slug)}/import-qdc`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },
  async exportQdcBlob(slug: string): Promise<Blob> {
    const res = await fetch(`/api/projects/${enc(slug)}/export-qdc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (!res.ok) {
      let message = `HTTP ${res.status}`;
      try {
        const data = (await res.json()) as { error?: string };
        if (data?.error) message = data.error;
      } catch {
        // ignore
      }
      throw new ApiError(message, res.status);
    }
    return res.blob();
  },
  previewQdpxReport(
    slug: string,
    opts?: { source_ids?: string[]; code_ids?: string[]; line_endings?: "lf" | "crlf" },
  ): Promise<QdpxExportReport> {
    return request(`/api/projects/${enc(slug)}/export-qdpx`, {
      method: "POST",
      body: JSON.stringify({ ...opts, response: "report" }),
    });
  },
  async exportQdpxBlob(
    slug: string,
    opts?: { source_ids?: string[]; code_ids?: string[]; line_endings?: "lf" | "crlf" },
  ): Promise<Blob> {
    const res = await fetch(`/api/projects/${enc(slug)}/export-qdpx`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...opts, response: "file" }),
    });
    if (!res.ok) {
      let message = `HTTP ${res.status}`;
      try {
        const data = (await res.json()) as { error?: string };
        if (data?.error) message = data.error;
      } catch {
        // ignore
      }
      throw new ApiError(message, res.status);
    }
    return res.blob();
  },
  moveCode(slug: string, codeId: string, parentId: string | null): Promise<CodeNode> {
    return request(`/api/projects/${enc(slug)}/codes/${enc(codeId)}/move`, {
      method: "POST",
      body: JSON.stringify({ parent_id: parentId }),
    });
  },
  getCodebookStats(slug: string, opts?: { sourceIds?: string[] }): Promise<CodebookStatsDto> {
    const qs = opts?.sourceIds ? `?source_ids=${enc(opts.sourceIds.join(","))}` : "";
    return request(`/api/projects/${enc(slug)}/codes/stats${qs}`);
  },
  previewMergeCode(slug: string, body: MergeCodeRequest): Promise<MergeCodePreview> {
    return request(`/api/projects/${enc(slug)}/codes/merge/preview`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },
  mergeCodes(slug: string, body: MergeCodeRequest): Promise<{ migrated_codings: number; op_id: string }> {
    return request(`/api/projects/${enc(slug)}/codes/merge`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },
  undoCodebookOp(slug: string, opId: string): Promise<{ op_id: string; undone: true }> {
    return request(`/api/projects/${enc(slug)}/codes/undo`, {
      method: "POST",
      body: JSON.stringify({ op_id: opId }),
    });
  },
  exportCodeJudgeSlice(slug: string, codeId: string): Promise<CodeJudgeSliceDto> {
    return request(`/api/projects/${enc(slug)}/codes/${enc(codeId)}/judge-slice`);
  },
  splitCode(slug: string, body: SplitCodeRequest): Promise<CodeNode[]> {
    return request(`/api/projects/${enc(slug)}/codes/split`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  // Quotations & Codings
  updateQuotationTarget(slug: string, quotationId: string, target: QuotationTarget,
    expected?: Quotation, restore?: Quotation): Promise<Quotation> {
    return request(`/api/projects/${enc(slug)}/quotations/${enc(quotationId)}/target`, {
      method: "PATCH",
      body: JSON.stringify({ target, expected: expected && targetState(expected), restore: restore && targetState(restore) }),
    });
  },
  splitQuotation(
    slug: string,
    quotationId: string,
    body: SplitQuotationInput,
  ): Promise<SplitQuotationResult> {
    return request(`/api/projects/${enc(slug)}/quotations/${enc(quotationId)}/split`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },
  undoSplitQuotation(
    slug: string,
    quotationId: string,
    undoRecord: SplitQuotationResult["undo_record"],
  ): Promise<{ quotation: Quotation; coding: Coding | null; removed_right_quotation_id: string }> {
    return request(`/api/projects/${enc(slug)}/quotations/${enc(quotationId)}/undo-split`, {
      method: "POST",
      body: JSON.stringify(undoRecord),
    });
  },
  exportProjectHtmlUrl(
    slug: string,
    opts?: { sources?: string[]; codes?: string[]; include_memos?: boolean; include_exemplars?: boolean; title?: string },
  ): string {
    const sp = new URLSearchParams();
    if (opts?.sources?.length) sp.set("sources", opts.sources.join(","));
    if (opts?.codes?.length) sp.set("codes", opts.codes.join(","));
    if (opts?.include_memos === false) sp.set("include_memos", "false");
    if (opts?.include_exemplars === false) sp.set("include_exemplars", "false");
    if (opts?.title?.trim()) sp.set("title", opts.title.trim());
    const qs = sp.toString();
    return `/api/projects/${enc(slug)}/export-html${qs ? `?${qs}` : ""}`;
  },
  upsertCoding(
    slug: string,
    body: UpsertCodingRequest,
  ): Promise<{ coding: Coding; quotation: Quotation }> {
    return request(`/api/projects/${enc(slug)}/codings`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },
  deleteCoding(slug: string, codingId: string): Promise<Coding> {
    return request(`/api/projects/${enc(slug)}/codings/${enc(codingId)}`, {
      method: "DELETE",
    });
  },
  restoreCoding(slug: string, body: RestoreCodingRequest): Promise<Coding> {
    return request(`/api/projects/${enc(slug)}/codings/restore`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  // Staging & Calibration
  listStaging(
    slug: string,
    opts?: { sourceId?: string; status?: "pending" | "approved" | "reassigned" | "dismissed" },
  ): Promise<ResolvedStagingItem[]> {
    const sp = new URLSearchParams();
    if (opts?.sourceId) sp.set("source_id", opts.sourceId);
    if (opts?.status) sp.set("status", opts.status);
    const qs = sp.toString();
    return request(`/api/projects/${enc(slug)}/staging${qs ? `?${qs}` : ""}`);
  },
  decideStaging(
    slug: string,
    stagingId: string,
    body: DecideStagingRequest,
  ): Promise<DecideStagingResponse> {
    return request(`/api/projects/${enc(slug)}/staging/${enc(stagingId)}/decide`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },
  retractStaging(slug: string, stagingId: string): Promise<CalibrationEvent> {
    return request(`/api/projects/${enc(slug)}/staging/${enc(stagingId)}/retract`, {
      method: "POST",
      body: "{}",
    });
  },
  getCalibration(slug: string): Promise<CalibrationStatsDto> {
    return request(`/api/projects/${enc(slug)}/calibration`);
  },
  getDriftContext(slug: string, codeId: string): Promise<DriftContextDto> {
    return request(`/api/projects/${enc(slug)}/drift-context/${enc(codeId)}`);
  },

  // Criteria (EvalGen)
  getCriteria(slug: string): Promise<CriteriaFile> {
    return request(`/api/projects/${enc(slug)}/criteria`);
  },
  addCriterion(
    slug: string,
    body: {
      title: string;
      description?: string;
      eval_method?: EvalMethod;
      linked_code_id?: string | null;
    },
  ): Promise<Criterion> {
    return request(`/api/projects/${enc(slug)}/criteria`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },
  patchCriterion(
    slug: string,
    criterionId: string,
    body: {
      title?: string;
      description?: string;
      eval_method?: EvalMethod;
      linked_code_id?: string | null;
    },
  ): Promise<Criterion> {
    return request(`/api/projects/${enc(slug)}/criteria/${enc(criterionId)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    });
  },
  deleteCriterion(slug: string, criterionId: string): Promise<{ deleted: true; criterion_id: string }> {
    return request(`/api/projects/${enc(slug)}/criteria/${enc(criterionId)}`, {
      method: "DELETE",
    });
  },
  gradeCriterion(
    slug: string,
    criterionId: string,
    body: { source_id: string; grade: BinaryVerdict | null; note?: string },
  ): Promise<CriterionGradeEvent> {
    return request(`/api/projects/${enc(slug)}/criteria/${enc(criterionId)}/grade`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  // Analytical Memos & Key Cases
  listMemos(slug: string, opts?: { scope?: "code" | "free"; code_id?: string }): Promise<AnalyticalMemo[]> {
    const sp = new URLSearchParams();
    if (opts?.scope) sp.set("scope", opts.scope);
    if (opts?.code_id) sp.set("code_id", opts.code_id);
    const qs = sp.toString();
    return request(`/api/projects/${enc(slug)}/memos${qs ? `?${qs}` : ""}`);
  },
  searchMemos(slug: string, q: string, limit?: number): Promise<MemoSearchHitDto[]> {
    const sp = new URLSearchParams({ q });
    if (limit) sp.set("limit", String(limit));
    return request(`/api/projects/${enc(slug)}/memos?${sp.toString()}`);
  },
  getMemo(slug: string, memoId: string): Promise<AnalyticalMemo> {
    return request(`/api/projects/${enc(slug)}/memos/${enc(memoId)}`);
  },
  createMemo(slug: string, body: CreateMemoRequest): Promise<AnalyticalMemo> {
    return request(`/api/projects/${enc(slug)}/memos`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },
  updateMemo(slug: string, memoId: string, body: UpdateMemoRequest): Promise<AnalyticalMemo> {
    return request(`/api/projects/${enc(slug)}/memos/${enc(memoId)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    });
  },
  deleteMemo(slug: string, memoId: string): Promise<{ deleted: true; memo_id: string }> {
    return request(`/api/projects/${enc(slug)}/memos/${enc(memoId)}`, {
      method: "DELETE",
    });
  },
  resolveMemoLinks(slug: string, markdown: string): Promise<MemoLinkDto[]> {
    return request(`/api/projects/${enc(slug)}/memos/resolve-links`, {
      method: "POST",
      body: JSON.stringify({ markdown }),
    });
  },
  listExemplars(slug: string, opts?: { code_id?: string; include_trashed?: boolean }): Promise<CodeExemplar[]> {
    const sp = new URLSearchParams();
    if (opts?.code_id) sp.set("code_id", opts.code_id);
    if (opts?.include_trashed) sp.set("include_trashed", "true");
    const qs = sp.toString();
    return request(`/api/projects/${enc(slug)}/exemplars${qs ? `?${qs}` : ""}`);
  },
  upsertExemplar(slug: string, body: UpsertExemplarRequest): Promise<CodeExemplar> {
    return request(`/api/projects/${enc(slug)}/exemplars`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },
  deleteExemplar(slug: string, exemplarId: string): Promise<{ deleted: true; exemplar_id: string }> {
    return request(`/api/projects/${enc(slug)}/exemplars/${enc(exemplarId)}`, {
      method: "DELETE",
    });
  },

  // Lightweight QDA Snapshots
  listSnapshots(slug: string): Promise<SnapshotMeta[]> {
    return request(`/api/projects/${enc(slug)}/snapshots`);
  },
  saveSnapshot(slug: string, body: { name: string; note?: string }): Promise<SnapshotMeta> {
    return request(`/api/projects/${enc(slug)}/snapshots`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },
  restoreSnapshot(
    slug: string,
    snapshotId: string,
    opts?: { also_restore_trashed_sources?: string[] },
  ): Promise<RestoreSnapshotResult> {
    return request(`/api/projects/${enc(slug)}/snapshots/${enc(snapshotId)}/restore`, {
      method: "POST",
      body: JSON.stringify(opts ?? {}),
    });
  },
  diffSnapshot(slug: string, snapshotId: string, to = "current"): Promise<SnapshotDiffDto> {
    return request(
      `/api/projects/${enc(slug)}/snapshots/${enc(snapshotId)}/diff?to=${enc(to)}`,
    );
  },
  importSnapshot(
    slug: string,
    snapshotId: string,
    body: Omit<ImportSnapshotRequest, "snapshot_id">,
  ): Promise<ImportSnapshotResult> {
    return request(`/api/projects/${enc(slug)}/snapshots/${enc(snapshotId)}/import`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  // Local Agent Bridge (Track F5)
  listAgentProviders(projectSlug?: string): Promise<{ providers: AgentProviderInfoDto[] }> {
    const qs = projectSlug ? `?project_slug=${enc(projectSlug)}` : "";
    return request(`/api/agent/providers${qs}`);
  },
  setAgentWorkspace(slug: string, provider: AgentProviderId, workspace: AgentWorkspaceDto | null) {
    return request<{ workspace: AgentWorkspaceDto | null }>("/api/projects/" + enc(slug) + "/agent/workspace", {
      method: "PATCH", body: JSON.stringify({ provider, workspace }),
    });
  },
  listAgentThreads(
    slug: string,
    opts?: { discover?: boolean },
  ): Promise<{
    threads: AgentThreadDto[];
    last_provider: AgentProviderId | null;
    discovery_warning?: string;
  }> {
    const qs = opts?.discover ? "?discover=1" : "";
    return request(`/api/projects/${enc(slug)}/agent/threads${qs}`);
  },
  createAgentThread(
    slug: string,
    body: {
      provider: AgentProviderId;
      project_id?: string;
      cwd?: string;
      title?: string;
      evidence_refs?: AgentEvidenceRefDto[];
      model?: string | { provider: string; id: string };
      reasoning_effort?: string;
      approval_mode?: string;
      visibility?: "visible" | "background";
    },
  ): Promise<{ thread: AgentThreadDto }> {
    return request(`/api/projects/${enc(slug)}/agent/threads`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },
  getAgentThread(
    slug: string,
    threadId: string,
  ): Promise<{ thread: AgentThreadDto; state: Record<string, unknown> }> {
    return request(`/api/projects/${enc(slug)}/agent/threads/${enc(threadId)}`);
  },
  stopAgentThread(
    slug: string,
    threadId: string,
    runId?: string,
  ): Promise<{ stopped: boolean }> {
    return request(`/api/projects/${enc(slug)}/agent/threads/${enc(threadId)}/stop`, {
      method: "POST",
      body: JSON.stringify(runId ? { run_id: runId } : {}),
    });
  },
  async respondAgentThread(
    slug: string,
    threadId: string,
    body:
      | { request_id: string | number; response: Record<string, unknown> }
      | { run_id: string; text: string },
  ): Promise<{ run?: AgentStartedRunDto }> {
    const res = await fetch(
      `/api/projects/${enc(slug)}/agent/threads/${enc(threadId)}/respond`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const errData = (await res.json()) as { error?: string };
        if (errData?.error) msg = errData.error;
      } catch {
        // ignore
      }
      throw new ApiError(msg, res.status);
    }
    if (res.status === 204) return {};
    return (await res.json()) as { run?: AgentStartedRunDto };
  },
  patchAgentThreadConfig(
    slug: string,
    threadId: string,
    body: AgentThreadConfigDto,
  ): Promise<{ thread: AgentThreadDto; state: Record<string, unknown> }> {
    return request(`/api/projects/${enc(slug)}/agent/threads/${enc(threadId)}/config`, {
      method: "PATCH",
      body: JSON.stringify(body),
    });
  },
  agentMessageStreamUrl(slug: string, threadId: string): string {
    return `/api/projects/${enc(slug)}/agent/threads/${enc(threadId)}/messages`;
  },
  agentEventStreamUrl(slug: string, threadId: string): string {
    return `/api/projects/${enc(slug)}/agent/threads/${enc(threadId)}/events`;
  },
};

export type { OpenFields };
