import { useI18n } from "../i18n/index.js";
import React, { useMemo, useState } from "react";
import type {
  AnchoredQuotationDto,
  BinaryVerdict,
  CalibrationStatsDto,
  CodeNode,
  Coding,
  Criterion,
  EvalMethod,
  ExemplarRole,
  OpenFields,
  QuotationTarget,
  ResolvedStagingItem,
  SourceListItemDto,
  SplitQuotationInput,
} from "@alt-review/core";
import { AgentSidebarTab } from "./AgentSidebarTab.js";
import { ChevronIcon, ThumbDownIcon, ThumbUpIcon } from "./Icons.js";
import { MemoWorkspace } from "./MemoWorkspace.js";
import { ResizableRail } from "./ResizableRail.js";
import {
  AiSuggestionCard,
  MarginNoteCard,
  type TurnAnnotationItem,
} from "./TurnStream.js";
import {
  describeQuotationTarget,
  resolveStagingTarget,
  targetFirstTurn,
  targetTouchesTurn,
} from "../utils.js";

export type RightTab = "focus" | "criteria" | "all" | "memo" | "agent";

interface RightRailProps {
  projectSlug?: string | null;
  activeSourceId?: string | null;
  activeSourceTitle?: string | null;
  isDocument?: boolean;
  isPdf?: boolean;
  evalMode?: boolean;
  codes?: CodeNode[];
  sources?: SourceListItemDto[];
  dataVersion?: number;
  activeMemoId?: string | null;
  onActiveMemoChange?: (memoId: string | null) => void;
  onJumpToQuotation?: (sourceId: string, quotationId: string, blockId?: string) => void;
  onDataMutated?: () => Promise<void>;
  onAgentTurnCompleted?: () => Promise<number | void>;
  onRevealAiSuggestions?: () => void;
  onToast?: (msg: string, isError?: boolean) => void;
  folded: boolean;
  onFoldChange: (folded: boolean) => void;
  width: number;
  onWidthChange: (w: number) => void;
  activeTab: RightTab;
  onTabChange: (tab: RightTab) => void;
  focusedTurn: number;
  activeQuotationId: string | null;
  exemplarQuotationIds?: ReadonlySet<string>;
  onFocusQuotation: (qid: string) => void;
  onJumpTurn: (turnIdx: number) => void;
  onHoverTurn?: (turnIdx: number | null) => void;
  onDropCodeOnQuotation?: (
    quotationId: string,
    codeId: string,
    mode: "append" | "replace" | "remove",
    replaceCodeId?: string,
  ) => void;
  annotations: TurnAnnotationItem[];
  quotationMap: Map<string, AnchoredQuotationDto>;
  codeMap: Map<string, CodeNode>;
  blockToTurn: Map<string, number>;
  aiEnabled: boolean;
  staging: ResolvedStagingItem[];
  criteria: Criterion[];
  criteriaGrades: Record<string, BinaryVerdict | null>;
  calibration: CalibrationStatsDto | null;
  onUpdateCoding: (
    coding: Coding,
    patch: { code_ids?: string[]; memo?: string; fields?: OpenFields },
  ) => Promise<void>;
  onDeleteCoding: (codingId: string) => Promise<void>;
  onCopyQuotationRef?: (item: TurnAnnotationItem) => void;
  onStartTrim?: (quotationId: string) => void;
  onSplitQuotation?: (quotationId: string, input: SplitQuotationInput) => Promise<void>;
  onAddExemplar?: (quotationId: string, codeId: string, role: ExemplarRole, rationale: string) => Promise<void>;
  onOpenCodePicker: (
    target: QuotationTarget,
    existingQuotationId: string | null,
    anchorRect: DOMRect,
  ) => void;
  onApproveStaging: (item: ResolvedStagingItem, anchorRect: DOMRect) => void;
  onReassignStaging: (item: ResolvedStagingItem, anchorRect: DOMRect) => void;
  onDismissStaging: (item: ResolvedStagingItem, anchorRect: DOMRect) => void;
  onBatchApproveStaging: (items: ResolvedStagingItem[]) => Promise<void>;
  onBatchDismissStaging: (items: ResolvedStagingItem[]) => Promise<void>;
  onAddCriterion: (payload: {
    title: string;
    description: string;
    eval_method: EvalMethod;
  }) => Promise<void>;
  onPatchCriterion: (
    criterionId: string,
    payload: { title?: string; description?: string; eval_method?: EvalMethod },
  ) => Promise<void>;
  onDeleteCriterion: (criterionId: string) => Promise<void>;
  onGradeCriterion: (criterionId: string, grade: BinaryVerdict | null) => Promise<void>;
  hasSource: boolean;
  focusedTurnTarget: QuotationTarget | null;
}

