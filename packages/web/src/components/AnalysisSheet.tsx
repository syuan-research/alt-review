import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  BinaryVerdict,
  CodeExemplar,
  CodeNode,
  Coding,
  Quotation,
  QuotationTarget,
  ReviewState,
  SourceListItemDto,
  WorkbenchSourceDetailDto,
} from "@tracecraft/core";
import { api } from "../api.js";
import { groupBlocksByTurn, roleLabel, targetTouchesTurn } from "../utils.js";

export type SheetView = "codings" | "triage" | "code-focus";
export type SheetLayoutMode = "peek" | "split";

interface AnalysisSheetProps {
  projectSlug: string;
  sources: SourceListItemDto[];
  codes: CodeNode[];
  dataVersion: number;
  shortcutsDisabled?: boolean;
  initialFocusCodeId?: string | null;
  onJumpToReader: (sourceId: string, opts?: { turnIdx?: number; quotationId?: string }) => void;
  onDataMutated: () => Promise<void>;
  onTrashSource: (source: SourceListItemDto) => Promise<void>;
  onOpenCodePicker: (
    sourceId: string,
    target: QuotationTarget,
    existingQuotationId: string,
    existingCodeIds: string[],
    existingMemo: string,
    anchorRect: DOMRect,
  ) => void;
}

const REVIEW_STATE_LABELS: Record<ReviewState, string> = {
  unreviewed: "未看",
  in_progress: "审阅中",
  reviewed: "已看",
  deferred: "暂缓",
};

const ROLE_LABELS: Record<CodeExemplar["role"], string> = {
  typical: "典型正例",
  atypical: "非典型正例",
  close_but_no: "边界反例",
};

function quotationPreviewText(q: Quotation | undefined): string {
  if (!q) return "（片段缺失）";
  const t = q.target;
  switch (t.kind) {
    case "pdf_region": return `PDF p.${t.page_number} · ${t.excerpt || "区域"}`;
    case "text_span": return `「${t.exact}」`;
    case "multi_span": return `「${t.segments.map(s => s.exact).join(" … ")}」`;
    case "whole_source": return "[整篇/整条]";
    case "block_range": return `[块区间 ${t.start_block_id}..${t.end_block_id}]`;
  }
}

function collectDescendantCodeIds(codes: readonly CodeNode[], rootId: string): Set<string> {
  const out = new Set<string>([rootId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const c of codes) {
      if (!c.merged_into && c.parent_id && out.has(c.parent_id) && !out.has(c.code_id)) {
        out.add(c.code_id);
        grew = true;
      }
    }
  }
  return out;
}

