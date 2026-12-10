import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AnchoredQuotationDto,
  CodeNode,
  Coding,
  OpenFields,
  QuotationTarget,
  ResolvedStagingItem,
  ReviewState,
  SourceBlockPreviewDto,
  SourceListItemDto,
  SourceMeta,
  TextSpanTarget,
} from "@tracecraft/core";
import { api } from "../api.js";
import { CodePickerPopover } from "./InlinePopovers.js";
import { MemoWorkspace } from "./MemoWorkspace.js";
import { type CodeLabelDisplayMode, type QuotationHighlightMeta } from "./MarkdownText.js";
import { TurnRow, type TurnAnnotationItem } from "./TurnStream.js";
import {
  buildCodingByQuotation,
  buildQuotationLookup,
  extractSelectionTarget,
  groupBlocksByTurn,
  isDocumentSource,
  targetTouchesTurn,
  type UndoEntry,
} from "../utils.js";

const EMPTY_STAGING: ResolvedStagingItem[] = [];
const NOOP = () => {};

interface DualTracePaneProps {
  paneId: "left" | "right";
  projectSlug: string;
  sources: SourceListItemDto[];
  sourceId: string | null;
  onChangeSourceId: (sourceId: string) => void;
  codes: CodeNode[];
  codeMap: Map<string, CodeNode>;
  codeLabelMode?: CodeLabelDisplayMode;
  jumpRequest?: { sourceId: string; quotationId: string; blockId?: string; seq: number } | null;
  onConsumedJumpRequest?: () => void;
  dataVersion: number;
  onDataMutated: () => Promise<void>;
  onCreateCode: (name: string) => Promise<CodeNode>;
  onInsertIntoMemo?: (quotationId: string) => void;
  onToast: (msg: string) => void;
  onOpenInSingleReader: (sourceId: string, turnIdx?: number) => void;
}

interface PaneCodePicker {
  rect: DOMRect;
  target: QuotationTarget;
  existingQuotationId: string | null;
  existingCodeIds: string[];
  existingMemo: string;
}

