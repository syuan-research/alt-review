import { translate, useI18n } from "../i18n/index.js";
import { RoundCell, exportRounds, type useReadingRounds } from "./ReadingRounds.js";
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
} from "@alt-review/core";
import { SegmentSheet } from "./SegmentSheet.js";
import type { UndoEntry } from "../utils.js";
import { api, type SegmentLocation } from "../api.js";
import { groupBlocksByTurn, roleLabel, targetTouchesTurn } from "../utils.js";

export type SheetView = "codings" | "triage" | "code-focus";
export type SheetLayoutMode = "peek" | "split";

interface AnalysisSheetProps {
  projectSlug: string;
  onUndo: (item:UndoEntry)=>void;
  toast:(text:string,error?:boolean)=>void;
  projectName?: string;
  reading: ReturnType<typeof useReadingRounds>;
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
    existingQuotationId: string | null,
    existingCodeIds: string[],
    existingMemo: string,
    anchorRect: DOMRect,
    coding?: Coding,
    quote?: Quotation,
    anchor?: HTMLElement,
  ) => void;
}

const ROLE_LABEL_KEYS: Record<CodeExemplar["role"], "k0044" | "k0045" | "k0046"> = {
  typical: "k0044",
  atypical: "k0045",
  close_but_no: "k0046",
};

