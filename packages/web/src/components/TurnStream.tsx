import { EvidenceActions, RegionThumbnail } from "./EvidenceActions.js";
import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  AnchoredQuotationDto,
  BinaryVerdict,
  CodeNode,
  Coding,
  ExemplarRole,
  MultiSpanTarget,
  OpenFields,
  OutlierFlag,
  QuotationTarget,
  ResolvedStagingItem,
  SourceBlockPreviewDto,
  SourceMeta,
  SplitQuotationInput,
  TextSpanTarget,
} from "@tracecraft/core";
import { ChevronIcon, DotsIcon, FocusMarkerIcon, SparkleIcon, ThumbDownIcon, ThumbUpIcon } from "./Icons.js";
import {
  MarkdownText,
  type CodeLabelDisplayMode,
  type ProjectedBlockSpan,
  type QuotationHighlightMeta,
} from "./MarkdownText.js";
import {
  describeQuotationTarget,
  formatBytes,
  formatDuration,
  formatTokens,
  isDocumentSource,
  quotationExcerpt,
  roleLabel,
  targetFirstTurn,
  type TurnGroup,
} from "../utils.js";

export interface TurnAnnotationItem {
  quotation: AnchoredQuotationDto;
  coding: Coding;
}

interface InlineNoteCardProps {
  item: TurnAnnotationItem;
  codeMap: Map<string, CodeNode>;
  blockToTurn: Map<string, number>;
  activeQuotationId: string | null;
  isExemplar?: boolean;
  onFocusQuotation: (qid: string) => void;
  onUpdateCoding: (
    coding: Coding,
    patch: { code_ids?: string[]; memo?: string; fields?: OpenFields },
  ) => Promise<void>;
  onDeleteCoding: (codingId: string) => Promise<void>;
  onCopyRef?: (item: TurnAnnotationItem) => void;
  onStartTrim?: (quotationId: string) => void;
  onSplitQuotation?: (quotationId: string, input: SplitQuotationInput) => Promise<void>;
  onAddExemplar?: (quotationId: string, codeId: string, role: ExemplarRole, rationale: string) => Promise<void>;
  onInsertIntoMemo?: (quotationId: string) => void;
  onHoverTurn?: (turnIdx: number | null) => void;
  onDropCodeOnQuotation?: (
    quotationId: string,
    codeId: string,
    mode: "append" | "replace" | "remove",
    replaceCodeId?: string,
  ) => void;
  onOpenCodePicker: (target: QuotationTarget, existingQuotationId: string, anchorRect: DOMRect) => void;
}