const DualTracePane: React.FC<DualTracePaneProps> = ({
  paneId,
  projectSlug,
  sources,
  sourceId,
  onChangeSourceId,
  codes,
  codeMap,
  codeLabelMode = "none",
  jumpRequest = null,
  onConsumedJumpRequest,
  dataVersion,
  onDataMutated,
  onCreateCode,
  onInsertIntoMemo,
  onToast,
  onOpenInSingleReader,
}) => {
  const paneRef = useRef<HTMLDivElement | null>(null);
  const [meta, setMeta] = useState<SourceMeta | null>(null);
  const [blocks, setBlocks] = useState<SourceBlockPreviewDto[]>([]);
  const [quotations, setQuotations] = useState<AnchoredQuotationDto[]>([]);
  const [codings, setCodings] = useState<Coding[]>([]);
  const [loading, setLoading] = useState(false);

  // Fully independent per-pane state (scroll, focus, selection, folds, undo stack)
  const [focusedTurn, setFocusedTurn] = useState<number>(1);
  const [activeQuotationId, setActiveQuotationId] = useState<string | null>(null);
  const [scanAllMargin, setScanAllMargin] = useState(true);
  const [onlyAnnotated, setOnlyAnnotated] = useState(false);
  const [expandedFoldIds, setExpandedFoldIds] = useState<Set<string>>(new Set());
  const [fullBlockCache, setFullBlockCache] = useState<Record<string, string>>({});
  const [loadingBlockIds, setLoadingBlockIds] = useState<Set<string>>(new Set());
  const [pendingSpan, setPendingSpan] = useState<{ target: TextSpanTarget; rect: DOMRect } | null>(null);
  const [codePicker, setCodePicker] = useState<PaneCodePicker | null>(null);
  const [undoStack, setUndoStack] = useState<UndoEntry[]>([]);
  const loadSeqRef = useRef(0);
  const lastDataVersionRef = useRef(dataVersion);

  const loadFull = useCallback(async (slug: string, sid: string) => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    try {
      const [detail, ann] = await Promise.all([
        api.getSourceDetail(slug, sid),
        api.getSourceAnnotations(slug, sid),
      ]);
      if (loadSeqRef.current !== seq) return;
      setMeta(detail.meta);
      setBlocks(detail.blocks);
      setQuotations(ann.quotations);
      setCodings(ann.codings);
    } catch (err) {
      if (loadSeqRef.current === seq) {
        onToast(`加载轨迹失败：${err instanceof Error ? err.message : String(err)}`);
      }
    } finally {
      if (loadSeqRef.current === seq) setLoading(false);
    }
  }, [onToast]);

  const refreshAnnotations = useCallback(async (slug: string, sid: string) => {
    const seq = loadSeqRef.current;
    try {
      const ann = await api.getSourceAnnotations(slug, sid);
      if (loadSeqRef.current !== seq) return;
      setQuotations(ann.quotations);
      setCodings(ann.codings);
    } catch {
      // ignore transient refresh error
    }
  }, []);

  // Reset per-source view state (including undoStack!) when sourceId or project changes
  useEffect(() => {
    loadSeqRef.current += 1;
    setPendingSpan(null);
    setCodePicker(null);
    setActiveQuotationId(null);
    setExpandedFoldIds(new Set());
    setFullBlockCache({});
    setUndoStack([]);
    setFocusedTurn(1);
    if (paneRef.current) paneRef.current.scrollTop = 0;
    if (!sourceId) {
      setMeta(null);
      setBlocks([]);
      setQuotations([]);
      setCodings([]);
      return;
    }
    void loadFull(projectSlug, sourceId);
  }, [projectSlug, sourceId, loadFull]);

  // Keep annotations fresh ONLY when dataVersion actually increments (avoid duplicate fetch on sourceId change)
  useEffect(() => {
    if (dataVersion === lastDataVersionRef.current) return;
    lastDataVersionRef.current = dataVersion;
    if (!sourceId || dataVersion === 0) return;
    void refreshAnnotations(projectSlug, sourceId);
  }, [projectSlug, sourceId, dataVersion, refreshAnnotations]);

  // Dismiss floating selection bar / picker on Escape
  useEffect(() => {
    if (!pendingSpan && !codePicker) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPendingSpan(null);
        setCodePicker(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pendingSpan, codePicker]);

  const turns = useMemo(() => groupBlocksByTurn(blocks), [blocks]);
  const blockToTurn = useMemo(() => {
    const m = new Map<string, number>();
    for (const b of blocks) m.set(b.block_id, b.turn_idx);
    return m;
  }, [blocks]);

  const codingByQuotation = useMemo(() => buildCodingByQuotation(codings), [codings]);
  const quotationMap = useMemo(() => buildQuotationLookup(quotations), [quotations]);

  const lastHandledJumpSeqRef = useRef<number>(0);
  useEffect(() => {
    if (!jumpRequest || jumpRequest.seq === lastHandledJumpSeqRef.current) return;
    if (jumpRequest.sourceId !== sourceId || blocks.length === 0) return;
    lastHandledJumpSeqRef.current = jumpRequest.seq;
    setActiveQuotationId(jumpRequest.quotationId);
    let targetTurn: number | undefined;
    if (jumpRequest.blockId) targetTurn = blockToTurn.get(jumpRequest.blockId);
    if (targetTurn === undefined) {
      const q = quotationMap.get(jumpRequest.quotationId);
      if (q?.target.kind === "text_span") targetTurn = blockToTurn.get(q.target.block_id);
      else if (q?.target.kind === "block_range") targetTurn = blockToTurn.get(q.target.start_block_id);
    }
    if (targetTurn !== undefined) {
      setFocusedTurn(targetTurn);
      const tid = `dual-${paneId}-turn-${targetTurn}`;
      window.setTimeout(() => {
        document.getElementById(tid)?.scrollIntoView({ block: "center", behavior: "smooth" });
      }, 40);
    }
    onConsumedJumpRequest?.();
  }, [jumpRequest, sourceId, blocks.length, blockToTurn, quotationMap, paneId, onConsumedJumpRequest]);

  const allAnnotations: TurnAnnotationItem[] = useMemo(() => {
    const list: TurnAnnotationItem[] = [];
    for (const q of quotations) {
      const c = codingByQuotation.get(q.quotation_id);
      if (c) list.push({ quotation: q, coding: c });
    }
    return list;
  }, [quotations, codingByQuotation]);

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

  const isDoc = isDocumentSource(meta);

  const annotationsByTurn = useMemo(() => {
    const map = new Map<number, TurnAnnotationItem[]>();
    for (const t of turns) {
      const hits = allAnnotations.filter((a) => targetTouchesTurn(a.quotation.target, t.turn_idx, blockToTurn));
      if (hits.length > 0) map.set(t.turn_idx, hits);
    }
    return map;
  }, [turns, allAnnotations, blockToTurn]);

  const visibleTurns = useMemo(() => {
    if (!onlyAnnotated) return turns;
    return turns.filter((t) => (annotationsByTurn.get(t.turn_idx)?.length ?? 0) > 0);
  }, [turns, onlyAnnotated, annotationsByTurn]);

  const handleToggleFold = useCallback((blockId: string) => {
    setExpandedFoldIds((prev) => {
      const next = new Set(prev);
      if (next.has(blockId)) next.delete(blockId);
      else next.add(blockId);
      return next;
    });
  }, []);

  const handleLoadFullBlock = useCallback(
    async (blockId: string) => {
      if (!sourceId || fullBlockCache[blockId]) return;
      setLoadingBlockIds((prev) => new Set(prev).add(blockId));
      try {
        const full = await api.getFullBlock(projectSlug, sourceId, blockId);
        setFullBlockCache((prev) => ({ ...prev, [blockId]: full.content }));
      } finally {
        setLoadingBlockIds((prev) => {
          const next = new Set(prev);
          next.delete(blockId);
          return next;
        });
      }
    },
    [projectSlug, sourceId, fullBlockCache],
  );

  const handleOpenCodePicker = useCallback(
    (target: QuotationTarget, existingQuotationId: string | null, rect: DOMRect) => {
      const existing = existingQuotationId ? codingByQuotation.get(existingQuotationId) : undefined;
      setCodePicker({
        rect,
        target,
        existingQuotationId,
        existingCodeIds: existing ? [...existing.code_ids] : [],
        existingMemo: existing?.memo ?? "",
      });
    },
    [codingByQuotation],
  );

  const handleSaveCodePicker = useCallback(
    async (codeIds: string[], memo: string) => {
      if (!sourceId || !codePicker) return;
      try {
        const prevCoding = codePicker.existingQuotationId
          ? codingByQuotation.get(codePicker.existingQuotationId) ?? null
          : null;
        const res = await api.upsertCoding(projectSlug, {
          source_id: sourceId,
          quotation_id: codePicker.existingQuotationId ?? undefined,
          target: codePicker.existingQuotationId ? undefined : codePicker.target,
          code_ids: codeIds,
          memo,
        });
        setUndoStack((prev) => [
          ...prev.slice(-19),
          {
            label: prevCoding ? "修改批注" : "新增批注",
            undo: async () => {
              if (prevCoding) {
                await api.upsertCoding(projectSlug, {
                  source_id: sourceId,
                  quotation_id: prevCoding.quotation_id,
                  code_ids: prevCoding.code_ids,
                  memo: prevCoding.memo,
                  fields: prevCoding.fields,
                });
              } else {
                await api.deleteCoding(projectSlug, res.coding.coding_id);
              }
            },
          },
        ]);
        setCodePicker(null);
        setPendingSpan(null);
        setActiveQuotationId(res.quotation.quotation_id);
        await refreshAnnotations(projectSlug, sourceId);
        await onDataMutated();
      } catch (err) {
        onToast(`保存批注失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [projectSlug, sourceId, codePicker, codingByQuotation, refreshAnnotations, onDataMutated, onToast],
  );

  const handleUpdateCoding = useCallback(
    async (coding: Coding, patch: { code_ids?: string[]; memo?: string; fields?: OpenFields }) => {
      if (!sourceId) return;
      try {
        const prev = { ...coding };
        await api.upsertCoding(projectSlug, {
          source_id: sourceId,
          quotation_id: coding.quotation_id,
          code_ids: patch.code_ids ?? coding.code_ids,
          memo: patch.memo ?? coding.memo,
          fields: patch.fields ?? coding.fields,
        });
        setUndoStack((s) => [
          ...s.slice(-19),
          {
            label: "修改批注",
            undo: async () => {
              await api.upsertCoding(projectSlug, {
                source_id: sourceId,
                quotation_id: prev.quotation_id,
                code_ids: prev.code_ids,
                memo: prev.memo,
                fields: prev.fields,
              });
            },
          },
        ]);
        await refreshAnnotations(projectSlug, sourceId);
        await onDataMutated();
      } catch (err) {
        onToast(`更新批注失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [projectSlug, sourceId, refreshAnnotations, onDataMutated, onToast],
  );

  const handleDeleteCoding = useCallback(
    async (codingId: string) => {
      if (!sourceId) return;
      try {
        const prevCoding = codings.find((c) => c.coding_id === codingId);
        const prevQuote = prevCoding ? quotationMap.get(prevCoding.quotation_id) : undefined;
        await api.deleteCoding(projectSlug, codingId);
        if (prevCoding) {
          setUndoStack((s) => [
            ...s.slice(-19),
            {
              label: "删除批注",
              undo: async () => {
                await api.restoreCoding(projectSlug, {
                  coding: prevCoding,
                  quotation: prevQuote,
                });
              },
            },
          ]);
        }
        await refreshAnnotations(projectSlug, sourceId);
        await onDataMutated();
      } catch (err) {
        onToast(`删除批注失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [projectSlug, sourceId, codings, quotationMap, refreshAnnotations, onDataMutated, onToast],
  );

  const handleResizeQuotation = useCallback(
    async (quotationId: string, newTarget: TextSpanTarget) => {
      if (!sourceId) return;
      const prevTarget = quotationMap.get(quotationId)?.target;
      try {
        await api.updateQuotationTarget(projectSlug, quotationId, newTarget);
        if (prevTarget) {
          setUndoStack((s) => [
            ...s.slice(-19),
            {
              label: "拖拽调整高亮边界",
              undo: async () => {
                await api.updateQuotationTarget(projectSlug, quotationId, prevTarget);
              },
            },
          ]);
        }
        setActiveQuotationId(quotationId);
        await refreshAnnotations(projectSlug, sourceId);
        await onDataMutated();
      } catch (err) {
        onToast(`调整高亮边界失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [projectSlug, sourceId, quotationMap, refreshAnnotations, onDataMutated, onToast],
  );

  const handleUndo = useCallback(async () => {
    const last = undoStack[undoStack.length - 1];
    if (!last || !sourceId) return;
    setUndoStack((s) => s.slice(0, -1));
    try {
      await last.undo();
      await refreshAnnotations(projectSlug, sourceId);
      await onDataMutated();
      onToast(`已撤销${paneId === "left" ? "左窗格" : "右窗格"}：${last.label}`);
    } catch (err) {
      onToast(`撤销失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }, [undoStack, sourceId, projectSlug, paneId, refreshAnnotations, onDataMutated, onToast]);

  const handleMouseUp = useCallback(() => {
    if (!sourceId || !paneRef.current) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.anchorNode || !paneRef.current.contains(sel.anchorNode)) return;
    const el =
      sel.anchorNode instanceof HTMLElement
        ? sel.anchorNode
        : sel.anchorNode.parentElement;
    const blockEl = el?.closest<HTMLElement>("[data-block-id]");
    if (!blockEl || !paneRef.current.contains(blockEl)) return;
    const blockId = blockEl.dataset.blockId;
    if (!blockId) return;
    const extracted = extractSelectionTarget(blockEl, blockId, sel);
    if (!extracted) return;
    setPendingSpan({ target: extracted.target, rect: extracted.rect });
  }, [sourceId]);

  const handleUpdateState = async (review_state: ReviewState) => {
    if (!sourceId) return;
    try {
      const updated = await api.updateSourceState(projectSlug, sourceId, { review_state });
      setMeta(updated);
      await onDataMutated();
    } catch (err) {
      onToast(`更新状态失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <section className="dual-pane" data-testid={`dual-pane-${paneId}`}>
      <header className="dual-pane-head">
        <select
          className="flat-input dual-source-select"
          value={sourceId ?? ""}
          onChange={(e) => onChangeSourceId(e.target.value)}
          data-testid={`dual-select-${paneId}`}
          aria-label={paneId === "left" ? "左窗格轨迹" : "右窗格轨迹"}
        >
          {sources.length === 0 && <option value="">无可用轨迹</option>}
          {sources.map((s) => (
            <option key={s.source_id} value={s.source_id}>
              {s.title} ({s.harness})
            </option>
          ))}
        </select>

        <div className="dual-pane-actions">
          {meta && (
            <>
              <button
                type="button"
                className={`micro-btn${meta.review_state === "reviewed" ? " on" : ""}`}
                onClick={() => void handleUpdateState(meta.review_state === "reviewed" ? "unreviewed" : "reviewed")}
                title="标记此轨迹已看"
              >
                已看
              </button>
              <button
                type="button"
                className={`micro-btn${meta.review_state === "deferred" ? " on" : ""}`}
                onClick={() => void handleUpdateState(meta.review_state === "deferred" ? "unreviewed" : "deferred")}
                title="暂缓此轨迹"
              >
                暂缓
              </button>
            </>
          )}
          <button
            type="button"
            className={`micro-btn${scanAllMargin ? " on" : ""}`}
            onClick={() => setScanAllMargin((v) => !v)}
            title="本窗格随文边注开关"
          >
            边注
          </button>
          <button
            type="button"
            className={`micro-btn${onlyAnnotated ? " on" : ""}`}
            onClick={() => setOnlyAnnotated((v) => !v)}
            title="仅显示有批注的轮次"
          >
            仅批注
          </button>
          {undoStack.length > 0 && (
            <button
              type="button"
              className="micro-btn"
              onClick={() => void handleUndo()}
              data-testid={`dual-undo-${paneId}`}
              title={`撤销本窗格：${undoStack[undoStack.length - 1]?.label ?? ""}`}
            >
              撤销 ({undoStack.length})
            </button>
          )}
          {sourceId && (
            <button
              type="button"
              className="micro-btn"
              onClick={() => onOpenInSingleReader(sourceId, focusedTurn)}
              title="在单轨阅读器中打开此轨迹"
            >
              单栏打开
            </button>
          )}
        </div>
      </header>

      <div
        ref={paneRef}
        className="dual-pane-scroll"
        data-testid={`dual-scroll-${paneId}`}
        onMouseUp={handleMouseUp}
      >
        {loading ? (
          <div style={{ padding: 24, fontSize: "var(--fs-sm)", color: "var(--text-3)" }}>加载轨迹中…</div>
        ) : !sourceId || !meta ? (
          <div style={{ padding: 24, fontSize: "var(--fs-sm)", color: "var(--text-3)" }}>请在上方选择一条轨迹。</div>
        ) : visibleTurns.length === 0 ? (
          <div style={{ padding: 24, fontSize: "var(--fs-sm)", color: "var(--text-3)" }}>
            {onlyAnnotated ? "当前轨迹暂无批注轮次。" : "该轨迹暂无可展示的轮次。"}
          </div>
        ) : (
          <div className="dual-stream-inner">
            {visibleTurns.map((turn, idx) => (
              <TurnRow
                key={`${paneId}-${sourceId}-${turn.turn_idx}`}
                idPrefix={`dual-${paneId}-`}
                turn={turn}
                prevModel={idx > 0 ? visibleTurns[idx - 1].model : null}
                isDocument={isDoc}
                focused={focusedTurn === turn.turn_idx}
                multiSelected={false}
                dimmed={false}
                scanAllMargin={scanAllMargin}
                aiEnabled={false}
                codeLabelMode={codeLabelMode}
                quotationMetaMap={quotationMetaMap}
                annotations={annotationsByTurn.get(turn.turn_idx) ?? []}
                pendingStaging={EMPTY_STAGING}
                codeMap={codeMap}
                blockToTurn={blockToTurn}
                activeQuotationId={activeQuotationId}
                pendingSpan={pendingSpan?.target ?? null}
                fullBlockCache={fullBlockCache}
                loadingBlockIds={loadingBlockIds}
                expandedFoldIds={expandedFoldIds}
                onToggleFold={handleToggleFold}
                onLoadFullBlock={handleLoadFullBlock}
                onFocusTurn={setFocusedTurn}
                onToggleMultiSelect={NOOP}
                onClickQuotation={(qid) => setActiveQuotationId(qid)}
                onResizeQuotation={handleResizeQuotation}
                onInsertIntoMemo={onInsertIntoMemo}
                onOpenCodePicker={handleOpenCodePicker}
                onUpdateCoding={handleUpdateCoding}
                onDeleteCoding={handleDeleteCoding}
                onApproveStaging={NOOP}
                onReassignStaging={NOOP}
                onDismissStaging={NOOP}
              />
            ))}
          </div>
        )}
      </div>

      {pendingSpan && !codePicker && (
        <div
          className="sel-bar"
          style={{
            left: Math.min(window.innerWidth - 220, Math.max(12, pendingSpan.rect.left)),
            top: Math.max(12, pendingSpan.rect.top - 36),
          }}
          data-testid={`dual-sel-bar-${paneId}`}
          onMouseDown={(e) => e.preventDefault()}
        >
          <button
            type="button"
            className="sel-btn primary"
            onClick={() => handleOpenCodePicker(pendingSpan.target, null, pendingSpan.rect)}
          >
            添加编码 / 短评
          </button>
          <button type="button" className="sel-btn" onClick={() => setPendingSpan(null)}>
            取消
          </button>
        </div>
      )}

      {codePicker && (
        <CodePickerPopover
          rect={codePicker.rect}
          target={codePicker.target}
          codes={codes}
          existingCodeIds={codePicker.existingCodeIds}
          existingMemo={codePicker.existingMemo}
          onClose={() => {
            setCodePicker(null);
            setPendingSpan(null);
          }}
          onSave={handleSaveCodePicker}
          onQuickAddCode={onCreateCode}
        />
      )}
    </section>
  );
};

export type DualRightMode = "trace" | "memo";

export interface DualTraceReaderProps {
  projectSlug: string;
  sources: SourceListItemDto[];
  initialLeftSourceId: string | null;
  initialRightMode?: DualRightMode;
  activeMemoId?: string | null;
  onActiveMemoChange?: (memoId: string | null) => void;
  codes: CodeNode[];
  codeMap: Map<string, CodeNode>;
  codeLabelMode?: CodeLabelDisplayMode;
  dataVersion: number;
  onDataMutated: () => Promise<void>;
  onCreateCode: (name: string) => Promise<CodeNode>;
  onToast: (msg: string, isError?: boolean) => void;
  onOpenInSingleReader: (sourceId: string, turnIdx?: number) => void;
  onJumpToQuotation?: (sourceId: string, quotationId: string, blockId?: string) => void;
}

export const DualTraceReader: React.FC<DualTraceReaderProps> = ({
  projectSlug,
  sources,
  initialLeftSourceId,
  initialRightMode = "trace",
  activeMemoId = null,
  onActiveMemoChange,
  codes,
  codeMap,
  codeLabelMode = "none",
  dataVersion,
  onDataMutated,
  onCreateCode,
  onToast,
  onOpenInSingleReader,
  onJumpToQuotation,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [splitPct, setSplitPct] = useState(50);
  const [rightMode, setRightMode] = useState<DualRightMode>(initialRightMode);
  const [pendingInsertQuote, setPendingInsertQuote] = useState<{ quotationId: string; seq: number } | null>(null);
  const insertSeqRef = useRef(0);
  const [leftJumpRequest, setLeftJumpRequest] = useState<{
    sourceId: string;
    quotationId: string;
    blockId?: string;
    seq: number;
  } | null>(null);
  const jumpSeqRef = useRef(0);

  useEffect(() => {
    setRightMode(initialRightMode);
  }, [initialRightMode]);

  const handleInsertIntoMemo = useCallback((quotationId: string) => {
    setRightMode("memo");
    insertSeqRef.current += 1;
    setPendingInsertQuote({ quotationId, seq: insertSeqRef.current });
  }, []);
  const [leftSourceId, setLeftSourceId] = useState<string | null>(() => {
    if (initialLeftSourceId && sources.some((s) => s.source_id === initialLeftSourceId)) {
      return initialLeftSourceId;
    }
    return sources[0]?.source_id ?? null;
  });
  const [rightSourceId, setRightSourceId] = useState<string | null>(() => {
    const left = initialLeftSourceId ?? sources[0]?.source_id ?? null;
    const second = sources.find((s) => s.source_id !== left);
    return second?.source_id ?? left;
  });

  // Re-align selected sources when project switches or sources disappear
  useEffect(() => {
    const ids = new Set(sources.map((s) => s.source_id));
    if (!leftSourceId || !ids.has(leftSourceId)) {
      const nextLeft = initialLeftSourceId && ids.has(initialLeftSourceId)
        ? initialLeftSourceId
        : sources[0]?.source_id ?? null;
      setLeftSourceId(nextLeft);
    }
    if (!rightSourceId || !ids.has(rightSourceId)) {
      const refLeft = leftSourceId && ids.has(leftSourceId) ? leftSourceId : sources[0]?.source_id ?? null;
      const other = sources.find((s) => s.source_id !== refLeft);
      setRightSourceId(other?.source_id ?? refLeft);
    }
  }, [projectSlug, sources, initialLeftSourceId, leftSourceId, rightSourceId]);

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const onMove = (ev: PointerEvent) => {
      const pct = ((ev.clientX - rect.left) / rect.width) * 100;
      setSplitPct(Math.max(25, Math.min(75, pct)));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return (
    <div className="dual-reader-shell" data-testid="dual-trace-reader">
      <div className="dual-reader-toolbar">
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ fontSize: "var(--fs-xs)", color: "var(--text-2)", fontWeight: 550 }}>
            {rightMode === "memo" ? "并排模式 · 左读原文 / 右写 Memo" : "双轨模式 · 左右独立对照"}
          </span>
          <div style={{ display: "inline-flex", gap: 4 }}>
            <button
              type="button"
              className={`filter-chip${rightMode === "trace" ? " active" : ""}`}
              data-testid="dual-mode-trace"
              onClick={() => setRightMode("trace")}
            >
              对比轨迹
            </button>
            <button
              type="button"
              className={`filter-chip${rightMode === "memo" ? " active" : ""}`}
              data-testid="dual-mode-memo"
              onClick={() => setRightMode("memo")}
            >
              并排写 Memo
            </button>
          </div>
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          {rightMode === "trace" && (
            <button
              type="button"
              className="micro-btn"
              data-testid="dual-swap-btn"
              onClick={() => {
                setLeftSourceId(rightSourceId);
                setRightSourceId(leftSourceId);
              }}
            >
              左右互换
            </button>
          )}
          <button
            type="button"
            className="micro-btn"
            onClick={() => setSplitPct(50)}
          >
            重置 50/50
          </button>
        </div>
      </div>

      <div ref={containerRef} className="dual-reader-grid">
        <div style={{ width: `${splitPct}%`, minWidth: 0, height: "100%", display: "flex" }}>
          <DualTracePane
            paneId="left"
            projectSlug={projectSlug}
            sources={sources}
            sourceId={leftSourceId}
            onChangeSourceId={setLeftSourceId}
            codes={codes}
            codeMap={codeMap}
            codeLabelMode={codeLabelMode}
            jumpRequest={leftJumpRequest}
            onConsumedJumpRequest={() => setLeftJumpRequest(null)}
            dataVersion={dataVersion}
            onDataMutated={onDataMutated}
            onCreateCode={onCreateCode}
            onInsertIntoMemo={handleInsertIntoMemo}
            onToast={onToast}
            onOpenInSingleReader={onOpenInSingleReader}
          />
        </div>

        <div
          className="dual-divider"
          onPointerDown={startResize}
          title="拖动调整左右双轨宽度"
        />

        <div style={{ width: `${100 - splitPct}%`, minWidth: 0, height: "100%", display: "flex" }}>
          {rightMode === "memo" ? (
            <div className="dual-pane" data-testid="dual-pane-memo">
              <MemoWorkspace
                projectSlug={projectSlug}
                codes={codes}
                sources={sources}
                dataVersion={dataVersion}
                initialMemoId={activeMemoId}
                compact
                testId="dual-memo-workspace"
                pendingInsertQuote={pendingInsertQuote}
                onConsumedInsertQuote={() => setPendingInsertQuote(null)}
                onActiveMemoChange={onActiveMemoChange}
                onJumpToQuotation={(sid, qid, bid) => {
                  setLeftSourceId(sid);
                  jumpSeqRef.current += 1;
                  setLeftJumpRequest({ sourceId: sid, quotationId: qid, blockId: bid, seq: jumpSeqRef.current });
                }}
                onDataMutated={onDataMutated}
                onToast={onToast}
              />
            </div>
          ) : (
            <DualTracePane
              paneId="right"
              projectSlug={projectSlug}
              sources={sources}
              sourceId={rightSourceId}
              onChangeSourceId={setRightSourceId}
              codes={codes}
              codeMap={codeMap}
              codeLabelMode={codeLabelMode}
              dataVersion={dataVersion}
              onDataMutated={onDataMutated}
              onCreateCode={onCreateCode}
              onInsertIntoMemo={handleInsertIntoMemo}
              onToast={onToast}
              onOpenInSingleReader={onOpenInSingleReader}
            />
          )}
        </div>
      </div>
    </div>
  );
};