function quotationPreviewText(q: Quotation | undefined): string {
  if (!q) return translate("k0306");
  const t = q.target;
  switch (t.kind) {
    case "pdf_region": return `PDF p.${t.page_number} · ${t.excerpt || translate("k0307")}`;
    case "text_span": return translate("k1305", { v0: t.exact });
    case "multi_span": return translate("k1305", { v0: t.segments.map(s => s.exact).join(" … ") });
    case "whole_source": return translate("k0308");
    case "block_range": return translate("k0309", { v0: t.start_block_id, v1: t.end_block_id });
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
  projectSlug, onUndo, toast, projectName,
  reading,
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
  const { t: __t } = useI18n();
  const activeCodes = useMemo(() => codes.filter((c) => !c.merged_into), [codes]);
  const codeMap = useMemo(() => new Map(codes.map((c) => [c.code_id, c])), [codes]);
  const sourceMap = useMemo(() => new Map(sources.map((s) => [s.source_id, s])), [sources]);

  const [view, setView] = useState<SheetView>("codings");
  const [layoutMode, setLayoutMode] = useState<SheetLayoutMode>("split");

  // Project-wide annotations loaded in ONE single request (zero N+1!)
  const [quotations, setQuotations] = useState<Quotation[]>([]);
  const [codings, setCodings] = useState<Coding[]>([]);
  const [exemplars, setExemplars] = useState<CodeExemplar[]>([]);
  const [loading, setLoading] = useState(true);

  // Filters
  const [query, setQuery] = useState("");
  const [locations,setLocations] = useState<Record<string,SegmentLocation>>({});
  const [harnessFilter, setHarnessFilter] = useState<string>("");
  const [showAllRounds, setShowAllRounds] = useState(false);
  const activeRound = reading.rounds.find(r => r.id === reading.id) ?? reading.rounds[0];
  const columns = showAllRounds ? reading.rounds : activeRound ? [activeRound] : [];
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
      .getProjectAnnotations(projectSlug,{locations:true})
      .then((res) => {
        if (cancelled) return;
        setLocations(res.locations ?? {});
        setQuotations(res.quotations);
        setCodings(res.codings);
        setExemplars(res.exemplars);
      })
      .catch(e => {if (!cancelled) toast(e.message,true);})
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

  // ---- View 2: Filtered Sources / Triage ----
  const filteredSources = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return sources.filter((s) => {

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
  }, [sources, harnessFilter, query]);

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
  const showDetailPane = view !== "codings" && (layoutMode === "split" || peekOpen);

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
              {activeSource?.title ?? __t("k0310")}
            </div>
            {activeSource && (
              <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>
                {activeSource.harness}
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
                {__t("k0311")}
              </button>
            )}
            {layoutMode === "peek" && (
              <button type="button" className="micro-btn" onClick={() => setPeekOpen(false)}>
                {__t("k0312")}
              </button>
            )}
          </div>
        </div>

        <div className="sheet-detail-scroll">
          {!activeSource ? (
            <div style={{ fontSize: "var(--fs-sm)", color: "var(--text-3)" }}>
              {__t("k0313")}{layoutMode === "split" ? __t("k0314") : __t("k0315")}{__t("k0316")}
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
                        <span className="uncoded-pill">{__t("k0317")}</span>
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
                            e.currentTarget.getBoundingClientRect(), activeCoding, activeQuotation,
                          );
                        }}
                      >
                        {activeCoding.code_ids.length === 0 ? __t("k0318") : __t("k0319")}
                      </button>
                    </div>
                  )}
                  {activeCoding?.memo && (
                    <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-2)" }}>
                      Memo{__t("k1308")}{activeCoding.memo}
                    </div>
                  )}
                </div>
              )}

              <div className="sec-title" style={{ marginTop: 4 }}>
                <span>{__t("k0320")}{previewTargetTurnIdx ? __t("k0321", { v0: previewTargetTurnIdx }) : ""}</span>
              </div>
              {previewLoading ? (
                <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>{__t("k0322")}</div>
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
          <div className="sheet-view-tabs" role="tablist" aria-label={__t("k0323")}>
            <button
              type="button"
              role="tab"
              aria-selected={view === "codings"}
              className={`sheet-view-tab${view === "codings" ? " active" : ""}`}
              data-testid="sheet-view-codings"
              onClick={() => setView("codings")}
            >
              {__t("k0324")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === "triage"}
              className={`sheet-view-tab${view === "triage" ? " active" : ""}`}
              data-testid="sheet-view-triage"
              onClick={() => setView("triage")}
            >
              {__t("k0325")}{sources.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === "code-focus"}
              className={`sheet-view-tab${view === "code-focus" ? " active" : ""}`}
              data-testid="sheet-view-code-focus"
              onClick={() => setView("code-focus")}
            >
              {__t("k0326")}
            </button>
          </div>

          {projectName && (
            <span
              className="sheet-project-hint"
              data-testid="sheet-project-hint"
              title={__t("k1321")}
              aria-label={__t("k1321")}
            >
              {projectName}
            </span>
          )}
        </div>

        {view !== "codings" && <div className="sheet-filters">
          <div className="sheet-view-tabs">
            <button className="sheet-view-tab" aria-pressed={layoutMode==="peek"} onClick={()=>setLayoutMode("peek")}>{__t("k0327")}</button>
            <button className="sheet-view-tab" aria-pressed={layoutMode==="split"} onClick={()=>setLayoutMode("split")}>{__t("k0328")}</button>
          </div>
          {view !== "code-focus" && (
            <input
              className="flat-input"
              style={{ width: 210 }}
              placeholder={view === "triage" ? __t("k0329") : __t("k0330")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          )}

          {view === "triage" && <>
            {reading.rounds.length > 1 && <button className="flat-btn" onClick={()=>setShowAllRounds(!showAllRounds)}>
              {showAllRounds ? __t("k0331") : __t("k0332")}
            </button>}
            {reading.rounds.length > 0 && <button className="flat-btn" onClick={()=>exportRounds(reading.rounds,filteredSources)}>{__t("k0333")}</button>}
            {reading.error && <span role="alert">{reading.error}</span>}
          </>}

          {view !== "code-focus" && harnesses.length > 1 && (
            <select
              className="flat-select"
              style={{ width: 115 }}
              value={harnessFilter}
              onChange={(e) => setHarnessFilter(e.target.value)}
            >
              <option value="">{__t("k0334")}</option>
              {harnesses.map((h) => (
                <option key={h} value={h}>
                  {h}
                </option>
              ))}
            </select>
          )}

          {view === "code-focus" && (
            <>
              <span style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>{__t("k0335")}</span>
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
        </div>}
      </header>

      {view === "codings" ? <SegmentSheet slug={projectSlug} sources={sources} codes={codes}
        codings={codings} quotes={quotationMap} locations={locations} initialCode={initialFocusCodeId}
        refresh={onDataMutated} onUndo={onUndo} toast={toast} jump={onJumpToReader} edit={onOpenCodePicker}
      /> : <div className={`sheet-body${layoutMode === "split" ? " split-mode" : ""}`}>
        <div className="sheet-table-wrap">
          {loading ? (
            <div style={{ padding: 20, fontSize: "var(--fs-sm)", color: "var(--text-3)" }}>{__t("k0336")}</div>
          ) : view === "triage" ? (
            <table className="sheet-table" data-testid="sheet-triage-table">
              <thead>
                <tr>
                  <th>{__t("k1322")}</th>
                  {columns.map(r=><th key={r.id}>{r.name}</th>)}
                  <th>{__t("k0338")}</th>
                  <th>{__t("k0339")}</th>
                  <th>{__t("k0340")}</th>
                  <th>{__t("k0341")}</th>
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
                      {columns.map(r=><td key={r.id} onClick={e=>e.stopPropagation()}>
                        <RoundCell model={reading} round={r} file={s.source_id} />
                      </td>)}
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
                        {s.turn_count} {s.harness === "pdf" ? __t("k0342") : s.content_kind === "document" ? __t("k0343") : __t("k0344")} · {s.coded_segment_count ?? s.coding_count} {__t("k0345")}
                        {s.pending_ai_count > 0 ? ` · AI ${s.pending_ai_count}` : ""}
                      </td>
                      <td style={{ whiteSpace: "nowrap" }} onClick={(e) => e.stopPropagation()}>
                        <div style={{ display: "inline-flex", gap: 4 }}>
                          <button
                            type="button"
                            className="micro-btn"
                            onClick={() => onJumpToReader(s.source_id)}
                          >
                            {__t("k0346")}
                          </button>
                          <button
                            type="button"
                            className="micro-btn"
                            data-testid={`triage-trash-${s.source_id}`}
                            onClick={() => void onTrashSource(s)}
                          >
                            {__t("k0347")}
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
                <span>{__t("k0348")}{focusPositiveItems.length}{__t("k1307")}</span>
                <span style={{ fontWeight: 400, color: "var(--text-3)" }}>{__t("k0349")}</span>
              </div>
              {focusPositiveItems.length === 0 ? (
                <div style={{ padding: "8px 0 14px", fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>
                  {__t("k0350")}
                </div>
              ) : (
                <table className="sheet-table">
                  <thead>
                    <tr>
                      <th>{__t("k0351")}</th>
                      <th>{__t("k0352")}</th>
                      <th>{__t("k0353")}</th>
                      <th>{__t("k0354")}</th>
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
                              {__t(ROLE_LABEL_KEYS[exemplar.role])}
                            </span>
                          ) : (
                            <span style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>{__t("k0355")}</span>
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
                <span>{__t("k0356")}{focusCloseButNoItems.length}{__t("k1307")}</span>
                <span style={{ fontWeight: 400, color: "var(--text-3)" }}>
                  {__t("k0357")}
                </span>
              </div>
              {focusCloseButNoItems.length === 0 ? (
                <div style={{ padding: "8px 0", fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>
                  {__t("k0358")}
                </div>
              ) : (
                <table className="sheet-table" data-testid="sheet-close-but-no-table">
                  <thead>
                    <tr>
                      <th>{__t("k0359")}</th>
                      <th>{__t("k0352")}</th>
                      <th>{__t("k0360")}</th>
                      <th>{__t("k0354")}</th>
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
                          <span className="role-badge close_but_no">{__t("k0046")}</span>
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
      </div>}
    </div>
  );
};