export const MarginNoteCard: React.FC<InlineNoteCardProps> = React.memo(
  ({
    item,
    codeMap,
    blockToTurn,
    activeQuotationId,
    isExemplar = false,
    onFocusQuotation,
    onUpdateCoding,
    onDeleteCoding,
    onCopyRef,
    onStartTrim,
    onSplitQuotation,
    onAddExemplar,
    onInsertIntoMemo,
    onHoverTurn,
    onDropCodeOnQuotation,
    onOpenCodePicker,
  }) => {
    const { quotation, coding } = item;
    const [memoDraft, setMemoDraft] = useState(coding.memo);
    const [memoFocused, setMemoFocused] = useState(false);
    const [memoHoverExpanded, setMemoHoverExpanded] = useState(false);
    const [memoOverflowing, setMemoOverflowing] = useState(false);
    const memoHoverTimerRef = React.useRef<number | null>(null);
    const memoRef = React.useRef<HTMLTextAreaElement | null>(null);
    React.useEffect(() => {
      return () => {
        if (memoHoverTimerRef.current !== null) {
          window.clearTimeout(memoHoverTimerRef.current);
        }
      };
    }, []);
    const [dropHoverMode, setDropHoverMode] = useState<"append" | "replace" | "remove" | null>(null);
    const [chipDropHover, setChipDropHover] = useState<{ cid: string; mode: "append" | "replace" | "remove" } | null>(null);
    const [addingField, setAddingField] = useState(false);
    const [fieldKey, setFieldKey] = useState("");
    const [fieldVal, setFieldVal] = useState("");
    const [addingExemplar, setAddingExemplar] = useState(false);
    const [exCodeId, setExCodeId] = useState("");
    const [exRole, setExRole] = useState<ExemplarRole>("typical");
    const [exRationale, setExRationale] = useState("");
    const [splitting, setSplitting] = useState(false);
    const [splitIdx, setSplitIdx] = useState(0);
    const [splitPolicy, setSplitPolicy] = useState<"duplicate" | "keep_left" | "keep_right">("duplicate");
    const [splitBeforeBlockId, setSplitBeforeBlockId] = useState("");
    const [splitBusy, setSplitBusy] = useState(false);
    const [moreMenuPos, setMoreMenuPos] = useState<{ top?: number; bottom?: number; right: number } | null>(null);
    const moreOpen = moreMenuPos !== null;
    const moreMenuRef = React.useRef<HTMLDivElement | null>(null);
    React.useEffect(() => {
      if (!moreOpen) return;
      const onDown = (e: MouseEvent) => {
        if (!moreMenuRef.current?.contains(e.target as Node)) setMoreMenuPos(null);
      };
      const onKey = (e: KeyboardEvent) => {
        if (e.key === "Escape") setMoreMenuPos(null);
      };
      const onScroll = () => setMoreMenuPos(null);
      document.addEventListener("mousedown", onDown);
      document.addEventListener("keydown", onKey);
      window.addEventListener("scroll", onScroll, true);
      return () => {
        document.removeEventListener("mousedown", onDown);
        document.removeEventListener("keydown", onKey);
        window.removeEventListener("scroll", onScroll, true);
      };
    }, [moreOpen]);
    const validTextSplitOffsets = useMemo(() => {
      if (quotation.target.kind !== "text_span") return [];
      const exact = quotation.target.exact;
      const offsets: number[] = [];
      for (let i = 1; i < exact.length; i++) {
        // Never cut inside a UTF-16 surrogate pair
        if (/[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(exact.slice(i - 1, i + 1))) continue;
        if (!exact.slice(0, i).trim() || !exact.slice(i).trim()) continue;
        offsets.push(i);
      }
      return offsets;
    }, [quotation.target]);
    const activeSplitOffset =
      validTextSplitOffsets[Math.min(splitIdx, Math.max(0, validTextSplitOffsets.length - 1))] ?? 1;
    const activeCodesList = useMemo(
      () => Array.from(codeMap.values()).filter((c) => !c.merged_into && c.is_codable !== false),
      [codeMap],
    );

    // Keep memo draft synced if backend refreshes externally while not actively typing
    React.useEffect(() => {
      if (!memoFocused) setMemoDraft(coding.memo);
    }, [coding.memo, memoFocused]);

    // Auto-grow Segment Memo textarea: 1-line when empty & idle; ~4-line compact preview when idle;
    // 0.42s hover or click/focus expands up to 280px scrollable max-height (unified with All-tab cards).
    React.useLayoutEffect(() => {
      const el = memoRef.current;
      if (!el) return;
      if (!memoFocused && memoDraft.trim() === "") {
        el.style.height = "";
        setMemoOverflowing(false);
        return;
      }
      el.style.height = "auto";
      const natural = el.scrollHeight;
      const isLong = natural > 84;
      setMemoOverflowing(isLong);
      const cap = memoFocused || memoHoverExpanded ? 280 : 80;
      el.style.height = `${Math.max(24, Math.min(cap, natural))}px`;
    }, [memoDraft, memoFocused, memoHoverExpanded]);

    const templates = useMemo(() => {
      const seen = new Set<string>();
      const list: string[] = [];
      for (const cid of coding.code_ids) {
        const node = codeMap.get(cid);
        if (!node) continue;
        for (const tpl of node.templates ?? []) {
          if (!seen.has(tpl)) {
            seen.add(tpl);
            list.push(tpl);
          }
        }
      }
      return list;
    }, [coding.code_ids, codeMap]);

    const commitMemo = async () => {
      setMemoFocused(false);
      if (memoDraft !== coding.memo) {
        await onUpdateCoding(coding, { memo: memoDraft });
      }
    };

    const appendTemplate = async (tpl: string) => {
      const next = memoDraft.trim() ? `${memoDraft.trim()}；${tpl}` : tpl;
      setMemoDraft(next);
      await onUpdateCoding(coding, { memo: next });
    };

    const removeCode = async (cid: string) => {
      const next = coding.code_ids.filter((id) => id !== cid);
      await onUpdateCoding(coding, { code_ids: next });
    };

    const submitField = async (e: React.FormEvent) => {
      e.preventDefault();
      const k = fieldKey.trim();
      if (!k) return;
      await onUpdateCoding(coding, { fields: { [k]: fieldVal.trim() } });
      setFieldKey("");
      setFieldVal("");
      setAddingField(false);
    };

    const removeField = async (k: string) => {
      await onUpdateCoding(coding, { fields: { [k]: null } });
    };

    const fieldEntries = Object.entries(coding.fields ?? {}).filter(
      ([, v]) => v !== null && v !== undefined && v !== "",
    );

    const fullExcerptTooltip = quotationExcerpt(quotation.target) || undefined;

    const readDraggedCode = (e: React.DragEvent): string => {
      const custom = e.dataTransfer.getData("application/x-tracecraft-code");
      if (custom) return custom;
      const plain = e.dataTransfer.getData("text/plain").trim();
      return plain.startsWith("code_") ? plain : "";
    };
    const dropModeOf = (e: React.DragEvent): "append" | "replace" | "remove" =>
      e.altKey ? "replace" : e.shiftKey ? "remove" : "append";
    const cardDropCls =
      dropHoverMode === "replace"
        ? " drop-code-replace"
        : dropHoverMode === "remove"
          ? " drop-code-remove"
          : dropHoverMode === "append"
            ? " drop-code-hover"
            : "";

    return (
      <div
        className={`wc-note${activeQuotationId === quotation.quotation_id ? " active-note" : ""}${cardDropCls}`}
        onMouseEnter={() => {
          const turnIdx = targetFirstTurn(quotation.target, blockToTurn);
          if (turnIdx !== null) onHoverTurn?.(turnIdx);
        }}
        onMouseLeave={() => onHoverTurn?.(null)}
        onDragOver={(e) => {
          if (!onDropCodeOnQuotation) return;
          if (!e.dataTransfer.types.includes("application/x-tracecraft-code")) return;
          e.preventDefault();
          const mode = dropModeOf(e);
          e.dataTransfer.dropEffect = mode === "append" ? "copy" : "move";
          if (dropHoverMode !== mode) setDropHoverMode(mode);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setDropHoverMode(null);
            setChipDropHover(null);
          }
        }}
        onDrop={(e) => {
          setDropHoverMode(null);
          setChipDropHover(null);
          if (!onDropCodeOnQuotation) return;
          const codeId = readDraggedCode(e);
          if (!codeId) return;
          e.preventDefault();
          e.stopPropagation();
          onDropCodeOnQuotation(quotation.quotation_id, codeId, dropModeOf(e));
        }}
        onClick={(e) => {
          e.stopPropagation();
          onFocusQuotation(quotation.quotation_id);
        }}
      >
        <div className="wc-chips wc-chips-compact">
          {quotation.evidence && !quotation.evidence.matched && (
            <span
              className="uncoded-pill"
              style={{ color: "var(--c-ochre)", borderColor: "var(--c-ochre)" }}
              title={
                quotation.evidence.missing_excerpts.length > 0
                  ? `迁移后部分引文缺失待核对：\n${quotation.evidence.missing_excerpts.join("\n")}`
                  : "部分引文未定位，建议重框边界核对"
              }
            >
              部分待核对
            </span>
          )}
          {coding.code_ids.length === 0 && (
            <span className="uncoded-pill" data-testid={`uncoded-note-badge-${coding.coding_id}`}>
              仅 Memo
            </span>
          )}
          {coding.code_ids.map((cid) => {
            const node = codeMap.get(cid);
            const chipTitle = node
              ? node.definition
                ? `${node.name}\n${node.definition}\n（拖入编码：默认追加 · Alt 替换此码 · Shift 移除）`
                : `${node.name}（拖入编码：默认追加 · Alt 替换此码 · Shift 移除）`
              : cid;
            const cHover = chipDropHover?.cid === cid ? chipDropHover.mode : null;
            const cHoverCls =
              cHover === "replace"
                ? " drop-code-replace"
                : cHover === "remove"
                  ? " drop-code-remove"
                  : cHover === "append"
                    ? " drop-code-hover"
                    : "";
            return (
              <span
                key={cid}
                className={`chip${cHoverCls}`}
                title={chipTitle}
                onDragOver={(e) => {
                  if (!onDropCodeOnQuotation) return;
                  if (!e.dataTransfer.types.includes("application/x-tracecraft-code")) return;
                  e.preventDefault();
                  e.stopPropagation();
                  const mode = dropModeOf(e);
                  e.dataTransfer.dropEffect = mode === "append" ? "copy" : "move";
                  setDropHoverMode(null);
                  if (chipDropHover?.cid !== cid || chipDropHover?.mode !== mode) {
                    setChipDropHover({ cid, mode });
                  }
                }}
                onDragLeave={() => {
                  if (chipDropHover?.cid === cid) setChipDropHover(null);
                }}
                onDrop={(e) => {
                  setDropHoverMode(null);
                  setChipDropHover(null);
                  if (!onDropCodeOnQuotation) return;
                  const codeId = readDraggedCode(e);
                  if (!codeId) return;
                  e.preventDefault();
                  e.stopPropagation();
                  const mode = dropModeOf(e);
                  onDropCodeOnQuotation(
                    quotation.quotation_id,
                    codeId,
                    mode,
                    mode === "replace" ? cid : undefined,
                  );
                }}
              >
                <span className="code-dot" style={{ background: node?.color || "var(--steel)" }} />
                <span className="chip-lbl">{node?.name ?? cid}</span>
                <button
                  type="button"
                  className="rm"
                  aria-label="移除编码"
                  onClick={(e) => {
                    e.stopPropagation();
                    void removeCode(cid);
                  }}
                >
                  ×
                </button>
              </span>
            );
          })}
          <button
            type="button"
            className="chip-add"
            data-testid={coding.code_ids.length === 0 ? `promote-code-${coding.coding_id}` : undefined}
            onClick={(e) => {
              e.stopPropagation();
              onOpenCodePicker(
                quotation.target,
                quotation.quotation_id,
                e.currentTarget.getBoundingClientRect(),
              );
            }}
          >
            {coding.code_ids.length === 0 ? "+ 添加编码" : "+ 编码"}
          </button>
        </div>

        <textarea
          ref={memoRef}
          className={`wc-memo${!memoFocused && memoDraft.trim() === "" ? " is-empty" : ""}${!memoFocused && !memoHoverExpanded && memoOverflowing ? " is-clamped" : ""}`}
          placeholder="写一条 Memo…"
          value={memoDraft}
          rows={1}
          title={!memoFocused && memoOverflowing ? "悬停片刻可临时展开，点击进入编辑" : undefined}
          onMouseEnter={() => {
            if (memoFocused || !memoOverflowing) return;
            if (memoHoverTimerRef.current !== null) {
              window.clearTimeout(memoHoverTimerRef.current);
            }
            memoHoverTimerRef.current = window.setTimeout(() => {
              memoHoverTimerRef.current = null;
              setMemoHoverExpanded(true);
            }, 420);
          }}
          onMouseLeave={() => {
            if (memoHoverTimerRef.current !== null) {
              window.clearTimeout(memoHoverTimerRef.current);
              memoHoverTimerRef.current = null;
            }
            setMemoHoverExpanded(false);
          }}
          onFocus={() => {
            if (memoHoverTimerRef.current !== null) {
              window.clearTimeout(memoHoverTimerRef.current);
              memoHoverTimerRef.current = null;
            }
            setMemoHoverExpanded(false);
            setMemoFocused(true);
          }}
          onChange={(e) => setMemoDraft(e.target.value)}
          onBlur={() => void commitMemo()}
        />

        {(memoFocused || memoDraft.trim() === "") && templates.length > 0 && (
          <div className="wc-templates">
            {templates.map((tpl, idx) => (
              <button
                key={idx}
                type="button"
                className="tpl-chip"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void appendTemplate(tpl)}
              >
                + {tpl}
              </button>
            ))}
          </div>
        )}

        {fieldEntries.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 4 }}>
            {fieldEntries.map(([k, v]) => (
              <span key={k} className="field-pill">
                <span>
                  {k}: {String(v)}
                </span>
                <button
                  type="button"
                  style={{ color: "var(--text-3)", fontSize: 10 }}
                  onClick={() => void removeField(k)}
                  aria-label={`删除字段 ${k}`}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}

        {addingField && (
          <form
            onSubmit={submitField}
            style={{ display: "flex", gap: 4, marginTop: 6 }}
            onClick={(e) => e.stopPropagation()}
          >
            <input
              className="flat-input"
              style={{ flex: "0 0 84px" }}
              placeholder="字段名"
              value={fieldKey}
              onChange={(e) => setFieldKey(e.target.value)}
              autoFocus
            />
            <input
              className="flat-input"
              placeholder="值"
              value={fieldVal}
              onChange={(e) => setFieldVal(e.target.value)}
            />
            <button type="submit" className="flat-btn primary">
              存
            </button>
            <button type="button" className="flat-btn" onClick={() => setAddingField(false)}>
              ×
            </button>
          </form>
        )}

        {addingExemplar && onAddExemplar && (
          <form
            data-testid={`exemplar-form-${quotation.quotation_id}`}
            onSubmit={async (e) => {
              e.preventDefault();
              const targetCode = exCodeId || coding.code_ids[0] || activeCodesList[0]?.code_id;
              if (!targetCode) return;
              await onAddExemplar(quotation.quotation_id, targetCode, exRole, exRationale.trim());
              setExRationale("");
              setAddingExemplar(false);
            }}
            style={{ display: "flex", flexDirection: "column", gap: 5, marginTop: 6, padding: 6, background: "var(--canvas)", border: "1px solid var(--hairline-soft)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", gap: 4 }}>
              <select
                className="flat-select"
                value={exCodeId || coding.code_ids[0] || activeCodesList[0]?.code_id || ""}
                onChange={(e) => setExCodeId(e.target.value)}
              >
                {activeCodesList.map((c) => (
                  <option key={c.code_id} value={c.code_id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <select
                className="flat-select"
                value={exRole}
                onChange={(e) => setExRole(e.target.value as ExemplarRole)}
              >
                <option value="typical">典型正例</option>
                <option value="atypical">非典型正例</option>
                <option value="close_but_no">边界反例</option>
              </select>
            </div>
            <input
              className="flat-input"
              placeholder="可选：为什么作为典型 / 非典型 / 边界反例…"
              value={exRationale}
              onChange={(e) => setExRationale(e.target.value)}
            />
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 4 }}>
              <button type="button" className="flat-btn" onClick={() => setAddingExemplar(false)}>
                取消
              </button>
              <button type="submit" className="flat-btn primary">
                存入代表案例
              </button>
            </div>
          </form>
        )}

        {splitting && onSplitQuotation && (quotation.target.kind === "text_span" || quotation.target.kind === "block_range" || quotation.target.kind === "multi_span") && (
          <form
            data-testid={`split-form-${quotation.quotation_id}`}
            onSubmit={async (e) => {
              e.preventDefault();
              if (splitBusy) return;
              setSplitBusy(true);
              try {
                if (quotation.target.kind === "text_span") {
                  if (validTextSplitOffsets.length === 0) return;
                  await onSplitQuotation(quotation.quotation_id, {
                    split_offset: activeSplitOffset,
                    coding_policy: splitPolicy,
                  });
                } else if (
                  (quotation.target.kind === "block_range" || quotation.target.kind === "multi_span") &&
                  splitBeforeBlockId
                ) {
                  await onSplitQuotation(quotation.quotation_id, {
                    ...(quotation.target.kind === "multi_span"
                      ? { split_before_segment_index: Number(splitBeforeBlockId) }
                      : { split_before_block_id: splitBeforeBlockId }),
                    coding_policy: splitPolicy,
                  });
                }
                setSplitting(false);
              } catch {
                // Error toast is already surfaced by parent handler; keep form open for adjustment
              } finally {
                setSplitBusy(false);
              }
            }}
            style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 6, padding: 7, background: "var(--canvas)", border: "1px solid var(--hairline-soft)" }}
            onClick={(e) => e.stopPropagation()}
          >
            {quotation.target.kind === "text_span" ? (
              <>
                <div style={{ fontSize: 11, color: "var(--text-2)", lineHeight: 1.5, wordBreak: "break-word" }}>
                  <span style={{ background: "rgba(95,125,90,0.16)", padding: "0 2px" }}>
                    {quotation.target.exact.slice(0, activeSplitOffset)}
                  </span>
                  <span style={{ color: "var(--c-red)", fontWeight: 700, padding: "0 2px" }}>|</span>
                  <span style={{ background: "rgba(70,106,148,0.16)", padding: "0 2px" }}>
                    {quotation.target.exact.slice(activeSplitOffset)}
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={Math.max(0, validTextSplitOffsets.length - 1)}
                  value={Math.min(splitIdx, Math.max(0, validTextSplitOffsets.length - 1))}
                  onChange={(e) => setSplitIdx(Number(e.target.value))}
                  data-testid={`split-offset-slider-${quotation.quotation_id}`}
                />
              </>
            ) : (
              <label style={{ fontSize: 11, color: "var(--text-2)", display: "flex", flexDirection: "column", gap: 3 }}>
                <span>从该块前拆开（右侧起块）：</span>
                <select
                  className="flat-select"
                  value={splitBeforeBlockId}
                  onChange={(e) => setSplitBeforeBlockId(e.target.value)}
                >
                  {(() => {
                    const target = quotation.target;
                    let candidates: string[] = [];
                    if (target.kind === "multi_span") {
                      return target.segments.slice(1).map((s, i) => (
                        <option key={i} value={i + 1}>#{i + 2} · {s.exact.slice(0, 32)}</option>
                      ));
                    } else if (target.kind === "block_range") {
                      const ids = Array.from(blockToTurn.keys());
                      const sIdx = ids.indexOf(target.start_block_id);
                      const eIdx = ids.indexOf(target.end_block_id);
                      candidates = sIdx >= 0 && eIdx > sIdx ? ids.slice(sIdx + 1, eIdx + 1) : [];
                    }
                    return candidates.map((bid) => (
                      <option key={bid} value={bid}>
                        #T{blockToTurn.get(bid)} · {bid}
                      </option>
                    ));
                  })()}
                </select>
              </label>
            )}
            <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
              <select
                className="flat-select"
                style={{ flex: 1 }}
                value={splitPolicy}
                onChange={(e) => setSplitPolicy(e.target.value as "duplicate" | "keep_left" | "keep_right")}
                data-testid={`split-policy-${quotation.quotation_id}`}
              >
                <option value="duplicate">两边都保留编码</option>
                <option value="keep_left">仅左半保留编码</option>
                <option value="keep_right">仅右半保留编码</option>
              </select>
              <button type="button" className="flat-btn" onClick={() => setSplitting(false)}>
                取消
              </button>
              <button type="submit" className="flat-btn primary" disabled={splitBusy} data-testid={`split-confirm-${quotation.quotation_id}`}>
                {splitBusy ? "拆分中…" : "确认拆分"}
              </button>
            </div>
          </form>
        )}

        <RegionThumbnail quote={quotation} />
        <div className="wc-foot">
          <span
            className="wc-excerpt-label"
            draggable
            onDragStart={(e) => {
              const firstBlockId =
                quotation.target.kind === "text_span" || quotation.target.kind === "pdf_region"
                  ? quotation.target.block_id
                  : quotation.target.kind === "multi_span"
                    ? quotation.target.segments[0]?.block_id
                    : quotation.target.kind === "block_range"
                      ? quotation.target.start_block_id
                      : undefined;
              const turnIdx = firstBlockId ? blockToTurn.get(firstBlockId) : undefined;
              e.dataTransfer.setData(
                "application/x-tracecraft-quotation",
                JSON.stringify({
                  source_id: quotation.source_id,
                  quotation_id: quotation.quotation_id,
                  ...(typeof turnIdx === "number" ? { turn_idx: turnIdx } : {}),
                }),
              );
              e.dataTransfer.effectAllowed = "copy";
            }}
            title={
              fullExcerptTooltip
                ? `${fullExcerptTooltip}\n（可拖入右栏 Agent 对话框引用该选段）`
                : "可拖入右栏 Agent 对话框引用该选段"
            }
          >
            {describeQuotationTarget(quotation.target, blockToTurn)}
          </span>
          <div ref={moreMenuRef} style={{ position: "relative", display: "inline-flex", alignItems: "center", gap: 4 }}>
            {onAddExemplar && activeCodesList.length > 0 && (
              <button
                type="button"
                className={`micro-btn${isExemplar ? " star-active" : ""}`}
                data-testid={`add-exemplar-btn-${quotation.quotation_id}`}
                data-is-exemplar={isExemplar ? "true" : "false"}
                title={
                  isExemplar
                    ? "已收藏为代表案例（点击可继续添加到其他编码）"
                    : "加入某个编码的代表案例（典型 / 非典型 / 边界反例）"
                }
                onClick={(e) => {
                  e.stopPropagation();
                  setMoreMenuPos(null);
                  setExCodeId(coding.code_ids[0] || activeCodesList[0]?.code_id || "");
                  setAddingExemplar((v) => !v);
                }}
              >
                {isExemplar ? "★ 已为案例" : "☆ 案例"}
              </button>
            )}
            <button
              type="button"
              className={`icon-menu-btn${moreOpen ? " active" : ""}`}
              data-testid={`note-more-btn-${quotation.quotation_id}`}
              title="更多操作（重框边界、拆分片段、复制引用、自定义字段、删除）"
              aria-label="更多批注操作"
              onClick={(e) => {
                e.stopPropagation();
                if (moreOpen) {
                  setMoreMenuPos(null);
                  return;
                }
                const rect = e.currentTarget.getBoundingClientRect();
                const right = Math.max(8, window.innerWidth - rect.right);
                const openDown = rect.bottom + 360 <= window.innerHeight || rect.top < window.innerHeight / 2;
                setMoreMenuPos(
                  openDown
                    ? { top: rect.bottom + 4, right }
                    : { bottom: Math.max(8, window.innerHeight - rect.top + 4), right },
                );
              }}
            >
              <DotsIcon size={12} />
            </button>
            {moreMenuPos && (
              <div
                className="dropdown-menu"
                style={{
                  position: "fixed",
                  top: moreMenuPos.top,
                  bottom: moreMenuPos.bottom,
                  right: moreMenuPos.right,
                  left: "auto",
                  zIndex: 80,
                  maxHeight: moreMenuPos.top != null ? window.innerHeight-moreMenuPos.top-10 : window.innerHeight-(moreMenuPos.bottom??0)-10, overflowY: "auto",
                }}
              >
                <EvidenceActions quote={quotation} coding={coding} menu close={()=>setMoreMenuPos(null)} />
                {onStartTrim && (quotation.target.kind === "text_span" || quotation.target.kind === "multi_span") && (
                  <button
                    type="button"
                    className="dropdown-item"
                    data-testid={`trim-quote-btn-${quotation.quotation_id}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setMoreMenuPos(null);
                      onStartTrim(quotation.quotation_id);
                    }}
                  >
                    重框选区边界
                  </button>
                )}
                {onSplitQuotation &&
                  ((quotation.target.kind === "text_span" && validTextSplitOffsets.length > 0) ||
                    (quotation.target.kind === "multi_span" && quotation.target.segments.length >= 2) ||
                    (quotation.target.kind === "block_range" &&
                      quotation.target.start_block_id !== quotation.target.end_block_id)) && (
                    <button
                      type="button"
                      className="dropdown-item"
                      data-testid={`split-btn-${quotation.quotation_id}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setMoreMenuPos(null);
                        if (quotation.target.kind === "text_span") {
                          setSplitIdx(Math.floor(validTextSplitOffsets.length / 2));
                        } else if (quotation.target.kind === "multi_span") {
                          if (quotation.target.segments[1]) {
                            setSplitBeforeBlockId("1");
                          }
                        } else if (quotation.target.kind === "block_range") {
                          const ids = Array.from(blockToTurn.keys());
                          const sIdx = ids.indexOf(quotation.target.start_block_id);
                          const eIdx = ids.indexOf(quotation.target.end_block_id);
                          if (sIdx >= 0 && eIdx > sIdx) setSplitBeforeBlockId(ids[sIdx + 1]);
                        }
                        setSplitting((v) => !v);
                      }}
                    >
                      拆分片段（一拆二）
                    </button>
                  )}
                {onInsertIntoMemo && (
                  <button
                    type="button"
                    className="dropdown-item"
                    data-testid={`insert-memo-btn-${quotation.quotation_id}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setMoreMenuPos(null);
                      onInsertIntoMemo(quotation.quotation_id);
                    }}
                  >
                    插入当前 Memo
                  </button>
                )}
                {onCopyRef && (
                  <button
                    type="button"
                    className="dropdown-item"
                    onClick={(e) => {
                      e.stopPropagation();
                      setMoreMenuPos(null);
                      onCopyRef(item);
                    }}
                  >
                    复制引用给外部代理
                  </button>
                )}
                <button
                  type="button"
                  className="dropdown-item"
                  onClick={(e) => {
                    e.stopPropagation();
                    setMoreMenuPos(null);
                    setAddingField((v) => !v);
                  }}
                >
                  + 自定义字段
                </button>
                <div className="dropdown-sep" />
                <button
                  type="button"
                  className="dropdown-item danger"
                  onClick={(e) => {
                    e.stopPropagation();
                    setMoreMenuPos(null);
                    void onDeleteCoding(coding.coding_id);
                  }}
                >
                  删除此批注
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  },
);

MarginNoteCard.displayName = "MarginNoteCard";

/* ==================== CLEAN AI SUGGESTION CARD (RULE 4) ==================== */

interface AiSuggestionCardProps {
  item: ResolvedStagingItem;
  codeMap: Map<string, CodeNode>;
  compact?: boolean;
  onApprove: (item: ResolvedStagingItem, anchorRect: DOMRect) => void;
  onReassign: (item: ResolvedStagingItem, anchorRect: DOMRect) => void;
  onDismiss: (item: ResolvedStagingItem, anchorRect: DOMRect) => void;
}

export const AiSuggestionCard: React.FC<AiSuggestionCardProps> = React.memo(
  ({ item, codeMap, compact, onApprove, onReassign, onDismiss }) => {
    const resolvedTitle = (() => {
      if (item.kind === "merge_conflict") return "快照合并冲突";
      if (item.kind === "criteria_proposal") return "新评测标准建议";
      if (item.kind === "exemplar_proposal") {
        const codeName =
          codeMap.get(item.code_id ?? item.suggested_code_id ?? "")?.name ??
          item.suggested_code_name ??
          "编码";
        const roleTxt =
          item.role === "typical"
            ? "典型正例"
            : item.role === "atypical"
              ? "非典型正例"
              : item.role === "close_but_no"
                ? "边界反例"
                : "代表案例";
        return `代表案例建议 · ${codeName} (${roleTxt})`;
      }
      if (item.suggested_code_id) {
        return codeMap.get(item.suggested_code_id)?.name ?? item.suggested_code_name ?? "建议编码";
      }
      return item.suggested_code_name ?? "AI 建议";
    })();

    return (
      <div
        className={compact ? "wc-note ai-margin-note" : "ai-card"}
        data-testid={`ai-card-${item.staging_id}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="ai-card-head">
          <div className="ai-card-title">
            <SparkleIcon size={12} />
            <span>{resolvedTitle}</span>
          </div>
          <div className="ai-btns">
            <button
              type="button"
              className="ai-btn accept"
              onClick={(e) => onApprove(item, e.currentTarget.getBoundingClientRect())}
            >
              采纳
            </button>
            {item.kind !== "criteria_proposal" && item.kind !== "merge_conflict" && (
              <button
                type="button"
                className="ai-btn"
                onClick={(e) => onReassign(item, e.currentTarget.getBoundingClientRect())}
              >
                改判
              </button>
            )}
            <button
              type="button"
              className="ai-btn"
              onClick={(e) => onDismiss(item, e.currentTarget.getBoundingClientRect())}
            >
              拒为噪音
            </button>
          </div>
        </div>
        {item.rationale && <div className="ai-card-rationale">{item.rationale}</div>}
      </div>
    );
  },
);

AiSuggestionCard.displayName = "AiSuggestionCard";

/* ==================== MEMOIZED BLOCK VIEW (LAZY FOLD + ON-DEMAND FULL BLOCK) ==================== */

interface BlockViewProps {
  block: SourceBlockPreviewDto;
  fullContentOverride?: string;
  loadingFull?: boolean;
  onLoadFullBlock: (blockId: string) => void;
  spanQuotations: ProjectedBlockSpan[];
  pendingSpan: TextSpanTarget[];
  activeQuotationId: string | null;
  codeLabelMode: CodeLabelDisplayMode;
  quotationMetaMap?: Map<string, QuotationHighlightMeta>;
  onDropCodeOnQuotation?: (
    quotationId: string,
    codeId: string,
    mode: "append" | "replace" | "remove",
    replaceCodeId?: string,
  ) => void;
  onDropCodeOnPending?: (codeId: string) => void;
  onResizeQuotation?: (quotationId: string, newTarget: TextSpanTarget) => Promise<void>;
  onResizingChange?: (resizing: boolean) => void;
  onClickQuotation: (qid: string, allQids?: string[], anchorRect?: DOMRect) => void;
  onClickQuotationBadge?: (qid: string, anchorRect: DOMRect) => void;
  expandedFoldIds: ReadonlySet<string>;
  onToggleFold: (blockId: string) => void;
}

const BlockView: React.FC<BlockViewProps> = React.memo(
  ({
    block,
    fullContentOverride,
    loadingFull,
    onLoadFullBlock,
    spanQuotations,
    pendingSpan,
    activeQuotationId,
    codeLabelMode,
    quotationMetaMap,
    onDropCodeOnQuotation,
    onDropCodeOnPending,
    onResizeQuotation,
    onResizingChange,
    onClickQuotation,
    onClickQuotationBadge,
    expandedFoldIds,
    onToggleFold,
  }) => {
    const content = fullContentOverride ?? block.content;
    const isTruncated = Boolean(block.content_truncated && fullContentOverride === undefined);
    const isExpanded = expandedFoldIds.has(block.block_id);

    const fallbackQuotations = useMemo(
      () =>
        spanQuotations.filter(
          (q) => q.target.kind === "text_span" && !q.anchor.matched,
        ),
      [spanQuotations],
    );

    if (block.kind === "meta") {
      if (block.meta_kind === "compaction") {
        return <div className="compact-sep">上下文压缩 · {content || "已折叠更早历史"}</div>;
      }
      if (block.meta_kind === "stop_reason" || block.meta_kind === "context_edit") {
        return <div className="compact-sep">{block.meta_kind} · {content}</div>;
      }
      return (
        <div className="fold-item">
          <button
            type="button"
            className="fold-btn"
            onClick={() => onToggleFold(block.block_id)}
          >
            <ChevronIcon open={isExpanded} size={10} />
            <span>元事件 ({block.meta_kind || "meta"})</span>
          </button>
          {isExpanded && (
            <pre
              className="fold-body mono"
              data-block-id={block.block_id}
            >
              {content}
            </pre>
          )}
        </div>
      );
    }

    if (block.kind === "thinking") {
      const tokLabel = formatTokens(block.think_tokens);
      return (
        <div className="fold-item">
          <button
            type="button"
            className="fold-btn"
            onClick={() => onToggleFold(block.block_id)}
          >
            <ChevronIcon open={isExpanded} size={10} />
            <span>思考过程{tokLabel ? ` · ${tokLabel}` : ""}</span>
          </button>
          {/* Performance iron rule: do NOT mount body DOM while collapsed */}
          {isExpanded && (
            <div className="fold-body" data-block-id={block.block_id}>
              {content}
            </div>
          )}
        </div>
      );
    }

    if (block.kind === "tool_call") {
      const argsText =
        block.tool_args !== undefined
          ? typeof block.tool_args === "string"
            ? block.tool_args
            : JSON.stringify(block.tool_args, null, 2)
          : content;
      return (
        <div className="fold-item">
          <button
            type="button"
            className="fold-btn"
            onClick={() => onToggleFold(block.block_id)}
          >
            <ChevronIcon open={isExpanded} size={10} />
            <span>调用工具 · {block.tool_name || "tool"}</span>
          </button>
          {isExpanded && (
            <pre className="fold-body mono" data-block-id={block.block_id}>
              {argsText}
            </pre>
          )}
        </div>
      );
    }

    if (block.kind === "tool_result") {
      const isErr = block.ok === false;
      const sizeStr =
        typeof block.content_length === "number" ? ` · ${formatBytes(block.content_length)}` : "";
      return (
        <div className="fold-item">
          <button
            type="button"
            className={`fold-btn${isErr ? " err" : ""}`}
            onClick={() => onToggleFold(block.block_id)}
            data-testid={`tool-toggle-${block.block_id}`}
          >
            <ChevronIcon open={isExpanded} size={10} />
            <span>
              工具结果 · {block.tool_name || "tool"}
              {isErr ? " · 报错" : ""}
              {isTruncated ? ` (预览${sizeStr})` : ""}
            </span>
          </button>
          {/* Performance iron rule: plain <pre>, unmounted when collapsed, on-demand full load */}
          {isExpanded && (
            <div className="fold-body mono" data-block-id={block.block_id} data-truncated={isTruncated ? "true" : "false"}>
              <pre style={{ margin: 0, whiteSpace: "pre-wrap", fontFamily: "inherit" }}>
                {content}
              </pre>
              {isTruncated && (
                <div className="trunc-bar">
                  <span>
                    当前显示头尾预览（原文 {formatBytes(block.content_length ?? content.length)}），划词标注前请先加载完整内容
                  </span>
                  <button
                    type="button"
                    className="flat-btn"
                    data-testid={`load-full-${block.block_id}`}
                    disabled={loadingFull}
                    onClick={() => onLoadFullBlock(block.block_id)}
                  >
                    {loadingFull ? "加载中…" : "查看完整"}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      );
    }

    // Scanned PDF page without extractable text layer
    if (block.fields?.has_text_layer === false) {
      const pageNum = typeof block.fields?.page_number === "number" ? block.fields.page_number : block.turn_idx;
      return (
        <div className="t-prose" data-block-id={block.block_id}>
          <div className="pdf-scanned-note" data-testid={`pdf-scanned-page-${pageNum}`}>
            第 {pageNum} 页无可选文字层（扫描页或纯图像页）—— 原件已归档，可点标题下「打开原件」查看。
          </div>
        </div>
      );
    }

    // Normal message prose block
    return (
      <div className="t-prose" data-block-id={block.block_id}>
        {fallbackQuotations.map((q) => (
          <div
            key={q.quotation_id}
            className="reanchor-warn"
            onClick={(e) => {
              e.stopPropagation();
              onClickQuotation(q.quotation_id);
            }}
          >
            <span>需重新定位：</span>
            <span>
              「{q.target.kind === "text_span" ? q.target.exact.slice(0, 40) : ""}」
            </span>
          </div>
        ))}
        <MarkdownText
          blockId={block.block_id}
          text={content}
          literal={typeof block.fields?.page_number === "number"}
          quotations={spanQuotations}
          pendingSpan={pendingSpan}
          activeQuotationId={activeQuotationId}
          codeLabelMode={codeLabelMode}
          quotationMetaMap={quotationMetaMap}
          onDropCodeOnQuotation={onDropCodeOnQuotation}
          onDropCodeOnPending={onDropCodeOnPending}
          onResizeQuotation={onResizeQuotation}
          onResizingChange={onResizingChange}
          onClickQuotation={onClickQuotation}
          onClickQuotationBadge={onClickQuotationBadge}
        />
      </div>
    );
  },
);

BlockView.displayName = "BlockView";

/* ==================== MEMOIZED TURN ROW ==================== */

interface TurnRowProps {
  idPrefix?: string;
  turn: TurnGroup;
  prevModel: string | null;
  isDocument?: boolean;
  focused: boolean;
  multiSelected: boolean;
  dimmed: boolean;
  scanAllMargin: boolean;
  alignedMargin?: boolean;
  aiEnabled: boolean;
  codeLabelMode?: CodeLabelDisplayMode;
  quotationMetaMap?: Map<string, QuotationHighlightMeta>;
  exemplarQuotationIds?: ReadonlySet<string>;
  annotations: TurnAnnotationItem[];
  pendingStaging: ResolvedStagingItem[];
  codeMap: Map<string, CodeNode>;
  blockToTurn: Map<string, number>;
  activeQuotationId: string | null;
  pendingSpan: TextSpanTarget | MultiSpanTarget | null;
  fullBlockCache: Record<string, string>;
  loadingBlockIds: ReadonlySet<string>;
  expandedFoldIds: ReadonlySet<string>;
  onToggleFold: (blockId: string) => void;
  onLoadFullBlock: (blockId: string) => void;
  onFocusTurn: (turnIdx: number) => void;
  onToggleMultiSelect: (turnIdx: number, shiftKey: boolean) => void;
  onClickQuotation: (qid: string, allQids?: string[], anchorRect?: DOMRect) => void;
  onClickQuotationBadge?: (qid: string, anchorRect: DOMRect) => void;
  onFocusMarginQuotation?: (qid: string) => void;
  onDropCodeOnQuotation?: (
    quotationId: string,
    codeId: string,
    mode: "append" | "replace" | "remove",
    replaceCodeId?: string,
  ) => void;
  onDropCodeOnPending?: (codeId: string) => void;
  onResizeQuotation?: (quotationId: string, newTarget: TextSpanTarget) => Promise<void>;
  onResizingChange?: (resizing: boolean) => void;
  onHoverTurn?: (turnIdx: number | null) => void;
  onInsertIntoMemo?: (quotationId: string) => void;
  onStartTrim?: (quotationId: string) => void;
  onSplitQuotation?: (quotationId: string, input: SplitQuotationInput) => Promise<void>;
  onAddExemplar?: (quotationId: string, codeId: string, role: ExemplarRole, rationale: string) => Promise<void>;
  appendMarker?: { added_at: string; added_blocks: number } | null;
  onOpenCodePicker: (target: QuotationTarget, existingQuotationId: string | null, anchorRect: DOMRect) => void;
  onUpdateCoding: (
    coding: Coding,
    patch: { code_ids?: string[]; memo?: string; fields?: OpenFields },
  ) => Promise<void>;
  onDeleteCoding: (codingId: string) => Promise<void>;
  onApproveStaging: (item: ResolvedStagingItem, anchorRect: DOMRect) => void;
  onReassignStaging: (item: ResolvedStagingItem, anchorRect: DOMRect) => void;
  onDismissStaging: (item: ResolvedStagingItem, anchorRect: DOMRect) => void;
  onCopyTurnRef?: (turn: TurnGroup) => void;
  onCopyQuotationRef?: (item: TurnAnnotationItem) => void;
}

export const TurnRow: React.FC<TurnRowProps> = React.memo(
  ({
    idPrefix = "",
    turn,
    prevModel,
    isDocument = false,
    focused,
    multiSelected,
    dimmed,
    scanAllMargin,
    alignedMargin = false,
    aiEnabled,
    codeLabelMode = "none",
    quotationMetaMap,
    exemplarQuotationIds,
    annotations,
    pendingStaging,
    codeMap,
    blockToTurn,
    activeQuotationId,
    pendingSpan,
    fullBlockCache,
    loadingBlockIds,
    expandedFoldIds,
    onToggleFold,
    onLoadFullBlock,
    onFocusTurn,
    onToggleMultiSelect,
    onClickQuotation,
    onClickQuotationBadge,
    onFocusMarginQuotation,
    onDropCodeOnQuotation,
    onDropCodeOnPending,
    onResizeQuotation,
    onResizingChange,
    onHoverTurn,
    onInsertIntoMemo,
    onStartTrim,
    onSplitQuotation,
    onAddExemplar,
    appendMarker,
    onOpenCodePicker,
    onUpdateCoding,
    onDeleteCoding,
    onApproveStaging,
    onReassignStaging,
    onDismissStaging,
    onCopyTurnRef,
    onCopyQuotationRef,
  }) => {
    const isUser = !isDocument && turn.role === "user";
    const durStr = formatDuration(turn.duration_ms);
    const tokStr = formatTokens(
      turn.output_tokens ?? turn.think_tokens,
    );
    const showModel = !isDocument && Boolean(turn.model && turn.model !== prevModel);
    const metaParts = [showModel ? turn.model : null, durStr, tokStr].filter(Boolean);

    // Anchor margin cards & inline chips ONLY on each quotation's first turn (prevents duplicate cards on multi_span / block_range!)
    const cardAnnotations = useMemo(
      () =>
        annotations.filter(
          (a) => targetFirstTurn(a.quotation.target, blockToTurn) === turn.turn_idx,
        ),
      [annotations, blockToTurn, turn.turn_idx],
    );
    // Only show footer chips for whole-turn/block_range codings (text_span & multi_span already render inline highlights + badges & right-rail cards!)
    const inlineAnnotations = useMemo(
      () => cardAnnotations.filter((a) => a.quotation.target.kind === "block_range"),
      [cardAnnotations],
    );

    // Word-Comment-style vertical alignment for scanAllMargin mode
    const turnMainRef = useRef<HTMLDivElement | null>(null);
    const marginCardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
    const [marginLayout, setMarginLayout] = useState<{
      tops: Record<string, number>;
      minHeight: number;
    }>({ tops: {}, minHeight: 0 });

    const marginVisibleAi = useMemo(
      () => (aiEnabled ? pendingStaging : []),
      [aiEnabled, pendingStaging],
    );

    useLayoutEffect(() => {
      if (
        !scanAllMargin ||
        !alignedMargin ||
        (cardAnnotations.length === 0 && marginVisibleAi.length === 0)
      ) {
        setMarginLayout((prev) =>
          prev.minHeight === 0 && Object.keys(prev.tops).length === 0
            ? prev
            : { tops: {}, minHeight: 0 },
        );
        return;
      }
      const mainEl = turnMainRef.current;
      if (!mainEl) return;

      const recompute = () => {
        const mainTop = mainEl.getBoundingClientRect().top;
        const marks = Array.from(mainEl.querySelectorAll<HTMLElement>("mark[data-qids], mark[data-qid]"));
        const findMarkTop = (qid: string): number => {
          for (const m of marks) {
            const qidsAttr = m.dataset.qids;
            if (qidsAttr && qidsAttr.split(",").includes(qid)) {
              return Math.max(0, m.getBoundingClientRect().top - mainTop);
            }
            if (m.dataset.qid === qid) {
              return Math.max(0, m.getBoundingClientRect().top - mainTop);
            }
          }
          return 0;
        };

        const entries: Array<{ key: string; rawTop: number; order: number }> = [];
        cardAnnotations.forEach((ann, idx) => {
          entries.push({
            key: `c:${ann.coding.coding_id}`,
            rawTop:
              ann.quotation.target.kind === "text_span" || ann.quotation.target.kind === "multi_span"
                ? findMarkTop(ann.quotation.quotation_id)
                : 0,
            order: idx,
          });
        });
        marginVisibleAi.forEach((st, idx) => {
          entries.push({
            key: `ai:${st.staging_id}`,
            rawTop: 0,
            order: cardAnnotations.length + idx,
          });
        });

        entries.sort((a, b) => a.rawTop - b.rawTop || a.order - b.order);

        const nextTops: Record<string, number> = {};
        let cursor = 0;
        for (const entry of entries) {
          const top = Math.max(entry.rawTop, cursor);
          const cardEl = marginCardRefs.current.get(entry.key);
          const h = cardEl ? cardEl.offsetHeight : 92;
          nextTops[entry.key] = Math.round(top);
          cursor = top + h + 8;
        }
        const nextMinHeight = Math.ceil(cursor);

        setMarginLayout((prev) => {
          if (Math.abs(prev.minHeight - nextMinHeight) >= 1) {
            return { tops: nextTops, minHeight: nextMinHeight };
          }
          const prevKeys = Object.keys(prev.tops);
          const nextKeys = Object.keys(nextTops);
          if (prevKeys.length !== nextKeys.length) {
            return { tops: nextTops, minHeight: nextMinHeight };
          }
          for (const k of nextKeys) {
            if (Math.abs((prev.tops[k] ?? -999) - nextTops[k]) >= 1) {
              return { tops: nextTops, minHeight: nextMinHeight };
            }
          }
          return prev;
        });
      };

      recompute();
      const ro = new ResizeObserver(() => recompute());
      ro.observe(mainEl);
      for (const el of marginCardRefs.current.values()) {
        ro.observe(el);
      }
      return () => ro.disconnect();
    }, [scanAllMargin, alignedMargin, cardAnnotations, marginVisibleAi, codeLabelMode, expandedFoldIds, fullBlockCache]);

    const handleCodeThisTurn = (e: React.MouseEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      const firstId = turn.blocks[0].block_id;
      const lastId = turn.blocks[turn.blocks.length - 1].block_id;
      const existing = annotations.find(
        (a) =>
          a.quotation.target.kind === "block_range" &&
          a.quotation.target.start_block_id === firstId &&
          a.quotation.target.end_block_id === lastId,
      );
      onOpenCodePicker(
        { kind: "block_range", start_block_id: firstId, end_block_id: lastId },
        existing?.quotation.quotation_id ?? null,
        e.currentTarget.getBoundingClientRect(),
      );
    };

    const appendTimeLabel = useMemo(() => {
      if (!appendMarker) return "";
      const d = new Date(appendMarker.added_at);
      if (Number.isNaN(d.getTime())) return "";
      const pad = (n: number) => String(n).padStart(2, "0");
      return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }, [appendMarker]);

    const pageNumber =
      typeof turn.primaryBlock.fields?.page_number === "number"
        ? turn.primaryBlock.fields.page_number
        : null;
    const unitLabel =
      pageNumber !== null
        ? `p.${pageNumber}`
        : isDocument
          ? `§${turn.turn_idx}`
          : `${roleLabel(turn.role)} #${turn.turn_idx}`;

    return (
      <>
        {appendMarker && (
          <div className="append-sep" data-testid={`append-divider-turn-${turn.turn_idx}`}>
            <span>
              以下为续聊新增 {appendMarker.added_blocks} 个片段
              {appendTimeLabel ? ` · ${appendTimeLabel}` : ""}
            </span>
          </div>
        )}
        <div
          id={`${idPrefix}turn-${turn.turn_idx}`}
          data-turn-idx={turn.turn_idx}
          className={`turn-row${dimmed ? " dimmed" : ""}${isDocument ? " doc-turn" : ""}${scanAllMargin && alignedMargin ? " aligned-margin" : ""}`}
        >
        <div
          ref={turnMainRef}
          className={`turn-main${isUser ? " role-user" : ""}${focused ? " focused" : ""}${multiSelected ? " multi-sel" : ""}`}
          onClick={() => onFocusTurn(turn.turn_idx)}
        >
          {/* Rule 1: Multi-select checkbox floats in left gutter so role & prose share exact x-axis */}
          <input
            type="checkbox"
            className="t-chk-gutter"
            aria-label={pageNumber !== null ? `选择第 ${pageNumber} 页` : isDocument ? `选择段落 §${turn.turn_idx}` : `选择轮次 #${turn.turn_idx}`}
            checked={multiSelected}
            onChange={() => {}}
            onClick={(e) => {
              e.stopPropagation();
              onToggleMultiSelect(turn.turn_idx, e.shiftKey);
            }}
          />

          <div className="t-head">
            <div className="t-head-l">
              <span className={`t-role${isUser ? " user" : ""}${isDocument ? " doc-sec" : ""}`}>
                {unitLabel}
              </span>
              {/* Rule 3: Local focus cue placed right after role so left edge NEVER jitters */}
              {focused && (
                <span className="focus-cue" aria-label="当前聚焦" title={isDocument ? "当前聚焦段落" : "当前聚焦轮次"}>
                  <FocusMarkerIcon size={9} />
                </span>
              )}
            </div>

            {/* Rule 1: Duration / token telemetry aligned cleanly on the RIGHT */}
            <div className="t-head-r">
              {metaParts.length > 0 && <span className="t-meta">{metaParts.join(" · ")}</span>}
              <div className="t-ops">
                {onCopyTurnRef && (
                  <button
                    type="button"
                    className="t-op"
                    title="复制当前定位给外部代理"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCopyTurnRef(turn);
                    }}
                  >
                    复制引用
                  </button>
                )}
                <button type="button" className="t-op" onClick={handleCodeThisTurn}>
                  + 编码
                </button>
              </div>
            </div>
          </div>

          {turn.blocks.map((blk) => {
            const spanQs: ProjectedBlockSpan[] = [];
            for (const a of annotations) {
              const q = a.quotation;
              if (q.target.kind === "text_span" && q.target.block_id === blk.block_id) {
                spanQs.push({
                  quotation_id: q.quotation_id,
                  target: q.target,
                  anchor: q.anchor,
                  showEndingBadges: true,
                  disableResize: false,
                });
              } else if (q.target.kind === "multi_span") {
                const { segments } = q.target;
                segments.forEach((segment, i) => {
                  if (segment.block_id !== blk.block_id) return;
                  spanQs.push({
                    quotation_id: q.quotation_id, target: segment, anchor: q.segment_anchors?.[i] ?? q.anchor,
                    showEndingBadges: i === segments.length - 1, disableResize: true,
                  });
                });
              }
            }
            const blockPending = (pendingSpan?.kind === "multi_span" ? pendingSpan.segments : pendingSpan ? [pendingSpan] : [])
              .filter(s => s.block_id === blk.block_id);
            return (
              <BlockView
                key={blk.block_id}
                block={blk}
                fullContentOverride={fullBlockCache[blk.block_id]}
                loadingFull={loadingBlockIds.has(blk.block_id)}
                onLoadFullBlock={onLoadFullBlock}
                spanQuotations={spanQs}
                pendingSpan={blockPending}
                activeQuotationId={activeQuotationId}
                codeLabelMode={codeLabelMode}
                quotationMetaMap={quotationMetaMap}
                onDropCodeOnQuotation={onDropCodeOnQuotation}
                onDropCodeOnPending={onDropCodeOnPending}
                onResizeQuotation={onResizeQuotation}
                onResizingChange={onResizingChange}
                onClickQuotation={onClickQuotation}
                onClickQuotationBadge={onClickQuotationBadge}
                expandedFoldIds={expandedFoldIds}
                onToggleFold={onToggleFold}
              />
            );
          })}

          {/* Option 3 compact inline chips + AI suggestions when Scan-All Margin is OFF */}
          {!scanAllMargin && inlineAnnotations.length > 0 && (
            <div className="inline-footer">
              {inlineAnnotations.map(({ quotation, coding }) =>
                coding.code_ids.length === 0 ? (
                  <span
                    key={`${coding.coding_id}-uncoded`}
                    className="uncoded-pill"
                    data-testid={`inline-uncoded-${quotation.quotation_id}`}
                    title={coding.memo || "仅 Memo，点击编辑或添加编码"}
                    onClick={(e) => {
                      e.stopPropagation();
                      const rect = e.currentTarget.getBoundingClientRect();
                      if (onClickQuotationBadge) {
                        onClickQuotationBadge(quotation.quotation_id, rect);
                      } else {
                        onOpenCodePicker(quotation.target, quotation.quotation_id, rect);
                      }
                    }}
                  >
                    <span>Memo{coding.memo ? ` · ${coding.memo.slice(0, 18)}` : ""}</span>
                    <button
                      type="button"
                      className="rm"
                      aria-label="删除本段 Memo"
                      title="删除本段标注"
                      onClick={(e) => {
                        e.stopPropagation();
                        void onDeleteCoding(coding.coding_id);
                      }}
                    >
                      ×
                    </button>
                  </span>
                ) : (
                  coding.code_ids.map((cid) => {
                    const node = codeMap.get(cid);
                    return (
                      <span
                        key={`${coding.coding_id}-${cid}`}
                        className="chip"
                        data-testid={`inline-chip-${quotation.quotation_id}-${cid}`}
                        title={
                          (coding.memo || node?.memo || node?.definition || node?.name || cid) +
                          "（点击编辑编码或 Memo · 拖入编码到此标签可替换）"
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          const rect = e.currentTarget.getBoundingClientRect();
                          if (onClickQuotationBadge) {
                            onClickQuotationBadge(quotation.quotation_id, rect);
                          } else {
                            onOpenCodePicker(quotation.target, quotation.quotation_id, rect);
                          }
                        }}
                        onDragOver={(e) => {
                          if (!onDropCodeOnQuotation) return;
                          if (!e.dataTransfer.types.includes("application/x-tracecraft-code")) return;
                          e.preventDefault();
                          e.stopPropagation();
                          e.dataTransfer.dropEffect = "move";
                        }}
                        onDrop={(e) => {
                          if (!onDropCodeOnQuotation) return;
                          const droppedId =
                            e.dataTransfer.getData("application/x-tracecraft-code") ||
                            (e.dataTransfer.getData("text/plain").trim().startsWith("code_")
                              ? e.dataTransfer.getData("text/plain").trim()
                              : "");
                          if (!droppedId) return;
                          e.preventDefault();
                          e.stopPropagation();
                          onDropCodeOnQuotation(
                            quotation.quotation_id,
                            droppedId,
                            e.shiftKey ? "remove" : "replace",
                            e.shiftKey ? undefined : cid,
                          );
                        }}
                      >
                        <span
                          className="code-dot"
                          style={{ background: node?.color || "var(--steel)" }}
                        />
                        <span>{node?.name ?? cid}</span>
                        <button
                          type="button"
                          className="rm"
                          data-testid={`inline-chip-rm-${quotation.quotation_id}-${cid}`}
                          aria-label={`移除编码 ${node?.name ?? cid}`}
                          title={`移除编码「${node?.name ?? cid}」`}
                          onClick={(e) => {
                            e.stopPropagation();
                            const next = coding.code_ids.filter((id) => id !== cid);
                            if (next.length === 0 && !coding.memo.trim()) {
                              void onDeleteCoding(coding.coding_id);
                            } else {
                              void onUpdateCoding(coding, { code_ids: next });
                            }
                          }}
                        >
                          ×
                        </button>
                      </span>
                    );
                  })
                ),
              )}
            </div>
          )}

          {!scanAllMargin &&
            aiEnabled &&
            pendingStaging.map((st) => (
              <AiSuggestionCard
                key={st.staging_id}
                item={st}
                codeMap={codeMap}
                onApprove={onApproveStaging}
                onReassign={onReassignStaging}
                onDismiss={onDismissStaging}
              />
            ))}
        </div>

        {/* Option 1 Scan-All Word-Comment Margin Column (aligned when in 2-col layout) */}
        {scanAllMargin && (
          <div
            className={`margin-track${alignedMargin ? " aligned" : ""}`}
            data-testid={`margin-turn-${turn.turn_idx}`}
            style={
              alignedMargin && marginLayout.minHeight > 0
                ? { minHeight: marginLayout.minHeight }
                : undefined
            }
          >
            {cardAnnotations.map((ann) => {
              const k = `c:${ann.coding.coding_id}`;
              const top = alignedMargin ? marginLayout.tops[k] : undefined;
              return (
                <div
                  key={ann.coding.coding_id}
                  ref={(el) => {
                    if (el) marginCardRefs.current.set(k, el);
                    else marginCardRefs.current.delete(k);
                  }}
                  className="margin-aligned-slot"
                  style={top !== undefined ? { position: "absolute", top, left: 0, right: 0 } : undefined}
                >
                  <MarginNoteCard
                    item={ann}
                    codeMap={codeMap}
                    blockToTurn={blockToTurn}
                    activeQuotationId={activeQuotationId}
                    isExemplar={exemplarQuotationIds?.has(ann.quotation.quotation_id)}
                    onFocusQuotation={onFocusMarginQuotation ?? onClickQuotation}
                    onUpdateCoding={onUpdateCoding}
                    onDeleteCoding={onDeleteCoding}
                    onCopyRef={onCopyQuotationRef}
                    onStartTrim={onStartTrim}
                    onSplitQuotation={onSplitQuotation}
                    onAddExemplar={onAddExemplar}
                    onInsertIntoMemo={onInsertIntoMemo}
                    onHoverTurn={onHoverTurn}
                    onDropCodeOnQuotation={onDropCodeOnQuotation}
                    onOpenCodePicker={onOpenCodePicker}
                  />
                </div>
              );
            })}
            {aiEnabled &&
              pendingStaging.map((st) => {
                const k = `ai:${st.staging_id}`;
                const top = alignedMargin ? marginLayout.tops[k] : undefined;
                return (
                  <div
                    key={st.staging_id}
                    ref={(el) => {
                      if (el) marginCardRefs.current.set(k, el);
                      else marginCardRefs.current.delete(k);
                    }}
                    className="margin-aligned-slot"
                    style={top !== undefined ? { position: "absolute", top, left: 0, right: 0 } : undefined}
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
                );
              })}
          </div>
        )}
        </div>
      </>
    );
  },
);

TurnRow.displayName = "TurnRow";

/* ==================== DOCUMENT HEADER (LEVEL-1 WHOLE SOURCE) ==================== */

interface DocHeaderProps {
  meta: SourceMeta;
  evalMode?: boolean;
  outlierFlags: OutlierFlag[];
  needsDriftRereview: boolean;
  wholeSourceAnnotations: TurnAnnotationItem[];
  codeMap: Map<string, CodeNode>;
  onUpdateVerdict: (verdict: BinaryVerdict | null) => Promise<void>;
  onOpenWholeCodePicker: (existingQuotationId: string | null, anchorRect: DOMRect) => void;
  onClickQuotation: (qid: string) => void;
  onUpdateCoding: (
    coding: Coding,
    patch: { code_ids?: string[]; memo?: string; fields?: OpenFields },
  ) => Promise<void>;
  onCopySourceRef?: () => void;
  onOpenOriginal?: () => void;
  onCheckSourceUpdate?: () => void;
  checkingUpdate?: boolean;
  canResegment?: boolean;
  onForkResegment?: () => void;
  resegmenting?: boolean;
}

export const DocHeader: React.FC<DocHeaderProps> = React.memo(
  ({
    meta,
    evalMode = false,
    outlierFlags,
    needsDriftRereview,
    wholeSourceAnnotations,
    codeMap,
    onUpdateVerdict,
    onOpenWholeCodePicker,
    onClickQuotation,
    onUpdateCoding,
    onCopySourceRef,
    onOpenOriginal,
    onCheckSourceUpdate,
    checkingUpdate,
    canResegment,
    onForkResegment,
    resegmenting,
  }) => {
    const primaryWhole = wholeSourceAnnotations[0] ?? null;
    const hasOriginalSourcePath = Boolean(meta.raw_ref?.original_path || meta.raw_ref?.path);
    const isDoc = isDocumentSource(meta);
    const [opsHidden, setOpsHidden] = useState(false);
    const [opsHover, setOpsHover] = useState(false);
    const [opsTick, setOpsTick] = useState(0);
    const revealTimerRef = useRef<number | null>(null);

    React.useEffect(() => {
      setOpsHidden(false);
      setOpsTick((n) => n + 1);
    }, [meta.source_id]);

    React.useEffect(() => {
      if (opsHidden || opsHover || checkingUpdate) return;
      const timer = window.setTimeout(() => setOpsHidden(true), 30_000);
      return () => window.clearTimeout(timer);
    }, [opsHidden, opsHover, checkingUpdate, opsTick]);

    React.useEffect(() => {
      return () => {
        if (revealTimerRef.current) window.clearTimeout(revealTimerRef.current);
      };
    }, []);

    return (
      <header className="doc-head">
        <div className="doc-kicker">
          <span>{meta.harness}</span>
          {!isDoc && meta.primary_model && <span>· {meta.primary_model}</span>}
          <span>· {meta.turn_count} {meta.harness === "pdf" ? "页" : isDoc ? "段" : "轮"}</span>
          {meta.source_truncated && (
            <span className="warn-pill" title="原始导入文件本身已截断">
              源日志有截断
            </span>
          )}
          {outlierFlags.map((flag, i) => (
            <span key={i} className="outlier-pill" title={`超过项目 P90 基线 (${flag.p90_threshold})`}>
              {flag.label}
            </span>
          ))}
          {needsDriftRereview && (
            <span className="drift-pill" title="该材料关联的编码曾拆分或漂移，建议复核">
              含待复核编码
            </span>
          )}
        </div>

        <div className="doc-title-row">
          <h1 className="doc-title">{meta.title}</h1>
          {evalMode && (
            <div className="verdict-group" aria-label="整条轨迹判定">
              <button
                type="button"
                className={`thumb-btn${meta.verdict === "pass" ? " up-on" : ""}`}
                onClick={() => void onUpdateVerdict(meta.verdict === "pass" ? null : "pass")}
                title="整条通过 (Pass)"
              >
                <ThumbUpIcon size={12} />
                <span>Pass</span>
              </button>
              <button
                type="button"
                className={`thumb-btn${meta.verdict === "fail" ? " dn-on" : ""}`}
                onClick={() => void onUpdateVerdict(meta.verdict === "fail" ? null : "fail")}
                title="整条失败 (Fail)"
              >
                <ThumbDownIcon size={12} />
                <span>Fail</span>
              </button>
            </div>
          )}
        </div>

        <div
          className="doc-tags-line"
          onMouseEnter={() => setOpsHover(true)}
          onMouseLeave={() => {
            setOpsHover(false);
            if (revealTimerRef.current) {
              window.clearTimeout(revealTimerRef.current);
              revealTimerRef.current = null;
            }
          }}
        >
          {wholeSourceAnnotations.map(({ quotation, coding }) =>
            coding.code_ids.map((cid) => {
              const node = codeMap.get(cid);
              return (
                <span
                  key={`${coding.coding_id}-${cid}`}
                  className="chip"
                  title={(coding.memo || node?.memo || node?.definition || node?.name || cid) + "（点击编辑编码或 Memo）"}
                  onClick={(e) => {
                    e.stopPropagation();
                    onClickQuotation(quotation.quotation_id);
                    onOpenWholeCodePicker(quotation.quotation_id, e.currentTarget.getBoundingClientRect());
                  }}
                >
                  <span className="code-dot" style={{ background: node?.color || "var(--steel)" }} />
                  <span>{node?.name ?? cid}</span>
                  <button
                    type="button"
                    className="rm"
                    aria-label="移除整篇编码"
                    onClick={(e) => {
                      e.stopPropagation();
                      const next = coding.code_ids.filter((id) => id !== cid);
                      void onUpdateCoding(coding, { code_ids: next });
                    }}
                  >
                    ×
                  </button>
                </span>
              );
            }),
          )}
          {opsHidden ? (
            <button
              type="button"
              className="chip-add doc-ops-reveal"
              data-testid="doc-ops-reveal-btn"
              title="展开整篇操作（+ 编码 / 复制给代理 / 检查更新）"
              onMouseEnter={() => {
                if (revealTimerRef.current) window.clearTimeout(revealTimerRef.current);
                revealTimerRef.current = window.setTimeout(() => {
                  setOpsHidden(false);
                  setOpsTick((n) => n + 1);
                }, 300);
              }}
              onClick={(e) => {
                e.stopPropagation();
                setOpsHidden(false);
                setOpsTick((n) => n + 1);
              }}
            >
              ⋯
            </button>
          ) : (
            <>
              <button
                type="button"
                className="chip-add"
                data-testid="whole-source-code-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  setOpsTick((n) => n + 1);
                  onOpenWholeCodePicker(
                    primaryWhole?.quotation.quotation_id ?? null,
                    e.currentTarget.getBoundingClientRect(),
                  );
                }}
              >
                {isDoc ? "+ 整篇编码" : "+ 整条编码"}
              </button>
              {onOpenOriginal && meta.raw_ref?.archived_path && (
                <button
                  type="button"
                  className="chip-add"
                  data-testid="open-original-file-btn"
                  title="查看已归档的原始文件（DOCX / PDF / 原稿）"
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpsTick((n) => n + 1);
                    onOpenOriginal();
                  }}
                >
                  打开原件
                </button>
              )}
              {onCopySourceRef && (
                <button
                  type="button"
                  className="chip-add"
                  data-testid="copy-source-ref-btn"
                  title="复制此定位锚点，直接粘贴给任意外部代理"
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpsTick((n) => n + 1);
                    onCopySourceRef();
                  }}
                >
                  复制给代理
                </button>
              )}
              {onCheckSourceUpdate && hasOriginalSourcePath && (
                <button
                  type="button"
                  className="chip-add"
                  data-testid="check-source-update-btn"
                  disabled={checkingUpdate}
                  title="检查原文件是否有续聊新增轮次或改写"
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpsTick((n) => n + 1);
                    onCheckSourceUpdate();
                  }}
                >
                  {checkingUpdate ? "检查中…" : "检查更新"}
                </button>
              )}
              {isDoc && canResegment && onForkResegment && (
                <button
                  type="button"
                  className="chip-add"
                  data-testid="resegment-doc-btn"
                  disabled={resegmenting}
                  title="按自然段落规则重新切分并无损迁移已有编码与 Memo 链接（自动快照备份，旧版移入回收站）"
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpsTick((n) => n + 1);
                    onForkResegment();
                  }}
                >
                  {resegmenting ? "分段迁移中…" : "按新规则分段（保留编码）"}
                </button>
              )}
            </>
          )}
        </div>
      </header>
    );
  },
);

DocHeader.displayName = "DocHeader";
