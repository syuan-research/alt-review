import type {
  BinaryVerdict,
  CalibrationEvent,
  CalibrationStatsDto,
  CodebookFile,
  CodeNode,
  Coding,
  CriteriaFile,
  Criterion,
  CriterionGradeEvent,
  DecideStagingRequest,
  DecideStagingResponse,
  DriftContextDto,
  EvalMethod,
  ImportSnapshotRequest,
  ImportSnapshotResult,
  MergeCodeRequest,
  OpenFields,
  PollCursorDto,
  ProjectConfig,
  ProjectSummaryDto,
  Quotation,
  ResolvedStagingItem,
  RestoreCodingRequest,
  SearchHitDto,
  SnapshotDiffDto,
  SnapshotMeta,
  SourceAnnotationsDto,
  SourceBlockPreviewDto,
  SourceListItemDto,
  SourceMeta,
  SplitCodeRequest,
  UpdateSourceStateRequest,
  UpsertCodingRequest,
  WorkbenchSourceDetailDto,
} from "@tracecraft/core";

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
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
    try {
      const data = (await res.json()) as { error?: string };
      if (data?.error) message = data.error;
    } catch {
      // ignore non-json error body
    }
    throw new ApiError(message, res.status);
  }
  return (await res.json()) as T;
}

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

const enc = encodeURIComponent;

export const api = {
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
  listSources(slug: string): Promise<SourceListItemDto[]> {
    return request(`/api/projects/${enc(slug)}/sources`);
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
    },
  ): Promise<{
    meta: SourceMeta;
    created: boolean;
    appended_blocks?: number;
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
      templates?: string[];
      eval_method?: EvalMethod | null;
      needs_review?: boolean;
    },
  ): Promise<CodeNode> {
    return request(`/api/projects/${enc(slug)}/codes/${enc(codeId)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    });
  },
  moveCode(slug: string, codeId: string, parentId: string | null): Promise<CodeNode> {
    return request(`/api/projects/${enc(slug)}/codes/${enc(codeId)}/move`, {
      method: "POST",
      body: JSON.stringify({ parent_id: parentId }),
    });
  },
  mergeCodes(slug: string, body: MergeCodeRequest): Promise<{ migrated_codings: number }> {
    return request(`/api/projects/${enc(slug)}/codes/merge`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },
  splitCode(slug: string, body: SplitCodeRequest): Promise<CodeNode[]> {
    return request(`/api/projects/${enc(slug)}/codes/split`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  // Codings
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
  ): Promise<{ restored: SnapshotMeta; backup: SnapshotMeta }> {
    return request(`/api/projects/${enc(slug)}/snapshots/${enc(snapshotId)}/restore`, {
      method: "POST",
      body: "{}",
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
};

export type { OpenFields };