export const AnalysisSheet: React.FC<AnalysisSheetProps> = ({
  projectSlug,
  sources,
  codes,
  dataVersion,
  shortcutsDisabled = false,
  initialFocusCodeId,
  onJumpToReader,
  onDataMutated,
  onTrashSource,
  onOpenCodePicker,
}) => {
  const activeCodes = useMemo(() => codes.filter((c) => !c.merged_into), [codes]);
  const codeMap = useMemo(() => new Map(codes.map((c) => [c.code_id, c])), [codes]);
  const sourceMap = useMemo(() => new Map(sources.map((s) => [s.source_id, s])), [sources]);

  const [view, setView] = useState<SheetView>(initialFocusCodeId ? "code-focus" : "codings");
  const [layoutMode, setLayoutMode] = useState<SheetLayoutMode>("peek");

  // Project-wide annotations loaded in ONE single request (zero N+1!)
  const [quotations, setQuotations] = useState<Quotation[]>([]);
  const [codings, setCodings] = useState<Coding[]>([]);
  const [exemplars, setExemplars] = useState<CodeExemplar[]>([]);
  const [loading, setLoading] = useState(true);

  // Filters
  const [query, setQuery] = useState("");
  const [codeFilter, setCodeFilter] = useState<string>("");
  const [sourceFilter, setSourceFilter] = useState<string>("");
  const [harnessFilter, setHarnessFilter] = useState<string>("");
  const [triageFilter, setTriageFilter] = useState<ReviewState | "all">("all");
  const [focusCodeId, setFocusCodeId] = useState<string>(
    initialFocusCodeId || activeCodes[0]?.code_id || "",
  );

  // Selected row for Side-Peek / Split-Screen synced reader
  const [selectedCodingId, setSelectedCodingId] = useState<string | null>(null);
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(sources[0]?.source_id ?? null);
  const [selectedQuotationId, setSelectedQuotationId] = useState<string | null>(null);
  const [peekOpen, setPeekOpen] = useState(false);

  // On-demand cached SourceDetail for Side-Peek / Split-Screen reader preview
  const detailCacheRef = useRef<Map<string, WorkbenchSourceDetailDto>>(new Map());
  const [previewDetail, setPreviewDetail] = useState<WorkbenchSourceDetailDto | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  // Local memo draft edits per coding row
  const [memoDrafts, setMemoDrafts] = useState<Record<string, string>>({});

  useEffect(() => {
    if (initialFocusCodeId) {
      setFocusCodeId(initialFocusCodeId);
      setView("code-focus");
    }
  }, [initialFocusCodeId]);

  useEffect(() => {
    if (!focusCodeId && activeCodes.length > 0) {
      setFocusCodeId(activeCodes[0].code_id);
    }
  }, [focusCodeId, activeCodes]);

  // Single project-wide fetch synchronized with App's dataVersion (2s polling + mutations)
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api
      .getProjectAnnotations(projectSlug)
      .then((res) => {
        if (cancelled) return;
        setQuotations(res.quotations);
        setCodings(res.codings);
        setExemplars(res.exemplars);
      })
      .catch(() => {
        // non-fatal
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectSlug, dataVersion]);

  // Clear cached source details when project or underlying data changes
  useEffect(() => {
    detailCacheRef.current.clear();
  }, [projectSlug, dataVersion]);

  const quotationMap = useMemo(
    () => new Map(quotations.map((q) => [q.quotation_id, q])),
    [quotations],
  );
  const codingByQuotation = useMemo(
    () => new Map(codings.map((c) => [c.quotation_id, c])),
    [codings],
  );
  const harnesses = useMemo(
    () => Array.from(new Set(sources.map((s) => s.harness))).sort(),
    [sources],
  );

  // Whole-source trajectory codings map for Triage view
  const wholeSourceCodingsBySource = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const c of codings) {
      const q = quotationMap.get(c.quotation_id);
      if (q?.target.kind === "whole_source") {
        const list = map.get(c.source_id) ?? [];
        for (const cid of c.code_ids) {
          if (!list.includes(cid)) list.push(cid);
        }
        map.set(c.source_id, list);
      }
    }
    return map;
  }, [codings, quotationMap]);

  // ---- View 1: Filtered Codings / Quotations ----
  const filteredCodings = useMemo(() => {
    const branchIds =
      codeFilter && codeFilter !== "__uncoded__"
        ? collectDescendantCodeIds(codes, codeFilter)
        : null;
    const needle = query.trim().toLowerCase();
    return codings.filter((c) => {
      const src = sourceMap.get(c.source_id);
      if (!src) return false;
      if (sourceFilter && c.source_id !== sourceFilter) return false;
      if (harnessFilter && src.harness !== harnessFilter) return false;
      if (codeFilter === "__uncoded__" && c.code_ids.length > 0) return false;
      if (branchIds && !c.code_ids.some((id) => branchIds.has(id))) return false;
      if (needle) {
        const qText = quotationPreviewText(quotationMap.get(c.quotation_id)).toLowerCase();
        const cNames = c.code_ids.map((id) => codeMap.get(id)?.name ?? "").join(" ").toLowerCase();
        if (
          !qText.includes(needle) &&
          !c.memo.toLowerCase().includes(needle) &&
          !src.title.toLowerCase().includes(needle) &&
          !cNames.includes(needle)
        ) {
          return false;
        }
      }
      return true;
    });
  }, [codings, codes, codeFilter, sourceFilter, harnessFilter, query, sourceMap, quotationMap, codeMap]);

  // ---- View 2: Filtered Sources / Triage ----
  const filteredSources = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return sources.filter((s) => {
      if (triageFilter !== "all" && s.review_state !== triageFilter) return false;
      if (harnessFilter && s.harness !== harnessFilter) return false;
      if (needle) {
        if (
          !s.title.toLowerCase().includes(needle) &&
          !s.harness.toLowerCase().includes(needle) &&
          !(s.primary_model ?? "").toLowerCase().includes(needle)
        ) {
          return false;
        }
      }
      return true;
    });
  }, [sources, triageFilter, harnessFilter, query]);

  // ---- View 3: Single-Code Focus (Positive Hits vs Close-but-no Boundary) ----
  const focusPositiveItems = useMemo(() => {
    if (!focusCodeId) return [];
    const branchIds = collectDescendantCodeIds(codes, focusCodeId);
    const exemplarByQuote = new Map<string, CodeExemplar>();
    for (const ex of exemplars) {
      if (ex.code_id === focusCodeId && ex.role !== "close_but_no") {
        exemplarByQuote.set(ex.quotation_id, ex);
      }
    }
    return codings
      .filter((c) => c.code_ids.some((id) => branchIds.has(id)) && sourceMap.has(c.source_id))
      .map((c) => ({
        coding: c,
        quotation: quotationMap.get(c.quotation_id),
        exemplar: exemplarByQuote.get(c.quotation_id) ?? null,
      }));
  }, [focusCodeId, codes, exemplars, codings, sourceMap, quotationMap]);

  const focusCloseButNoItems = useMemo(() => {
    if (!focusCodeId) return [];
    return exemplars
      .filter((ex) => ex.code_id === focusCodeId && ex.role === "close_but_no" && sourceMap.has(ex.source_id))
      .map((ex) => ({
        exemplar: ex,
        quotation: quotationMap.get(ex.quotation_id),
        coding: codingByQuotation.get(ex.quotation_id) ?? null,
      }));
  }, [focusCodeId, exemplars, sourceMap, quotationMap, codingByQuotation]);

  // Load detail for Side-Peek or Split-Screen reader preview
  const activePreviewSourceId = selectedSourceId;
  const showDetailPane = layoutMode === "split" || peekOpen;

  useEffect(() => {
    if (!showDetailPane || !activePreviewSourceId) return;
    const cached = detailCacheRef.current.get(activePreviewSourceId);
    if (cached) {
      setPreviewDetail(cached);
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);
    api
      .getSourceDetail(projectSlug, activePreviewSourceId)
      .then((detail) => {
        if (cancelled) return;
        detailCacheRef.current.set(activePreviewSourceId, detail);
        setPreviewDetail(detail);
      })
      .catch(() => {
        if (!cancelled) setPreviewDetail(null);
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectSlug, showDetailPane, activePreviewSourceId, dataVersion]);

  // Keyboard j/k + Enter stepping for Triage view (scoped cleanly inside AnalysisSheet!)
  useEffect(() => {
    if (view !== "triage" || shortcutsDisabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.tagName === "BUTTON" ||
          target.tagName === "A" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (filteredSources.length === 0) return;
      const curIdx = filteredSources.findIndex((s) => s.source_id === selectedSourceId);
      if (e.key === "j") {
        e.preventDefault();
        const next = filteredSources[Math.min(filteredSources.length - 1, curIdx + 1)];
        if (next) {
          setSelectedSourceId(next.source_id);
          setSelectedQuotationId(null);
          setSelectedCodingId(null);
        }
      } else if (e.key === "k") {
        e.preventDefault();
        const prev = filteredSources[Math.max(0, curIdx <= 0 ? 0 : curIdx - 1)];
        if (prev) {
          setSelectedSourceId(prev.source_id);
          setSelectedQuotationId(null);
          setSelectedCodingId(null);
        }
      } else if (e.key === "Enter" && selectedSourceId && curIdx >= 0) {
        e.preventDefault();
        onJumpToReader(selectedSourceId);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [view, shortcutsDisabled, filteredSources, selectedSourceId, onJumpToReader]);

  const handleSaveMemoInline = useCallback(
    async (c: Coding) => {
      const draft = memoDrafts[c.coding_id];
      if (draft === undefined) return;
      setMemoDrafts((prev) => {
        const next = { ...prev };
        delete next[c.coding_id];
        return next;
      });
      if (draft === c.memo) return;
      await api.upsertCoding(projectSlug, {
        source_id: c.source_id,
        quotation_id: c.quotation_id,
        code_ids: c.code_ids,
        memo: draft,
      });
      await onDataMutated();
    },
    [memoDrafts, projectSlug, onDataMutated],
  );

  const handleUpdateSourceField = useCallback(
    async (sourceId: string, patch: { review_state?: ReviewState; verdict?: BinaryVerdict | null }) => {
      await api.updateSourceState(projectSlug, sourceId, patch);
      detailCacheRef.current.delete(sourceId);
      await onDataMutated();
    },
    [projectSlug, onDataMutated],
  );

  const selectCodingRow = (c: Coding) => {
    setSelectedCodingId(c.coding_id);
    setSelectedQuotationId(c.quotation_id);
    setSelectedSourceId(c.source_id);
    if (layoutMode === "peek") setPeekOpen(true);
  };

  const selectSourceRow = (s: SourceListItemDto) => {
    setSelectedSourceId(s.source_id);
    setSelectedCodingId(null);
    setSelectedQuotationId(null);
    if (layoutMode === "peek") setPeekOpen(true);
  };

  // Compute preview turns for Side-Peek / Split-Screen synced reader (use fresh quotationMap!)
  const previewTurns = useMemo(() => {
    if (!previewDetail) return [];
    const all = groupBlocksByTurn(previewDetail.blocks);
    if (!selectedQuotationId) return all.slice(0, 12);
    const quote =
      quotationMap.get(selectedQuotationId) ??
      previewDetail.quotations.find((q) => q.quotation_id === selectedQuotationId);
    if (!quote || quote.target.kind === "whole_source") return all.slice(0, 12);
    const b2t = new Map(previewDetail.blocks.map((b) => [b.block_id, b.turn_idx]));
    const hitIdx = all.findIndex((t) => targetTouchesTurn(quote.target, t.turn_idx, b2t));
    if (hitIdx < 0) return all.slice(0, 12);
    const lo = Math.max(0, hitIdx - 2);
    const hi = Math.min(all.length, hitIdx + 4);
    return all.slice(lo, hi);
  }, [previewDetail, selectedQuotationId, quotationMap]);

  const previewTargetTurnIdx = useMemo(() => {
    if (!previewDetail || !selectedQuotationId) return null;
    const quote =
      quotationMap.get(selectedQuotationId) ??
      previewDetail.quotations.find((q) => q.quotation_id === selectedQuotationId);
    if (!quote || quote.target.kind === "whole_source") return null;
    const b2t = new Map(previewDetail.blocks.map((b) => [b.block_id, b.turn_idx]));
    const hit = groupBlocksByTurn(previewDetail.blocks).find((t) =>
      targetTouchesTurn(quote.target, t.turn_idx, b2t),
    );
    return hit?.turn_idx ?? null;
  }, [previewDetail, selectedQuotationId, quotationMap]);

  const renderDetailPane = () => {
    if (!showDetailPane) return null;
    const activeSource = activePreviewSourceId ? sourceMap.get(activePreviewSourceId) ?? null : null;
    const activeQuotation = selectedQuotationId ? quotationMap.get(selectedQuotationId) ?? null : null;
    const activeCoding = selectedCodingId
      ? codings.find((c) => c.coding_id === selectedCodingId) ?? null
      : selectedQuotationId
        ? codingByQuotation.get(selectedQuotationId) ?? null
        : null;

    const containerClass = layoutMode === "split" ? "sheet-split-pane" : "sheet-peek-drawer";

    return (
      <aside className={containerClass} data-testid={`sheet-detail-${layoutMode}`}>
        <div className="sheet-detail-head">
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: "var(--fs-sm)", fontWeight: 600, color: "var(--ink)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {activeSource?.title ?? "选择左侧条目查看上下文"}
            </div>
            {activeSource && (
              <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>
                {activeSource.harness} · {REVIEW_STATE_LABELS[activeSource.review_state]} · {activeSource.turn_count} 轮
              </div>
            )}
          </div>
          <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
            {activeSource && (
              <button
                type="button"
                className="flat-btn primary"
                data-testid="sheet-open-in-reader-btn"
                onClick={() =>
                  onJumpToReader(activeSource.source_id, {
                    turnIdx: previewTargetTurnIdx ?? undefined,
                    quotationId: selectedQuotationId ?? undefined,
                  })
                }
              >
                在阅读器中打开
              </button>
            )}
            {layoutMode === "peek" && (
              <button type="button" className="micro-btn" onClick={() => setPeekOpen(false)}>
                关闭
              </button>
            )}
          </div>
        </div>

        <div className="sheet-detail-scroll">
          {!activeSource ? (
            <div style={{ fontSize: "var(--fs-sm)", color: "var(--text-3)" }}>
              点击左侧任意标注片段或会话，即可在{layoutMode === "split" ? "右侧分屏" : "侧抽屉"}直接查看原文上下文并微调标注。
            </div>
          ) : (
            <>
              {activeQuotation && (
                <div className="wc-note active-note">
                  <div style={{ fontSize: "var(--fs-sm)", color: "var(--ink)", marginBottom: 6 }}>
                    {quotationPreviewText(activeQuotation)}
                  </div>
                  {activeCoding && (
                    <div className="wc-chips" style={{ marginBottom: 6 }}>
                      {activeCoding.code_ids.length === 0 ? (
                        <span className="uncoded-pill">仅 Memo</span>
                      ) : (
                        activeCoding.code_ids.map((cid) => {
                          const node = codeMap.get(cid);
                          return (
                            <span key={cid} className="chip">
                              <span className="code-dot" style={{ background: node?.color || "var(--steel)" }} />
                              <span>{node?.name ?? cid}</span>
                            </span>
                          );
                        })
                      )}
                      <button
                        type="button"
                        className="chip-add"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenCodePicker(
                            activeCoding.source_id,
                            activeQuotation.target,
                            activeQuotation.quotation_id,
                            activeCoding.code_ids,
                            activeCoding.memo,
                            e.currentTarget.getBoundingClientRect(),
                          );
                        }}
                      >
                        {activeCoding.code_ids.length === 0 ? "+ 添加编码" : "+ 改编码"}
                      </button>
                    </div>
                  )}
                  {activeCoding?.memo && (
                    <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-2)" }}>
                      Memo：{activeCoding.memo}
                    </div>
                  )}
                </div>
              )}

              <div className="sec-title" style={{ marginTop: 4 }}>
                <span>原文上下文{previewTargetTurnIdx ? `（围绕 #${previewTargetTurnIdx}）` : ""}</span>
              </div>
              {previewLoading ? (
                <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>加载上下文中…</div>
              ) : (
                previewTurns.map((t) => {
                  const isTarget = previewTargetTurnIdx === t.turn_idx;
                  const prose = t.blocks
                    .filter((b) => b.kind === "message")
                    .map((b) => b.content)
                    .join("\n");
                  return (
                    <div
                      key={t.turn_idx}
                      className={`sheet-turn-ctx${t.role === "user" ? " is-user" : ""}${isTarget ? " is-target" : ""}`}
                    >
                      <div className="sheet-turn-ctx-head">
                        <strong>
                          {roleLabel(t.role)} #{t.turn_idx}
                        </strong>
                        {t.model && <span>{t.model}</span>}
                      </div>
                      <div style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                        {prose.slice(0, 600)}
                        {prose.length > 600 ? "…" : ""}
                      </div>
                    </div>
                  );
                })
              )}
            </>
          )}
        </div>
      </aside>
    );
  };

  return (
    <div className="sheet-shell" data-testid="analysis-sheet">
      <header className="sheet-head">
        <div className="sheet-head-row">
          <div className="sheet-view-tabs" role="tablist" aria-label="分析总表视图切换">
            <button
              type="button"
              role="tab"
              aria-selected={view === "codings"}
              className={`sheet-view-tab${view === "codings" ? " active" : ""}`}
              data-testid="sheet-view-codings"
              onClick={() => setView("codings")}
            >
              标注片段 ({codings.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === "triage"}
              className={`sheet-view-tab${view === "triage" ? " active" : ""}`}
              data-testid="sheet-view-triage"
              onClick={() => setView("triage")}
            >
              会话与 Triage ({sources.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === "code-focus"}
              className={`sheet-view-tab${view === "code-focus" ? " active" : ""}`}
              data-testid="sheet-view-code-focus"
              onClick={() => setView("code-focus")}
            >
              单 Code 聚焦
            </button>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              className={`flat-btn${layoutMode === "peek" ? " primary" : ""}`}
              data-testid="sheet-layout-peek"
              onClick={() => setLayoutMode("peek")}
              title="默认侧抽屉预览（点击行滑出上下文）"
            >
              Side-Peek
            </button>
            <button
              type="button"
              className={`flat-btn${layoutMode === "split" ? " primary" : ""}`}
              data-testid="sheet-layout-split"
              onClick={() => setLayoutMode("split")}
              title="左右分屏对照（左表 + 右侧联动阅读上下文）"
            >
              分屏对照
            </button>
          </div>
        </div>

        {/* Context-aware Notion/Feishu filter bar */}
        <div className="sheet-filters">
          {view !== "code-focus" && (
            <input
              className="flat-input"
              style={{ width: 210 }}
              placeholder={view === "triage" ? "筛选会话标题 / 模型…" : "搜索摘录 / 编码 / Memo…"}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          )}

          {view === "codings" && (
            <>
              <select
                className="flat-select"
                style={{ width: 150 }}
                value={codeFilter}
                onChange={(e) => setCodeFilter(e.target.value)}
                data-testid="sheet-code-filter"
              >
                <option value="">全部编码（含子树）</option>
                <option value="__uncoded__">仅看无编码 Memo</option>
                {activeCodes.map((c) => (
                  <option key={c.code_id} value={c.code_id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <select
                className="flat-select"
                style={{ width: 150 }}
                value={sourceFilter}
                onChange={(e) => setSourceFilter(e.target.value)}
              >
                <option value="">全部会话</option>
                {sources.map((s) => (
                  <option key={s.source_id} value={s.source_id}>
                    {s.title}
                  </option>
                ))}
              </select>
            </>
          )}

          {view === "triage" && (
            <div style={{ display: "inline-flex", gap: 4 }}>
              {(["all", "unreviewed", "in_progress", "reviewed", "deferred"] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  className={`filter-chip${triageFilter === st ? " active" : ""}`}
                  onClick={() => setTriageFilter(st)}
                >
                  {st === "all" ? "全部" : REVIEW_STATE_LABELS[st]}
                </button>
              ))}
            </div>
          )}

          {view !== "code-focus" && harnesses.length > 1 && (
            <select
              className="flat-select"
              style={{ width: 115 }}
              value={harnessFilter}
              onChange={(e) => setHarnessFilter(e.target.value)}
            >
              <option value="">全部来源</option>
              {harnesses.map((h) => (
                <option key={h} value={h}>
                  {h}
                </option>
              ))}
            </select>
          )}

          {view === "code-focus" && (
            <>
              <span style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>聚焦编码：</span>
              <select
                className="flat-select"
                style={{ width: 220 }}
                value={focusCodeId}
                onChange={(e) => setFocusCodeId(e.target.value)}
                data-testid="sheet-focus-code-select"
              >
                {activeCodes.map((c) => (
                  <option key={c.code_id} value={c.code_id}>
                    {c.name}
                  </option>
                ))}
              </select>
              {focusCodeId && codeMap.get(focusCodeId)?.definition && (
                <span style={{ fontSize: "var(--fs-xs)", color: "var(--text-2)" }}>
                  {codeMap.get(focusCodeId)?.definition}
                </span>
              )}
            </>
          )}
        </div>
      </header>

      <div className={`sheet-body${layoutMode === "split" ? " split-mode" : ""}`}>
        <div className="sheet-table-wrap">
          {loading ? (
            <div style={{ padding: 20, fontSize: "var(--fs-sm)", color: "var(--text-3)" }}>加载中…</div>
          ) : view === "codings" ? (
            filteredCodings.length === 0 ? (
              <div style={{ padding: 20, fontSize: "var(--fs-sm)", color: "var(--text-3)" }}>
                当前筛选下暂无标注片段。
              </div>
            ) : (
              <table className="sheet-table" data-testid="sheet-codings-table">
                <thead>
                  <tr>
                    <th>摘录 / 目标</th>
                    <th>编码</th>
                    <th>Segment Memo（点击可改）</th>
                    <th>来源会话</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredCodings.map((c) => {
                    const q = quotationMap.get(c.quotation_id);
                    const src = sourceMap.get(c.source_id);
                    const isSel = selectedCodingId === c.coding_id;
                    const draft = memoDrafts[c.coding_id] ?? c.memo;
                    return (
                      <tr
                        key={c.coding_id}
                        className={isSel ? "selected" : undefined}
                        data-testid={`sheet-coding-row-${c.coding_id}`}
                        onClick={() => selectCodingRow(c)}
                      >
                        <td>
                          <div className="sheet-excerpt">{quotationPreviewText(q)}</div>
                        </td>
                        <td>
                          <div className="wc-chips">
                            {c.code_ids.length === 0 ? (
                              <span className="uncoded-pill">仅 Memo</span>
                            ) : (
                              c.code_ids.map((cid) => {
                                const node = codeMap.get(cid);
                                return (
                                  <span key={cid} className="chip">
                                    <span className="code-dot" style={{ background: node?.color || "var(--steel)" }} />
                                    <span>{node?.name ?? cid}</span>
                                  </span>
                                );
                              })
                            )}
                            {q && (
                              <button
                                type="button"
                                className="chip-add"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onOpenCodePicker(
                                    c.source_id,
                                    q.target,
                                    q.quotation_id,
                                    c.code_ids,
                                    c.memo,
                                    e.currentTarget.getBoundingClientRect(),
                                  );
                                }}
                              >
                                {c.code_ids.length === 0 ? "+ 编码" : "+"}
                              </button>
                            )}
                          </div>
                        </td>
                        <td onClick={(e) => e.stopPropagation()}>
                          <input
                            className="sheet-memo-input"
                            placeholder="补一条 Memo…"
                            value={draft}
                            onChange={(e) =>
                              setMemoDrafts((prev) => ({ ...prev, [c.coding_id]: e.target.value }))
                            }
                            onBlur={() => void handleSaveMemoInline(c)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur();
                            }}
                          />
                        </td>
                        <td style={{ whiteSpace: "nowrap" }}>
                          <div style={{ fontSize: "var(--fs-xs)", color: "var(--ink)" }}>{src?.title ?? c.source_id}</div>
                          <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>{src?.harness}</div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )
          ) : view === "triage" ? (
            <table className="sheet-table" data-testid="sheet-triage-table">
              <thead>
                <tr>
                  <th>会话（键盘 j/k 步进，Enter 进阅读器）</th>
                  <th>审阅状态</th>
                  <th>整条判定</th>
                  <th>轨迹级编码</th>
                  <th>规模 / 待审</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredSources.map((s) => {
                  const isSel = selectedSourceId === s.source_id;
                  const wholeCodes = wholeSourceCodingsBySource.get(s.source_id) ?? [];
                  return (
                    <tr
                      key={s.source_id}
                      className={isSel ? "selected" : undefined}
                      data-testid={`sheet-triage-row-${s.source_id}`}
                      onClick={() => selectSourceRow(s)}
                    >
                      <td>
                        <div style={{ fontWeight: 550, color: "var(--ink)" }}>{s.title}</div>
                        <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>
                          {s.harness}
                          {s.primary_model ? ` · ${s.primary_model}` : ""}
                        </div>
                      </td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <select
                          className="flat-select"
                          style={{ width: 92 }}
                          value={s.review_state}
                          data-testid={`triage-state-${s.source_id}`}
                          onChange={(e) =>
                            void handleUpdateSourceField(s.source_id, {
                              review_state: e.target.value as ReviewState,
                            })
                          }
                        >
                          <option value="unreviewed">未看</option>
                          <option value="in_progress">审阅中</option>
                          <option value="reviewed">已看</option>
                          <option value="deferred">暂缓</option>
                        </select>
                      </td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <div style={{ display: "inline-flex", gap: 4 }}>
                          <button
                            type="button"
                            className={`filter-chip${s.verdict === "pass" ? " active" : ""}`}
                            onClick={() =>
                              void handleUpdateSourceField(s.source_id, {
                                verdict: s.verdict === "pass" ? null : "pass",
                              })
                            }
                          >
                            Pass
                          </button>
                          <button
                            type="button"
                            className={`filter-chip${s.verdict === "fail" ? " active" : ""}`}
                            onClick={() =>
                              void handleUpdateSourceField(s.source_id, {
                                verdict: s.verdict === "fail" ? null : "fail",
                              })
                            }
                          >
                            Fail
                          </button>
                        </div>
                      </td>
                      <td>
                        <div className="wc-chips">
                          {wholeCodes.length === 0 ? (
                            <span style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>—</span>
                          ) : (
                            wholeCodes.map((cid) => {
                              const node = codeMap.get(cid);
                              return (
                                <span key={cid} className="chip">
                                  <span className="code-dot" style={{ background: node?.color || "var(--steel)" }} />
                                  <span>{node?.name ?? cid}</span>
                                </span>
                              );
                            })
                          )}
                        </div>
                      </td>
                      <td style={{ whiteSpace: "nowrap", fontSize: "var(--fs-xs)", color: "var(--text-2)" }}>
                        {s.turn_count} 轮 · {s.coding_count} 标
                        {s.pending_ai_count > 0 ? ` · AI ${s.pending_ai_count}` : ""}
                      </td>
                      <td style={{ whiteSpace: "nowrap" }} onClick={(e) => e.stopPropagation()}>
                        <div style={{ display: "inline-flex", gap: 4 }}>
                          <button
                            type="button"
                            className="micro-btn"
                            onClick={() => onJumpToReader(s.source_id)}
                          >
                            阅读
                          </button>
                          <button
                            type="button"
                            className="micro-btn"
                            data-testid={`triage-trash-${s.source_id}`}
                            onClick={() => void onTrashSource(s)}
                          >
                            移入回收站
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            /* View 3: Single-Code Focus (Positive Hits vs Close-but-no Boundary) */
            <div data-testid="sheet-code-focus-view">
              <div className="sheet-section-label">
                <span>正例命中（{focusPositiveItems.length}）</span>
                <span style={{ fontWeight: 400, color: "var(--text-3)" }}>含子编码与典型/非典型标记</span>
              </div>
              {focusPositiveItems.length === 0 ? (
                <div style={{ padding: "8px 0 14px", fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>
                  该编码下暂无正例命中。
                </div>
              ) : (
                <table className="sheet-table">
                  <thead>
                    <tr>
                      <th>代表性</th>
                      <th>摘录</th>
                      <th>Memo / 理由</th>
                      <th>来源</th>
                    </tr>
                  </thead>
                  <tbody>
                    {focusPositiveItems.map(({ coding: c, quotation: q, exemplar }) => (
                      <tr
                        key={c.coding_id}
                        className={selectedCodingId === c.coding_id ? "selected" : undefined}
                        onClick={() => selectCodingRow(c)}
                      >
                        <td style={{ whiteSpace: "nowrap" }}>
                          {exemplar ? (
                            <span className={`role-badge ${exemplar.role}`}>
                              {ROLE_LABELS[exemplar.role]}
                            </span>
                          ) : (
                            <span style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>常规命中</span>
                          )}
                        </td>
                        <td>
                          <div className="sheet-excerpt">{quotationPreviewText(q)}</div>
                        </td>
                        <td>{exemplar?.rationale || c.memo || "—"}</td>
                        <td style={{ whiteSpace: "nowrap", fontSize: "var(--fs-xs)" }}>
                          {sourceMap.get(c.source_id)?.title ?? c.source_id}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              <div className="sheet-section-label" style={{ marginTop: 20 }}>
                <span>边界反例区 · Close-but-no（{focusCloseButNoItems.length}）</span>
                <span style={{ fontWeight: 400, color: "var(--text-3)" }}>
                  未打此编码但极易误判的边界案例（不混入正例计数）
                </span>
              </div>
              {focusCloseButNoItems.length === 0 ? (
                <div style={{ padding: "8px 0", fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>
                  尚未标记边界反例。可在阅读器右栏或单 Code 详情中把易混淆片段加入此区。
                </div>
              ) : (
                <table className="sheet-table" data-testid="sheet-close-but-no-table">
                  <thead>
                    <tr>
                      <th>角色</th>
                      <th>摘录</th>
                      <th>为何不算（边界理由）</th>
                      <th>来源</th>
                    </tr>
                  </thead>
                  <tbody>
                    {focusCloseButNoItems.map(({ exemplar, quotation: q }) => (
                      <tr
                        key={exemplar.exemplar_id}
                        className={selectedQuotationId === exemplar.quotation_id ? "selected" : undefined}
                        onClick={() => {
                          setSelectedCodingId(null);
                          setSelectedQuotationId(exemplar.quotation_id);
                          setSelectedSourceId(exemplar.source_id);
                          if (layoutMode === "peek") setPeekOpen(true);
                        }}
                      >
                        <td style={{ whiteSpace: "nowrap" }}>
                          <span className="role-badge close_but_no">边界反例</span>
                        </td>
                        <td>
                          <div className="sheet-excerpt">{quotationPreviewText(q)}</div>
                        </td>
                        <td>{exemplar.rationale || "—"}</td>
                        <td style={{ whiteSpace: "nowrap", fontSize: "var(--fs-xs)" }}>
                          {sourceMap.get(exemplar.source_id)?.title ?? exemplar.source_id}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </div>

        {renderDetailPane()}
      </div>
    </div>
  );
};
