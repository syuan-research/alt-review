import React, { useMemo, useState } from "react";
import type {
  AnchoredQuotationDto,
  BinaryVerdict,
  CodeNode,
  Coding,
  ExemplarRole,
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
import { MarkdownText } from "./MarkdownText.js";
import {
  describeQuotationTarget,
  formatBytes,
  formatDuration,
  formatTokens,
  roleLabel,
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
  onOpenCodePicker: (target: QuotationTarget, existingQuotationId: string, anchorRect: DOMRect) => void;
}

export const MarginNoteCard: React.FC<InlineNoteCardProps> = React.memo(
  ({
    item,
    codeMap,
    blockToTurn,
    activeQuotationId,
    onFocusQuotation,
    onUpdateCoding,
    onDeleteCoding,
    onCopyRef,
    onStartTrim,
    onSplitQuotation,
    onAddExemplar,
    onOpenCodePicker,
  }) => {
    const { quotation, coding } = item;
    const [memoDraft, setMemoDraft] = useState(coding.memo);
    const [memoFocused, setMemoFocused] = useState(false);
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
    const [moreOpen, setMoreOpen] = useState(false);
    const moreMenuRef = React.useRef<HTMLDivElement | null>(null);
    React.useEffect(() => {
      if (!moreOpen) return;
      const onDown = (e: MouseEvent) => {
        if (!moreMenuRef.current?.contains(e.target as Node)) setMoreOpen(false);
      };
      const onKey = (e: KeyboardEvent) => {
        if (e.key === "Escape") setMoreOpen(false);
      };
      document.addEventListener("mousedown", onDown);
      document.addEventListener("keydown", onKey);
      return () => {
        document.removeEventListener("mousedown", onDown);
        document.removeEventListener("keydown", onKey);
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
      () => Array.from(codeMap.values()).filter((c) => !c.merged_into),
      [codeMap],
    );

    // Keep memo draft synced if backend refreshes externally while not actively typing
    React.useEffect(() => {
      if (!memoFocused) setMemoDraft(coding.memo);
    }, [coding.memo, memoFocused]);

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

    return (
      <div
        className={`wc-note${activeQuotationId === quotation.quotation_id ? " active-note" : ""}`}
        onClick={(e) => {
          e.stopPropagation();
          onFocusQuotation(quotation.quotation_id);
        }}
      >
        <div className="wc-chips">
          {coding.code_ids.length === 0 && (
            <span className="uncoded-pill" data-testid={`uncoded-note-badge-${coding.coding_id}`}>
              未编码短注
            </span>
          )}
          {coding.code_ids.map((cid) => {
            const node = codeMap.get(cid);
            return (
              <span key={cid} className="chip" title={node?.definition || undefined}>
                <span className="code-dot" style={{ background: node?.color || "var(--steel)" }} />
                <span>{node?.name ?? cid}</span>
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
            {coding.code_ids.length === 0 ? "升格为编码" : "+ 码"}
          </button>
        </div>

        <textarea
          className="wc-memo"
          placeholder="记录批注备忘…"
          value={memoDraft}
          rows={memoDraft.length > 54 ? 3 : 2}
          onFocus={() => setMemoFocused(true)}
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
            style={{ display: "flex", flexDirection: "column", gap: 5, marginTop: 6, padding: 6, borderRadius: 4, background: "var(--canvas)", border: "1px solid var(--hairline-soft)" }}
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
                <option value="close_but_no">擦边反例</option>
              </select>
            </div>
            <input
              className="flat-input"
              placeholder="可选：为什么作为典型 / 非典型 / 擦边反例…"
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

        {splitting && onSplitQuotation && (quotation.target.kind === "text_span" || quotation.target.kind === "block_range") && (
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
                } else if (quotation.target.kind === "block_range" && splitBeforeBlockId) {
                  await onSplitQuotation(quotation.quotation_id, {
                    split_before_block_id: splitBeforeBlockId,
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
            style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 6, padding: 7, borderRadius: 4, background: "var(--canvas)", border: "1px solid var(--hairline-soft)" }}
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
                    const ids = Array.from(blockToTurn.keys());
                    const sIdx = ids.indexOf(target.start_block_id);
                    const eIdx = ids.indexOf(target.end_block_id);
                    const candidates = sIdx >= 0 && eIdx > sIdx ? ids.slice(sIdx + 1, eIdx + 1) : [];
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

        <div className="wc-foot">
          <span>{describeQuotationTarget(quotation.target, blockToTurn)}</span>
          <div ref={moreMenuRef} style={{ position: "relative", display: "inline-flex", alignItems: "center", gap: 4 }}>
            {onAddExemplar && activeCodesList.length > 0 && (
              <button
                type="button"
                className="micro-btn"
                data-testid={`add-exemplar-btn-${quotation.quotation_id}`}
                title="加入某个编码的代表案例（典型 / 非典型 / 擦边反例）"
                onClick={(e) => {
                  e.stopPropagation();
                  setMoreOpen(false);
                  setExCodeId(coding.code_ids[0] || activeCodesList[0]?.code_id || "");
                  setAddingExemplar((v) => !v);
                }}
              >
                ★ 案例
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
                setMoreOpen((v) => !v);
              }}
            >
              <DotsIcon size={12} />
            </button>
            {moreOpen && (
              <div className="dropdown-menu" style={{ bottom: "100%", top: "auto", right: 0, marginBottom: 4 }}>
                {onStartTrim && quotation.target.kind === "text_span" && (
                  <button
                    type="button"
                    className="dropdown-item"
                    data-testid={`trim-quote-btn-${quotation.quotation_id}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setMoreOpen(false);
                      onStartTrim(quotation.quotation_id);
                    }}
                  >
                    重框选区边界
                  </button>
                )}
                {onSplitQuotation &&
                  ((quotation.target.kind === "text_span" && validTextSplitOffsets.length > 0) ||
                    (quotation.target.kind === "block_range" &&
                      quotation.target.start_block_id !== quotation.target.end_block_id)) && (
                    <button
                      type="button"
                      className="dropdown-item"
                      data-testid={`split-btn-${quotation.quotation_id}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setMoreOpen(false);
                        if (quotation.target.kind === "text_span") {
                          setSplitIdx(Math.floor(validTextSplitOffsets.length / 2));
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
                {onCopyRef && (
                  <button
                    type="button"
                    className="dropdown-item"
                    onClick={(e) => {
                      e.stopPropagation();
                      setMoreOpen(false);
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
                    setMoreOpen(false);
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
                    setMoreOpen(false);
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
                ? "擦边反例"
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
  spanQuotations: AnchoredQuotationDto[];
  pendingSpan: TextSpanTarget | null;
  activeQuotationId: string | null;
  onClickQuotation: (qid: string, allQids?: string[], anchorRect?: DOMRect) => void;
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
    onClickQuotation,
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
          text={content}
          quotations={spanQuotations}
          pendingSpan={pendingSpan}
          activeQuotationId={activeQuotationId}
          onClickQuotation={onClickQuotation}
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
  focused: boolean;
  multiSelected: boolean;
  dimmed: boolean;
  scanAllMargin: boolean;
  aiEnabled: boolean;
  annotations: TurnAnnotationItem[];
  pendingStaging: ResolvedStagingItem[];
  codeMap: Map<string, CodeNode>;
  blockToTurn: Map<string, number>;
  activeQuotationId: string | null;
  pendingSpan: TextSpanTarget | null;
  fullBlockCache: Record<string, string>;
  loadingBlockIds: ReadonlySet<string>;
  expandedFoldIds: ReadonlySet<string>;
  onToggleFold: (blockId: string) => void;
  onLoadFullBlock: (blockId: string) => void;
  onFocusTurn: (turnIdx: number) => void;
  onToggleMultiSelect: (turnIdx: number, shiftKey: boolean) => void;
  onClickQuotation: (qid: string, allQids?: string[], anchorRect?: DOMRect) => void;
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
    focused,
    multiSelected,
    dimmed,
    scanAllMargin,
    aiEnabled,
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
    const isUser = turn.role === "user";
    const durStr = formatDuration(turn.duration_ms);
    const tokStr = formatTokens(
      turn.output_tokens ?? turn.think_tokens,
    );
    const showModel = Boolean(turn.model && turn.model !== prevModel);
    const metaParts = [showModel ? turn.model : null, durStr, tokStr].filter(Boolean);

    // Inline code chips shown under turn when Option 3 default (scanAllMargin OFF)
    const inlineAnnotations = annotations;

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
          className={`turn-row${dimmed ? " dimmed" : ""}`}
        >
        <div
          className={`turn-main${isUser ? " role-user" : ""}${focused ? " focused" : ""}${multiSelected ? " multi-sel" : ""}`}
          onClick={() => onFocusTurn(turn.turn_idx)}
        >
          {/* Rule 1: Multi-select checkbox floats in left gutter so role & prose share exact x-axis */}
          <input
            type="checkbox"
            className="t-chk-gutter"
            aria-label={`选择轮次 #${turn.turn_idx}`}
            checked={multiSelected}
            onChange={() => {}}
            onClick={(e) => {
              e.stopPropagation();
              onToggleMultiSelect(turn.turn_idx, e.shiftKey);
            }}
          />

          <div className="t-head">
            <div className="t-head-l">
              <span className={`t-role${isUser ? " user" : ""}`}>
                {roleLabel(turn.role)} #{turn.turn_idx}
              </span>
              {/* Rule 3: Local focus cue placed right after role so left edge NEVER jitters */}
              {focused && (
                <span className="focus-cue" aria-label="当前聚焦" title="当前聚焦轮次">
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
                    title="复制当前轮次定位给外部代理"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCopyTurnRef(turn);
                    }}
                  >
                    复制引用
                  </button>
                )}
                <button type="button" className="t-op" onClick={handleCodeThisTurn}>
                  + 贴码
                </button>
              </div>
            </div>
          </div>

          {turn.blocks.map((blk) => {
            const spanQs = annotations
              .map((a) => a.quotation)
              .filter(
                (q) => q.target.kind === "text_span" && q.target.block_id === blk.block_id,
              );
            const blockPending =
              pendingSpan && pendingSpan.block_id === blk.block_id ? pendingSpan : null;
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
                onClickQuotation={onClickQuotation}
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
                    title={coding.memo || "未编码短注，点击查看或升格为编码"}
                    onClick={(e) => {
                      e.stopPropagation();
                      onClickQuotation(quotation.quotation_id);
                    }}
                  >
                    <span>短注{coding.memo ? ` · ${coding.memo.slice(0, 18)}` : ""}</span>
                  </span>
                ) : (
                  coding.code_ids.map((cid) => {
                    const node = codeMap.get(cid);
                    return (
                      <span
                        key={`${coding.coding_id}-${cid}`}
                        className="chip"
                        title={coding.memo || node?.definition || undefined}
                        onClick={(e) => {
                          e.stopPropagation();
                          onClickQuotation(quotation.quotation_id);
                        }}
                      >
                        <span
                          className="code-dot"
                          style={{ background: node?.color || "var(--steel)" }}
                        />
                        <span>{node?.name ?? cid}</span>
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

        {/* Option 1 Scan-All Word-Comment Margin Column */}
        {scanAllMargin && (
          <div className="margin-track" data-testid={`margin-turn-${turn.turn_idx}`}>
            {annotations.map((ann) => (
              <MarginNoteCard
                key={ann.coding.coding_id}
                item={ann}
                codeMap={codeMap}
                blockToTurn={blockToTurn}
                activeQuotationId={activeQuotationId}
                onFocusQuotation={onClickQuotation}
                onUpdateCoding={onUpdateCoding}
                onDeleteCoding={onDeleteCoding}
                onCopyRef={onCopyQuotationRef}
                onStartTrim={onStartTrim}
                onSplitQuotation={onSplitQuotation}
                onAddExemplar={onAddExemplar}
                onOpenCodePicker={onOpenCodePicker}
              />
            ))}
            {aiEnabled &&
              pendingStaging.map((st) => (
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
  onCheckSourceUpdate?: () => void;
  checkingUpdate?: boolean;
}

export const DocHeader: React.FC<DocHeaderProps> = React.memo(
  ({
    meta,
    outlierFlags,
    needsDriftRereview,
    wholeSourceAnnotations,
    codeMap,
    onUpdateVerdict,
    onOpenWholeCodePicker,
    onClickQuotation,
    onUpdateCoding,
    onCopySourceRef,
    onCheckSourceUpdate,
    checkingUpdate,
  }) => {
    const primaryWhole = wholeSourceAnnotations[0] ?? null;
    const hasOriginalSourcePath = Boolean(meta.raw_ref?.original_path || meta.raw_ref?.path);

    return (
      <header className="doc-head">
        <div className="doc-kicker">
          <span>{meta.harness}</span>
          {meta.primary_model && <span>· {meta.primary_model}</span>}
          <span>· {meta.turn_count} 轮</span>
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
            <span className="drift-pill" title="该轨迹关联的编码曾拆分或漂移，建议复核">
              含待复核编码
            </span>
          )}
        </div>

        <div className="doc-title-row">
          <h1 className="doc-title">{meta.title}</h1>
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
        </div>

        <div className="doc-tags-line">
          {wholeSourceAnnotations.map(({ quotation, coding }) =>
            coding.code_ids.map((cid) => {
              const node = codeMap.get(cid);
              return (
                <span
                  key={`${coding.coding_id}-${cid}`}
                  className="chip"
                  title={coding.memo || node?.definition || undefined}
                  onClick={() => onClickQuotation(quotation.quotation_id)}
                >
                  <span className="code-dot" style={{ background: node?.color || "var(--steel)" }} />
                  <span>{node?.name ?? cid}</span>
                  <button
                    type="button"
                    className="rm"
                    aria-label="移除整条编码"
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
          <button
            type="button"
            className="chip-add"
            data-testid="whole-source-code-btn"
            onClick={(e) => {
              e.stopPropagation();
              onOpenWholeCodePicker(
                primaryWhole?.quotation.quotation_id ?? null,
                e.currentTarget.getBoundingClientRect(),
              );
            }}
          >
            + 整条贴码
          </button>
          {onCopySourceRef && (
            <button
              type="button"
              className="chip-add"
              data-testid="copy-source-ref-btn"
              title="复制此轨迹定位锚点，直接粘贴给任意外部代理"
              onClick={(e) => {
                e.stopPropagation();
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
              title="检查原对话文件是否有续聊新增轮次或改写"
              onClick={(e) => {
                e.stopPropagation();
                onCheckSourceUpdate();
              }}
            >
              {checkingUpdate ? "检查中…" : "检查更新"}
            </button>
          )}
        </div>
      </header>
    );
  },
);

DocHeader.displayName = "DocHeader";