export const RightRail: React.FC<RightRailProps> = React.memo(
  ({
    projectSlug = null,
    activeSourceId = null,
    activeSourceTitle = null,
    isDocument = false,
    isPdf = false,
    evalMode = false,
    codes = [],
    sources = [],
    dataVersion = 0,
    activeMemoId = null,
    onActiveMemoChange,
    onJumpToQuotation,
    onDataMutated,
    onAgentTurnCompleted,
    onRevealAiSuggestions,
    onToast,
    folded,
    onFoldChange,
    width,
    onWidthChange,
    activeTab,
    onTabChange,
    focusedTurn,
    activeQuotationId,
    exemplarQuotationIds,
    onFocusQuotation,
    onJumpTurn,
    onHoverTurn,
    onDropCodeOnQuotation,
    annotations,
    quotationMap,
    codeMap,
    blockToTurn,
    aiEnabled,
    staging,
    criteria,
    criteriaGrades,
    calibration,
    onUpdateCoding,
    onDeleteCoding,
    onCopyQuotationRef,
    onStartTrim,
    onSplitQuotation,
    onAddExemplar,
    onOpenCodePicker,
    onApproveStaging,
    onReassignStaging,
    onDismissStaging,
    onBatchApproveStaging,
    onBatchDismissStaging,
    onAddCriterion,
    onPatchCriterion,
    onDeleteCriterion,
    onGradeCriterion,
    hasSource,
    focusedTurnTarget,
  }) => {
  const { t: __t } = useI18n();
    // Criteria inline add state
    const [showNewCrit, setShowNewCrit] = useState(false);
    const [critTitle, setCritTitle] = useState("");
    const [critDesc, setCritDesc] = useState("");
    const [critMethod, setCritMethod] = useState<EvalMethod>("llm_judge");

    // All-tab filter & batch staging selection
    const [allCodeFilter, setAllCodeFilter] = useState<string>("");
    const [tagsExpanded, setTagsExpanded] = useState(false);
    const [tagFilterQuery, setTagFilterQuery] = useState("");
    const [tagsOverflow, setTagsOverflow] = useState(false);
    const tagScrollRef = React.useRef<HTMLDivElement | null>(null);
    const tagGrabStartRef = React.useRef<{ y: number; dragged: boolean } | null>(null);
    const [selectedStagingIds, setSelectedStagingIds] = useState<Set<string>>(new Set());
    const [dismissedOpen, setDismissedOpen] = useState(false);
    const [agentActive, setAgentActive] = useState(false);
    const [agentMounted, setAgentMounted] = useState(activeTab === "agent");
    const [memoMounted, setMemoMounted] = useState(activeTab === "memo");
    React.useEffect(() => {
      if (activeTab === "agent") setAgentMounted(true);
      if (activeTab === "memo") setMemoMounted(true);
    }, [activeTab]);
    const showCriteriaTab = evalMode;
    React.useEffect(() => {
      if (!showCriteriaTab && activeTab === "criteria") {
        onTabChange("focus");
      }
    }, [showCriteriaTab, activeTab, onTabChange]);

    const alignmentByCrit = useMemo(() => {
      const m = new Map<string, { pass: number; fail: number }>();
      for (const ca of calibration?.criteria_alignment ?? []) {
        m.set(ca.criterion_id, { pass: ca.pass_count, fail: ca.fail_count });
      }
      return m;
    }, [calibration]);

    const focusedAnnotations = useMemo(() => {
      if (activeQuotationId) {
        const hit = annotations.find((a) => a.quotation.quotation_id === activeQuotationId);
        if (hit) {
          // Put clicked quotation first, then others on the same turn
          const rest = annotations.filter(
            (a) =>
              a.quotation.quotation_id !== activeQuotationId &&
              targetTouchesTurn(a.quotation.target, focusedTurn, blockToTurn),
          );
          return [hit, ...rest];
        }
      }
      return annotations.filter(
        (a) =>
          a.quotation.target.kind === "whole_source" ||
          targetTouchesTurn(a.quotation.target, focusedTurn, blockToTurn),
      );
    }, [annotations, activeQuotationId, focusedTurn, blockToTurn]);

    const pendingStaging = useMemo(
      () => staging.filter((s) => s.status === "pending"),
      [staging],
    );
    const dismissedStaging = useMemo(
      () => staging.filter((s) => s.status === "dismissed"),
      [staging],
    );

    const focusedPendingStaging = useMemo(() => {
      if (!aiEnabled) return [];
      return pendingStaging.filter((s) => {
        const target = resolveStagingTarget(s, quotationMap);
        if (!target || target.kind === "whole_source") return true;
        return targetTouchesTurn(target, focusedTurn, blockToTurn);
      });
    }, [aiEnabled, pendingStaging, quotationMap, focusedTurn, blockToTurn]);

    const filteredAllAnnotations = useMemo(() => {
      if (!allCodeFilter) return annotations;
      if (allCodeFilter === "__uncoded__") {
        return annotations.filter((a) => a.coding.code_ids.length === 0);
      }
      return annotations.filter((a) => a.coding.code_ids.includes(allCodeFilter));
    }, [annotations, allCodeFilter]);

    const handleAddCrit = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!critTitle.trim()) return;
      await onAddCriterion({
        title: critTitle.trim(),
        description: critDesc.trim(),
        eval_method: critMethod,
      });
      setCritTitle("");
      setCritDesc("");
      setShowNewCrit(false);
    };

    const toggleStageSel = (id: string) => {
      setSelectedStagingIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    };

    const selectAllPending = () => {
      setSelectedStagingIds(new Set(pendingStaging.map((s) => s.staging_id)));
    };

    const invertPending = () => {
      setSelectedStagingIds((prev) => {
        const next = new Set<string>();
        for (const s of pendingStaging) {
          if (!prev.has(s.staging_id)) next.add(s.staging_id);
        }
        return next;
      });
    };

    const selectedPendingItems = pendingStaging.filter((s) =>
      selectedStagingIds.has(s.staging_id),
    );

    const usedCodesInSource = useMemo(() => {
      const counts = new Map<string, number>();
      for (const a of annotations) {
        for (const cid of a.coding.code_ids) {
          counts.set(cid, (counts.get(cid) ?? 0) + 1);
        }
      }
      return Array.from(counts.entries())
        .map(([id, count]) => {
          const node = codeMap.get(id);
          return node ? { node, count } : null;
        })
        .filter((x): x is { node: CodeNode; count: number } => Boolean(x))
        .sort((a, b) => b.count - a.count || a.node.name.localeCompare(b.node.name));
    }, [annotations, codeMap]);

    const uncodedCount = useMemo(
      () => annotations.filter((a) => a.coding.code_ids.length === 0).length,
      [annotations],
    );

    const filteredUsedCodes = useMemo(() => {
      const needle = tagFilterQuery.trim().toLowerCase();
      if (!needle) return usedCodesInSource;
      return usedCodesInSource.filter(({ node }) => node.name.toLowerCase().includes(needle));
    }, [usedCodesInSource, tagFilterQuery]);

    // Reset tag expand state cleanly when switching sources
    React.useEffect(() => {
      setTagsExpanded(false);
      setTagFilterQuery("");
      setAllCodeFilter("");
    }, [activeSourceId]);

    const tabsRef = React.useRef<HTMLDivElement | null>(null);
    const tabPillRef = React.useRef<HTMLSpanElement | null>(null);

    React.useLayoutEffect(() => {
      const wrap = tabsRef.current;
      const pill = tabPillRef.current;
      if (!wrap || !pill || folded) return;
      const syncPill = () => {
        const activeBtn = wrap.querySelector<HTMLButtonElement>(".r-tab.active");
        if (!activeBtn) {
          pill.classList.remove("ready");
          return;
        }
        pill.style.transform = `translate3d(${activeBtn.offsetLeft}px, 0, 0)`;
        pill.style.width = `${activeBtn.offsetWidth}px`;
        pill.classList.add("ready");
      };
      syncPill();
      const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(syncPill) : null;
      ro?.observe(wrap);
      return () => ro?.disconnect();
    }, [activeTab, showCriteriaTab, aiEnabled, pendingStaging.length, folded, width]);

    // Detect horizontal overflow on the 1-line code filter strip (Alt Theory MarksPanel pattern)
    React.useLayoutEffect(() => {
      const el = tagScrollRef.current;
      if (!el || tagsExpanded) {
        setTagsOverflow(false);
        return;
      }
      const check = () => setTagsOverflow(el.scrollWidth > el.clientWidth + 2);
      check();
      const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(check) : null;
      ro?.observe(el);
      return () => ro?.disconnect();
    }, [usedCodesInSource, uncodedCount, tagsExpanded, activeTab]);

    return (
      <ResizableRail
        className="right-col"
        side="right"
        folded={folded}
        onFoldChange={onFoldChange}
        width={width}
        onWidthChange={onWidthChange}
        foldLabel={__t("k1021")}
        testId="right-col"
      >
        <div className="right-tabs has-sliding-pill" ref={tabsRef} role="tablist">
          <span className="right-tabs-pill" ref={tabPillRef} aria-hidden="true" />
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "focus"}
            className={`r-tab${activeTab === "focus" ? " active" : ""}`}
            onClick={() => onTabChange("focus")}
            data-testid="tab-focus"
            title={isPdf ? __t("k1022") : isDocument ? __t("k1023") : __t("k1024")}
          >
            {__t("k1025")}
          </button>
          {showCriteriaTab && (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "criteria"}
              className={`r-tab${activeTab === "criteria" ? " active" : ""}`}
              onClick={() => onTabChange("criteria")}
              data-testid="tab-criteria"
            >
              {__t("k1026")}
            </button>
          )}
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "all"}
            className={`r-tab${activeTab === "all" ? " active" : ""}`}
            onClick={() => onTabChange("all")}
            data-testid="tab-all"
            title={__t("k1027")}
          >
            {__t("k1028")}
            {aiEnabled && pendingStaging.length > 0 ? ` (${pendingStaging.length})` : ""}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "memo"}
            className={`r-tab${activeTab === "memo" ? " active" : ""}`}
            onClick={() => onTabChange("memo")}
            data-testid="tab-memo"
            title={__t("k1029")}
          >
            Memo
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "agent"}
            className={`r-tab${activeTab === "agent" ? " active" : ""}`}
            onClick={() => onTabChange("agent")}
            data-testid="tab-agent"
          >
            Agent
            {agentActive && <span className="agent-tab-dot" title={__t("k1030")} />}
          </button>
          <button
            type="button"
            className="r-tab r-tab-fold"
            data-testid="fold-right-col-btn"
            onClick={() => onFoldChange(true)}
            title={__t("k1317")}
            aria-label={__t("k1317")}
          >
            ›
          </button>
        </div>

        {/* ==================== TAB 1: FOCUS MARGIN NOTES ==================== */}
        {activeTab === "focus" && (
          <div className="right-scroll">
            {!hasSource ? (
              <div style={{ fontSize: 12, color: "var(--text-3)" }}>{__t("k1031")}</div>
            ) : (
              <>
                <div className="sec-title">
                  <span>{isPdf ? __t("k1032", { v0: focusedTurn }) : isDocument ? __t("k1033", { v0: focusedTurn }) : __t("k1034", { v0: focusedTurn })}</span>
                  {focusedTurnTarget && (
                    <button
                      type="button"
                      className="micro-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenCodePicker(
                          focusedTurnTarget,
                          null,
                          e.currentTarget.getBoundingClientRect(),
                        );
                      }}
                    >
                      {__t("k1035")}
                    </button>
                  )}
                </div>

                {focusedAnnotations.length === 0 ? (
                  <div
                    style={{
                      padding: "10px 8px",
                      fontSize: 12,
                      color: "var(--text-3)",
                      background: "var(--canvas)",
                      borderRadius: 0,
                      marginBottom: 10,
                    }}
                  >
                    {isPdf ? __t("k1036") : isDocument
                      ? __t("k1037")
                      : __t("k1038")}
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 12 }}>
                    {focusedAnnotations.map((ann) => (
                      <MarginNoteCard
                        key={ann.coding.coding_id}
                        item={ann}
                        codeMap={codeMap}
                        blockToTurn={blockToTurn}
                        activeQuotationId={activeQuotationId}
                        isExemplar={exemplarQuotationIds?.has(ann.quotation.quotation_id)}
                        onFocusQuotation={onFocusQuotation}
                        onUpdateCoding={onUpdateCoding}
                        onDeleteCoding={onDeleteCoding}
                        onCopyRef={onCopyQuotationRef}
                        onStartTrim={onStartTrim}
                        onSplitQuotation={onSplitQuotation}
                        onAddExemplar={onAddExemplar}
                        onHoverTurn={onHoverTurn}
                        onDropCodeOnQuotation={onDropCodeOnQuotation}
                        onOpenCodePicker={onOpenCodePicker}
                      />
                    ))}
                  </div>
                )}

                {aiEnabled && focusedPendingStaging.length > 0 && (
                  <>
                    <div className="sec-title">
                      <span>{__t("k1039")}{focusedPendingStaging.length})</span>
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      {focusedPendingStaging.map((st) => (
                        <AiSuggestionCard
                          key={st.staging_id}
                          item={st}
                          codeMap={codeMap}
                          compact
                          onApprove={onApproveStaging}
                          onReassign={onReassignStaging}
                          onDismiss={onDismissStaging}
                        />
                      ))}
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        )}

        {/* ==================== TAB 2: EVALGEN PER-CRITERIA GRADING ==================== */}
        {activeTab === "criteria" && (
          <div className="right-scroll">
            <div className="sec-title">
              <span>{__t("k1040")}</span>
              <button
                type="button"
                className="micro-btn"
                data-testid="add-criterion-btn"
                onClick={() => setShowNewCrit((v) => !v)}
              >
                {__t("k1041")}
              </button>
            </div>

            {showNewCrit && (
              <form
                className="inline-panel-box"
                style={{ margin: "0 0 10px" }}
                onSubmit={handleAddCrit}
                data-testid="new-criterion-form"
              >
                <input
                  className="flat-input"
                  placeholder={__t("k1042")}
                  value={critTitle}
                  onChange={(e) => setCritTitle(e.target.value)}
                  autoFocus
                />
                <textarea
                  className="flat-input"
                  style={{ height: 48, padding: "4px 6px", resize: "vertical" }}
                  placeholder={__t("k1043")}
                  value={critDesc}
                  onChange={(e) => setCritDesc(e.target.value)}
                />
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <div style={{ display: "flex", gap: 4 }}>
                    <button
                      type="button"
                      className={`filter-chip${critMethod === "llm_judge" ? " active" : ""}`}
                      onClick={() => setCritMethod("llm_judge")}
                    >
                      LLM
                    </button>
                    <button
                      type="button"
                      className={`filter-chip${critMethod === "code" ? " active" : ""}`}
                      onClick={() => setCritMethod("code")}
                    >
                      Python
                    </button>
                  </div>
                  <div style={{ display: "flex", gap: 4 }}>
                    <button type="button" className="flat-btn" onClick={() => setShowNewCrit(false)}>
                      {__t("k0274")}
                    </button>
                    <button type="submit" className="flat-btn primary" disabled={!critTitle.trim()}>
                      {__t("k0250")}
                    </button>
                  </div>
                </div>
              </form>
            )}

            {criteria.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--text-3)", padding: "8px 0" }}>
                {__t("k1044")}
              </div>
            ) : (
              criteria.map((crit) => {
                const currentGrade = criteriaGrades[crit.criterion_id] ?? null;
                const counts = alignmentByCrit.get(crit.criterion_id) ?? { pass: 0, fail: 0 };
                return (
                  <CriterionRow
                    key={crit.criterion_id}
                    criterion={crit}
                    currentGrade={currentGrade}
                    passCount={counts.pass}
                    failCount={counts.fail}
                    disabled={!hasSource}
                    onGrade={(g) => onGradeCriterion(crit.criterion_id, g)}
                    onPatch={(p) => onPatchCriterion(crit.criterion_id, p)}
                    onDelete={() => onDeleteCriterion(crit.criterion_id)}
                  />
                );
              })
            )}

            {calibration && (
              <div className="eg-metrics">
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span>{__t("k1045")}</span>
                  <strong>
                    {calibration.agreement_rate === null
                      ? "—"
                      : `${Math.round(calibration.agreement_rate * 100)}%`}
                  </strong>
                </div>
                {calibration.criteria_alignment
                  .filter((ca) => ca.alignment.failure_coverage !== null)
                  .slice(0, 3)
                  .map((ca) => (
                    <div
                      key={ca.criterion_id}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        fontSize: 11,
                        color: "var(--text-3)",
                      }}
                    >
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 130 }}>
                        {ca.title}
                      </span>
                      <span>
                        {__t("k1046")} {Math.round((ca.alignment.failure_coverage ?? 0) * 100)}{__t("k1047")}{" "}
                        {Math.round((ca.alignment.false_failure_rate ?? 0) * 100)}%
                      </span>
                    </div>
                  ))}
              </div>
            )}
          </div>
        )}

        {/* ==================== TAB 3: ALL EXCERPTS & BATCH INBOX ==================== */}
        {activeTab === "all" && (
          <div className="right-scroll">
            <div className="sec-title">
              <span>{__t("k1048")}{filteredAllAnnotations.length})</span>
            </div>

            {(usedCodesInSource.length > 0 || uncodedCount > 0) && (
              <div className="all-code-filter-block">
                {!tagsExpanded ? (
                  <div className={`marks-tags-wrap${tagsOverflow ? " has-overflow" : ""}`}>
                    <div
                      ref={tagScrollRef}
                      className="marks-tags-scroll"
                      onWheel={(e) => {
                        const el = e.currentTarget;
                        if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && el.scrollWidth > el.clientWidth) {
                          el.scrollLeft += e.deltaY;
                          e.preventDefault();
                        }
                      }}
                    >
                      <button
                        type="button"
                        className={`filter-chip code-filter-chip${allCodeFilter === "" ? " active" : ""}`}
                        onClick={() => setAllCodeFilter("")}
                      >
                        <span>{__t("k0807")}</span>
                        <span className="cnt">{annotations.length}</span>
                      </button>
                      {uncodedCount > 0 && (
                        <button
                          type="button"
                          className={`filter-chip code-filter-chip${allCodeFilter === "__uncoded__" ? " active" : ""}`}
                          onClick={() =>
                            setAllCodeFilter(allCodeFilter === "__uncoded__" ? "" : "__uncoded__")
                          }
                        >
                          <span>{__t("k1049")}</span>
                          <span className="cnt">{uncodedCount}</span>
                        </button>
                      )}
                      {usedCodesInSource.map(({ node, count }) => (
                        <button
                          key={node.code_id}
                          type="button"
                          title={node.name}
                          className={`filter-chip code-filter-chip${allCodeFilter === node.code_id ? " active" : ""}`}
                          onClick={() =>
                            setAllCodeFilter(allCodeFilter === node.code_id ? "" : node.code_id)
                          }
                        >
                          <span className="code-dot" style={{ background: node.color || "var(--steel)" }} />
                          <span className="code-filter-lbl">{node.name}</span>
                          <span className="cnt">{count}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="marks-tags-expanded">
                    <div className="marks-tags-grid-wrap">
                      <div
                        className="marks-tags-grid"
                        title={__t("k1050")}
                        onDoubleClick={(e) => {
                          if ((e.target as HTMLElement).closest("button")) return;
                          setTagsExpanded(false);
                          setTagFilterQuery("");
                        }}
                      >
                        <button
                          type="button"
                          className={`filter-chip code-filter-chip${allCodeFilter === "" ? " active" : ""}`}
                          onClick={() => setAllCodeFilter("")}
                        >
                          <span>{__t("k0807")}</span>
                          <span className="cnt">{annotations.length}</span>
                        </button>
                        {uncodedCount > 0 && (
                          <button
                            type="button"
                            className={`filter-chip code-filter-chip${allCodeFilter === "__uncoded__" ? " active" : ""}`}
                            onClick={() =>
                              setAllCodeFilter(allCodeFilter === "__uncoded__" ? "" : "__uncoded__")
                            }
                          >
                            <span>{__t("k1049")}</span>
                            <span className="cnt">{uncodedCount}</span>
                          </button>
                        )}
                        {filteredUsedCodes.length === 0 ? (
                          <span style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)", padding: "2px 4px" }}>
                            {__t("k1051")}
                          </span>
                        ) : (
                          filteredUsedCodes.map(({ node, count }) => (
                            <button
                              key={node.code_id}
                              type="button"
                              title={node.name}
                              className={`filter-chip code-filter-chip${allCodeFilter === node.code_id ? " active" : ""}`}
                              onClick={() =>
                                setAllCodeFilter(allCodeFilter === node.code_id ? "" : node.code_id)
                              }
                            >
                              <span className="code-dot" style={{ background: node.color || "var(--steel)" }} />
                              <span className="code-filter-lbl">{node.name}</span>
                              <span className="cnt">{count}</span>
                            </button>
                          ))
                        )}
                      </div>
                    </div>
                    {usedCodesInSource.length > 6 && (
                      <div className="marks-tag-search-row">
                        <input
                          type="text"
                          className="flat-input"
                          style={{ flex: 1, height: 22, fontSize: "var(--fs-xs)" }}
                          value={tagFilterQuery}
                          placeholder={__t("k1052")}
                          onChange={(e) => setTagFilterQuery(e.target.value)}
                        />
                        <span className="marks-tag-total">
                          {filteredUsedCodes.length}/{usedCodesInSource.length}
                        </span>
                      </div>
                    )}
                  </div>
                )}
                {(tagsOverflow || tagsExpanded) && (
                  <button
                    type="button"
                    className="agent-cfg-fold-bar"
                    data-testid="all-code-filter-fold-bar"
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      tagGrabStartRef.current = { y: e.clientY, dragged: false };
                      e.currentTarget.setPointerCapture?.(e.pointerId);
                    }}
                    onPointerMove={(e) => {
                      const st = tagGrabStartRef.current;
                      if (!st || st.dragged) return;
                      const dy = e.clientY - st.y;
                      if (Math.abs(dy) >= 8) {
                        st.dragged = true;
                        if (dy < 0 && tagsExpanded) {
                          setTagsExpanded(false);
                          setTagFilterQuery("");
                        } else if (dy > 0 && !tagsExpanded) {
                          setTagsExpanded(true);
                        }
                      }
                    }}
                    onPointerUp={() => {
                      const st = tagGrabStartRef.current;
                      if (st && !st.dragged) {
                        tagGrabStartRef.current = null;
                      }
                    }}
                    onClick={() => {
                      if (tagGrabStartRef.current?.dragged) {
                        tagGrabStartRef.current = null;
                        return;
                      }
                      tagGrabStartRef.current = null;
                      setTagsExpanded((v) => {
                        if (v) setTagFilterQuery("");
                        return !v;
                      });
                    }}
                    title={tagsExpanded ? __t("k1053") : __t("k1054")}
                    aria-label={tagsExpanded ? __t("k1055") : __t("k1056")}
                  >
                    <span className="agent-cfg-fold-pill" />
                  </button>
                )}
              </div>
            )}

            {filteredAllAnnotations.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--text-3)", marginBottom: 14 }}>
                {__t("k1057")}
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 16 }}>
                {filteredAllAnnotations.map((item) => (
                  <MarginNoteCard
                    key={item.coding.coding_id}
                    item={item}
                    codeMap={codeMap}
                    blockToTurn={blockToTurn}
                    activeQuotationId={activeQuotationId}
                    isExemplar={exemplarQuotationIds?.has(item.quotation.quotation_id) ?? false}
                    onFocusQuotation={onFocusQuotation}
                    onUpdateCoding={onUpdateCoding}
                    onDeleteCoding={onDeleteCoding}
                    onCopyRef={onCopyQuotationRef}
                    onStartTrim={onStartTrim}
                    onSplitQuotation={onSplitQuotation}
                    onAddExemplar={onAddExemplar}
                    onHoverTurn={onHoverTurn}
                    onDropCodeOnQuotation={onDropCodeOnQuotation}
                    onOpenCodePicker={onOpenCodePicker}
                  />
                ))}
              </div>
            )}

            {/* Staging Inbox (visible when AI ON) */}
            {aiEnabled && (
              <>
                <div className="sec-title">
                  <span>{__t("k1058")}{pendingStaging.length})</span>
                  {pendingStaging.length > 0 && (
                    <div style={{ display: "flex", gap: 4 }}>
                      <button type="button" className="micro-btn" onClick={selectAllPending}>
                        {__t("k0492")}
                      </button>
                      <button type="button" className="micro-btn" onClick={invertPending}>
                        {__t("k1059")}
                      </button>
                    </div>
                  )}
                </div>

                {selectedPendingItems.length > 0 && (
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      padding: "6px 8px",
                      marginBottom: 8,
                      background: "var(--ai-ground)",
                      border: "1px solid var(--ai-border)",
                      borderRadius: 0,
                      fontSize: 11.5,
                    }}
                  >
                    <span>{__t("k0461")} {selectedPendingItems.length} {__t("k0613")}</span>
                    <div style={{ display: "flex", gap: 4 }}>
                      <button
                        type="button"
                        className="flat-btn"
                        onClick={async () => {
                          await onBatchApproveStaging(selectedPendingItems);
                          setSelectedStagingIds(new Set());
                        }}
                      >
                        {__t("k1060")}
                      </button>
                      <button
                        type="button"
                        className="flat-btn danger"
                        onClick={async () => {
                          await onBatchDismissStaging(selectedPendingItems);
                          setSelectedStagingIds(new Set());
                        }}
                      >
                        {__t("k1061")}
                      </button>
                    </div>
                  </div>
                )}

                {pendingStaging.length === 0 ? (
                  <div style={{ fontSize: 12, color: "var(--text-3)", marginBottom: 12 }}>
                    {__t("k1062")}
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 14 }}>
                    {pendingStaging.map((st) => {
                      const t = resolveStagingTarget(st, quotationMap);
                      const turnIdx = targetFirstTurn(t, blockToTurn);
                      return (
                        <div key={st.staging_id} style={{ display: "flex", gap: 6, alignItems: "flex-start" }}>
                          <input
                            type="checkbox"
                            style={{ marginTop: 10, accentColor: "var(--steel)" }}
                            checked={selectedStagingIds.has(st.staging_id)}
                            onChange={() => toggleStageSel(st.staging_id)}
                          />
                          <div
                            style={{ flex: 1, minWidth: 0, cursor: turnIdx ? "pointer" : "default" }}
                            onClick={() => turnIdx !== null && onJumpTurn(turnIdx)}
                          >
                            <AiSuggestionCard
                              item={st}
                              codeMap={codeMap}
                              compact
                              onApprove={onApproveStaging}
                              onReassign={onReassignStaging}
                              onDismiss={onDismissStaging}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Tucked collapsible dismissed noise archive */}
                <div style={{ borderTop: "1px solid var(--hairline)", paddingTop: 8 }}>
                  <button
                    type="button"
                    className="micro-btn"
                    style={{ width: "100%", justifyContent: "flex-start" }}
                    onClick={() => setDismissedOpen((v) => !v)}
                  >
                    <ChevronIcon open={dismissedOpen} size={10} />
                    <span>{__t("k1063")}{dismissedStaging.length})</span>
                  </button>
                  {dismissedOpen && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 6 }}>
                      {dismissedStaging.length === 0 ? (
                        <div style={{ fontSize: 11.5, color: "var(--text-3)", paddingLeft: 14 }}>
                          {__t("k1064")}
                        </div>
                      ) : (
                        dismissedStaging.map((st) => (
                          <div
                            key={st.staging_id}
                            style={{
                              padding: "6px 8px",
                              borderRadius: 0,
                              background: "var(--canvas)",
                              fontSize: 11.5,
                              color: "var(--text-3)",
                            }}
                          >
                            <div>{st.rationale}</div>
                            {st.latest_calibration?.rationale && (
                              <div style={{ marginTop: 2, color: "var(--text-2)" }}>
                                {__t("k1065")}{st.latest_calibration.rationale}
                              </div>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {/* ==================== TAB 4: INLINE COMPACT MEMO (COEXIST WITH READER) ==================== */}
        {memoMounted && projectSlug && (
          <div
            style={{
              display: activeTab === "memo" ? "flex" : "none",
              flexDirection: "column",
              flex: 1,
              minHeight: 0,
              overflow: "hidden",
            }}
            data-testid="right-rail-memo-pane"
          >
            <MemoWorkspace
              key={projectSlug}
              projectSlug={projectSlug}
              codes={codes}
              sources={sources}
              dataVersion={dataVersion}
              initialMemoId={activeMemoId}
              compact
              testId="right-rail-memo-workspace"
              onActiveMemoChange={onActiveMemoChange}
              onJumpToQuotation={onJumpToQuotation ?? (() => {})}
              onDataMutated={onDataMutated ?? (async () => {})}
              onToast={onToast ?? (() => {})}
            />
          </div>
        )}

        {/* ==================== TAB 5: LOCAL AGENT BRIDGE (TRACK F5) ==================== */}
        {/* Keep mounted once opened so switching tabs never aborts live SSE runs or clears draft */}
        {agentMounted && (
          <div
            style={{
              display: activeTab === "agent" ? "flex" : "none",
              flexDirection: "column",
              flex: 1,
              minHeight: 0,
              overflow: "hidden",
            }}
          >
            <AgentSidebarTab
              projectSlug={projectSlug}
              activeSourceId={activeSourceId}
              activeSourceTitle={activeSourceTitle}
              focusedTurn={focusedTurn}
              activeQuotationId={activeQuotationId}
              aiEnabled={aiEnabled}
              onTurnCompleted={onAgentTurnCompleted ?? (async () => 0)}
              onRevealAiSuggestions={onRevealAiSuggestions}
              onToast={onToast ?? (() => {})}
              onActivityChange={setAgentActive}
            />
          </div>
        )}
      </ResizableRail>
    );
  },
);

RightRail.displayName = "RightRail";

/* ==================== EVALGEN CRITERION ROW (INLINE EDITABLE) ==================== */

interface CriterionRowProps {
  criterion: Criterion;
  currentGrade: BinaryVerdict | null;
  passCount: number;
  failCount: number;
  disabled: boolean;
  onGrade: (grade: BinaryVerdict | null) => Promise<void>;
  onPatch: (patch: { title?: string; description?: string; eval_method?: EvalMethod }) => Promise<void>;
  onDelete: () => Promise<void>;
}

const CriterionRow: React.FC<CriterionRowProps> = React.memo(
  ({ criterion, currentGrade, passCount, failCount, disabled, onGrade, onPatch, onDelete }) => {
  const { t: __t } = useI18n();
    const [title, setTitle] = useState(criterion.title);
    const [desc, setDesc] = useState(criterion.description);
    const [confirmDel, setConfirmDel] = useState(false);

    React.useEffect(() => {
      setTitle(criterion.title);
      setDesc(criterion.description);
    }, [criterion.title, criterion.description]);

    return (
      <div className="eg-row" data-testid={`criterion-${criterion.criterion_id}`}>
        <div className="eg-top">
          <div className="eg-thumbs">
            <button
              type="button"
              disabled={disabled}
              className={`thumb-btn${currentGrade === "pass" ? " up-on" : ""}`}
              onClick={() => void onGrade(currentGrade === "pass" ? null : "pass")}
              title={__t("k1066")}
              data-testid={`crit-pass-${criterion.criterion_id}`}
            >
              <ThumbUpIcon size={11} />
              <span>{passCount}</span>
            </button>
            <button
              type="button"
              disabled={disabled}
              className={`thumb-btn${currentGrade === "fail" ? " dn-on" : ""}`}
              onClick={() => void onGrade(currentGrade === "fail" ? null : "fail")}
              title={__t("k1067")}
              data-testid={`crit-fail-${criterion.criterion_id}`}
            >
              <ThumbDownIcon size={11} />
              <span>{failCount}</span>
            </button>
          </div>

          <input
            className="eg-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => {
              if (title.trim() && title.trim() !== criterion.title) {
                void onPatch({ title: title.trim() });
              }
            }}
          />

          <button
            type="button"
            className="eg-method"
            title={__t("k1068")}
            onClick={() =>
              void onPatch({
                eval_method: criterion.eval_method === "llm_judge" ? "code" : "llm_judge",
              })
            }
          >
            {criterion.eval_method === "llm_judge" ? "LLM" : "Python"}
          </button>

          {confirmDel ? (
            <button
              type="button"
              className="micro-btn"
              style={{ color: "var(--c-red)" }}
              onClick={() => void onDelete()}
            >
              {__t("k1069")}
            </button>
          ) : (
            <button
              type="button"
              className="micro-btn"
              title={__t("k1070")}
              onClick={() => setConfirmDel(true)}
              onMouseLeave={() => setConfirmDel(false)}
            >
              ×
            </button>
          )}
        </div>

        <textarea
          className="eg-desc"
          rows={2}
          placeholder={__t("k1071")}
          value={desc}
          onChange={(e) => setDesc(e.target.value)}
          onBlur={() => {
            if (desc !== criterion.description) {
              void onPatch({ description: desc });
            }
          }}
        />
      </div>
    );
  },
);

CriterionRow.displayName = "CriterionRow";
