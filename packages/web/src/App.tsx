import { useI18n } from "./i18n/index.js";
import { useSelectionPreview } from "./utils/useSelectionPreview.js";
import { RoundMenu, useReadingRounds } from "./components/ReadingRounds.js";
import { usePdfSource } from "./utils/usePdfSource.js";
import { PdfReflowReader } from "./components/PdfReflowReader.js";
import { SegmentEditor } from "./components/SegmentEditor.js";
import { SourceEvidence } from "./components/SourceEvidence.js";
import { EvidenceContext } from "./components/EvidenceActions.js";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AnchoredQuotationDto,
  BinaryVerdict,
  CalibrationStatsDto,
  CodeNode,
  Coding,
  Criterion,
  EvalMethod,
  ExemplarRole,
  MultiSpanTarget,
  OpenFields,
  OutlierFlag,
  PdfRegionTarget,
  ProjectConfig,
  ProjectSummaryDto,
  Quotation,
  QuotationTarget,
  ResolvedStagingItem,
  RestoreSnapshotResult,
  ReviewState,
  SearchHitDto,
  SnapshotMeta,
  SourceBlockPreviewDto,
  SourceListItemDto,
  SourceMeta,
  SourceUpdatePolicy,
  SplitQuotationInput,
  TextSpanTarget,
  TrashedSourcePolicy,
  TurnOutlineEntry,
} from "@alt-review/core";
import { buildOutlineMarks } from "@alt-review/core/outline";
import { api, isImportConflictError } from "./api.js";
import { extractDesktopFilePaths, getDesktopBridge } from "./desktop.js";
import { AnalysisSheet } from "./components/AnalysisSheet.js";
import { CodeDetailPanel } from "./components/CodeDetailPanel.js";
import { CodeOrganizeWorkbench } from "./components/CodeOrganizeWorkbench.js";
import { DualTraceReader, type DualRightMode } from "./components/DualTraceReader.js";
import { ExportHtmlModal } from "./components/ExportHtmlModal.js";
import { ExportQdpxModal } from "./components/ExportQdpxModal.js";
import { ImportQdcModal } from "./components/ImportQdcModal.js";
import { MemoWorkspace } from "./components/MemoWorkspace.js";
import {
  PdfOriginalReader,
  type PdfJumpRequest,
  type PdfOutlineNode,
} from "./components/PdfOriginalReader.js";
import { SnapshotDiffModal } from "./components/SnapshotDiffModal.js";
import { SnapshotRestoreReportModal, TrashDrawer } from "./components/TrashDrawer.js";
import { useReadingPosition } from "./hooks/useReadingPosition.js";
import {
  CoupledNavPair,
  TopDshDock,
  type DshDockMode,
  type DshScaleMode,
  type NavSnapSide,
} from "./components/CoupledNavPair.js";
import { SearchIcon, SparkleIcon } from "./components/Icons.js";
import {
  collectUploadPayloadFromDataTransfer,
  ImportDialog,
} from "./components/ImportDialog.js";
import {
  DismissNoisePopover,
  ImportConflictModal,
  OverlapDisambiguationPopover,
  SearchPalette,
  ShortcutsHelpPopover,
  SnapshotPopover,
  StagingCodeResolvePopover,
  WorkingDocPopover,
  type ImportConflictState,
} from "./components/InlinePopovers.js";
import { LeftCodeTree } from "./components/LeftCodeTree.js";
import { LeftSourceNav } from "./components/LeftSourceNav.js";
import {
  markdownTitleBlockId,
  type CodeLabelDisplayMode,
  type QuotationHighlightMeta,
} from "./components/MarkdownText.js";
import { RightRail, type RightTab } from "./components/RightRail.js";
import { DocHeader, TurnRow, type TurnAnnotationItem } from "./components/TurnStream.js";
import {
  buildCodingByQuotation,
  buildQuotationLookup,
  describeQuotationTarget,
  extractMultiBlockSelectionTarget,
  groupBlocksByTurn,
  isDocumentSource,
  MUTED_CODE_COLORS,
  resolveStagingTarget,
  targetFirstTurn,
  targetTouchesTurn,
  type TurnGroup,
  type UndoEntry,
} from "./utils.js";

const EMPTY_ANNOTATIONS: TurnAnnotationItem[] = [];
const EMPTY_STAGING: ResolvedStagingItem[] = [];

interface PendingSelectionState {
  target: TextSpanTarget | MultiSpanTarget | PdfRegionTarget;
  rect: DOMRect;
  truncatedBlockId?: string;
}

interface CodePickerState {
  anchor?: HTMLElement;
  coding?: Coding;
  quote?: Quotation;
  rect: DOMRect;
  sourceId?: string;
  target: QuotationTarget;
  existingQuotationId: string | null;
  existingCodeIds: string[];
  existingMemo: string;
}

interface DismissPopState {
  rect: DOMRect;
  item: ResolvedStagingItem;
}

interface StageCodePopState {
  rect: DOMRect;
  mode: "approve_named" | "reassign";
  item: ResolvedStagingItem;
}

export const App: React.FC = () => {
  const { t: __t } = useI18n();
  // ---- Layout & Display Modes (persisted lightly in localStorage) ----
  const [left1Folded, setLeft1Folded] = useState(false);
  const [left1Width, setLeft1Width] = useState(232);
  const [left2Folded, setLeft2Folded] = useState(false);
  const [left2Width, setLeft2Width] = useState(212);
  const [rightFolded, setRightFolded] = useState(false);
  const [rightWidth, setRightWidth] = useState(314);
  const [rightTab, setRightTab] = useState<RightTab>("focus");
  const [centerMode, setCenterMode] = useState<"reader" | "dual" | "sheet" | "memo" | "code" | "organize">("reader");
  const [returnProject, setReturnProject] = useState<string | null>(null);
  const prevRailsBeforeOrganizeRef = useRef<{ left1: boolean; left2: boolean } | null>(null);
  const switchCenterMode = useCallback(
    (next: "reader" | "dual" | "sheet" | "memo" | "code" | "organize") => {
      setPendingSelection(null);
      setHighlightAction(null);
      setCodePicker(null);
      setCenterMode((prev) => {
        if (next === "organize" && prev !== "organize") {
          prevRailsBeforeOrganizeRef.current = { left1: left1Folded, left2: left2Folded };
          setLeft1Folded(true);
          setLeft2Folded(true);
        } else if (prev === "organize" && next !== "organize" && prevRailsBeforeOrganizeRef.current) {
          setLeft1Folded(prevRailsBeforeOrganizeRef.current.left1);
          setLeft2Folded(prevRailsBeforeOrganizeRef.current.left2);
          prevRailsBeforeOrganizeRef.current = null;
        }
        return next;
      });
    },
    [left1Folded, left2Folded],
  );
  const [dualInitialRightMode, setDualInitialRightMode] = useState<DualRightMode>("trace");
  const [activeMemoId, setActiveMemoId] = useState<string | null>(null);
  const [inspectedCodeId, setInspectedCodeId] = useState<string | null>(null);
  const [codeLabelMode, setCodeLabelMode] = useState<CodeLabelDisplayMode>(() => {
    try {
      const saved = window.localStorage.getItem("alt-review:codeLabelMode");
      if (saved === "none" || saved === "short" || saved === "full") return saved;
    } catch {
      // ignore storage failure
    }
    return "short";
  });
  const [exemplarQuotationIds, setExemplarQuotationIds] = useState<Set<string>>(new Set());
  const [hoveredTurn, setHoveredTurn] = useState<number | null>(null);
  const [highlightAction, setHighlightAction] = useState<{ rect: DOMRect; quotationId: string } | null>(null);
  const [resizingHighlight, setResizingHighlight] = useState(false);
  const resizingHighlightRef = useRef(false);
  const handleResizingChange = useCallback((resizing: boolean) => {
    resizingHighlightRef.current = resizing;
    setResizingHighlight(resizing);
    if (resizing) {
      setHighlightAction(null);
      setPendingSelection(null);
    } else {
      justSelectedAtRef.current = Date.now();
    }
  }, []);
  const [trashOpen, setTrashOpen] = useState(false);
  const [snapshotRestoreReport, setSnapshotRestoreReport] = useState<RestoreSnapshotResult | null>(null);
  const [diffModalSnapshot, setDiffModalSnapshot] = useState<SnapshotMeta | null>(null);
  const [exportHtmlOpen, setExportHtmlOpen] = useState(false);
  const [exportQdpxOpen, setExportQdpxOpen] = useState(false);
  const [importQdcOpen, setImportQdcOpen] = useState(false);
  const [whisperAway, setWhisperAway] = useState(false);
  const [whisperHover, setWhisperHover] = useState(false);
  const [whisperActivityTick, setWhisperActivityTick] = useState(0);
  const whisperDragRef = useRef<{ x: number; moved: boolean } | null>(null);
  const [checkingBatchUpdates, setCheckingBatchUpdates] = useState(false);
  const [changedSourcePaths, setChangedSourcePaths] = useState<Map<string, string>>(new Map());
  const changedSourceIds = useMemo(() => new Set(changedSourcePaths.keys()), [changedSourcePaths]);

  const [scanAllMargin, setScanAllMargin] = useState(false);
  // AI layer & Eval layer OFF by default -> zero clutter during open QDA reading!
  const [aiEnabled, setAiEnabled] = useState(false);
  const [evalMode, setEvalMode] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("alt-review:evalMode") === "true";
    } catch {
      return false;
    }
  });
  const [navSnapSide, setNavSnapSide] = useState<NavSnapSide>("right");
  const [dshDock, setDshDock] = useState<DshDockMode>("collapsed");
  const [dshScale, setDshScale] = useState<DshScaleMode>("sequence");

  // ---- Project & Source Data (Split read-only blocks vs light annotations!) ----
  const [projects, setProjects] = useState<ProjectConfig[]>([]);
  const [activeSlug, setActiveSlug] = useState<string | null>(null);
  const [summary, setSummary] = useState<ProjectSummaryDto | null>(null);
  const [codes, setCodes] = useState<CodeNode[]>([]);
  const [criteria, setCriteria] = useState<Criterion[]>([]);
  const [calibration, setCalibration] = useState<CalibrationStatsDto | null>(null);

  const [activeSourceId, setActiveSourceId] = useState<string | null>(null);
  const [sourceMeta, setSourceMeta] = useState<SourceMeta | null>(null);
  // Heavy read-only blocks: ONLY replaced on source change or `blocks_etag` change
  const [blocks, setBlocks] = useState<SourceBlockPreviewDto[]>([]);
  const [turnOutline, setTurnOutline] = useState<TurnOutlineEntry[]>([]);
  const [outlierFlags, setOutlierFlags] = useState<OutlierFlag[]>([]);
  const [fullBlockCache, setFullBlockCache] = useState<Record<string, string>>({});
  const [loadingBlockIds, setLoadingBlockIds] = useState<Set<string>>(new Set());

  // Light annotation layer: refreshed via `GET /sources/:id/annotations`
  const [quotations, setQuotations] = useState<AnchoredQuotationDto[]>([]);
  const [codings, setCodings] = useState<Coding[]>([]);
  const [staging, setStaging] = useState<ResolvedStagingItem[]>([]);
  const [criteriaGrades, setCriteriaGrades] = useState<Record<string, BinaryVerdict | null>>({});

  // ---- Interactive Reading State ----
  const [dataVersion, setDataVersion] = useState(0);
  const {
    focusedTurn,
    lastJumpFromTurn,
    restoreForSource: restoreReadingPos,
    focusTurn: handleFocusTurn,
    jumpToTurn,
    returnToReadingSpot: handleReturnToReadingPosition,
    dismissJumpPill,
  } = useReadingPosition(activeSlug, activeSourceId);
  const [activeQuotationId, setActiveQuotationId] = useState<string | null>(null);
  const [trimmingQuotationId, setTrimmingQuotationId] = useState<string | null>(null);
  const [overlapPop, setOverlapPop] = useState<{ rect: DOMRect; quotationIds: string[] } | null>(null);
  const [importConflict, setImportConflict] = useState<ImportConflictState | null>(null);
  const [resolvingConflict, setResolvingConflict] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [resegmentingDoc, setResegmentingDoc] = useState(false);
  const [upgradingPdf, setUpgradingPdf] = useState(false);
  const [pdfViewMode, setPdfViewMode] = useState<"original" | "reflow" | "text">("original");
  const structuredPdf = sourceMeta?.harness === "pdf" && pdfViewMode !== "text";
  const pdf = usePdfSource(activeSlug, sourceMeta, blocks);
  const [pdfJumpRequest, setPdfJumpRequest] = useState<PdfJumpRequest | null>(null);
  const pdfJumpSeqRef = useRef(0);
  const triggerPdfJump = useCallback((req: Omit<PdfJumpRequest, "seq">) => {
    pdfJumpSeqRef.current += 1;
    setPdfJumpRequest({ ...req, seq: pdfJumpSeqRef.current });
  }, []);
  const [filterCodeId, setFilterCodeId] = useState<string | null>(null);
  const [rangeFilter, setRangeFilter] = useState<[number, number] | null>(null);
  const [multiSelectedTurns, setMultiSelectedTurns] = useState<Set<number>>(new Set());
  const lastCheckedTurnRef = useRef<number | null>(null);
  const [expandedFoldIds, setExpandedFoldIds] = useState<Set<string>>(new Set());

  // ---- Popovers & Overlays (ZERO window.prompt) ----
  const [pendingSelection, setPendingSelection] = useState<PendingSelectionState | null>(null);
  const selectionDropRef = useRef<((id:string) => void) | null>(null);
  const [codePicker, setCodePicker] = useState<CodePickerState | null>(null);
  const [dismissPop, setDismissPop] = useState<DismissPopState | null>(null);
  const [stageCodePop, setStageCodePop] = useState<StageCodePopState | null>(null);
  const [snapshotPopRect, setSnapshotPopRect] = useState<DOMRect | null>(null);
  const [snapshots, setSnapshots] = useState<SnapshotMeta[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const [globalDragOver, setGlobalDragOver] = useState(false);
  const globalDragDepthRef = useRef(0);
  const [workingDocOpen, setWorkingDocOpen] = useState(false);
  const [workingDocState, setWorkingDocState] = useState<{
    path: string | null;
    exists: boolean;
    content: string;
    truncated: boolean;
    size_bytes: number;
  } | null>(null);
  const [workingDocLoading, setWorkingDocLoading] = useState(false);

  // ---- Undo & Toast ----
  const [undoStack, setUndoStack] = useState<UndoEntry[]>([]);
  const [toast, setToast] = useState<{ msg: string; isError?: boolean } | null>(null);
  const toastTimer = useRef<number | null>(null);

  // Polling & source-ownership guard refs (Review §1: prevent out-of-order source loads & cross-source Undo overwrites)
  const pollEtagRef = useRef<string | null>(null);
  const pollBlocksEtagRef = useRef<string | null>(null);
  const activeSlugRef = useRef<string | null>(null);
  const activeSourceIdRef = useRef<string | null>(null);
  const projectLoadSeqRef = useRef<number>(0);
  const sourceLoadSeqRef = useRef<number>(0);
  const pendingJumpTurnRef = useRef<number | null>(null);
  const pendingJumpQuotationRef = useRef<{ quotationId?: string; blockId?: string } | null>(null);
  const justSelectedAtRef = useRef<number>(0);
  activeSlugRef.current = activeSlug;
  activeSourceIdRef.current = activeSourceId;

  const showToast = useCallback((msg: string, isError = false) => {
    setToast({ msg, isError });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  const pushUndo = useCallback((entry: UndoEntry) => {
    setUndoStack((prev) => [...prev.slice(-24), entry]);
  }, []);

  // ---- Derived Lookups (Memoized) ----
  const turns = useMemo(() => groupBlocksByTurn(blocks), [blocks]);
  const documentTitleBlockId = useMemo(
    () => sourceMeta?.harness === "markdown" ? markdownTitleBlockId(blocks, sourceMeta.title) : undefined,
    [blocks, sourceMeta?.harness, sourceMeta?.title],
  );

  const blockToTurn = useMemo(() => {
    const m = new Map<string, number>();
    for (const b of blocks) m.set(b.block_id, b.turn_idx);
    return m;
  }, [blocks]);

  const codeMap = useMemo(() => {
    const m = new Map<string, CodeNode>();
    for (const c of codes) m.set(c.code_id, c);
    return m;
  }, [codes]);

  const quotationMap = useMemo(() => buildQuotationLookup(quotations), [quotations]);
  const codingByQuotation = useMemo(() => buildCodingByQuotation(codings), [codings]);

  const allAnnotations = useMemo<TurnAnnotationItem[]>(() => {
    const list: TurnAnnotationItem[] = [];
    for (const c of codings) {
      const q = quotationMap.get(c.quotation_id);
      if (q) list.push({ quotation: q, coding: c });
    }
    return list;
  }, [codings, quotationMap]);

  const isCurrentDocument = useMemo(() => isDocumentSource(sourceMeta), [sourceMeta]);

  const canResegmentCurrentDoc = useMemo(() => {
    if (!sourceMeta || sourceMeta.harness !== "markdown") return false;
    const msgBlocks = blocks.filter((b) => b.kind === "message");
    return msgBlocks.some((b) => (b.content_length ?? b.content.length) > 1000);
  }, [sourceMeta, blocks]);

  const quotationMetaMap = useMemo(() => {
    const map = new Map<string, QuotationHighlightMeta>();
    for (const { quotation, coding } of allAnnotations) {
      const resolvedCodes = coding.code_ids
        .map((cid) => codeMap.get(cid))
        .filter((n): n is CodeNode => Boolean(n))
        .map((n) => ({ id: n.code_id, name: n.name, color: n.color }));
      map.set(quotation.quotation_id, {
        codes: resolvedCodes,
        memo: coding.memo,
      });
    }
    return map;
  }, [allAnnotations, codeMap]);

  useEffect(() => {
    try {
      window.localStorage.setItem("alt-review:codeLabelMode", codeLabelMode);
    } catch {
      // ignore storage error
    }
  }, [codeLabelMode]);

  useEffect(() => {
    try {
      window.localStorage.setItem("alt-review:evalMode", evalMode ? "true" : "false");
    } catch {
      // ignore storage error
    }
  }, [evalMode]);

  const wholeSourceAnnotations = useMemo(
    () => allAnnotations.filter((a) => a.quotation.target.kind === "whole_source"),
    [allAnnotations],
  );

  // Precompute per-turn annotation & staging maps so TurnRow's React.memo stays intact on unrelated state changes!
  const annotationsByTurn = useMemo(() => {
    const map = new Map<number, TurnAnnotationItem[]>();
    if (turns.length === 0 || allAnnotations.length === 0) return map;
    for (const ann of allAnnotations) {
      if (ann.quotation.target.kind === "whole_source") continue;
      for (const t of turns) {
        if (targetTouchesTurn(ann.quotation.target, t.turn_idx, blockToTurn)) {
          const list = map.get(t.turn_idx);
          if (list) list.push(ann);
          else map.set(t.turn_idx, [ann]);
        }
      }
    }
    return map;
  }, [turns, allAnnotations, blockToTurn]);

  const pendingStagingByTurn = useMemo(() => {
    const map = new Map<number, ResolvedStagingItem[]>();
    if (turns.length === 0 || staging.length === 0) return map;
    const firstTurnIdx = turns[0].turn_idx;
    for (const st of staging) {
      if (st.status !== "pending") continue;
      const target = resolveStagingTarget(st, quotationMap);
      if (!target || target.kind === "whole_source") {
        const list = map.get(firstTurnIdx);
        if (list) list.push(st);
        else map.set(firstTurnIdx, [st]);
        continue;
      }
      for (const t of turns) {
        if (targetTouchesTurn(target, t.turn_idx, blockToTurn)) {
          const list = map.get(t.turn_idx);
          if (list) list.push(st);
          else map.set(t.turn_idx, [st]);
        }
      }
    }
    return map;
  }, [turns, staging, quotationMap, blockToTurn]);

  const [selectingProse, setSelectingProse] = useState(false);
  const stageScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!selectingProse) return;
    const clear = () => setSelectingProse(false);
    window.addEventListener("mouseup", clear);
    window.addEventListener("blur", clear);
    window.addEventListener("dragend", clear);
    return () => {
      window.removeEventListener("mouseup", clear);
      window.removeEventListener("blur", clear);
      window.removeEventListener("dragend", clear);
    };
  }, [selectingProse]);

  const handleStageMouseDown = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const el = e.target as HTMLElement | null;
    if (!el) return;
    if (el.closest(".margin-track, button, input, textarea, select, a, .hl-drag-handle")) return;
    if (el.closest(".turn-main")) {
      setSelectingProse(true);
    }
  }, []);

  const pendingSpanTurns = useMemo(() => {
    const set = new Set<number>();
    if (!pendingSelection) return set;
    if (pendingSelection.target.kind === "text_span") {
      const t = blockToTurn.get(pendingSelection.target.block_id);
      if (t !== undefined) set.add(t);
    } else if (pendingSelection.target.kind === "multi_span") {
      for (const seg of pendingSelection.target.segments) {
        const t = blockToTurn.get(seg.block_id);
        if (t !== undefined) set.add(t);
      }
    } else if (pendingSelection.target.kind === "pdf_region") {
      set.add(pendingSelection.target.page_number);
    }
    return set;
  }, [pendingSelection, blockToTurn]);

  // Precompute persistent continued-session append dividers per turn (keeps TurnRow React.memo stable!)
  const appendMarkerByTurn = useMemo(() => {
    const map = new Map<number, { added_at: string; added_blocks: number }>();
    for (const marker of sourceMeta?.append_markers ?? []) {
      const turnIdx = blockToTurn.get(marker.before_block_id);
      if (turnIdx !== undefined) {
        map.set(turnIdx, { added_at: marker.added_at, added_blocks: marker.added_blocks });
      }
    }
    return map;
  }, [sourceMeta?.append_markers, blockToTurn]);

  const activeProjectConfig = useMemo(
    () => projects.find((p) => p.slug === activeSlug) ?? null,
    [projects, activeSlug],
  );

  // Live-sync turnOutline code_colors & pending_ai_count from current annotations without rebuilding `blocks`
  const liveTurnOutline = useMemo<TurnOutlineEntry[]>(() => {
    if (turnOutline.length === 0) return [];
    const sortedTurnIndices = turnOutline.map((t) => t.turn_idx);
    const marks = buildOutlineMarks(
      sortedTurnIndices,
      blockToTurn,
      quotations,
      codings,
      { codes },
      staging,
    );
    return turnOutline.map((t) => {
      const m = marks.get(t.turn_idx);
      return m ? { ...t, ...m } : t;
    });
  }, [turnOutline, blockToTurn, quotations, codings, codes, staging]);

  const currentSourceSummaryItem = useMemo(
    () => summary?.sources.find((s) => s.source_id === activeSourceId) ?? null,
    [summary, activeSourceId],
  );

  const pendingStagingCountOnSource = useMemo(
    () => staging.filter((s) => s.status === "pending").length,
    [staging],
  );

  const focusedTurnTarget = useMemo<QuotationTarget | null>(() => {
    const t = turns.find((x) => x.turn_idx === focusedTurn);
    if (!t || t.blocks.length === 0) return null;
    return {
      kind: "block_range",
      start_block_id: t.blocks[0].block_id,
      end_block_id: t.blocks[t.blocks.length - 1].block_id,
    };
  }, [turns, focusedTurn]);

  // ---- Data Loading ----
  const loadProjectMeta = useCallback(async (slug: string) => {
    const seq = ++projectLoadSeqRef.current;
    const [sum, cb, cr, cal, exs] = await Promise.all([
      api.getSummary(slug),
      api.getCodes(slug),
      api.getCriteria(slug),
      api.getCalibration(slug),
      api.listExemplars(slug).catch(() => []),
    ]);
    if (projectLoadSeqRef.current !== seq || (activeSlugRef.current && activeSlugRef.current !== slug)) {
      return sum;
    }
    setSummary(sum);
    setCodes(cb.codes);
    setCriteria(cr.criteria);
    setCalibration(cal);
    setExemplarQuotationIds(new Set(exs.map((e) => e.quotation_id)));
    return sum;
  }, []);

  const loadFullSource = useCallback(async (slug: string, sourceId: string) => {
    const seq = ++sourceLoadSeqRef.current;
    activeSlugRef.current = slug;
    activeSourceIdRef.current = sourceId;
    const detail = await api.getSourceDetail(slug, sourceId);
    if (sourceLoadSeqRef.current !== seq || activeSlugRef.current !== slug) return;
    setActiveSourceId(sourceId);
    setSourceMeta(detail.meta);
    setBlocks(detail.blocks);
    setTurnOutline(detail.turn_outline);
    setOutlierFlags(detail.outlier_flags);
    setQuotations(detail.quotations);
    setCodings(detail.codings);
    setStaging(detail.staging);
    setCriteriaGrades(detail.criteria_grades);
    setFullBlockCache({});
    setExpandedFoldIds(new Set());
    setMultiSelectedTurns(new Set());
    setActiveQuotationId(null);
    setHighlightAction(null);
    setTrimmingQuotationId(null);
    setOverlapPop(null);
    setPendingSelection(null);
    setCodePicker(null);
    setRangeFilter(null);
    const validTurns = new Set(detail.turn_outline.map((t) => t.turn_idx));
    const fallbackTurn = detail.turn_outline[0]?.turn_idx ?? 1;
    let forced = pendingJumpTurnRef.current;
    pendingJumpTurnRef.current = null;
    const pendingQuotation = pendingJumpQuotationRef.current;
    pendingJumpQuotationRef.current = null;
    if (forced == null && pendingQuotation) {
      const b2t = new Map(detail.blocks.map((b) => [b.block_id, b.turn_idx]));
      if (pendingQuotation.blockId && b2t.has(pendingQuotation.blockId)) {
        forced = b2t.get(pendingQuotation.blockId)!;
      } else if (pendingQuotation.quotationId) {
        const q = detail.quotations.find((item) => item.quotation_id === pendingQuotation.quotationId);
        if (q) {
          forced = targetFirstTurn(q.target, b2t) ?? fallbackTurn;
        }
      }
    }
    const { targetTurn, shouldScroll } = restoreReadingPos(
      slug,
      sourceId,
      validTurns,
      fallbackTurn,
      forced,
    );
    if (shouldScroll) {
      window.setTimeout(() => {
        document.getElementById(`turn-${targetTurn}`)?.scrollIntoView({ block: "center" });
      }, 40);
    }
    setPdfJumpRequest(null);
    if (detail.meta.harness === "pdf") {
      setPdfViewMode("original");
      if (pendingQuotation?.quotationId || forced !== null) {
        triggerPdfJump({
          quotationId: pendingQuotation?.quotationId,
          pageNumber: forced ?? undefined,
        });
      }
    }
    pollEtagRef.current = null;
    pollBlocksEtagRef.current = null;
    const sp = new URLSearchParams(window.location.search);
    sp.set("project", slug);
    sp.set("source", sourceId);
    window.history.replaceState(null, "", `?${sp.toString()}`);
  }, [restoreReadingPos]);

  // Light refresh (NEVER re-fetches or rebuilds `blocks`, and NEVER overwrites a different active source)
  const refreshLight = useCallback(
    async (slug: string, sourceId: string | null) => {
      const promises: Promise<unknown>[] = [
        api.getSummary(slug).then((s) => {
          if (activeSlugRef.current === slug) setSummary(s);
        }),
        api.getCodes(slug).then((cb) => {
          if (activeSlugRef.current === slug) setCodes(cb.codes);
        }),
        api.getCriteria(slug).then((cr) => {
          if (activeSlugRef.current === slug) setCriteria(cr.criteria);
        }),
        api.getCalibration(slug).then((cal) => {
          if (activeSlugRef.current === slug) setCalibration(cal);
        }),
        api
          .listExemplars(slug)
          .then((exs) => {
            if (activeSlugRef.current === slug) {
              setExemplarQuotationIds(new Set(exs.map((e) => e.quotation_id)));
            }
          })
          .catch(() => {}),
      ];
      // If an Undo or callback targets an older source after switching, only refresh UI for the currently displayed source
      const targetSourceId =
        sourceId && activeSourceIdRef.current === sourceId ? sourceId : null;
      if (targetSourceId) {
        const expectedSeq = sourceLoadSeqRef.current;
        promises.push(
          api.getSourceAnnotations(slug, targetSourceId).then((ann) => {
            if (
              activeSlugRef.current !== slug ||
              activeSourceIdRef.current !== targetSourceId ||
              sourceLoadSeqRef.current !== expectedSeq
            ) {
              return;
            }
            setSourceMeta(ann.meta);
            setQuotations(ann.quotations);
            setCodings(ann.codings);
            setStaging(ann.staging);
            setCriteriaGrades(ann.criteria_grades);
          }),
        );
      }
      await Promise.all(promises);
      setDataVersion((v) => v + 1);
    },
    [],
  );

  // Initial bootstrap
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const list = await api.listProjects();
        if (cancelled) return;
        setProjects(list);
        if (list.length > 0) {
          const sp = new URLSearchParams(window.location.search);
          const requestedSlug = sp.get("project");
          const requestedSource = sp.get("source");
          const initialSlug =
            requestedSlug && list.some((p) => p.slug === requestedSlug)
              ? requestedSlug
              : list[0].slug;
          setActiveSlug(initialSlug);
          const sum = await loadProjectMeta(initialSlug);
          if (!cancelled && sum.sources.length > 0) {
            const initialSource =
              requestedSource && sum.sources.some((s) => s.source_id === requestedSource)
                ? requestedSource
                : sum.sources[0].source_id;
            await loadFullSource(initialSlug, initialSource);
          }
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : __t("k0001"), true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadProjectMeta, loadFullSource, showToast]);

  // 2-second lightweight polling with `If-None-Match` + `blocks_etag` diffing
  useEffect(() => {
    if (!activeSlug) return;
    let alive = true;
    const tick = async () => {
      if (!alive || document.hidden) return;
      try {
        const res = await api.poll(activeSlug, {
          sourceId: activeSourceId,
          etag: pollEtagRef.current,
        });
        if (!alive || !res.changed) return;
        const prevEtag = pollEtagRef.current;
        const prevBlocksEtag = pollBlocksEtagRef.current;
        pollEtagRef.current = res.etagHeader;
        pollBlocksEtagRef.current = res.cursor.blocks_etag;
        if (prevEtag === null) return; // initial baseline capture

        if (
          activeSourceId &&
          prevBlocksEtag !== null &&
          res.cursor.blocks_etag !== prevBlocksEtag
        ) {
          // Source grew -> reload blocks cleanly
          await loadFullSource(activeSlug, activeSourceId);
          await loadProjectMeta(activeSlug);
        } else {
          await refreshLight(activeSlug, activeSourceId);
        }
      } catch {
        // silent retry on transient network blip
      }
    };
    const id = window.setInterval(() => void tick(), 2000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [activeSlug, activeSourceId, loadFullSource, loadProjectMeta, refreshLight]);

  // ---- Project & Source Selection ----

  const handleSelectProject = useCallback(
    async (slug: string) => {
      activeSlugRef.current = slug;
      activeSourceIdRef.current = null;
      sourceLoadSeqRef.current += 1;
      setActiveSlug(slug);
      setActiveSourceId(null);
      setSourceMeta(null);
      setBlocks([]);
      setTurnOutline([]);
      setOutlierFlags([]);
      setQuotations([]);
      setCodings([]);
      setStaging([]);
      setCriteriaGrades({});
      setFilterCodeId(null);
      setInspectedCodeId(null);
      setActiveMemoId(null);
      setChangedSourcePaths(new Map());
      setCenterMode((m) => (m === "code" ? "reader" : m));
      pollEtagRef.current = null;
      pollBlocksEtagRef.current = null;
      const sum = await loadProjectMeta(slug);
      if (sum.sources.length > 0) {
        await loadFullSource(slug, sum.sources[0].source_id);
      }
    },
    [loadProjectMeta, loadFullSource],
  );

  // If the inspected code disappears (e.g. snapshot restore or project change), return cleanly to Reader
  useEffect(() => {
    if (centerMode === "code" && (!inspectedCodeId || !codeMap.get(inspectedCodeId))) {
      setCenterMode("reader");
      setInspectedCodeId(null);
    }
  }, [centerMode, inspectedCodeId, codeMap]);

  const handleSelectSource = useCallback(
    async (sourceId: string) => {
      if (!activeSlug || sourceId === activeSourceId) return;
      try {
        await loadFullSource(activeSlug, sourceId);
      } catch (err) {
        showToast(err instanceof Error ? err.message : __t("k0002"), true);
      }
    },
    [activeSlug, activeSourceId, loadFullSource, showToast],
  );

  // ---- Project & Source Mutations ----
  const handleCreateProject = useCallback(
    async (name: string) => {
      try {
        const created = await api.createProject({ name });
        const list = await api.listProjects();
        setProjects(list);
        await handleSelectProject(created.slug);
        showToast(__t("k0003", { v0: created.name }));
      } catch (err) {
        showToast(err instanceof Error ? err.message : __t("k0004"), true);
      }
    },
    [handleSelectProject, showToast],
  );

  const handleImportedDone = useCallback(
    async (lastSourceId: string | null, summaryMessage: string) => {
      if (!activeSlug) return;
      await loadProjectMeta(activeSlug);
      if (lastSourceId) {
        await loadFullSource(activeSlug, lastSourceId);
      }
      showToast(summaryMessage);
    },
    [activeSlug, loadProjectMeta, loadFullSource, showToast],
  );

  const handleGlobalDrop = useCallback(
    async (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      globalDragDepthRef.current = 0;
      setGlobalDragOver(false);
      if (!activeSlug || importDialogOpen) return;
      const dt = e.dataTransfer;
      if (!dt || !dt.types.includes("Files")) return;
      if (dt.files.length === 0 && dt.items.length === 0) return;
      try {
        const archiveRaw =
          projects.find((p) => p.slug === activeSlug)?.fields?.archive_raw !== false;
        const desktopPaths = extractDesktopFilePaths(dt.files);
        if (desktopPaths.length > 0) {
          let lastId: string | null = null;
          let lastTitle = "";
          let okCount = 0;
          const errs: string[] = [];
          for (const p of desktopPaths) {
            try {
              const res = await api.importPath(activeSlug, {
                path: p,
                import_marks: true,
                archive_raw: archiveRaw,
              });
              lastId = res.meta.source_id;
              lastTitle = res.meta.title;
              okCount++;
              } catch (err) {
              if (isImportConflictError(err)) {
                setImportConflict({
                  code: err.code,
                  message: err.message,
                  importPath: p,
                  title: p.split(/[\\/]/).pop() || p,
                  importMarks: true,
                  archiveRaw,
                  details: err.details ?? {},
                });
                return;
              }
              // In Electron Desktop, a dropped folder path fails direct importPath -> scan folder for importables!
              let folderImported = false;
              try {
                const scan = await api.scanImportFolder(activeSlug, p);
                if (scan.sessions.length > 0) {
                  for (const sess of scan.sessions) {
                    try {
                      const subRes = await api.importPath(activeSlug, {
                        path: sess.import_target,
                        import_marks: true,
                        archive_raw: archiveRaw,
                      });
                      lastId = subRes.meta.source_id;
                      lastTitle = subRes.meta.title;
                      okCount++;
                      folderImported = true;
                    } catch (subErr) {
                      errs.push(subErr instanceof Error ? subErr.message : String(subErr));
                    }
                  }
                }
              } catch {
                // Not a scannable folder; keep original importPath error
              }
              if (!folderImported) {
                errs.push(err instanceof Error ? err.message : String(err));
              }
            }
          }
          if (okCount === 0) {
            showToast(errs[0] || __t("k0005"), true);
            return;
          }
          await handleImportedDone(
            lastId,
            okCount === 1
              ? __t("k0006", { v0: lastTitle })
              : __t("k0007", { v0: okCount }),
          );
          return;
        }
        const files = await collectUploadPayloadFromDataTransfer(dt);
        if (files.length === 0) return;
        const res = await api.uploadImportFiles(activeSlug, {
          files,
          import_marks: true,
          archive_raw: archiveRaw,
        });
        if (res.imported.length === 0) {
          showToast(res.errors[0]?.error || __t("k0005"), true);
          return;
        }
        const last = res.imported[res.imported.length - 1];
        await handleImportedDone(
          last.meta.source_id,
          res.imported.length === 1
            ? __t("k0008", { v0: last.meta.title })
            : __t("k0009", { v0: res.imported.length }),
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : __t("k0010"), true);
      }
    },
    [activeSlug, importDialogOpen, projects, handleImportedDone, showToast],
  );

  const copyTextToClipboard = useCallback(
    async (payload: string, label: string) => {
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(payload);
        } else {
          const ta = document.createElement("textarea");
          ta.value = payload;
          ta.style.position = "fixed";
          ta.style.opacity = "0";
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          document.body.removeChild(ta);
        }
        showToast(__t("k0011", { v0: label }));
      } catch {
        showToast(__t("k0012"), true);
      }
    },
    [showToast],
  );

  const handleCopySourceRef = useCallback(() => {
    if (!activeSlug || !sourceMeta) return;
    const text = `Alt Review context: project=${activeSlug}, source=${sourceMeta.source_id} ("${sourceMeta.title}"), turns=1..${sourceMeta.turn_count}\nUse the alt-review CLI/skill to inspect this Source and its current Codings.`;
    void copyTextToClipboard(text, __t("k0013"));
  }, [activeSlug, sourceMeta, copyTextToClipboard]);

  const handleCopyTurnRef = useCallback(
    (turn: TurnGroup) => {
      if (!activeSlug || !sourceMeta || turn.blocks.length === 0) return;
      const firstId = turn.blocks[0].block_id;
      const lastId = turn.blocks[turn.blocks.length - 1].block_id;
      const text = `Alt Review context: project=${activeSlug}, source=${sourceMeta.source_id} ("${sourceMeta.title}"), turns=${turn.turn_idx} (blocks ${firstId}..${lastId})\nUse \`alt-review show ${sourceMeta.source_id} --turns ${turn.turn_idx} --project ${activeSlug}\` to read this turn.`;
      void copyTextToClipboard(text, __t("k0014", { v0: turn.turn_idx }));
    },
    [activeSlug, sourceMeta, copyTextToClipboard],
  );

  const handleCopyQuotationRef = useCallback(
    (item: TurnAnnotationItem) => {
      if (!activeSlug || !sourceMeta) return;
      const codeNames = item.coding.code_ids.map((id) => codeMap.get(id)?.name ?? id);
      const targetDesc = describeQuotationTarget(item.quotation.target, blockToTurn);
      const memoPart = item.coding.memo ? `, memo=${JSON.stringify(item.coding.memo)}` : "";
      const text = `Alt Review context: project=${activeSlug}, source=${sourceMeta.source_id} ("${sourceMeta.title}"), quotation=${item.quotation.quotation_id} (${targetDesc}), codes=[${codeNames.join(", ")}]${memoPart}`;
      void copyTextToClipboard(text, __t("k0015"));
    },
    [activeSlug, sourceMeta, codeMap, blockToTurn, copyTextToClipboard],
  );

  const loadWorkingDoc = useCallback(
    async (slug: string) => {
      setWorkingDocLoading(true);
      try {
        const res = await api.getWorkingDoc(slug);
        setWorkingDocState(res);
      } catch (err) {
        showToast(err instanceof Error ? err.message : __t("k0016"), true);
      } finally {
        setWorkingDocLoading(false);
      }
    },
    [showToast],
  );

  const handleOpenSourceFile = useCallback(async (sourceId: string) => {
    if (!activeSlug) return;
    try {
      const { meta } = await api.getSourceAnnotations(activeSlug, sourceId);
      const ref = meta.raw_ref;
      const localPath = ref?.original_path ?? (ref?.archived_path ? undefined : ref?.path);
      const desktop = getDesktopBridge();
      let localError: string | undefined;
      if (localPath && desktop) {
        const open = ["markdown", "txt"].includes(meta.harness)
          ? desktop.openInEditor ?? desktop.openPath
          : desktop.openPath;
        const result = await open?.(localPath);
        if (result?.ok) {
          if ("revealedOnly" in result && result.revealedOnly) showToast(__t("k0017"));
          return;
        }
        localError = result?.error;
      }
      if (!ref?.archived_path) {
        throw new Error(localError ?? (localPath ? __t("k0018") : __t("k0019")));
      }
      const response = await fetch(api.sourceOriginalUrl(activeSlug, sourceId));
      if (!response.ok) throw new Error(localError ?? __t("k0020"));
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = (localPath ?? ref.archived_path).split(/[\\/]/).at(-1) || meta.title;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast(__t("k0021"));
    } catch (error) {
      showToast(error instanceof Error ? error.message : __t("k0022"), true);
    }
  }, [activeSlug, showToast]);

  const handleOpenWorkingDoc = useCallback(() => {
    if (!activeSlug) return;
    setWorkingDocOpen(true);
    void loadWorkingDoc(activeSlug);
  }, [activeSlug, loadWorkingDoc]);

  const handleSaveProjectConfig = useCallback(
    async (patch: { working_doc: string | null; archive_raw: boolean; raw_library_dir: string | null }) => {
      if (!activeSlug) return;
      try {
        const updated = await api.updateProject(activeSlug, {
          fields: {
            working_doc: patch.working_doc,
            archive_raw: patch.archive_raw,
            raw_library_dir: patch.raw_library_dir,
          },
        });
        setProjects((prev) => prev.map((p) => (p.slug === updated.slug ? updated : p)));
        await loadWorkingDoc(activeSlug);
        showToast(__t("k0023"));
      } catch (err) {
        showToast(err instanceof Error ? err.message : __t("k0024"), true);
      }
    },
    [activeSlug, loadWorkingDoc, showToast],
  );

  const handleUpdateSourceState = useCallback(
    async (patch: { review_state?: ReviewState; verdict?: BinaryVerdict | null }) => {
      if (!activeSlug || !activeSourceId) return;
      try {
        const next = await api.updateSourceState(activeSlug, activeSourceId, patch);
        setSourceMeta(next);
        await refreshLight(activeSlug, activeSourceId);
      } catch (err) {
        showToast(err instanceof Error ? err.message : __t("k0025"), true);
      }
    },
    [activeSlug, activeSourceId, refreshLight, showToast],
  );

  const handleAssignSourceGroup = useCallback(
    async (sourceId: string, group: string | null) => {
      if (!activeSlug) return;
      const trimmed = group && group.trim() ? group.trim() : null;
      try {
        const next = await api.updateSourceState(activeSlug, sourceId, {
          fields: { group: trimmed },
        });
        if (sourceId === activeSourceId) {
          setSourceMeta(next);
        }
        await refreshLight(activeSlug, activeSourceId);
        showToast(trimmed ? __t("k0026", { v0: trimmed }) : __t("k0027"));
      } catch (err) {
        showToast(err instanceof Error ? err.message : __t("k0028"), true);
      }
    },
    [activeSlug, activeSourceId, refreshLight, showToast],
  );

  const handleStepSource = useCallback(
    async (delta: 1 | -1) => {
      const list = summary?.sources ?? [];
      if (list.length === 0 || !activeSourceId) return;
      const idx = list.findIndex((s) => s.source_id === activeSourceId);
      const nextIdx = Math.max(0, Math.min(list.length - 1, idx + delta));
      if (nextIdx !== idx) {
        await handleSelectSource(list[nextIdx].source_id);
      }
    },
    [summary, activeSourceId, handleSelectSource],
  );

  // ---- On-demand Full Tool Result Loading ----
  const handleLoadFullBlock = useCallback(
    async (blockId: string) => {
      if (!activeSlug || !activeSourceId) return;
      setLoadingBlockIds((prev) => new Set(prev).add(blockId));
      try {
        const full = await api.getFullBlock(activeSlug, activeSourceId, blockId);
        setFullBlockCache((prev) => ({ ...prev, [blockId]: full.content }));
      } catch (err) {
        showToast(err instanceof Error ? err.message : __t("k0029"), true);
      } finally {
        setLoadingBlockIds((prev) => {
          const next = new Set(prev);
          next.delete(blockId);
          return next;
        });
      }
    },
    [activeSlug, activeSourceId, showToast],
  );

  const handleToggleFold = useCallback((blockId: string) => {
    setExpandedFoldIds((prev) => {
      const next = new Set(prev);
      if (next.has(blockId)) next.delete(blockId);
      else next.add(blockId);
      return next;
    });
  }, []);

  // ---- Codebook Mutations ----
  const handleAddCode = useCallback(
    async (payload: {
      name: string;
      parent_id?: string | null;
      color?: string;
      definition?: string;
      memo?: string;
      templates?: string[];
      eval_method?: EvalMethod | null;
    }) => {
      if (!activeSlug) return;
      try {
        await api.addCode(activeSlug, payload);
        await refreshLight(activeSlug, activeSourceId);
      } catch (err) {
        showToast(err instanceof Error ? err.message : __t("k0030"), true);
      }
    },
    [activeSlug, activeSourceId, refreshLight, showToast],
  );

  const handleQuickAddCode = useCallback(
    async (name: string): Promise<CodeNode> => {
      if (!activeSlug) throw new Error(__t("k0031"));
      const created = await api.addCode(activeSlug, {
        name,
        color: MUTED_CODE_COLORS[codes.length % MUTED_CODE_COLORS.length],
      });
      await refreshLight(activeSlug, activeSourceId);
      return created;
    },
    [activeSlug, activeSourceId, codes.length, refreshLight],
  );

  const handlePatchCode = useCallback(
    async (
      codeId: string,
      payload: {
        name?: string;
        color?: string;
        definition?: string;
        memo?: string;
        templates?: string[];
        eval_method?: EvalMethod | null;
        needs_review?: boolean;
        is_codable?: boolean;
      },
    ) => {
      if (!activeSlug) return;
      try {
        await api.patchCode(activeSlug, codeId, payload);
        await refreshLight(activeSlug, activeSourceId);
      } catch (err) {
        showToast(err instanceof Error ? err.message : __t("k0032"), true);
      }
    },
    [activeSlug, activeSourceId, refreshLight, showToast],
  );

  const handleExportQdc = useCallback(async () => {
    if (!activeSlug) return;
    try {
      const blob = await api.exportQdcBlob(activeSlug);
      const filename = `${activeSlug}-codebook.qdc`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast(__t("k0033", { v0: filename }));
    } catch (err) {
      showToast(err instanceof Error ? err.message : __t("k0034"), true);
    }
  }, [activeSlug, showToast]);

  const handleMoveCode = useCallback(
    async (codeId: string, newParentId: string | null) => {
      if (!activeSlug) return;
      try {
        await api.moveCode(activeSlug, codeId, newParentId);
        await refreshLight(activeSlug, activeSourceId);
        showToast(__t("k0035"));
      } catch (err) {
        showToast(err instanceof Error ? err.message : __t("k0036"), true);
      }
    },
    [activeSlug, activeSourceId, refreshLight, showToast],
  );

  const handleSyncChildrenColor = useCallback(
    async (parentCodeId: string, color: string) => {
      if (!activeSlug) return;
      const slug = activeSlug;
      const descendants: CodeNode[] = [];
      const seen = new Set<string>([parentCodeId]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const c of codes) {
          if (!c.merged_into && c.parent_id && seen.has(c.parent_id) && !seen.has(c.code_id)) {
            seen.add(c.code_id);
            descendants.push(c);
            grew = true;
          }
        }
      }
      if (descendants.length === 0) {
        showToast(__t("k0037"));
        return;
      }
      const prevColors = descendants.map((d) => ({ code_id: d.code_id, color: d.color }));
      try {
        for (const d of descendants) {
          if (d.color !== color) {
            await api.patchCode(slug, d.code_id, { color });
          }
        }
        pushUndo({
          label: __t("k0038", { v0: descendants.length }),
          undo: async () => {
            for (const item of prevColors) {
              await api.patchCode(slug, item.code_id, { color: item.color });
            }
            await refreshLight(slug, activeSourceId);
          },
        });
        await refreshLight(slug, activeSourceId);
        showToast(__t("k0039", { v0: descendants.length }));
      } catch (err) {
        showToast(err instanceof Error ? err.message : __t("k0040"), true);
      }
    },
    [activeSlug, activeSourceId, codes, pushUndo, refreshLight, showToast],
  );

  const handleMergeCodes = useCallback(
    async (fromCodeId: string, toCodeId: string) => {
      if (!activeSlug) return;
      const slug = activeSlug;
      try {
        const res = await api.mergeCodes(slug, {
          from_code_id: fromCodeId,
          to_code_id: toCodeId,
        });
        // Prevent reader from staying dimmed on the now-merged code
        if (filterCodeId === fromCodeId) setFilterCodeId(toCodeId);
        if (inspectedCodeId === fromCodeId) setInspectedCodeId(toCodeId);
        pushUndo({
          label: __t("k0041"),
          undo: async () => {
            await api.undoCodebookOp(slug, res.op_id);
            await refreshLight(slug, activeSourceId);
          },
        });
        await refreshLight(slug, activeSourceId);
        showToast(__t("k0042", { v0: res.migrated_codings }));
      } catch (err) {
        showToast(err instanceof Error ? err.message : __t("k0043"), true);
      }
    },
    [activeSlug, activeSourceId, filterCodeId, inspectedCodeId, pushUndo, refreshLight, showToast],
  );

  const handleAddExemplar = useCallback(
    async (quotationId: string, codeId: string, role: ExemplarRole, rationale: string) => {
      if (!activeSlug) return;
      try {
        await api.upsertExemplar(activeSlug, {
          code_id: codeId,
          quotation_id: quotationId,
          role,
          rationale,
        });
        await refreshLight(activeSlug, activeSourceId);
        const roleTxt = role === "typical" ? __t("k0044") : role === "atypical" ? __t("k0045") : __t("k0046");
        showToast(__t("k0047", { v0: roleTxt }));
      } catch (err) {
        showToast(err instanceof Error ? err.message : __t("k0048"), true);
      }
    },
    [activeSlug, activeSourceId, refreshLight, showToast],
  );

  const handleSplitCode = useCallback(
    async (sourceCodeId: string, newNames: string[], asChildren: boolean) => {
      if (!activeSlug) return;
      try {
        await api.splitCode(activeSlug, {
          source_code_id: sourceCodeId,
          new_names: newNames,
          as_children: asChildren,
        });
        await refreshLight(activeSlug, activeSourceId);
        showToast(__t("k0049"));
      } catch (err) {
        showToast(err instanceof Error ? err.message : __t("k0050"), true);
      }
    },
    [activeSlug, activeSourceId, refreshLight, showToast],
  );

  // ---- Coding Mutations + Undo ----
  const handleTrashSource = useCallback(
    async (source: SourceListItemDto) => {
      if (!activeSlug) return;
      const slug = activeSlug;
      try {
        await api.trashSource(slug, source.source_id);
        pushUndo({
          label: __t("k0051", { v0: source.title }),
          undo: async () => {
            await api.restoreSource(slug, source.source_id);
            await loadProjectMeta(slug);
            setDataVersion((v) => v + 1);
          },
        });
        const nextSum = await loadProjectMeta(slug);
        setDataVersion((v) => v + 1);
        if (source.source_id === activeSourceId) {
          const nextActive = nextSum.sources[0]?.source_id ?? null;
          if (nextActive) {
            await loadFullSource(slug, nextActive);
          } else {
            setActiveSourceId(null);
            setSourceMeta(null);
            setBlocks([]);
            setTurnOutline([]);
            setQuotations([]);
            setCodings([]);
            setStaging([]);
          }
        }
        showToast(__t("k0052", { v0: source.title }));
      } catch (err) {
        showToast(err instanceof Error ? err.message : __t("k0053"), true);
      }
    },
    [activeSlug, activeSourceId, loadProjectMeta, loadFullSource, pushUndo, showToast],
  );

  const handleJumpFromSheet = useCallback(
    async (
      sourceId: string,
      opts?: { turnIdx?: number; quotationId?: string; blockId?: string; keepRightTab?: boolean },
    ) => {
      if (!activeSlug) return;
      setCenterMode("reader");
      if (sourceId !== activeSourceId) {
        pendingJumpTurnRef.current = opts?.turnIdx ?? null;
        pendingJumpQuotationRef.current =
          opts?.turnIdx === undefined && (opts?.quotationId || opts?.blockId)
            ? { quotationId: opts.quotationId, blockId: opts.blockId }
            : null;
        await loadFullSource(activeSlug, sourceId);
      } else {
        pendingJumpTurnRef.current = null;
        pendingJumpQuotationRef.current = null;
        let targetTurn = opts?.turnIdx;
        if (targetTurn === undefined && opts?.blockId) {
          targetTurn = blockToTurn.get(opts.blockId);
        }
        if (targetTurn === undefined && opts?.quotationId) {
          const q = quotationMap.get(opts.quotationId);
          if (q) {
            targetTurn = targetFirstTurn(q.target, blockToTurn) ?? turnOutline[0]?.turn_idx ?? 1;
          }
        }
        if (targetTurn !== undefined) {
          const resolvedTurn = targetTurn;
          if (sourceMeta?.harness === "pdf" && pdfViewMode !== "text") {
            triggerPdfJump({ pageNumber: resolvedTurn, quotationId: opts?.quotationId });
          } else {
            window.setTimeout(() => jumpToTurn(resolvedTurn), 50);
          }
        } else if (sourceMeta?.harness === "pdf" && pdfViewMode !== "text" && opts?.quotationId) {
          triggerPdfJump({ quotationId: opts.quotationId });
        }
      }
      if (opts?.quotationId) {
        setActiveQuotationId(opts.quotationId);
        if (!opts.keepRightTab) {
          setRightTab("focus");
          setRightFolded(false);
        }
      }
    },
    [activeSlug, activeSourceId, blockToTurn, quotationMap, turnOutline, loadFullSource, jumpToTurn],
  );

  const handleOpenSheetCodePicker = useCallback(
    (
      sourceId: string,
      target: QuotationTarget,
      existingQuotationId: string | null,
      existingCodeIds: string[],
      existingMemo: string,
      anchorRect: DOMRect,
      coding?: Coding,
      quote?: Quotation,
      anchor?: HTMLElement,
    ) => {
      setCodePicker({
        coding, quote, anchor,
        rect: anchorRect,
        sourceId,
        target,
        existingQuotationId,
        existingCodeIds,
        existingMemo,
      });
    },
    [],
  );

  const handleUpsertCoding = useCallback(
    async (
      target: QuotationTarget,
      existingQuotationId: string | null,
      codeIds: string[],
      memo: string,
      fields?: OpenFields,
      overrideSourceId?: string,
      prevSnapshot?: { code_ids: string[]; memo: string },
    ) => {
      const targetSrcId = overrideSourceId ?? activeSourceId;
      if (!activeSlug || !targetSrcId) return;
      const localPrev = existingQuotationId ? codingByQuotation.get(existingQuotationId) : undefined;
      const prevForUndo = localPrev
        ? {
            quotation_id: localPrev.quotation_id,
            code_ids: localPrev.code_ids,
            memo: localPrev.memo,
            fields: localPrev.fields,
          }
        : existingQuotationId && prevSnapshot
          ? {
              quotation_id: existingQuotationId,
              code_ids: prevSnapshot.code_ids,
              memo: prevSnapshot.memo,
              fields: undefined,
            }
          : null;
      try {
        const res = await api.upsertCoding(activeSlug, {
          source_id: targetSrcId,
          quotation_id: existingQuotationId ?? undefined,
          target: existingQuotationId ? undefined : target,
          code_ids: codeIds,
          memo,
          fields,
        });
        const slug = activeSlug;
        const srcId = targetSrcId;
        pushUndo({
          label: prevForUndo ? __t("k0054") : __t("k0055"),
          undo: async () => {
            if (prevForUndo) {
              await api.upsertCoding(slug, {
                source_id: srcId,
                quotation_id: prevForUndo.quotation_id,
                code_ids: prevForUndo.code_ids,
                memo: prevForUndo.memo,
                fields: prevForUndo.fields,
              });
            } else {
              await api.deleteCoding(slug, res.coding.coding_id);
            }
            await refreshLight(slug, activeSourceId);
          },
        });
        if (srcId === activeSourceId) {
          setActiveQuotationId(res.quotation.quotation_id);
        }
        await refreshLight(activeSlug, activeSourceId);
        return true;
      } catch (err) {
        showToast(err instanceof Error ? err.message : __t("k0056"), true);
        return false;
      }
    },
    [activeSlug, activeSourceId, codingByQuotation, pushUndo, refreshLight, showToast],
  );

  const handleUpdateCodingInline = useCallback(
    async (
      coding: Coding,
      patch: { code_ids?: string[]; memo?: string; fields?: OpenFields },
    ) => {
      if (!activeSlug || !activeSourceId) return;
      const prev = { ...coding };
      try {
        await api.upsertCoding(activeSlug, {
          source_id: activeSourceId,
          quotation_id: coding.quotation_id,
          code_ids: patch.code_ids ?? coding.code_ids,
          memo: patch.memo ?? coding.memo,
          fields: patch.fields,
        });
        const slug = activeSlug;
        const srcId = activeSourceId;
        pushUndo({
          label: __t("k0057"),
          undo: async () => {
            await api.upsertCoding(slug, {
              source_id: srcId,
              quotation_id: prev.quotation_id,
              code_ids: prev.code_ids,
              memo: prev.memo,
              fields: prev.fields,
            });
            await refreshLight(slug, srcId);
          },
        });
        await refreshLight(activeSlug, activeSourceId);
      } catch (err) {
        showToast(err instanceof Error ? err.message : __t("k0058"), true);
      }
    },
    [activeSlug, activeSourceId, pushUndo, refreshLight, showToast],
  );

  const handleDeleteCoding = useCallback(
    async (codingId: string, row?: {coding?:Coding;quote?:Quotation}) => {
      if (!activeSlug) return;
      const targetCoding = row?.coding ?? codings.find((c) => c.coding_id === codingId);
      const targetQuote = row?.quote ?? (targetCoding ? quotationMap.get(targetCoding.quotation_id) : undefined);
      try {
        const deleted = await api.deleteCoding(activeSlug, codingId);
        const slug = activeSlug;
        const srcId = activeSourceId;
        pushUndo({
          label: __t("k0059"),
          undo: async () => {
            await api.restoreCoding(slug, {
              coding: deleted,
              quotation: targetQuote,
            });
            await refreshLight(slug, srcId);
          },
        });
        if (activeQuotationId === targetCoding?.quotation_id) {
          setActiveQuotationId(null);
        }
        await refreshLight(activeSlug, activeSourceId);
      } catch (err) {
        showToast(err instanceof Error ? err.message : __t("k0060"), true);
      }
    },
    [activeSlug, activeSourceId, codings, quotationMap, activeQuotationId, pushUndo, refreshLight, showToast],
  );

  const scrollToQuotationMark = useCallback(
    (qid: string) => {
      if (sourceMeta?.harness === "pdf" && pdfViewMode !== "text") {
        triggerPdfJump({ quotationId: qid });
        return;
      }
      const q = quotationMap.get(qid);
      const fallbackTurn = q ? targetFirstTurn(q.target, blockToTurn) : null;
      const tryScrollMark = (): boolean => {
        const container = stageScrollRef.current;
        if (!container) return false;
        const marks = container.querySelectorAll<HTMLElement>("mark.span-hl[data-qid]");
        let targetEl: HTMLElement | null = null;
        for (const el of marks) {
          if (el.getAttribute("data-qid") === qid) {
            targetEl = el;
            break;
          }
        }
        if (!targetEl) return false;
        targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
        targetEl.classList.remove("jump-flash");
        void targetEl.offsetWidth;
        targetEl.classList.add("jump-flash");
        window.setTimeout(() => targetEl?.classList.remove("jump-flash"), 950);
        if (fallbackTurn !== null) handleFocusTurn(fallbackTurn);
        return true;
      };
      if (tryScrollMark()) return;
      if (fallbackTurn !== null) {
        jumpToTurn(fallbackTurn);
        window.setTimeout(() => {
          tryScrollMark();
        }, 120);
      }
    },
    [sourceMeta?.harness, pdfViewMode, triggerPdfJump, quotationMap, blockToTurn, handleFocusTurn, jumpToTurn],
  );

  const handleApplyCodeToFocused = useCallback(
    async (codeId: string) => {
      if (!activeSlug || !activeSourceId) return;
      const targetCode = codeMap.get(codeId);
      if (targetCode?.is_codable === false) {
        showToast(__t("k0061", { v0: targetCode.name }), true);
        return;
      }
      // If text is currently selected in the reader, apply directly to that selection!
      if (pendingSelection && !pendingSelection.truncatedBlockId && selectionDropRef.current) {
        selectionDropRef.current?.(codeId);
        return;
      }
      // If a segment/quotation is currently active (e.g. right after coding a selection or clicking a highlight),
      // keep appending codes to that same segment instead of falling back to the whole paragraph/turn!
      if (activeQuotationId) {
        const activeAnn = allAnnotations.find((a) => a.quotation.quotation_id === activeQuotationId);
        if (activeAnn) {
          const codeName = codeMap.get(codeId)?.name ?? codeId;
          if (activeAnn.coding.code_ids.includes(codeId)) {
            showToast(__t("k0062", { v0: codeName }));
            return;
          }
          await handleUpsertCoding(
            activeAnn.quotation.target,
            activeAnn.quotation.quotation_id,
            [...activeAnn.coding.code_ids, codeId],
            activeAnn.coding.memo,
          );
          showToast(__t("k0063", { v0: codeName }));
          return;
        }
      }
      if (structuredPdf) {
        showToast(__t("k0064"));
        return;
      }
      if (!focusedTurnTarget) return;
      const existing = allAnnotations.find(
        (a) =>
          a.quotation.target.kind === "block_range" &&
          focusedTurnTarget.kind === "block_range" &&
          a.quotation.target.start_block_id === focusedTurnTarget.start_block_id &&
          a.quotation.target.end_block_id === focusedTurnTarget.end_block_id,
      );
      const nextIds = existing
        ? existing.coding.code_ids.includes(codeId)
          ? existing.coding.code_ids
          : [...existing.coding.code_ids, codeId]
        : [codeId];
      await handleUpsertCoding(
        focusedTurnTarget,
        existing?.quotation.quotation_id ?? null,
        nextIds,
        existing?.coding.memo ?? "",
      );
    },
    [pendingSelection, activeQuotationId, structuredPdf, focusedTurnTarget, activeSlug, activeSourceId, codeMap, allAnnotations, handleUpsertCoding, showToast],
  );

  // ---- Staging Decisions + Undo ----
  const executeStagingDecision = useCallback(
    async (
      item: ResolvedStagingItem,
      action: "approve" | "reassign" | "dismiss",
      opts?: { confirmedCodeId?: string; rationale?: string },
    ) => {
      if (!activeSlug) return;
      try {
        const res = await api.decideStaging(activeSlug, item.staging_id, {
          action,
          confirmed_code_id: opts?.confirmedCodeId,
          rationale: opts?.rationale,
        });
        const slug = activeSlug;
        const srcId = activeSourceId;
        pushUndo({
          label: action === "dismiss" ? __t("k0065") : action === "reassign" ? __t("k0066") : __t("k0067"),
          undo: async () => {
            // Snapshot retraction already restores both evidence and Coding in the server transaction.
            if (!res.event.snapshot_edit) {
              if (res.previous_coding) await api.restoreCoding(slug, { coding: res.previous_coding });
              else if (res.applied_coding) await api.deleteCoding(slug, res.applied_coding.coding_id);
            }
            await api.retractStaging(slug, item.staging_id);
            await refreshLight(slug, srcId);
          },
        });
        await refreshLight(activeSlug, activeSourceId);
      } catch (err) {
        showToast(err instanceof Error ? err.message : __t("k0068"), true);
      }
    },
    [activeSlug, activeSourceId, pushUndo, refreshLight, showToast],
  );

  const handleApproveStaging = useCallback(
    (item: ResolvedStagingItem, anchorRect: DOMRect) => {
      // If proposal has only suggested_code_name (no code_id yet) and isn't merge_conflict/criteria_proposal,
      // open inline code resolver popover so user picks an existing code or creates one explicitly!
      if (
        item.kind !== "merge_conflict" &&
        item.kind !== "criteria_proposal" &&
        item.kind !== "exemplar_proposal" &&
        !item.suggested_code_id &&
        item.suggested_code_name
      ) {
        setStageCodePop({ rect: anchorRect, mode: "approve_named", item });
        return;
      }
      void executeStagingDecision(item, "approve", {
        confirmedCodeId: item.code_id ?? item.suggested_code_id ?? undefined,
      });
    },
    [executeStagingDecision],
  );

  const handleReassignStaging = useCallback((item: ResolvedStagingItem, anchorRect: DOMRect) => {
    setStageCodePop({ rect: anchorRect, mode: "reassign", item });
  }, []);

  const handleDismissStaging = useCallback((item: ResolvedStagingItem, anchorRect: DOMRect) => {
    setDismissPop({ rect: anchorRect, item });
  }, []);

  const handleBatchApproveStaging = useCallback(
    async (items: ResolvedStagingItem[]) => {
      let decided = 0;
      for (const item of items) {
        const resolvedCodeId = item.code_id ?? item.suggested_code_id ?? undefined;
        if (
          item.kind !== "merge_conflict" &&
          item.kind !== "criteria_proposal" &&
          item.kind !== "exemplar_proposal" &&
          !resolvedCodeId
        ) {
          continue;
        }
        await executeStagingDecision(item, "approve", {
          confirmedCodeId: resolvedCodeId,
        });
        decided += 1;
      }
      showToast(__t("k0069", { v0: decided }));
    },
    [executeStagingDecision, showToast],
  );

  const handleBatchDismissStaging = useCallback(
    async (items: ResolvedStagingItem[]) => {
      for (const item of items) {
        await executeStagingDecision(item, "dismiss");
      }
      showToast(__t("k0070", { v0: items.length }));
    },
    [executeStagingDecision, showToast],
  );

  // ---- Criteria (EvalGen) ----
  const handleAddCriterion = useCallback(
    async (payload: { title: string; description: string; eval_method: EvalMethod }) => {
      if (!activeSlug) return;
      try {
        await api.addCriterion(activeSlug, payload);
        await refreshLight(activeSlug, activeSourceId);
      } catch (err) {
        showToast(err instanceof Error ? err.message : __t("k0071"), true);
      }
    },
    [activeSlug, activeSourceId, refreshLight, showToast],
  );

  const handlePatchCriterion = useCallback(
    async (
      criterionId: string,
      payload: { title?: string; description?: string; eval_method?: EvalMethod },
    ) => {
      if (!activeSlug) return;
      try {
        await api.patchCriterion(activeSlug, criterionId, payload);
        await refreshLight(activeSlug, activeSourceId);
      } catch (err) {
        showToast(err instanceof Error ? err.message : __t("k0072"), true);
      }
    },
    [activeSlug, activeSourceId, refreshLight, showToast],
  );

  const handleDeleteCriterion = useCallback(
    async (criterionId: string) => {
      if (!activeSlug) return;
      try {
        await api.deleteCriterion(activeSlug, criterionId);
        await refreshLight(activeSlug, activeSourceId);
      } catch (err) {
        showToast(err instanceof Error ? err.message : __t("k0073"), true);
      }
    },
    [activeSlug, activeSourceId, refreshLight, showToast],
  );

  const handleGradeCriterion = useCallback(
    async (criterionId: string, grade: BinaryVerdict | null) => {
      if (!activeSlug || !activeSourceId) return;
      try {
        await api.gradeCriterion(activeSlug, criterionId, {
          source_id: activeSourceId,
          grade,
        });
        await refreshLight(activeSlug, activeSourceId);
      } catch (err) {
        showToast(err instanceof Error ? err.message : __t("k0074"), true);
      }
    },
    [activeSlug, activeSourceId, refreshLight, showToast],
  );

  // ---- Undo ----
  const handleUndo = useCallback(async () => {
    const last = undoStack[undoStack.length - 1];
    if (!last) return;
    setUndoStack((prev) => prev.slice(0, -1));
    try {
      await last.undo();
      showToast(__t("k0075", { v0: last.label }));
    } catch (err) {
      showToast(err instanceof Error ? err.message : __t("k0076"), true);
    }
  }, [undoStack, showToast]);

  // ---- Snapshots ----
  const openSnapshotsPopover = useCallback(
    async (rect: DOMRect) => {
      if (!activeSlug) return;
      if (snapshotPopRect) {
        setSnapshotPopRect(null);
        return;
      }
      try {
        const list = await api.listSnapshots(activeSlug);
        setSnapshots(list);
        setSnapshotPopRect(rect);
      } catch (err) {
        showToast(err instanceof Error ? err.message : __t("k0077"), true);
      }
    },
    [activeSlug, snapshotPopRect, showToast],
  );

  const handleUpgradePdfCanonical = useCallback(async () => {
    if (!activeSlug || !activeSourceId || upgradingPdf) return;
    setUpgradingPdf(true);
    try {
      const res = await api.forkUpgradePdfSource(activeSlug, activeSourceId);
      if (res.action === "unchanged") {
        showToast(__t("k0078"));
      } else {
        await loadProjectMeta(activeSlug);
        await loadFullSource(activeSlug, res.meta.source_id);
        const m = res.migration;
        const warn = m && m.unmatched_quotations > 0 ? __t("k0079", { v0: m.unmatched_quotations }) : "";
        showToast(__t("k0080", { v0: m?.migrated_codings ?? 0, v1: warn }));
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : __t("k0081"), true);
    } finally {
      setUpgradingPdf(false);
    }
  }, [activeSlug, activeSourceId, upgradingPdf, loadProjectMeta, loadFullSource, showToast]);

  const handleUpdateRegionTarget = useCallback(
    async (quotationId: string, nextTarget: PdfRegionTarget) => {
      if (!activeSlug || !activeSourceId) return;
      const slug = activeSlug;
      const srcId = activeSourceId;
      const prevQuotation = quotationMap.get(quotationId);
      try {
        const updated = await api.updateQuotationTarget(slug, quotationId, nextTarget, prevQuotation);
        if (prevQuotation) {
          pushUndo({
            label: __t("k0082"),
            undo: async () => {
              await api.updateQuotationTarget(slug, quotationId, prevQuotation.target, updated, prevQuotation);
              await refreshLight(slug, srcId);
            },
          });
        }
        await refreshLight(slug, srcId);
        showToast(__t("k0083"));
      } catch (err) {
        showToast(err instanceof Error ? err.message : __t("k0084"), true);
      }
    },
    [activeSlug, activeSourceId, quotationMap, pushUndo, refreshLight, showToast],
  );

  // ---- Code Picker Helpers ----
  const openCodePicker = useCallback(
    (target: QuotationTarget, existingQuotationId: string | null, anchorRect: DOMRect) => {
      const existing = existingQuotationId ? codingByQuotation.get(existingQuotationId) : undefined;
      setCodePicker({
        rect: anchorRect,
        target,
        existingQuotationId,
        existingCodeIds: existing?.code_ids ?? [],
        existingMemo: existing?.memo ?? "",
      });
    },
    [codingByQuotation],
  );

  const handleOpenWholeCodePicker = useCallback(
    (existingQuotationId: string | null, anchorRect: DOMRect) => {
      openCodePicker({ kind: "whole_source" }, existingQuotationId, anchorRect);
    },
    [openCodePicker],
  );

  // ---- Multi-turn Selection ----
  const handleToggleMultiSelect = useCallback((turnIdx: number, shiftKey: boolean) => {
    setMultiSelectedTurns((prev) => {
      const next = new Set(prev);
      if (shiftKey && lastCheckedTurnRef.current !== null) {
        const lo = Math.min(lastCheckedTurnRef.current, turnIdx);
        const hi = Math.max(lastCheckedTurnRef.current, turnIdx);
        for (let i = lo; i <= hi; i++) next.add(i);
      } else if (next.has(turnIdx)) {
        next.delete(turnIdx);
      } else {
        next.add(turnIdx);
      }
      lastCheckedTurnRef.current = turnIdx;
      return next;
    });
  }, []);

  const handleCodeSelectedTurns = useCallback(
    (anchorRect: DOMRect) => {
      if (multiSelectedTurns.size === 0) return;
      const sorted = Array.from(multiSelectedTurns).sort((a, b) => a - b);
      const firstTurn = turns.find((t) => t.turn_idx === sorted[0]);
      const lastTurn = turns.find((t) => t.turn_idx === sorted[sorted.length - 1]);
      if (!firstTurn || !lastTurn) return;
      const startId = firstTurn.blocks[0].block_id;
      const endId = lastTurn.blocks[lastTurn.blocks.length - 1].block_id;
      openCodePicker(
        { kind: "block_range", start_block_id: startId, end_block_id: endId },
        null,
        anchorRect,
      );
    },
    [multiSelectedTurns, turns, openCodePicker],
  );

  // ---- Text-Span & Multi-Block Selection with `pending-highlight` Guard ----
  const handleStageMouseUp = useCallback(() => {
    setSelectingProse(false);
    if (resizingHighlightRef.current) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.toString().trim()) {
      // Do NOT clear pendingSelection if codePicker is already open!
      if (!codePicker) setPendingSelection(null);
      return;
    }
    const stageEl = stageScrollRef.current;
    if (!stageEl) return;
    const extracted = extractMultiBlockSelectionTarget(stageEl, sel);
    if (!extracted) {
      if (!codePicker) setPendingSelection(null);
      return;
    }
    justSelectedAtRef.current = Date.now();
    // Clear browser's native ::selection so React's uniform <mark class="pending-hl"> takes over cleanly across bullets/blocks
    sel.removeAllRanges();
    setCodePicker(null);
    setHighlightAction(null);
    setPendingSelection({
      target: extracted.target,
      rect: extracted.rect,
      truncatedBlockId: extracted.truncatedBlockId,
    });
  }, [codePicker]);

  const handleDropCodeOnQuotation = useCallback(
    async (
      quotationId: string,
      codeId: string,
      mode: "append" | "replace" | "remove",
      replaceCodeId?: string,
    ) => {
      const existing = codingByQuotation.get(quotationId);
      const codeName = codeMap.get(codeId)?.name ?? codeId;
      if (!existing) {
        // A Memo or Exemplar can keep a highlight alive after its last Coding was removed.
        const quote = quotationMap.get(quotationId);
        if (!quote) return;
        if (mode === "remove") showToast(__t("k0085", { v0: codeName }));
        else await handleUpsertCoding(quote.target, quotationId, [codeId], "");
        return;
      }
      let nextIds: string[];
      if (mode === "remove") {
        if (!existing.code_ids.includes(codeId)) {
          showToast(__t("k0085", { v0: codeName }));
          return;
        }
        nextIds = existing.code_ids.filter((id) => id !== codeId);
        await handleUpdateCodingInline(existing, { code_ids: nextIds });
        showToast(__t("k0086", { v0: codeName }));
        return;
      }
      if (mode === "replace") {
        if (replaceCodeId && existing.code_ids.includes(replaceCodeId)) {
          const oldName = codeMap.get(replaceCodeId)?.name ?? replaceCodeId;
          const mapped = existing.code_ids.map((id) => (id === replaceCodeId ? codeId : id));
          nextIds = Array.from(new Set(mapped));
          if (
            nextIds.length === existing.code_ids.length &&
            nextIds.every((id, i) => id === existing.code_ids[i])
          ) {
            showToast(__t("k0087", { v0: codeName }));
            return;
          }
          await handleUpdateCodingInline(existing, { code_ids: nextIds });
          showToast(__t("k0088", { v0: oldName, v1: codeName }));
          return;
        }
        nextIds = [codeId];
      } else {
        nextIds = existing.code_ids.includes(codeId)
          ? existing.code_ids
          : [...existing.code_ids, codeId];
      }
      if (
        nextIds.length === existing.code_ids.length &&
        nextIds.every((id, i) => id === existing.code_ids[i])
      ) {
        showToast(__t("k0089", { v0: codeName }));
        return;
      }
      await handleUpdateCodingInline(existing, { code_ids: nextIds });
      showToast(mode === "replace" ? __t("k0090", { v0: codeName }) : __t("k0091", { v0: codeName }));
    },
    [codingByQuotation, quotationMap, codeMap, handleUpsertCoding, handleUpdateCodingInline, showToast],
  );

  const handleDropCodeOnPending = useCallback((id: string) => {
    selectionDropRef.current?.(id);
  }, []);

  const handleFocusMarginQuotation = useCallback((qid: string) => {
    setOverlapPop(null);
    setHighlightAction(null);
    setActiveQuotationId(qid);
  }, []);

  const handleClickQuotationBadge = useCallback(
    (qid: string, anchorRect: DOMRect) => {
      const q = quotationMap.get(qid);
      if (!q) return;
      setOverlapPop(null);
      setHighlightAction(null);
      setActiveQuotationId(qid);
      openCodePicker(q.target, qid, anchorRect);
    },
    [quotationMap, openCodePicker],
  );

  const handleClickQuotation = useCallback(
    (qid: string, allQids?: string[], anchorRect?: DOMRect) => {
      if (allQids && allQids.length > 1 && anchorRect) {
        setHighlightAction(null);
        setOverlapPop({ rect: anchorRect, quotationIds: allQids });
        return;
      }
      setOverlapPop(null);
      setPendingSelection(null);
      setActiveQuotationId(qid);
      if (anchorRect) {
        setHighlightAction({ rect: anchorRect, quotationId: qid });
      } else {
        setHighlightAction(null);
        scrollToQuotationMark(qid);
      }
    },
    [scrollToQuotationMark],
  );

  const handleStartTrim = useCallback(
    (quotationId: string) => {
      setTrimmingQuotationId(quotationId);
      setPendingSelection(null);
      setCodePicker(null);
      setOverlapPop(null);
      showToast(__t("k0092"));
    },
    [showToast],
  );

  const handleSplitQuotation = useCallback(
    async (quotationId: string, input: SplitQuotationInput) => {
      if (!activeSlug) return;
      const slug = activeSlug;
      try {
        const res = await api.splitQuotation(slug, quotationId, input);
        pushUndo({
          label: __t("k0093"),
          undo: async () => {
            await api.undoSplitQuotation(slug, res.undo_record.quotation.quotation_id, res.undo_record);
            await refreshLight(slug, activeSourceId);
          },
        });
        await refreshLight(slug, activeSourceId);
        showToast(__t("k0094"));
      } catch (err) {
        showToast(__t("k0095", { v0: err instanceof Error ? err.message : String(err) }), true);
        throw err;
      }
    },
    [activeSlug, activeSourceId, pushUndo, refreshLight, showToast],
  );

  // Auto-fold whisper-corner into compact right-edge tray after 30s of inactivity
  useEffect(() => {
    if (whisperAway || whisperHover || snapshotPopRect) return;
    const timer = window.setTimeout(() => {
      setWhisperAway(true);
    }, 30_000);
    return () => window.clearTimeout(timer);
  }, [whisperAway, whisperHover, snapshotPopRect, whisperActivityTick]);

  const handleBatchCheckSourceUpdates = useCallback(async () => {
    if (!activeSlug || checkingBatchUpdates) return;
    const reqSlug = activeSlug;
    setCheckingBatchUpdates(true);
    try {
      const res = await api.checkSourceUpdates(reqSlug);
      if (activeSlugRef.current !== reqSlug) return;
      const updated = res.sources.filter((s) => s.status === "updated" && Boolean(s.import_target));
      const next = new Map<string, string>();
      for (const s of updated) {
        if (s.import_target) next.set(s.source_id, s.import_target);
      }
      setChangedSourcePaths(next);
      if (res.sources.some(s=>s.status === "inaccessible") && !updated.length) {
        showToast(__t("k0096"));
      } else if (updated.length === 0) {
        showToast(__t("k0097", { v0: res.sources.length }));
      } else {
        showToast(__t("k0098", { v0: updated.length }));
      }
    } catch (err) {
      if (activeSlugRef.current === reqSlug) {
        showToast(__t("k0099", { v0: err instanceof Error ? err.message : String(err) }), true);
      }
    } finally {
      setCheckingBatchUpdates(false);
    }
  }, [activeSlug, checkingBatchUpdates, showToast]);

  const handleSyncChangedSource = useCallback(
    async (src: SourceListItemDto) => {
      if (!activeSlug) return;
      const targetPath = changedSourcePaths.get(src.source_id);
      if (!targetPath) return;
      try {
        const res = await api.importPath(activeSlug, {
          path: targetPath,
          target_source_id: src.source_id,
          update_policy: "append_in_progress",
          import_marks: src.harness === "alt-theory",
        });
        setChangedSourcePaths((prev) => {
          const next = new Map(prev);
          next.delete(src.source_id);
          return next;
        });
        if (res.action === "appended") {
          showToast(__t("k0100", { v0: src.title, v1: res.added_blocks ?? 0 }));
          if (activeSourceId === src.source_id) await loadFullSource(activeSlug, src.source_id);
          else await refreshLight(activeSlug, activeSourceId);
        } else {
          showToast(__t("k0101", { v0: src.title }));
        }
      } catch (err) {
        if (isImportConflictError(err)) {
          setImportConflict({
            code: err.code,
            message: err.message,
            importPath: targetPath,
            title: src.title,
            importMarks: src.harness === "alt-theory",
            archiveRaw: activeProjectConfig?.fields?.archive_raw !== false,
            accumulatedPolicies: { target_source_id: src.source_id },
            details: err.details ?? {},
          });
        } else {
          showToast(__t("k0102", { v0: err instanceof Error ? err.message : String(err) }), true);
        }
      }
    },
    [activeSlug, activeSourceId, activeProjectConfig, changedSourcePaths, loadFullSource, refreshLight, showToast],
  );

  const handleResizeQuotation = useCallback(
    async (quotationId: string, newTarget: TextSpanTarget) => {
      if (!activeSlug || !activeSourceId) return;
      const prevQuote = quotationMap.get(quotationId);
      const prevTarget = prevQuote?.target;
      const slug = activeSlug;
      const srcId = activeSourceId;
      try {
        const applied = await api.updateQuotationTarget(slug, quotationId, newTarget, prevQuote);
        if (prevTarget) {
          pushUndo({
            label: __t("k0103"),
            undo: async () => {
              await api.updateQuotationTarget(slug, quotationId, prevTarget, applied, prevQuote);
              await refreshLight(slug, srcId);
            },
          });
        }
        setActiveQuotationId(quotationId);
        await refreshLight(slug, srcId);
        showToast(__t("k0104"));
      } catch (err) {
        showToast(err instanceof Error ? err.message : __t("k0105"), true);
      }
    },
    [activeSlug, activeSourceId, quotationMap, pushUndo, refreshLight, showToast],
  );

  const handleConfirmTrim = useCallback(async () => {
    if (!activeSlug || !activeSourceId || !trimmingQuotationId || !pendingSelection) return;
    const prevQuote = quotationMap.get(trimmingQuotationId);
    const prevTarget = prevQuote?.target;
    const slug = activeSlug;
    const srcId = activeSourceId;
    const qid = trimmingQuotationId;
    try {
      const applied = await api.updateQuotationTarget(slug, qid, pendingSelection.target, prevQuote);
      if (prevTarget) {
        pushUndo({
          label: __t("k0106"),
          undo: async () => {
            await api.updateQuotationTarget(slug, qid, prevTarget, applied, prevQuote);
            await refreshLight(slug, srcId);
          },
        });
      }
      setTrimmingQuotationId(null);
      setPendingSelection(null);
      window.getSelection()?.removeAllRanges();
      setActiveQuotationId(qid);
      await refreshLight(slug, srcId);
      showToast(__t("k0107"));
    } catch (err) {
      showToast(err instanceof Error ? err.message : __t("k0108"), true);
    }
  }, [activeSlug, activeSourceId, trimmingQuotationId, pendingSelection, quotationMap, pushUndo, refreshLight, showToast]);

  const handleOpenCodeMemo = useCallback(
    async (code: CodeNode) => {
      if (!activeSlug) return;
      try {
        const existing = await api.listMemos(activeSlug, { scope: "code", code_id: code.code_id });
        if (existing.length > 0) {
          setActiveMemoId(existing[0].memo_id);
        } else {
          const created = await api.createMemo(activeSlug, {
            title: `${code.name} — Code Memo`,
            scope: "code",
            code_id: code.code_id,
            markdown: __t("k0109"),
          });
          setActiveMemoId(created.memo_id);
          await refreshLight(activeSlug, activeSourceId);
        }
        setRightTab("memo");
        setRightFolded(false);
      } catch (err) {
        showToast(err instanceof Error ? err.message : __t("k0110"), true);
      }
    },
    [activeSlug, activeSourceId, refreshLight, showToast],
  );

  const handleCheckSourceUpdate = useCallback(async () => {
    if (!activeSlug || !sourceMeta || checkingUpdate) return;
    setCheckingUpdate(true);
    try {
      const { sources } = await api.checkSourceUpdates(activeSlug, sourceMeta.source_id);
      if (activeSlug !== activeSlugRef.current) return;
      const change = sources[0];
      const path = change?.import_target;
      if (change?.status === "updated" && path) {
        setChangedSourcePaths(prev => new Map(prev).set(sourceMeta.source_id, path));
        showToast(change.change === "append" && change.new_turns
          ? __t("k0111", { v0: change.new_turns })
          : __t("k0112"));
      } else if (change?.status === "unchanged") {
        setChangedSourcePaths(prev => {
          const next = new Map(prev);
          next.delete(sourceMeta.source_id);
          return next;
        });
        showToast(__t("k0113"));
      } else showToast(change?.reason || __t("k0114"), true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : __t("k0115"), true);
    } finally {
      setCheckingUpdate(false);
    }
  }, [activeSlug, sourceMeta, checkingUpdate, showToast]);

  const handleForkResegment = useCallback(async () => {
    if (!activeSlug || !sourceMeta || resegmentingDoc) return;
    setResegmentingDoc(true);
    try {
      const res = await api.forkResegmentSource(activeSlug, sourceMeta.source_id);
      await loadProjectMeta(activeSlug);
      await loadFullSource(activeSlug, res.meta.source_id);
      setDataVersion((v) => v + 1);
      const m = res.migration;
      if (m) {
        const multiNote = m.migrated_multi_span > 0 ? __t("k0116", { v0: m.migrated_multi_span }) : "";
        const warnNote = m.unmatched_quotations > 0 ? __t("k0117", { v0: m.unmatched_quotations }) : "";
        showToast(
          __t("k0118", { v0: m.new_block_count, v1: m.migrated_codings, v2: multiNote, v3: warnNote }),
        );
      } else {
        showToast(__t("k0119", { v0: res.meta.title }));
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : __t("k0120"), true);
    } finally {
      setResegmentingDoc(false);
    }
  }, [activeSlug, sourceMeta, resegmentingDoc, loadProjectMeta, loadFullSource, showToast]);

  const handleResolveImportConflict = useCallback(
    async (opts: {
      target_source_id?: string;
      update_policy?: SourceUpdatePolicy;
      trashed_policy?: TrashedSourcePolicy;
      as_new?: boolean;
    }) => {
      if (!activeSlug || !importConflict || resolvingConflict) return;
      setResolvingConflict(true);
      const mergedPolicies = {
        ...importConflict.accumulatedPolicies,
        ...opts,
      };
      try {
        const res = await api.importPath(activeSlug, {
          path: importConflict.importPath,
          import_marks: importConflict.importMarks,
          archive_raw: importConflict.archiveRaw,
          ...mergedPolicies,
        });
        setImportConflict(null);
        setChangedSourcePaths((prev) => {
          if (!prev.has(res.meta.source_id) && !mergedPolicies.target_source_id) return prev;
          const next = new Map(prev);
          next.delete(res.meta.source_id);
          if (mergedPolicies.target_source_id) next.delete(mergedPolicies.target_source_id);
          return next;
        });
        await loadProjectMeta(activeSlug);
        await loadFullSource(activeSlug, res.meta.source_id);
        if (res.migration) setDataVersion((v) => v + 1);
        const added = res.added_blocks ?? res.appended_blocks ?? 0;
        if (res.migration) {
          const m = res.migration;
          const multiNote = m.migrated_multi_span > 0 ? __t("k0116", { v0: m.migrated_multi_span }) : "";
          const warnNote = m.unmatched_quotations > 0 ? __t("k0117", { v0: m.unmatched_quotations }) : "";
          showToast(
            __t("k0121", { v0: m.migrated_codings, v1: multiNote, v2: warnNote }),
          );
        } else if (res.action === "appended") {
          showToast(__t("k0122", { v0: added }));
        } else if (mergedPolicies.trashed_policy === "restore") {
          showToast(__t("k0123", { v0: res.meta.title }));
        } else {
          showToast(__t("k0124", { v0: res.meta.title }));
        }
      } catch (err) {
        if (isImportConflictError(err)) {
          // Preserve accumulated policies (e.g. trashed_policy: "restore") across chained conflicts!
          setImportConflict({
            ...importConflict,
            code: err.code,
            message: err.message,
            accumulatedPolicies: {
              target_source_id: mergedPolicies.target_source_id,
              trashed_policy: mergedPolicies.trashed_policy,
            },
            details: err.details ?? {},
          });
        } else {
          showToast(err instanceof Error ? err.message : __t("k0125"), true);
        }
      } finally {
        setResolvingConflict(false);
      }
    },
    [activeSlug, importConflict, resolvingConflict, loadProjectMeta, loadFullSource, showToast],
  );

  // ---- Search Hit Jump ----
  const handleSearch = useCallback(
    (q: string, opts: { project?: string; role?: string }) =>
      api.search(q, { ...opts, limit: 30 }),
    [],
  );

  const handleSelectSearchHit = useCallback(
    async (hit: SearchHitDto) => {
      pendingJumpTurnRef.current = hit.turn_idx;
      if (hit.project_slug !== activeSlug) {
        setActiveSlug(hit.project_slug);
        await loadProjectMeta(hit.project_slug);
      }
      if (hit.source_id !== activeSourceId || hit.project_slug !== activeSlug) {
        await loadFullSource(hit.project_slug, hit.source_id);
      }
      if (hit.source_id === activeSourceId && hit.project_slug === activeSlug && structuredPdf) {
        pendingJumpTurnRef.current = null;
        triggerPdfJump({pageNumber: hit.turn_idx});
      } else window.setTimeout(() => jumpToTurn(hit.turn_idx), 60);
    },
    [activeSlug, activeSourceId, loadProjectMeta, loadFullSource, jumpToTurn, structuredPdf, triggerPdfJump],
  );

  // ---- Global Keyboard Shortcuts ----
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen((v) => !v);
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        if (e.key === "[" || e.code === "BracketLeft") {
          e.preventDefault();
          setLeft1Folded((v) => !v);
          return;
        }
        if (e.key === "]" || e.code === "BracketRight") {
          e.preventDefault();
          setRightFolded((v) => !v);
          return;
        }
      }

      const target = e.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      if (e.key === "Escape") {
        const hadOverlay = Boolean(
          codePicker ||
            dismissPop ||
            stageCodePop ||
            snapshotPopRect ||
            pendingSelection ||
            trimmingQuotationId ||
            overlapPop ||
            highlightAction ||
            importConflict ||
            searchOpen ||
            helpOpen ||
            importDialogOpen ||
            trashOpen ||
            snapshotRestoreReport ||
            diffModalSnapshot ||
            exportHtmlOpen ||
            exportQdpxOpen ||
            importQdcOpen,
        );
        setCodePicker(null);
        setDismissPop(null);
        setStageCodePop(null);
        setSnapshotPopRect(null);
        setPendingSelection(null);
        setTrimmingQuotationId(null);
        setOverlapPop(null);
        setHighlightAction(null);
        setImportConflict(null);
        setSearchOpen(false);
        setHelpOpen(false);
        setImportDialogOpen(false);
        setTrashOpen(false);
        setSnapshotRestoreReport(null);
        setDiffModalSnapshot(null);
        setExportHtmlOpen(false);
        setExportQdpxOpen(false);
        setImportQdcOpen(false);
        if (!hadOverlay && filterCodeId) {
          setFilterCodeId(null);
        }
        return;
      }
      if (isTyping || e.ctrlKey || e.metaKey || e.altKey) return;
      if (centerMode === "sheet" && e.key === "u" && !codePicker) {
        e.preventDefault();
        void handleUndo();
        return;
      }
      // Guard reader single-key shortcuts when not in Reader or any modal/drawer overlay is open
      if (
        centerMode !== "reader" ||
        trashOpen ||
        snapshotRestoreReport ||
        diffModalSnapshot ||
        exportHtmlOpen ||
        exportQdpxOpen ||
        importQdcOpen ||
        importDialogOpen ||
        importConflict ||
        searchOpen ||
        helpOpen ||
        workingDocOpen
      ) {
        return;
      }

      if (e.key === "j") {
        e.preventDefault();
        const idx = turns.findIndex((t) => t.turn_idx === focusedTurn);
        const next = turns[Math.min(turns.length - 1, idx + 1)];
        if (next) structuredPdf ? triggerPdfJump({ pageNumber: next.turn_idx }) : jumpToTurn(next.turn_idx);
      } else if (e.key === "k") {
        e.preventDefault();
        const idx = turns.findIndex((t) => t.turn_idx === focusedTurn);
        const prev = turns[Math.max(0, idx - 1)];
        if (prev) structuredPdf ? triggerPdfJump({ pageNumber: prev.turn_idx }) : jumpToTurn(prev.turn_idx);
      } else if (e.key === "J") {
        e.preventDefault();
        void handleStepSource(1);
      } else if (e.key === "K") {
        e.preventDefault();
        void handleStepSource(-1);
      } else if (e.key === "o") {
        e.preventDefault();
        const cur = turns.find((t) => t.turn_idx === focusedTurn);
        if (!cur) return;
        const foldables = cur.blocks.filter((b) => b.kind !== "message");
        if (foldables.length === 0) return;
        setExpandedFoldIds((prev) => {
          const next = new Set(prev);
          const anyClosed = foldables.some((b) => !next.has(b.block_id));
          for (const b of foldables) {
            if (anyClosed) next.add(b.block_id);
            else next.delete(b.block_id);
          }
          return next;
        });
      } else if (e.key === "c") {
        e.preventDefault();
        if (structuredPdf && pendingSelection) {
          openCodePicker(pendingSelection.target, null, pendingSelection.rect);
          return;
        }
        if (structuredPdf && window.getSelection()?.toString().trim()) return;
        if (!focusedTurnTarget) return;
        const el = document.getElementById(`turn-${focusedTurn}`);
        const rect = el?.getBoundingClientRect() ?? new DOMRect(window.innerWidth / 2 - 160, 140, 10, 10);
        openCodePicker(focusedTurnTarget, null, rect);
      } else if (e.key === "m") {
        e.preventDefault();
        setScanAllMargin((v) => !v);
      } else if (e.key === "a") {
        e.preventDefault();
        setAiEnabled((v) => !v);
      } else if (e.key === "u") {
        e.preventDefault();
        void handleUndo();
      } else if (e.key === "?") {
        e.preventDefault();
        setHelpOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    turns,
    focusedTurn,
    focusedTurnTarget,
    structuredPdf,
    sourceMeta,
    jumpToTurn,
    handleStepSource,
    openCodePicker,
    handleUpdateSourceState,
    handleUndo,
    centerMode,
    trashOpen,
    snapshotRestoreReport,
    importDialogOpen,
    importConflict,
    searchOpen,
    helpOpen,
    workingDocOpen,
    codePicker,
    dismissPop,
    stageCodePop,
    snapshotPopRect,
    pendingSelection,
    trimmingQuotationId,
    overlapPop,
    highlightAction,
    diffModalSnapshot,
    exportHtmlOpen,
    exportQdpxOpen,
    importQdcOpen,
    filterCodeId,
  ]);

  // Close transient popovers on outside click (never clobber an active drag selection)
  const closeTransientPopovers = useCallback(() => {
    setCodePicker(null);
    setDismissPop(null);
    setStageCodePop(null);
    setSnapshotPopRect(null);
    setOverlapPop(null);
    setHighlightAction(null);
    const sel = window.getSelection();
    const hasLiveSelection = Boolean(sel && !sel.isCollapsed && sel.toString().trim());
    if (!hasLiveSelection && Date.now() - justSelectedAtRef.current > 180) {
      setPendingSelection(null);
    }
  }, []);

  useSelectionPreview(centerMode === "reader" || centerMode === "dual");
  const reading = useReadingRounds(activeSlug);
  const [formatSlot, setFormatSlot] = useState<HTMLDivElement | null>(null);
  const readerTools = useRef<HTMLDivElement>(null);
  const [compactNav, setCompactNav] = useState(true);
  const inReader = centerMode === "reader" && Boolean(sourceMeta);
  const returnToSheet = centerMode === "reader" && !!activeSlug && activeSlug === returnProject;
  useEffect(() => {
    if (centerMode !== "reader" || activeSlug !== returnProject) setReturnProject(null);
  }, [centerMode, activeSlug, returnProject]);
  useEffect(() => {
    const bar = readerTools.current;
    if (!bar) return;
    const observer = new ResizeObserver(([entry]) => {
      setCompactNav(entry.contentRect.width < (structuredPdf ? 1040 : 580));
    });
    observer.observe(bar);
    function closeMenus(e: Event) {
      for (const menu of readerTools.current?.querySelectorAll<HTMLDetailsElement>("details[open]") ?? []) {
        if (e.type === "keydown" ? (e as KeyboardEvent).key === "Escape" : !menu.contains(e.target as Node)) menu.open = false;
      }
    }
    document.addEventListener("pointerdown", closeMenus);
    document.addEventListener("keydown", closeMenus);
    return () => {
      observer.disconnect();
      document.removeEventListener("pointerdown", closeMenus);
      document.removeEventListener("keydown", closeMenus);
    };
  }, [inReader, activeSourceId, structuredPdf, activeSlug]);

  const PdfReader = pdfViewMode === "reflow" ? PdfReflowReader : PdfOriginalReader;
  const switchPdf = (mode: typeof pdfViewMode, page = focusedTurn, id = activeQuotationId) => {
    setPdfViewMode(mode);
    setHighlightAction(null);
    const quote = id ? quotationMap.get(id) : undefined;
    const pageNumber = quote && !quote.evidence?.located_segments.some(segment => blockToTurn.get(segment.block_id) === page)
      ? targetFirstTurn(quote.target, blockToTurn) ?? page : page;
    if (mode === "text") window.setTimeout(() => jumpToTurn(pageNumber), 50);
    else triggerPdfJump({pageNumber, quotationId: id ?? undefined});
  };
  const evidence = { slug:activeSlug,meta:sourceMeta,blocks,pdf,codeMap,toast:showToast,
    jump:(page:number,id?:string) => {
      setActiveQuotationId(id ?? null);
      switchPdf("original",page,id ?? null);
    }};
  const closeEditor = () => {
    setCodePicker(null);
    setPendingSelection(null);
    setHighlightAction(null);
    setMultiSelectedTurns(new Set());
  };
  const clicked = inReader && !resizingHighlight && !overlapPop && highlightAction
    ? quotationMap.get(highlightAction.quotationId) : undefined;
  const clickedCoding = clicked && codingByQuotation.get(clicked.quotation_id);
  const editor: CodePickerState | null = (centerMode === "sheet" || inReader ? codePicker : null) ??
    (inReader && pendingSelection && !pendingSelection.truncatedBlockId && !trimmingQuotationId
      ? { ...pendingSelection, existingQuotationId:null, existingCodeIds:[], existingMemo:"" }
      : clicked && clickedCoding && highlightAction
        ? { rect:highlightAction.rect, target:clicked.target, existingQuotationId:clicked.quotation_id,
            existingCodeIds:clickedCoding.code_ids, existingMemo:clickedCoding.memo }
        : null);
  const editingCoding = editor?.coding ?? (editor?.existingQuotationId && !editor.sourceId
    ? codingByQuotation.get(editor.existingQuotationId) : undefined);
  const workspaceActions = (
    <>
            {activeSlug && (
              <>
                <button
                  type="button"
                  className={`w-pill${centerMode === "reader" ? " on" : ""}`}
                  onClick={() => switchCenterMode("reader")}
                  data-testid="mode-reader-btn"
                >
                  {__t("k0126")}
                </button>
                <button
                  type="button"
                  className={`w-pill${centerMode === "dual" ? " on" : ""}`}
                  onClick={() => {
                    setDualInitialRightMode("trace");
                    switchCenterMode("dual");
                  }}
                  data-testid="mode-dual-btn"
                  title={__t("k0127")}
                >
                  {__t("k0128")}
                </button>
                {!returnToSheet && <button
                  type="button"
                  className={`w-pill${centerMode === "sheet" ? " on" : ""}`}
                  onClick={() => switchCenterMode("sheet")}
                  data-testid="mode-sheet-btn"
                  title={__t("k0129")}
                >
                  {__t("k0130")}
                </button>}
                <button
                  type="button"
                  className={`w-pill${centerMode === "memo" ? " on" : ""}`}
                  onClick={() => switchCenterMode("memo")}
                  data-testid="mode-memo-btn"
                  title={__t("k0131")}
                >
                  Memo
                </button>
                <button
                  type="button"
                  className={`w-pill${centerMode === "organize" ? " on" : ""}`}
                  onClick={() => switchCenterMode("organize")}
                  data-testid="mode-organize-btn"
                  title={__t("k0132")}
                >
                  {__t("k0133")}
                </button>
                <span className="w-sep" />
              </>
            )}
            <button
              type="button"
              className="w-pill"
              onClick={() => setSearchOpen(true)}
              title={__t("k0134")}
              data-testid="open-search-btn"
            >
              <SearchIcon size={14} />

            </button>
            {activeSlug && (summary?.sources.length ?? 0) > 0 && (
              <button
                type="button"
                className="w-pill"
                data-testid="snapshot-btn"
                onClick={(e) => void openSnapshotsPopover(e.currentTarget.getBoundingClientRect())}
                title={__t("k0135")}
              >
                {__t("k0136")}
              </button>
            )}
            {undoStack.length > 0 && (
              <button
                type="button"
                className="w-pill"
                onClick={() => void handleUndo()}
                title={__t("k0137", { v0: undoStack[undoStack.length - 1]?.label ?? "" })}
                data-testid="undo-btn"
              >
                {__t("k0138")}
              </button>
            )}
            <button
              type="button"
              className="w-pill"
              onClick={() => setHelpOpen(true)}
              title={__t("k0139")}
            >
              ?
            </button>
    </>
  );

  return (
    <EvidenceContext.Provider value={evidence}>
    <div
      className="shell"
      onClick={closeTransientPopovers}
      onDragStart={(e) => {
        if (e.dataTransfer.types.includes("application/x-alt-review-code")) {
          e.currentTarget.setAttribute("data-dragging-code", "");
        }
      }}
      onDragEnd={(e) => e.currentTarget.removeAttribute("data-dragging-code")}
      onDragEnter={(e) => {
        if (!activeSlug || importDialogOpen) return;
        if (e.dataTransfer?.types?.includes("Files")) {
          globalDragDepthRef.current++;
          setGlobalDragOver(true);
        }
      }}
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes("Files")) {
          e.preventDefault();
        }
      }}
      onDragLeave={() => {
        if (!activeSlug || importDialogOpen) return;
        globalDragDepthRef.current = Math.max(0, globalDragDepthRef.current - 1);
        if (globalDragDepthRef.current === 0) setGlobalDragOver(false);
      }}
      onDrop={(e) => void handleGlobalDrop(e)}
    >
      {/* Left Column 1: Projects, Sources, Turn Outline */}
      {centerMode !== "sheet" && <>
      <LeftSourceNav
        folded={left1Folded}
        onFoldChange={setLeft1Folded}
        width={left1Width}
        onWidthChange={setLeft1Width}
        projects={projects}
        activeSlug={activeSlug}
        onSelectProject={(s) => void handleSelectProject(s)}
        onCreateProject={handleCreateProject}
        onOpenImport={() => setImportDialogOpen(true)}
        onCheckUpdates={handleBatchCheckSourceUpdates}
        checkingUpdates={checkingBatchUpdates}
        changedSourceIds={changedSourceIds}
        onSyncChangedSource={(src) => void handleSyncChangedSource(src)}
        onOpenWorkingDoc={handleOpenWorkingDoc}
        onOpenExportHtml={() => setExportHtmlOpen(true)}
        onOpenExportQdpx={() => setExportQdpxOpen(true)}
        onOpenTrash={() => setTrashOpen(true)}
        onOpenSourceFile={handleOpenSourceFile}
        onTrashSource={handleTrashSource}
        onAssignSourceGroup={handleAssignSourceGroup}
        sources={summary?.sources ?? []}
        activeSourceId={activeSourceId}
        onSelectSource={(id) => {
          setCenterMode("reader");
          void handleSelectSource(id);
        }}
        turnOutline={liveTurnOutline}
        focusedTurn={focusedTurn}
        isDocument={isCurrentDocument}
        isPdf={sourceMeta?.harness === "pdf"}
        pdfOutline={pdf.outline}
        onJumpPdfOutline={(node) => {
          setCenterMode("reader");
          if (node.pageNumber !== null) {
            if (sourceMeta?.harness === "pdf" && pdfViewMode !== "text") {
              triggerPdfJump({
                pageNumber: node.pageNumber,
                nodeIndex: node.nodeIndex,
                destTop: node.destTop,
                destLeft: node.destLeft,
              });
            } else {
              jumpToTurn(node.pageNumber);
            }
          }
        }}
        onJumpTurn={(turnIdx) => {
          if (sourceMeta?.harness === "pdf" && pdfViewMode !== "text") {
            triggerPdfJump({ pageNumber: turnIdx });
          } else {
            jumpToTurn(turnIdx);
          }
        }}
        aiEnabled={aiEnabled}
      />

      {/* Left Column 2: Flat Recursive Code Tree */}
      <LeftCodeTree
        projectSlug={activeSlug}
        dataVersion={dataVersion}
        folded={left2Folded}
        onFoldChange={setLeft2Folded}
        width={left2Width}
        onWidthChange={setLeft2Width}
        codes={codes}
        codings={codings}
        sources={summary?.sources ?? []}
        activeFilterCodeId={filterCodeId}
        onToggleFilterCode={setFilterCodeId}
        onInspectCode={(cid) => {
          setInspectedCodeId(cid);
          setCenterMode("code");
        }}
        onOpenCodeMemo={(c) => void handleOpenCodeMemo(c)}
        onApplyCodeToFocused={(cid) => void handleApplyCodeToFocused(cid)}
        onAddCode={handleAddCode}
        onPatchCode={handlePatchCode}
        onMoveCode={handleMoveCode}
        onMergeCodes={handleMergeCodes}
        onSplitCode={handleSplitCode}
        onSyncChildrenColor={handleSyncChildrenColor}
        onOpenImportQdc={() => setImportQdcOpen(true)}
        onExportQdc={() => void handleExportQdc()}
        onOpenOrganize={() => switchCenterMode("organize")}
      />

      </>}
      {/* Shared reader row. Only the active view supplies format-specific controls. */}
      <main className="center">
        {inReader && sourceMeta ? (
          <div ref={readerTools} className="reader-tools" key={sourceMeta.source_id} onClick={e=>e.stopPropagation()}>
            {returnToSheet && <button className="w-pill" data-testid="mode-sheet-btn" onClick={()=>{
              closeEditor();
              switchCenterMode("sheet");
            }}>{__t("k0140")}</button>}
            {sourceMeta.harness === "pdf" && (
              <div className="reader-modes">
                {(["original", "reflow"] as const).map(mode => (
                  <button key={mode} className="w-pill" aria-pressed={pdfViewMode === mode}
                    data-testid={mode === "original" ? "pdf-view-mode-btn" : "pdf-switch-reflow"}
                    onClick={() => switchPdf(mode)}>{mode === "original" ? __t("k0141") : __t("k0142")}</button>
                ))}
                {pdfViewMode === "text" && <span>{__t("k0143")}</span>}
              </div>
            )}
            <div className="format-tools" ref={setFormatSlot} />
            {sourceMeta.harness !== "pdf" && sourceMeta.harness !== "markdown" && <span className="reader-file" title={sourceMeta.title}>{sourceMeta.title}</span>}
            <div className="reader-common">
              {!compactNav ? <div className="workspace-links">{workspaceActions}</div> :
              <details className="reader-menu workspace-menu">
                <summary className="w-pill">{__t("k0144")}</summary>
                <div className="reader-options" onClick={e => {
                  if ((e.target as Element).closest("button")) e.currentTarget.closest("details")!.open=false;
                }}>{workspaceActions}</div>
              </details>}
              <RoundMenu model={reading} file={activeSourceId} />
              <details className="reader-menu">
                <summary className="w-pill" title={__t("k0145")} aria-label={__t("k0145")}>•••</summary>
                <div className="reader-options">
                  {currentSourceSummaryItem && changedSourcePaths.has(sourceMeta.source_id)
                    ? <button className="w-pill" onClick={() => void handleSyncChangedSource(currentSourceSummaryItem)}>{__t("k0146")}</button>
                    : <button className="w-pill" data-testid="check-source-update-btn" disabled={checkingUpdate}
                        onClick={() => void handleCheckSourceUpdate()}>{checkingUpdate ? __t("k0147") : __t("k0148")}</button>}
                  {sourceMeta.harness === "pdf" && pdfViewMode !== "text" &&
                    <button className="w-pill" data-testid="pdf-switch-text-btn"
                      onClick={e => {
                        e.currentTarget.closest("details")!.open = false;
                        switchPdf("text");
                      }}>{__t("k0149")}</button>}
                  {!structuredPdf && <button
                    type="button"
                    className={`w-pill${scanAllMargin ? " on" : ""}`}
                    onClick={() => setScanAllMargin((v) => !v)}
                    title={__t("k0150")}
                    data-testid="toggle-scan-margin"
                  >
                    {__t("k0151")}
                  </button>}
                  {!(structuredPdf && pdfViewMode === "reflow") && <button
                    type="button"
                    className={`w-pill${codeLabelMode !== "none" ? " on" : ""}`}
                    data-testid="code-label-mode-btn"
                    onClick={() =>
                      setCodeLabelMode((m) =>
                        m === "none" ? "short" : m === "short" ? "full" : "none",
                      )
                    }
                    title={__t("k0152")}
                  >
                    {codeLabelMode === "none"
                      ? __t("k0153")
                      : codeLabelMode === "short"
                        ? __t("k0154")
                        : __t("k0155")}
                  </button>}

              <button
                type="button"
                className={`w-pill${evalMode ? " on" : ""}`}
                onClick={() => setEvalMode((v) => !v)}
                title={__t("k0156")}
                data-testid="toggle-eval-mode-btn"
              >
                {__t("k0157")}
              </button>
              <button
                type="button"
                className={`w-pill${aiEnabled ? " ai-active" : ""}`}
                onClick={() => setAiEnabled((v) => !v)}
                title={__t("k0158")}
                data-testid="toggle-ai-btn"
              >
                {aiEnabled && <SparkleIcon size={11} />}
                <span>
                  {__t("k0159")}{aiEnabled && pendingStagingCountOnSource > 0 ? ` ${pendingStagingCountOnSource}` : ""}
                </span>
              </button>
                </div>
              </details>
            </div>
          </div>
        ) : centerMode === "sheet" ? null : (
          <>
        {/* Whisper-quiet top-right utility pill with Alt Theory ComposerDeck-style fold handle + 30s auto-hide */}
        {whisperAway ? (
          <button
            type="button"
            className="whisper-tray"
            data-testid="whisper-tray"
            onClick={(e) => {
              e.stopPropagation();
              setWhisperAway(false);
              setWhisperActivityTick((n) => n + 1);
            }}
            title={__t("k0160")}
          >
            <span className="whisper-tray-arrow">‹</span>
            <span>
              {centerMode === "reader"
                ? __t("k0126")
                : centerMode === "dual"
                  ? __t("k0128")
                  : centerMode === "memo"
                      ? "Memo"
                      : centerMode === "organize"
                        ? __t("k0133")
                        : __t("k0161")}
            </span>
            {aiEnabled && pendingStagingCountOnSource > 0 && (
              <span className="whisper-tray-dot" title={__t("k0162", { v0: pendingStagingCountOnSource })} />
            )}
          </button>
        ) : (
        <div
          className="whisper-corner"
          onClick={(e) => {
            e.stopPropagation();
            setWhisperActivityTick((n) => n + 1);
          }}
          onDoubleClick={(e) => {
            if ((e.target as HTMLElement).closest("button, input, select, a, .whisper-handle")) return;
            e.stopPropagation();
            setWhisperAway(true);
          }}
          onMouseEnter={() => setWhisperHover(true)}
          onMouseLeave={() => {
            setWhisperHover(false);
            setWhisperActivityTick((n) => n + 1);
          }}
          data-testid="whisper-corner"
        >
          <div className="whisper-row">
            <span
              className="whisper-handle"
              role="button"
              tabIndex={0}
              data-testid="whisper-fold-handle"
              title={__t("k0163")}
              aria-label={__t("k0164")}
              onPointerDown={(e) => {
                whisperDragRef.current = { x: e.clientX, moved: false };
                e.currentTarget.setPointerCapture(e.pointerId);
              }}
              onPointerMove={(e) => {
                const st = whisperDragRef.current;
                if (!st || !(e.buttons & 1)) return;
                if (e.clientX - st.x > 6) st.moved = true;
              }}
              onPointerUp={(e) => {
                const st = whisperDragRef.current;
                whisperDragRef.current = null;
                if (st && st.moved && e.clientX - st.x > 36) {
                  setWhisperAway(true);
                }
              }}
              onClick={(e) => {
                e.stopPropagation();
                if (!whisperDragRef.current?.moved) setWhisperAway(true);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setWhisperAway(true);
                }
              }}
            />
            {workspaceActions}
            <span
              className="whisper-tail-blank"
              data-testid="whisper-tail-blank"
              title={__t("k0165")}
            />
          </div>
        </div>
        )}
          </>
        )}

        {(centerMode === "sheet" || returnToSheet) && activeSlug && (
          <div hidden={centerMode !== "sheet"} style={{height:"100%",minHeight:0}}>
          <AnalysisSheet
            navigation={centerMode==="sheet" ? workspaceActions : null} onUndo={pushUndo} toast={showToast}
            reading={reading}
            key={activeSlug}
            projectSlug={activeSlug}
            sources={summary?.sources ?? []}
            codes={codes}
            dataVersion={dataVersion}
            shortcutsDisabled={Boolean(
              centerMode !== "sheet" ||
              trashOpen ||
                snapshotRestoreReport ||
                importDialogOpen ||
                importConflict ||
                searchOpen ||
                helpOpen ||
                workingDocOpen ||
                codePicker,
            )}
            initialFocusCodeId={filterCodeId}
            onJumpToReader={(srcId, opts) => {
              setReturnProject(activeSlug);
              void handleJumpFromSheet(srcId, opts);
            }}
            onDataMutated={() => refreshLight(activeSlug, activeSourceId)}
            onTrashSource={handleTrashSource}
            onOpenCodePicker={handleOpenSheetCodePicker}
          />
          </div>
        )}
        {/* Center Workspace: Dual-Trace / Multi-View Analysis Sheet / Memo Workspace / Single-Code Detail / Reader Stage */}
        {centerMode === "dual" && activeSlug ? (
          <DualTraceReader
            key={activeSlug}
            projectSlug={activeSlug}
            sources={summary?.sources ?? []}
            initialLeftSourceId={activeSourceId}
            initialRightMode={dualInitialRightMode}
            activeMemoId={activeMemoId}
            onActiveMemoChange={setActiveMemoId}
            codes={codes}
            codeMap={codeMap}
            codeLabelMode={codeLabelMode}
            dataVersion={dataVersion}
            onDataMutated={() => refreshLight(activeSlug, activeSourceId)}
            onCreateCode={handleQuickAddCode}
            onToast={showToast}
            onOpenInSingleReader={(srcId, turnIdx) => {
              setCenterMode("reader");
              void handleJumpFromSheet(srcId, { turnIdx });
            }}
            onJumpToQuotation={(srcId, qid, blockId) =>
              void handleJumpFromSheet(srcId, { quotationId: qid, blockId })
            }
          />
        ) : centerMode === "sheet" && activeSlug ? (
          null
        ) : centerMode === "memo" && activeSlug ? (
          <MemoWorkspace
            key={activeSlug}
            projectSlug={activeSlug}
            codes={codes}
            sources={summary?.sources ?? []}
            dataVersion={dataVersion}
            initialMemoId={activeMemoId}
            onActiveMemoChange={setActiveMemoId}
            onJumpToQuotation={(srcId, qid, blockId) =>
              void handleJumpFromSheet(srcId, { quotationId: qid, blockId })
            }
            onDataMutated={() => refreshLight(activeSlug, activeSourceId)}
            onToast={showToast}
          />
        ) : centerMode === "organize" && activeSlug ? (
          <CodeOrganizeWorkbench
            key={activeSlug}
            projectSlug={activeSlug}
            codes={codes}
            sources={summary?.sources ?? []}
            dataVersion={dataVersion}
            undoLabel={undoStack[undoStack.length - 1]?.label ?? null}
            onUndo={handleUndo}
            onPushUndo={pushUndo}
            onDataMutated={() => refreshLight(activeSlug, activeSourceId)}
            onJumpToQuotation={(srcId, qid, blockId) => {
              switchCenterMode("reader");
              void handleJumpFromSheet(srcId, { quotationId: qid, blockId });
            }}
            onBackToReader={() => switchCenterMode("reader")}
            onToast={showToast}
          />
        ) : centerMode === "code" && activeSlug && inspectedCodeId && codeMap.get(inspectedCodeId) ? (
          <CodeDetailPanel
            key={`${activeSlug}:${inspectedCodeId}`}
            projectSlug={activeSlug}
            code={codeMap.get(inspectedCodeId)!}
            sources={summary?.sources ?? []}
            dataVersion={dataVersion}
            onBack={() => setCenterMode("reader")}
            onOpenMemo={(mid) => {
              setActiveMemoId(mid);
              setCenterMode("memo");
            }}
            onJumpToQuotation={(srcId, qid) => void handleJumpFromSheet(srcId, { quotationId: qid })}
            onDataMutated={() => refreshLight(activeSlug, activeSourceId)}
            onToast={showToast}
          />
        ) : (
        <>
        {/* Optional horizontal DSH strip ONLY when user pops it to Top */}
        {dshDock === "top" && liveTurnOutline.length > 0 && (
          <TopDshDock
            turnOutline={liveTurnOutline}
            focusedTurn={focusedTurn}
            dshScale={dshScale}
            onChangeDshScale={setDshScale}
            onChangeDshDock={setDshDock}
            onJumpTurn={jumpToTurn}
          />
        )}

        {/* Quiet In-Place Boundary Trim Banner */}
        {trimmingQuotationId && (
          <div className="quiet-banner trim-banner" data-testid="trim-mode-banner" onClick={(e) => e.stopPropagation()}>
            <span>{__t("k0166")}</span>
            <button
              type="button"
              className="flat-btn"
              onClick={() => {
                setTrimmingQuotationId(null);
                setPendingSelection(null);
              }}
            >
              {__t("k0167")}
            </button>
          </div>
        )}

        {/* Quiet Multi-Turn Selection Banner */}
        {multiSelectedTurns.size > 0 && (
          <div className="quiet-banner" onClick={(e) => e.stopPropagation()}>
            <span>
              {__t("k0168")} {multiSelectedTurns.size} {__t("k0169")}
              {Math.min(...Array.from(multiSelectedTurns))}–#
              {Math.max(...Array.from(multiSelectedTurns))}{__t("k1307")}
            </span>
            <div style={{ display: "flex", gap: 6 }}>
              <button
                type="button"
                className="flat-btn primary"
                data-testid="multi-turn-code-btn"
                onClick={(e) => handleCodeSelectedTurns(e.currentTarget.getBoundingClientRect())}
              >
                {__t("k0170")}
              </button>
              <button
                type="button"
                className="flat-btn"
                onClick={() => setMultiSelectedTurns(new Set())}
              >
                {__t("k0171")}
              </button>
            </div>
          </div>
        )}

        {/* Main Viewport + Bound Navigation Pair */}
        <div className="stage-wrap">
          {sourceMeta?.harness === "pdf" && pdfViewMode !== "text" && activeSlug && activeSourceId ? (
            <PdfReader
              key={activeSourceId}
              pdf={pdf}
              sourceId={activeSourceId}
              meta={sourceMeta}
              blocks={blocks}
              quotations={quotations}
              codings={codings}
              codeMap={codeMap}
              quotationMetaMap={quotationMetaMap}
              activeQuotationId={activeQuotationId}
              pendingTarget={pendingSelection?.target ?? null}
              codeLabelMode={codeLabelMode}
              filterCodeId={filterCodeId}
              jumpRequest={pdfJumpRequest}
              onFocusPage={handleFocusTurn}
              toolbarHost={formatSlot}
              onClearSelection={() => {
                setPendingSelection(null);
                setActiveQuotationId(null);
                setHighlightAction(null);
              }}
              onSelectTarget={(target, rect) => {
                setActiveQuotationId(null);
                justSelectedAtRef.current = Date.now();
                setCodePicker(null);
                setHighlightAction(null);
                setPendingSelection({ target, rect });
              }}
              onClickQuotation={handleClickQuotation}
              onClickQuotationBadge={handleClickQuotationBadge}
              onDropCodeOnPending={handleDropCodeOnPending}
              onDropCodeOnQuotation={(qid, cid, mode, replaceCid) =>
                void handleDropCodeOnQuotation(qid, cid, mode, replaceCid)
              }
              onUpdateRegionTarget={handleUpdateRegionTarget}
              onSwitchToTextView={() => switchPdf("text")}
              onUpgradeCanonical={handleUpgradePdfCanonical}
              upgradingCanonical={upgradingPdf}
              onToast={showToast}
            />
          ) : (
          <>
          <div
            ref={stageScrollRef}
            className={`stage-scroll ${navSnapSide === "left" ? "nav-left" : "nav-right"}${selectingProse ? " selecting-prose" : ""}${
              dshDock === "attached"
                ? navSnapSide === "left"
                  ? " pad-dsh-left"
                  : " pad-dsh-right"
                : ""
            }`}
            onMouseDown={handleStageMouseDown}
            onMouseUp={handleStageMouseUp}
          >
            {!sourceMeta ? (
              <div className="empty-state">
                <h2>{__t("k0172")}</h2>
                <p>
                  {__t("k0173")}
                </p>
                {activeSlug ? (
                  <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
                    <button
                      type="button"
                      className="flat-btn primary"
                      style={{ height: 32, padding: "0 14px", fontSize: 13 }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setImportDialogOpen(true);
                      }}
                      data-testid="empty-open-import-btn"
                    >
                      {__t("k0174")}
                    </button>
                  </div>
                ) : (
                  <p style={{ fontSize: 12, color: "var(--text-3)" }}>
                    {__t("k0175")}
                  </p>
                )}
              </div>
            ) : (
              <div className={`stage-inner${scanAllMargin ? " scan-margin" : ""}${sourceMeta.harness === "markdown" ? " markdown-stage" : ""}`}>
                <DocHeader
                  meta={sourceMeta}
                  evalMode={evalMode}
                  outlierFlags={outlierFlags}
                  wholeSourceAnnotations={wholeSourceAnnotations}
                  codeMap={codeMap}
                  onUpdateVerdict={(v) => handleUpdateSourceState({ verdict: v })}
                  onOpenWholeCodePicker={handleOpenWholeCodePicker}
                  onClickQuotation={handleClickQuotation}
                  onUpdateCoding={handleUpdateCodingInline}
                  onCopySourceRef={handleCopySourceRef}
                  onOpenOriginal={
                    activeSlug && sourceMeta.raw_ref
                      ? () => void handleOpenSourceFile(sourceMeta.source_id)
                      : undefined
                  }
                  canResegment={canResegmentCurrentDoc}
                  onForkResegment={handleForkResegment}
                  resegmenting={resegmentingDoc}
                />

                {turns.map((turn, idx) => {
                  const prevModel = idx > 0 ? turns[idx - 1].model : null;
                  const turnAnns = annotationsByTurn.get(turn.turn_idx) ?? EMPTY_ANNOTATIONS;
                  const turnStaging = pendingStagingByTurn.get(turn.turn_idx) ?? EMPTY_STAGING;

                  const outsideRange =
                    rangeFilter !== null &&
                    (turn.turn_idx < rangeFilter[0] || turn.turn_idx > rangeFilter[1]);
                  const dimmedByCode =
                    filterCodeId !== null &&
                    !turnAnns.some((a) => a.coding.code_ids.includes(filterCodeId));

                  return (
                    <TurnRow
                      key={turn.turn_idx}
                      turn={turn}
                      prevModel={prevModel}
                      isDocument={isCurrentDocument}
                      documentTitleBlockId={documentTitleBlockId}
                      focused={focusedTurn === turn.turn_idx}
                      multiSelected={multiSelectedTurns.has(turn.turn_idx)}
                      dimmed={outsideRange || dimmedByCode}
                      scanAllMargin={scanAllMargin}
                      alignedMargin={scanAllMargin}
                      aiEnabled={aiEnabled}
                      codeLabelMode={codeLabelMode}
                      quotationMetaMap={quotationMetaMap}
                      exemplarQuotationIds={exemplarQuotationIds}
                      annotations={turnAnns}
                      pendingStaging={turnStaging}
                      codeMap={codeMap}
                      blockToTurn={blockToTurn}
                      activeQuotationId={activeQuotationId}
                      pendingSpan={
                        pendingSpanTurns.has(turn.turn_idx) &&
                        pendingSelection &&
                        pendingSelection.target.kind !== "pdf_region"
                          ? pendingSelection.target
                          : null
                      }
                      fullBlockCache={fullBlockCache}
                      loadingBlockIds={loadingBlockIds}
                      expandedFoldIds={expandedFoldIds}
                      onToggleFold={handleToggleFold}
                      onLoadFullBlock={handleLoadFullBlock}
                      onFocusTurn={(t) => {
                        setActiveQuotationId(null);
                        handleFocusTurn(t);
                      }}
                      onToggleMultiSelect={handleToggleMultiSelect}
                      onClickQuotation={handleClickQuotation}
                      onClickQuotationBadge={handleClickQuotationBadge}
                      onFocusMarginQuotation={handleFocusMarginQuotation}
                      onDropCodeOnQuotation={(qid, cid, mode, replaceCid) =>
                        void handleDropCodeOnQuotation(qid, cid, mode, replaceCid)
                      }
                      onDropCodeOnPending={(cid) => void handleDropCodeOnPending(cid)}
                      onResizeQuotation={handleResizeQuotation}
                      onResizingChange={handleResizingChange}
                      onHoverTurn={setHoveredTurn}
                      onStartTrim={handleStartTrim}
                      onSplitQuotation={handleSplitQuotation}
                      onAddExemplar={handleAddExemplar}
                      appendMarker={appendMarkerByTurn.get(turn.turn_idx) ?? null}
                      onOpenCodePicker={openCodePicker}
                      onUpdateCoding={handleUpdateCodingInline}
                      onDeleteCoding={handleDeleteCoding}
                      onApproveStaging={handleApproveStaging}
                      onReassignStaging={handleReassignStaging}
                      onDismissStaging={handleDismissStaging}
                      onCopyTurnRef={handleCopyTurnRef}
                      onCopyQuotationRef={handleCopyQuotationRef}
                    />
                  );
                })}
              </div>
            )}
          </div>

          {/* Dual Reading Position: Return to sequential reading spot after jumping away */}
          {lastJumpFromTurn !== null && lastJumpFromTurn !== focusedTurn && (
            <div className="read-pos-pill" data-testid="return-reading-pos-pill">
              <button
                type="button"
                className="back-btn"
                onClick={handleReturnToReadingPosition}
              >
                {__t("k0176")}{lastJumpFromTurn}
              </button>
              <button
                type="button"
                className="dismiss-btn"
                aria-label={__t("k0177")}
                onClick={dismissJumpPill}
              >
                ×
              </button>
            </div>
          )}

          {/* Coupled ScrubRail + Collapsible DSH Strip (snaps Left OR Right together) */}
          <CoupledNavPair
            turnOutline={liveTurnOutline}
            focusedTurn={focusedTurn}
            hoveredTurn={hoveredTurn}
            isDocument={isCurrentDocument}
            aiEnabled={aiEnabled}
            snapSide={navSnapSide}
            onToggleSnapSide={() => setNavSnapSide((s) => (s === "right" ? "left" : "right"))}
            dshDock={dshDock}
            onChangeDshDock={setDshDock}
            dshScale={dshScale}
            onChangeDshScale={setDshScale}
            onJumpTurn={jumpToTurn}
            rangeFilter={rangeFilter}
            onSetRangeFilter={setRangeFilter}
          />
          </>
          )}
        </div>
        </>
        )}
      </main>

      {/* Right Unified Rail: Margin Focus / EvalGen Per-Criteria / All & Batch Inbox / Local Agent */}
      {centerMode !== "sheet" && <RightRail
        projectSlug={activeSlug}
        activeSourceId={activeSourceId}
        activeSourceTitle={sourceMeta?.title ?? null}
        isDocument={isCurrentDocument}
        isPdf={sourceMeta?.harness === "pdf"}
        evalMode={evalMode}
        codes={codes}
        sources={summary?.sources ?? []}
        dataVersion={dataVersion}
        activeMemoId={activeMemoId}
        onActiveMemoChange={setActiveMemoId}
        onJumpToQuotation={(srcId, qid, blockId) =>
          void handleJumpFromSheet(srcId, { quotationId: qid, blockId, keepRightTab: true })
        }
        onDataMutated={() => (activeSlug ? refreshLight(activeSlug, activeSourceId) : Promise.resolve())}
        onAgentTurnCompleted={async () => {
          if (!activeSlug) return 0;
          await refreshLight(activeSlug, activeSourceId);
          try {
            const list = await api.listStaging(activeSlug, { status: "pending" });
            return list.length;
          } catch {
            return 0;
          }
        }}
        onRevealAiSuggestions={() => {
          setAiEnabled(true);
          setRightTab("all");
        }}
        onToast={showToast}
        folded={rightFolded}
        onFoldChange={setRightFolded}
        width={rightWidth}
        onWidthChange={setRightWidth}
        activeTab={rightTab}
        onTabChange={setRightTab}
        focusedTurn={focusedTurn}
        activeQuotationId={activeQuotationId}
        exemplarQuotationIds={exemplarQuotationIds}
        onFocusQuotation={(qid) => handleClickQuotation(qid)}
        onJumpTurn={jumpToTurn}
        onHoverTurn={setHoveredTurn}
        onDropCodeOnQuotation={(qid, cid, mode, replaceCid) =>
          void handleDropCodeOnQuotation(qid, cid, mode, replaceCid)
        }
        annotations={allAnnotations}
        quotationMap={quotationMap}
        codeMap={codeMap}
        blockToTurn={blockToTurn}
        aiEnabled={aiEnabled}
        staging={staging}
        criteria={criteria}
        criteriaGrades={criteriaGrades}
        calibration={calibration}
        onUpdateCoding={handleUpdateCodingInline}
        onDeleteCoding={handleDeleteCoding}
        onCopyQuotationRef={handleCopyQuotationRef}
        onStartTrim={handleStartTrim}
        onSplitQuotation={handleSplitQuotation}
        onAddExemplar={handleAddExemplar}
        onOpenCodePicker={openCodePicker}
        onApproveStaging={handleApproveStaging}
        onReassignStaging={handleReassignStaging}
        onDismissStaging={handleDismissStaging}
        onBatchApproveStaging={handleBatchApproveStaging}
        onBatchDismissStaging={handleBatchDismissStaging}
        onAddCriterion={handleAddCriterion}
        onPatchCriterion={handlePatchCriterion}
        onDeleteCriterion={handleDeleteCriterion}
        onGradeCriterion={handleGradeCriterion}
        hasSource={Boolean(sourceMeta)}
        focusedTurnTarget={focusedTurnTarget}
      />}

      {inReader && pendingSelection && !codePicker && (pendingSelection.truncatedBlockId || trimmingQuotationId) && (
        <div className="selection-confirm" style={{
          left: Math.max(8, Math.min(window.innerWidth - 230, pendingSelection.rect.left)),
          top: Math.max(8, pendingSelection.rect.top - 42),
        }} onClick={e => e.stopPropagation()}>
          {pendingSelection.truncatedBlockId ? (
            <button className="flat-btn" onClick={async () => {
              const bid = pendingSelection.truncatedBlockId!;
              setPendingSelection(null);
              await handleLoadFullBlock(bid);
              showToast(__t("k0178"));
            }}>{__t("k0179")}</button>
          ) : <button className="flat-btn primary" data-testid="confirm-trim-btn"
            onClick={() => void handleConfirmTrim()}>{__t("k0180")}</button>}
        </div>
      )}

      {editor && (
        <SourceEvidence key={editor.sourceId ?? activeSourceId} sourceId={editor.sourceId}>
          <SegmentEditor
            key={editor.existingQuotationId ?? JSON.stringify(editor.target)}
            rect={editor.rect} anchorElement={editor.anchor} target={editor.target}
            quotationId={editor.existingQuotationId} coding={editingCoding}
            existingCodeIds={editor.existingCodeIds} existingMemo={editor.existingMemo}
            codes={codes} focusMemo={!codePicker || !editor.existingQuotationId && !!editor.sourceId} dropRef={selectionDropRef}
            onClose={closeEditor}
            onSave={async (ids, memo) => {
              const saved = await handleUpsertCoding(editor.target, editor.existingQuotationId,
                ids, memo, undefined, editor.sourceId, editor.existingQuotationId
                  ? {code_ids:editor.existingCodeIds, memo:editor.existingMemo} : undefined);
              if (saved && pendingSelection && !ids.length) {
                setRightTab("focus");
                setRightFolded(false);
              }
              return saved;
            }}
            onDelete={editingCoding ? () => handleDeleteCoding(editingCoding.coding_id, editor) : undefined}
            onTrim={!editor.sourceId && editingCoding && (editor.target.kind === "text_span" || editor.target.kind === "multi_span")
              ? () => handleStartTrim(editingCoding.quotation_id) : undefined}
            onQuickAddCode={handleQuickAddCode}
          />
        </SourceEvidence>
      )}

      {/* Inline Dismiss-Noise Rationale Popover (ZERO window.prompt) */}
      {dismissPop && (
        <DismissNoisePopover
          rect={dismissPop.rect}
          item={dismissPop.item}
          onClose={() => setDismissPop(null)}
          onConfirm={(rationale) =>
            executeStagingDecision(dismissPop.item, "dismiss", {
              rationale: rationale || undefined,
            })
          }
        />
      )}

      {/* Inline Reassign / Named-Candidate Staging Code Resolver */}
      {stageCodePop && (
        <StagingCodeResolvePopover
          rect={stageCodePop.rect}
          mode={stageCodePop.mode}
          item={stageCodePop.item}
          codes={codes}
          onClose={() => setStageCodePop(null)}
          onConfirm={(confirmedCodeId) =>
            executeStagingDecision(
              stageCodePop.item,
              stageCodePop.mode === "reassign" ? "reassign" : "approve",
              { confirmedCodeId },
            )
          }
          onCreateAndConfirm={async (newName, color) => {
            if (!activeSlug) return;
            const created = await api.addCode(activeSlug, { name: newName, color });
            await executeStagingDecision(
              stageCodePop.item,
              stageCodePop.mode === "reassign" ? "reassign" : "approve",
              { confirmedCodeId: created.code_id },
            );
          }}
        />
      )}

      {/* Lightweight Snapshot Popover */}
      {snapshotPopRect && activeSlug && (
        <SnapshotPopover
          rect={snapshotPopRect}
          snapshots={snapshots}
          onClose={() => setSnapshotPopRect(null)}
          onSaveSnapshot={async (name, note) => {
            await api.saveSnapshot(activeSlug, { name, note: note || undefined });
            const list = await api.listSnapshots(activeSlug);
            setSnapshots(list);
            showToast(__t("k0181", { v0: name }));
          }}
          onRestoreSnapshot={async (snapshotId) => {
            const res = await api.restoreSnapshot(activeSlug, snapshotId);
            setSnapshotPopRect(null);
            await refreshLight(activeSlug, activeSourceId);
            if (
              res.trashed_referenced_sources.length > 0 ||
              res.deleted_referenced_sources.length > 0
            ) {
              setSnapshotRestoreReport(res);
            } else {
              showToast(__t("k0182", { v0: res.restored.name }));
            }
          }}
          onDiffSnapshot={(snapshotId) => api.diffSnapshot(activeSlug, snapshotId)}
          onOpenDiffModal={(snap) => setDiffModalSnapshot(snap)}
        />
      )}

      {/* Per-Item Snapshot Diff & Cherry-Pick Modal (WP-G) */}
      {diffModalSnapshot && activeSlug && (
        <SnapshotDiffModal
          projectSlug={activeSlug}
          snapshot={diffModalSnapshot}
          snapshots={snapshots}
          onClose={() => setDiffModalSnapshot(null)}
          onToast={showToast}
          onImported={async (res) => {
            await refreshLight(activeSlug, activeSourceId);
            const parts = [
              res.imported_codes > 0 ? __t("k0183", { v0: res.imported_codes }) : "",
              res.imported_codings > 0 ? __t("k0184", { v0: res.imported_codings }) : "",
              res.overwritten_codings > 0 ? __t("k0185", { v0: res.overwritten_codings }) : "",
              res.staged_conflicts > 0 ? __t("k0186", { v0: res.staged_conflicts }) : "",
              res.skipped_conflicts > 0 ? __t("k0187", { v0: res.skipped_conflicts }) : "",
            ].filter(Boolean);
            if (res.staged_conflicts > 0) setAiEnabled(true);
            showToast(__t("k0188", { v0: res.snapshot.name, v1: parts.join(" · ") || __t("k0189") }));
          }}
        />
      )}

      {/* Ctrl+K Cross-Project Search Palette */}
      {searchOpen && (
        <SearchPalette
          projects={projects}
          activeSlug={activeSlug}
          onClose={() => setSearchOpen(false)}
          onSearch={handleSearch}
          onSelectHit={(hit) => void handleSelectSearchHit(hit)}
        />
      )}

      {/* Shortcuts Help Popover */}
      {helpOpen && <ShortcutsHelpPopover onClose={() => setHelpOpen(false)} />}

      {/* Export Offline Read-Only HTML Modal */}
      {exportHtmlOpen && activeSlug && activeProjectConfig && (
        <ExportHtmlModal
          projectSlug={activeSlug}
          projectName={activeProjectConfig.name}
          codes={codes}
          onClose={() => setExportHtmlOpen(false)}
          onToast={showToast}
        />
      )}

      {/* Export REFI-QDA (.qdpx) Modal */}
      {exportQdpxOpen && activeSlug && activeProjectConfig && (
        <ExportQdpxModal
          projectSlug={activeSlug}
          projectName={activeProjectConfig.name}
          sources={summary?.sources ?? []}
          codes={codes}
          onClose={() => setExportQdpxOpen(false)}
          onToast={showToast}
        />
      )}

      {/* Import REFI-QDA Codebook (.qdc) Modal */}
      {importQdcOpen && activeSlug && (
        <ImportQdcModal
          projectSlug={activeSlug}
          codes={codes}
          onClose={() => setImportQdcOpen(false)}
          onImported={async () => {
            await refreshLight(activeSlug, activeSourceId);
          }}
          onToast={showToast}
        />
      )}

      {/* Project Working Doc & Raw Library Popover */}
      {workingDocOpen && activeSlug && activeProjectConfig && (
        <WorkingDocPopover
          projectName={activeProjectConfig.name}
          initialWorkingDoc={
            typeof activeProjectConfig.fields?.working_doc === "string"
              ? activeProjectConfig.fields.working_doc
              : ""
          }
          initialArchiveRaw={activeProjectConfig.fields?.archive_raw === true}
          initialRawLibraryDir={
            typeof activeProjectConfig.fields?.raw_library_dir === "string"
              ? activeProjectConfig.fields.raw_library_dir
              : ""
          }
          docState={workingDocState}
          loading={workingDocLoading}
          onClose={() => setWorkingDocOpen(false)}
          onRefresh={() => loadWorkingDoc(activeSlug)}
          onSaveConfig={handleSaveProjectConfig}
        />
      )}

      {/* Overlap Span Disambiguation Popover */}
      {overlapPop && (
        <OverlapDisambiguationPopover
          rect={overlapPop.rect}
          items={overlapPop.quotationIds
            .map((qid) => {
              const quotation = quotationMap.get(qid);
              const coding = codingByQuotation.get(qid);
              return quotation && coding ? { quotation, coding } : null;
            })
            .filter((x): x is { quotation: AnchoredQuotationDto; coding: Coding } => Boolean(x))}
          codeMap={codeMap}
          onSelect={(qid) => {
            setActiveQuotationId(qid);
            setHighlightAction({rect:overlapPop.rect, quotationId:qid});
            setRightTab("focus");
            setRightFolded(false);
          }}
          onClose={() => setOverlapPop(null)}
        />
      )}

      {/* Continued-Session / Trash Duplicate Import Conflict Modal */}
      {importConflict && (
        <ImportConflictModal
          conflict={importConflict}
          busy={resolvingConflict}
          onResolve={handleResolveImportConflict}
          onClose={() => setImportConflict(null)}
        />
      )}

      {/* Dual-Pane Local Import Dialog (Auto-Discovery + Native File/Folder Picker + Drag-Drop) */}
      {importDialogOpen && activeSlug && activeProjectConfig && (
        <ImportDialog
          projectSlug={activeSlug}
          projectName={activeProjectConfig.name}
          defaultArchiveRaw={activeProjectConfig.fields?.archive_raw !== false}
          onClose={() => setImportDialogOpen(false)}
          onImported={handleImportedDone}
          onImportConflict={setImportConflict}
        />
      )}

      {/* Global Drag & Drop Overlay */}
      {globalDragOver && activeSlug && !importDialogOpen && (
        <div className="global-drop-overlay" aria-hidden="true">
          <div className="global-drop-card">
            {__t("k0190")}{activeProjectConfig?.name ?? activeSlug}{__t("k1304")}
          </div>
        </div>
      )}

      {/* Graded Trash Drawer (Q1-A) */}
      {trashOpen && activeSlug && (
        <TrashDrawer
          projectSlug={activeSlug}
          onClose={() => setTrashOpen(false)}
          onChanged={async (msg) => {
            await loadProjectMeta(activeSlug);
            setDataVersion((v) => v + 1);
            showToast(msg);
          }}
        />
      )}

      {/* Snapshot Restore Referenced-Source Report Modal (Q3-A) */}
      {snapshotRestoreReport && activeSlug && (
        <SnapshotRestoreReportModal
          projectSlug={activeSlug}
          result={snapshotRestoreReport}
          onClose={() => setSnapshotRestoreReport(null)}
          onRestoredSources={async (count) => {
            await loadProjectMeta(activeSlug);
            setDataVersion((v) => v + 1);
            showToast(__t("k0191", { v0: count }));
          }}
        />
      )}

      {/* Quiet Toast */}
      {toast && (
        <div className={`toast${toast.isError ? " error" : ""}`} role="status">
          <span>{toast.msg}</span>
        </div>
      )}
    </div>
    </EvidenceContext.Provider>
  );
};
