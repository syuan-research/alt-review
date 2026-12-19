import { translate, useI18n } from "../i18n/index.js";
import { dragQuote } from "../utils/quoteDrag.js";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AnchoredQuotationDto, ReanchorResult, TextSpanTarget } from "@alt-review/core";
import {
  buildTextSpanFromBlockOffsets,
  caretOffsetFromPointInBlock,
  collectFilteredBlockText,
  locateTextSpanInText,
  sliceTextWithHighlights,
  type HighlightSpan,
} from "../utils.js";

export type CodeLabelDisplayMode = "none" | "short" | "full";

export interface QuotationHighlightMeta {
  codes: Array<{ id: string; name: string; color: string }>;
  memo?: string;
}

export interface ProjectedBlockSpan {
  quotation_id: string;
  target: TextSpanTarget;
  anchor: ReanchorResult;
  /** Render inline code badges only on the final segment of a multi_span. */
  showEndingBadges?: boolean;
  /** Disable single-block drag-resize handles on multi_span segments (use 重框边界 instead). */
  disableResize?: boolean;
}

export type CodeDropMode = "append" | "replace" | "remove";

function isCodeDragEvent(e: React.DragEvent): boolean {
  return e.dataTransfer.types.includes("application/x-alt-review-code");
}

function readDraggedCodeId(e: React.DragEvent): string {
  const custom = e.dataTransfer.getData("application/x-alt-review-code");
  if (custom) return custom;
  const plain = e.dataTransfer.getData("text/plain").trim();
  return plain.startsWith("code_") ? plain : "";
}

function resolveDropMode(e: React.DragEvent): CodeDropMode {
  if (e.altKey) return "replace";
  if (e.shiftKey) return "remove";
  return "append";
}

function dropHoverClass(mode: CodeDropMode | undefined): string {
  if (mode === "replace") return " drop-code-replace";
  if (mode === "remove") return " drop-code-remove";
  if (mode === "append") return " drop-code-hover";
  return "";
}

interface HighlightedTextProps {
  blockId?: string;
  text: string;
  /** When true (e.g. PDF pages), render verbatim text with pre-wrap instead of Markdown parsing. */
  literal?: boolean;
  hideDocumentHeading?: boolean;
  quotations: Array<AnchoredQuotationDto | ProjectedBlockSpan>;
  pendingSpan: TextSpanTarget[];
  activeQuotationId: string | null;
  codeLabelMode?: CodeLabelDisplayMode;
  quotationMetaMap?: Map<string, QuotationHighlightMeta>;
  onClickQuotation: (quotationId: string, allQuotationIds?: string[], anchorRect?: DOMRect) => void;
  onClickQuotationBadge?: (quotationId: string, anchorRect: DOMRect) => void;
  onDropCodeOnQuotation?: (
    quotationId: string,
    codeId: string,
    mode: CodeDropMode,
    replaceCodeId?: string,
  ) => void;
  onDropCodeOnPending?: (codeId: string) => void;
  onResizeQuotation?: (quotationId: string, newTarget: TextSpanTarget) => Promise<void>;
  onResizingChange?: (resizing: boolean) => void;
}

interface MarkdownBlock {
  type: "heading" | "code" | "quote" | "ul" | "ol" | "table" | "p";
  level?: number;
  lang?: string;
  lines: string[];
  tableCols?: number;
  tableHasHeader?: boolean;
}

function isTableSeparatorLine(line: string): boolean {
  return /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(line);
}

function splitTableRowCells(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) trimmed = trimmed.slice(0, -1);
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "\\" && i + 1 < trimmed.length && (trimmed[i + 1] === "|" || trimmed[i + 1] === "\\")) {
      cur += trimmed[i + 1];
      i++;
    } else if (ch === "|") {
      cells.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function parseMarkdownBlocks(raw: string): MarkdownBlock[] {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block
    const fence = line.match(/^```(\S*)/);
    if (fence) {
      const lang = fence[1] || undefined;
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ type: "code", lang, lines: codeLines });
      continue;
    }

    // Heading
    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      blocks.push({ type: "heading", level: heading[1].length, lines: [heading[2]] });
      i++;
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(line)) {
      const qLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        qLines.push(lines[i].replace(/^>\s?/, ""));
        i++;
      }
      blocks.push({ type: "quote", lines: qLines });
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ""));
        i++;
      }
      blocks.push({ type: "ul", lines: items });
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ""));
        i++;
      }
      blocks.push({ type: "ol", lines: items });
      continue;
    }

    // GFM Table (header + separator + 0..N body rows)
    if (line.includes("|") && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
      const headerCells = splitTableRowCells(line);
      const hasHeader = headerCells.some((c) => c.length > 0);
      const rows: string[][] = [];
      if (hasHeader) rows.push(headerCells);
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        rows.push(splitTableRowCells(lines[i]));
        i++;
      }
      const cols = Math.max(headerCells.length, ...rows.map((r) => r.length));
      const flatCells: string[] = [];
      for (const r of rows) {
        for (let c = 0; c < cols; c++) flatCells.push(r[c] ?? "");
      }
      if (flatCells.length > 0) {
        blocks.push({ type: "table", lines: flatCells, tableCols: cols, tableHasHeader: hasHeader });
      }
      continue;
    }

    // Paragraph
    const pLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^```/.test(lines[i]) &&
      !/^#{1,4}\s+/.test(lines[i]) &&
      !/^>\s?/.test(lines[i]) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !(lines[i].includes("|") && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1]))
    ) {
      pLines.push(lines[i]);
      i++;
    }
    blocks.push({ type: "p", lines: pLines });
  }

  return blocks;
}

export function markdownTitleBlockId(
  blocks: ReadonlyArray<{ block_id: string; kind: string; content: string }>,
  title: string,
): string | undefined {
  for (const block of blocks) {
    if (block.kind !== "message" || !/^#\s/m.test(block.content)) continue;
    const heading = parseMarkdownBlocks(block.content).find((part) => part.type === "heading" && part.level === 1);
    if (!heading) continue;
    return heading.lines[0]?.replace(/[ \t]+#+$/, "").trim() === title ? block.block_id : undefined;
  }
  return undefined;
}

function hexToSoftBg(hex: string, alpha = 0.16): string {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return `rgba(168, 122, 40, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return `rgba(168, 122, 40, ${alpha})`;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function shortCodeLabel(name: string): string {
  const chars = Array.from(name.trim());
  if (chars.length <= 2) return chars.join("");
  return chars.slice(0, 2).join("") + "…";
}

interface RenderCtx {
  activeQuotationId: string | null;
  codeLabelMode: CodeLabelDisplayMode;
  quotationMetaMap?: Map<string, QuotationHighlightMeta>;
  spanStartsMap: Map<string, number>;
  spanEndsMap: Map<string, number>;
  badgeAllowedIds: Set<string>;
  resizeDisabledIds: Set<string>;
  dragHoverTarget: { key: string; mode: CodeDropMode } | null;
  setDragHoverTarget: (t: { key: string; mode: CodeDropMode } | null) => void;
  canResize: boolean;
  onStartHandleDrag: (qid: string, edge: "start" | "end", e: React.PointerEvent<HTMLSpanElement>) => void;
  onClickQuotation: (quotationId: string, allQuotationIds?: string[], anchorRect?: DOMRect) => void;
  scheduleMarkClick: (quotationId: string, allQuotationIds: string[], anchorRect: DOMRect) => void;
  cancelMarkClick: () => void;
  onClickQuotationBadge?: (quotationId: string, anchorRect: DOMRect) => void;
  onDropCodeOnQuotation?: (
    quotationId: string,
    codeId: string,
    mode: CodeDropMode,
    replaceCodeId?: string,
  ) => void;
  onDropCodeOnPending?: (codeId: string) => void;
}

function renderSegmentMark(
  seg: { text: string; spans: HighlightSpan[]; absStart: number; absEnd: number },
  key: React.Key,
  ctx: RenderCtx,
): React.ReactNode {
  if (seg.spans.length === 0) return <React.Fragment key={key}>{seg.text}</React.Fragment>;
  const hasPending = seg.spans.some((s) => s.kind === "pending");
  const savedIds = seg.spans.filter((s) => s.kind === "saved").map((s) => s.id);
  if (hasPending && savedIds.length === 0) {
    const isPendingHover = ctx.dragHoverTarget?.key === "__pending__";
    return (
      <mark
        key={key}
        className={`pending-highlight${isPendingHover ? " drop-code-hover" : ""}`}
        onDragOver={(e) => {
          if (!ctx.onDropCodeOnPending || !isCodeDragEvent(e)) return;
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = "copy";
          if (!isPendingHover) ctx.setDragHoverTarget({ key: "__pending__", mode: "append" });
        }}
        onDragLeave={() => {
          if (ctx.dragHoverTarget?.key === "__pending__") ctx.setDragHoverTarget(null);
        }}
        onDrop={(e) => {
          if (!ctx.onDropCodeOnPending) return;
          const codeId = readDraggedCodeId(e);
          if (!codeId) return;
          e.preventDefault();
          e.stopPropagation();
          ctx.setDragHoverTarget(null);
          ctx.onDropCodeOnPending(codeId);
        }}
      >
        {seg.text}
      </mark>
    );
  }
  const primaryId = savedIds[0];
  const depth = Math.min(3, savedIds.length);
  const isActive = ctx.activeQuotationId !== null && savedIds.includes(ctx.activeQuotationId);
  const meta = ctx.quotationMetaMap?.get(primaryId);
  const primaryColor = meta?.codes[0]?.color;

  // Build informative hover tooltip showing all attached codes & short note
  const tipParts: string[] = [];
  if (savedIds.length > 1) {
    tipParts.push(translate("k0920", { v0: savedIds.length }));
  }
  if (meta?.codes.length) {
    tipParts.push(translate("k0921", { v0: meta.codes.map((c) => c.name).join(" · ") }));
  } else {
    tipParts.push(translate("k0922"));
  }
  if (meta?.memo?.trim()) {
    tipParts.push(`Memo${translate("k1308")}${meta.memo.trim().slice(0, 80)}`);
  }

  // Render inline code badges strictly at the final character of each ending quotation
  const endingBadges: React.ReactNode[] = [];
  if (ctx.codeLabelMode !== "none") {
    for (const qid of savedIds) {
      if (!ctx.badgeAllowedIds.has(qid) || ctx.spanEndsMap.get(qid) !== seg.absEnd) continue;
      const qMeta = ctx.quotationMetaMap?.get(qid);
      if (!qMeta || qMeta.codes.length === 0) continue;
      for (const c of qMeta.codes) {
        const label = ctx.codeLabelMode === "short" ? shortCodeLabel(c.name) : c.name;
        const badgeHoverKey = `badge:${qid}:${c.id}`;
        const badgeHoverMode =
          ctx.dragHoverTarget?.key === badgeHoverKey ? ctx.dragHoverTarget.mode : undefined;
        endingBadges.push(
          <span
            key={`badge-${qid}-${c.id}`}
            className={`code-inline-badge${dropHoverClass(badgeHoverMode)}`}
            draggable
            onDragStart={e => dragQuote(e.dataTransfer, qid)}
            data-code-badge="1"
            data-testid={`inline-code-badge-${qid}`}
            data-code-id={c.id}
            title={translate("k0923", { v0: c.name })}
            style={{
              background: hexToSoftBg(c.color, 0.14),
              color: c.color,
              borderColor: hexToSoftBg(c.color, 0.35),
            }}
            onClick={(e) => {
              e.stopPropagation();
              const rect = e.currentTarget.getBoundingClientRect();
              if (ctx.onClickQuotationBadge) {
                ctx.onClickQuotationBadge(qid, rect);
              } else {
                ctx.onClickQuotation(qid, [qid], rect);
              }
            }}
            onDragOver={(e) => {
              if (!ctx.onDropCodeOnQuotation || !isCodeDragEvent(e)) return;
              e.preventDefault();
              e.stopPropagation();
              const mode: "replace" | "remove" = e.shiftKey ? "remove" : "replace";
              e.dataTransfer.dropEffect = "move";
              if (
                ctx.dragHoverTarget?.key !== badgeHoverKey ||
                ctx.dragHoverTarget?.mode !== mode
              ) {
                ctx.setDragHoverTarget({ key: badgeHoverKey, mode });
              }
            }}
            onDragLeave={() => {
              if (ctx.dragHoverTarget?.key === badgeHoverKey) ctx.setDragHoverTarget(null);
            }}
            onDrop={(e) => {
              if (!ctx.onDropCodeOnQuotation) return;
              const codeId = readDraggedCodeId(e);
              if (!codeId) return;
              e.preventDefault();
              e.stopPropagation();
              const mode: "replace" | "remove" = e.shiftKey ? "remove" : "replace";
              ctx.setDragHoverTarget(null);
              ctx.onDropCodeOnQuotation(qid, codeId, mode, mode === "replace" ? c.id : undefined);
            }}
          >
            {label}
          </span>,
        );
      }
    }
  }

  const inlineStyle: React.CSSProperties | undefined =
    primaryColor && depth === 1
      ? {
          background: hexToSoftBg(primaryColor, isActive ? 0.28 : 0.16),
          borderBottomColor: hexToSoftBg(primaryColor, 0.55),
        }
      : undefined;

  const activeId = ctx.activeQuotationId;
  const activeColor =
    (activeId ? ctx.quotationMetaMap?.get(activeId)?.codes[0]?.color : undefined) ||
    primaryColor ||
    "var(--steel)";
  const showStartHandle =
    ctx.canResize &&
    activeId !== null &&
    !ctx.resizeDisabledIds.has(activeId) &&
    savedIds.includes(activeId) &&
    ctx.spanStartsMap.get(activeId) === seg.absStart;
  const showEndHandle =
    ctx.canResize &&
    activeId !== null &&
    !ctx.resizeDisabledIds.has(activeId) &&
    savedIds.includes(activeId) &&
    ctx.spanEndsMap.get(activeId) === seg.absEnd;

  return (
    <React.Fragment key={key}>
      {showStartHandle && activeId && (
        <span
          className="hl-drag-handle start"
          data-hl-handle="start"
          data-testid={`hl-handle-start-${activeId}`}
          style={{ ["--handle-color" as string]: activeColor }}
          title={translate("k0924")}
          onPointerDown={(e) => ctx.onStartHandleDrag(activeId, "start", e)}
          onClick={(e) => e.stopPropagation()}
        />
      )}
      <mark
        className={`span-hl span-depth-${depth}${isActive ? " active-hl" : ""}${hasPending ? " has-pending" : ""}${
          ctx.dragHoverTarget?.key === `mark:${primaryId}` ? dropHoverClass(ctx.dragHoverTarget.mode) : ""
        }`}
        style={inlineStyle}
        data-qid={primaryId}
        data-qids={savedIds.join(",")}
        data-depth={depth}
        title={tipParts.join("\n")}
        onClick={(e) => {
          if (e.detail >= 2) {
            ctx.cancelMarkClick();
            return;
          }
          const sel = window.getSelection();
          if (sel && !sel.isCollapsed && sel.toString().trim()) return;
          e.stopPropagation();
          ctx.scheduleMarkClick(primaryId, savedIds, e.currentTarget.getBoundingClientRect());
        }}
        onDoubleClick={() => {
          ctx.cancelMarkClick();
        }}
        onDragOver={(e) => {
          if (hasPending && ctx.onDropCodeOnPending && !e.altKey && !e.shiftKey) {
            if (!isCodeDragEvent(e)) return;
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = "copy";
            if (ctx.dragHoverTarget?.key !== `mark:${primaryId}`) {
              ctx.setDragHoverTarget({ key: `mark:${primaryId}`, mode: "append" });
            }
            return;
          }
          if (!ctx.onDropCodeOnQuotation || !isCodeDragEvent(e)) return;
          e.preventDefault();
          e.stopPropagation();
          const mode = resolveDropMode(e);
          e.dataTransfer.dropEffect = mode === "append" ? "copy" : "move";
          if (
            ctx.dragHoverTarget?.key !== `mark:${primaryId}` ||
            ctx.dragHoverTarget?.mode !== mode
          ) {
            ctx.setDragHoverTarget({ key: `mark:${primaryId}`, mode });
          }
        }}
        onDragLeave={() => {
          if (ctx.dragHoverTarget?.key === `mark:${primaryId}`) ctx.setDragHoverTarget(null);
        }}
        onDrop={(e) => {
          const codeId = readDraggedCodeId(e);
          if (!codeId) return;
          e.preventDefault();
          e.stopPropagation();
          ctx.setDragHoverTarget(null);
          if (hasPending && ctx.onDropCodeOnPending && !e.altKey && !e.shiftKey) {
            ctx.onDropCodeOnPending(codeId);
            return;
          }
          if (!ctx.onDropCodeOnQuotation) return;
          const mode = resolveDropMode(e);
          ctx.onDropCodeOnQuotation(primaryId, codeId, mode);
        }}
      >
        {seg.text}
      </mark>
      {showEndHandle && activeId && (
        <span
          className="hl-drag-handle end"
          data-hl-handle="end"
          data-testid={`hl-handle-end-${activeId}`}
          style={{ ["--handle-color" as string]: activeColor }}
          title={translate("k0925")}
          onPointerDown={(e) => ctx.onStartHandleDrag(activeId, "end", e)}
          onClick={(e) => e.stopPropagation()}
        />
      )}
      {endingBadges}
    </React.Fragment>
  );
}

function renderInlineWithMarks(
  text: string,
  lineAbsStart: number,
  spans: HighlightSpan[],
  ctx: RenderCtx,
  keyPrefix: string,
): React.ReactNode {
  interface Run {
    kind: "plain" | "code" | "bold" | "italic";
    text: string;
    start: number;
  }
  const runs: Run[] = [];
  const tokenRe = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*)/g;
  let last = 0;
  let visibleCursor = 0;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(text)) !== null) {
    if (m.index > last) {
      const plain = text.slice(last, m.index);
      runs.push({ kind: "plain", text: plain, start: visibleCursor });
      visibleCursor += plain.length;
    }
    const rawTok = m[0];
    if (rawTok.startsWith("`")) {
      const inner = rawTok.slice(1, -1);
      runs.push({ kind: "code", text: inner, start: visibleCursor });
      visibleCursor += inner.length;
    } else if (rawTok.startsWith("**")) {
      const inner = rawTok.slice(2, -2);
      runs.push({ kind: "bold", text: inner, start: visibleCursor });
      visibleCursor += inner.length;
    } else {
      const inner = rawTok.slice(1, -1);
      runs.push({ kind: "italic", text: inner, start: visibleCursor });
      visibleCursor += inner.length;
    }
    last = m.index + rawTok.length;
  }
  if (last < text.length) {
    const tail = text.slice(last);
    runs.push({ kind: "plain", text: tail, start: visibleCursor });
  }
  if (runs.length === 0) return text;

  return runs.map((run, rIdx) => {
    const runEnd = run.start + run.text.length;
    const localSpans: HighlightSpan[] = [];
    for (const sp of spans) {
      const s = Math.max(sp.start, run.start);
      const e = Math.min(sp.end, runEnd);
      if (e > s) {
        localSpans.push({
          ...sp,
          start: s - run.start,
          end: e - run.start,
        });
      }
    }
    const segs = sliceTextWithHighlights(run.text, localSpans);
    let offsetInRun = 0;
    const content = segs.map((seg, sIdx) => {
      const absStart = lineAbsStart + run.start + offsetInRun;
      const absEnd = absStart + seg.text.length;
      offsetInRun += seg.text.length;
      return renderSegmentMark({ ...seg, absStart, absEnd }, sIdx, ctx);
    });

    const key = `${keyPrefix}-${rIdx}`;
    if (run.kind === "code") return <code key={key}>{content}</code>;
    if (run.kind === "bold") return <strong key={key}>{content}</strong>;
    if (run.kind === "italic") return <em key={key}>{content}</em>;
    return <React.Fragment key={key}>{content}</React.Fragment>;
  });
}

function visibleTextOfInline(text: string): string {
  return text.replace(/`([^`\n]+)`|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*/g, (_, a, b, c) => a ?? b ?? c ?? "");
}

/**
 * Pure React Markdown + Text-Span Highlight renderer.
 * Supports cross-paragraph / cross-list-item span matching, inline code badges,
 * and drag-drop coding directly onto highlights.
 */
export const MarkdownText: React.FC<HighlightedTextProps> = React.memo(
  ({
    blockId,
    text,
    literal = false,
    hideDocumentHeading = false,
    quotations,
    pendingSpan,
    activeQuotationId,
    codeLabelMode = "none",
    quotationMetaMap,
    onClickQuotation,
    onClickQuotationBadge,
    onDropCodeOnQuotation,
    onDropCodeOnPending,
    onResizeQuotation,
    onResizingChange,
  }) => {
  const { t: __t } = useI18n();
    const [dragHoverTarget, setDragHoverTarget] = useState<{ key: string; mode: CodeDropMode } | null>(null);
    const [dragPreview, setDragPreview] = useState<{
      quotationId: string;
      start: number;
      end: number;
    } | null>(null);
    const cleanupDragRef = useRef<(() => void) | null>(null);
    const markClickTimerRef = useRef<number | null>(null);

    const cancelMarkClick = useCallback(() => {
      if (markClickTimerRef.current !== null) {
        window.clearTimeout(markClickTimerRef.current);
        markClickTimerRef.current = null;
      }
    }, []);

    const scheduleMarkClick = useCallback(
      (qid: string, allQids: string[], rect: DOMRect) => {
        cancelMarkClick();
        markClickTimerRef.current = window.setTimeout(() => {
          markClickTimerRef.current = null;
          const sel = window.getSelection();
          if (sel && !sel.isCollapsed && sel.toString().trim()) return;
          onClickQuotation(qid, allQids, rect);
        }, 220);
      },
      [cancelMarkClick, onClickQuotation],
    );

    useEffect(() => {
      return () => {
        cleanupDragRef.current?.();
        cancelMarkClick();
      };
    }, [cancelMarkClick]);

    const blocks = useMemo(() => (literal ? [] : parseMarkdownBlocks(text)), [literal, text]);

    const documentHeading = hideDocumentHeading
      ? blocks.findIndex((part) => part.type === "heading" && part.level === 1)
      : -1;

    // Build flattened visible text map across blocks so spans (including cross-paragraph/list) match cleanly
    const { blockOffsets, flatVisible } = useMemo(() => {
      if (literal) {
        return { blockOffsets: [], flatVisible: text };
      }
      const offsets: Array<{ blockIdx: number; lineOffsets: number[] }> = [];
      let combined = "";
      blocks.forEach((blk, bIdx) => {
        const lineOffsets: number[] = [];
        blk.lines.forEach((line, lIdx) => {
          lineOffsets.push(combined.length);
          const vis = blk.type === "code" ? line : visibleTextOfInline(line);
          combined += vis;
          if (lIdx < blk.lines.length - 1 && blk.type !== "ul" && blk.type !== "ol" && blk.type !== "table") {
            combined += "\n";
          }
        });
        offsets.push({ blockIdx: bIdx, lineOffsets });
      });
      return { blockOffsets: offsets, flatVisible: combined };
    }, [blocks]);

    const { allSpans, spanStartsMap, spanEndsMap, badgeAllowedIds, resizeDisabledIds, unmatchedLocalQuotations } = useMemo(() => {
      const spans: HighlightSpan[] = [];
      const starts = new Map<string, number>();
      const ends = new Map<string, number>();
      const badgeAllowed = new Set<string>();
      const resizeDisabled = new Set<string>();
      const unmatched: Array<AnchoredQuotationDto | ProjectedBlockSpan> = [];
      for (const q of quotations) {
        if (q.target.kind !== "text_span") continue;
        const allowBadge = "showEndingBadges" in q ? q.showEndingBadges !== false : true;
        if (allowBadge) badgeAllowed.add(q.quotation_id);
        if ("disableResize" in q && q.disableResize) resizeDisabled.add(q.quotation_id);
        if (dragPreview && dragPreview.quotationId === q.quotation_id) {
          spans.push({
            start: dragPreview.start,
            end: dragPreview.end,
            id: q.quotation_id,
            kind: "saved",
          });
          starts.set(q.quotation_id, dragPreview.start);
          ends.set(q.quotation_id, dragPreview.end);
          continue;
        }
        const loc = locateTextSpanInText(flatVisible, q.target);
        if (loc) {
          spans.push({
            start: loc.start,
            end: loc.end,
            id: q.quotation_id,
            kind: "saved",
          });
          starts.set(q.quotation_id, loc.start);
          ends.set(q.quotation_id, loc.end);
        } else if (q.anchor.matched) {
          unmatched.push(q);
        }
      }
      for (const segment of pendingSpan) {
        const loc = locateTextSpanInText(flatVisible, segment);
        if (loc) {
          spans.push({
            start: loc.start,
            end: loc.end,
            id: "__pending__",
            kind: "pending",
          });
        }
      }
      return {
        allSpans: spans,
        spanStartsMap: starts,
        spanEndsMap: ends,
        badgeAllowedIds: badgeAllowed,
        resizeDisabledIds: resizeDisabled,
        unmatchedLocalQuotations: unmatched,
      };
    }, [flatVisible, quotations, pendingSpan, dragPreview]);

    const handleStartHandleDrag = useCallback(
      (qid: string, edge: "start" | "end", e: React.PointerEvent<HTMLSpanElement>) => {
        if (!onResizeQuotation) return;
        const blockEl = e.currentTarget.closest<HTMLElement>("[data-block-id]");
        const resolvedBlockId = blockId ?? blockEl?.dataset.blockId;
        if (!blockEl || !resolvedBlockId) return;

        const origStart = spanStartsMap.get(qid);
        const origEnd = spanEndsMap.get(qid);
        if (origStart === undefined || origEnd === undefined) return;

        e.preventDefault();
        e.stopPropagation();
        window.getSelection()?.removeAllRanges();

        const fixedAnchor = edge === "start" ? origEnd : origStart;
        let curStart = origStart;
        let curEnd = origEnd;
        let cancelled = false;

        // Snapshot live DOM filtered text map (recomputed if needed, identical to flatVisible)
        const prevUserSelect = document.body.style.userSelect;
        const prevCursor = document.body.style.cursor;
        document.body.style.userSelect = "none";
        document.body.style.cursor = "ew-resize";
        onResizingChange?.(true);

        const cleanup = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onCancel);
          window.removeEventListener("keydown", onKey);
          document.body.style.userSelect = prevUserSelect;
          document.body.style.cursor = prevCursor;
          cleanupDragRef.current = null;
          onResizingChange?.(false);
        };

        const onMove = (ev: PointerEvent) => {
          const textMap = collectFilteredBlockText(blockEl);
          const hit = caretOffsetFromPointInBlock(blockEl, ev.clientX, ev.clientY, textMap);
          if (hit === null) return;
          // Map DOM fullText offset proportionally/directly onto flatVisible if lengths match
          const maxLen = flatVisible.length;
          const clamped = Math.max(0, Math.min(maxLen, hit));
          let nextStart = Math.min(fixedAnchor, clamped);
          let nextEnd = Math.max(fixedAnchor, clamped);
          if (nextEnd <= nextStart) {
            if (edge === "start") nextStart = Math.max(0, fixedAnchor - 1);
            else nextEnd = Math.min(maxLen, fixedAnchor + 1);
          }
          if (nextEnd <= nextStart) return;
          if (nextStart === curStart && nextEnd === curEnd) return;
          curStart = nextStart;
          curEnd = nextEnd;
          setDragPreview({ quotationId: qid, start: curStart, end: curEnd });
        };

        const onCancel = () => {
          cancelled = true;
          cleanup();
          setDragPreview(null);
        };

        const onKey = (ev: KeyboardEvent) => {
          if (ev.key === "Escape") {
            ev.preventDefault();
            onCancel();
          }
        };

        const onUp = () => {
          cleanup();
          const changed = !cancelled && (curStart !== origStart || curEnd !== origEnd);
          if (!changed) {
            setDragPreview(null);
            return;
          }
          const nextTarget = buildTextSpanFromBlockOffsets(flatVisible, resolvedBlockId, curStart, curEnd);
          if (!nextTarget) {
            setDragPreview(null);
            return;
          }
          void onResizeQuotation(qid, nextTarget).finally(() => {
            setDragPreview(null);
          });
        };

        cleanupDragRef.current?.();
        cleanupDragRef.current = cleanup;
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onCancel);
        window.addEventListener("keydown", onKey);
      },
      [blockId, flatVisible, spanStartsMap, spanEndsMap, onResizeQuotation, onResizingChange],
    );

    const ctx: RenderCtx = {
      activeQuotationId,
      codeLabelMode,
      quotationMetaMap,
      spanStartsMap,
      spanEndsMap,
      badgeAllowedIds,
      resizeDisabledIds,
      dragHoverTarget,
      setDragHoverTarget,
      canResize: Boolean(onResizeQuotation),
      onStartHandleDrag: handleStartHandleDrag,
      onClickQuotation,
      scheduleMarkClick,
      cancelMarkClick,
      onClickQuotationBadge,
      onDropCodeOnQuotation,
      onDropCodeOnPending,
    };

    const sliceSpansForLine = (lineStart: number, lineLen: number): HighlightSpan[] => {
      const lineEnd = lineStart + lineLen;
      const out: HighlightSpan[] = [];
      for (const sp of allSpans) {
        const s = Math.max(sp.start, lineStart);
        const e = Math.min(sp.end, lineEnd);
        if (e > s) {
          out.push({ ...sp, start: s - lineStart, end: e - lineStart });
        }
      }
      return out;
    };

    return (
      <>
        {unmatchedLocalQuotations.map((q) => (
          <div
            key={`unmatched-${q.quotation_id}`}
            className="reanchor-warn"
            data-testid={`unmatched-hl-${q.quotation_id}`}
            onClick={(e) => {
              e.stopPropagation();
              onClickQuotation(q.quotation_id, [q.quotation_id], e.currentTarget.getBoundingClientRect());
            }}
          >
            <span>{__t("k0926")}</span>
            <span>{__t("k1305", { v0: q.target.kind === "text_span" ? q.target.exact.slice(0, 40) : "" })}</span>
          </div>
        ))}
        {literal ? (
          <div className="pdf-literal-text" data-testid={blockId ? `pdf-literal-block-${blockId}` : undefined}>
            {(() => {
              const segs = sliceTextWithHighlights(text, allSpans);
              let cur = 0;
              return segs.map((seg, idx) => {
                const absStart = cur;
                const absEnd = absStart + seg.text.length;
                cur += seg.text.length;
                return renderSegmentMark({ ...seg, absStart, absEnd }, idx, ctx);
              });
            })()}
          </div>
        ) : blocks.map((blk, bIdx) => {
          const lineOffsets = blockOffsets[bIdx]?.lineOffsets ?? [];
          if (blk.type === "code") {
            const fullCode = blk.lines.join("\n");
            const start0 = lineOffsets[0] ?? 0;
            const local = sliceSpansForLine(start0, fullCode.length);
            const segs = sliceTextWithHighlights(fullCode, local);
            let cur = 0;
            return (
              <pre key={bIdx}>
                <code>
                  {segs.map((seg, idx) => {
                    const absStart = start0 + cur;
                    const absEnd = absStart + seg.text.length;
                    cur += seg.text.length;
                    return renderSegmentMark({ ...seg, absStart, absEnd }, idx, ctx);
                  })}
                </code>
              </pre>
            );
          }

          if (blk.type === "heading") {
            const line = blk.lines[0] ?? "";
            const lineStart = lineOffsets[0] ?? 0;
            const visLen = visibleTextOfInline(line).length;
            const local = sliceSpansForLine(lineStart, visLen);
            const rendered = renderInlineWithMarks(line, lineStart, local, ctx, `h-${bIdx}`);
            // Retain the heading's text in the DOM used to resolve selection offsets.
            if (blk.level === 1) return <h1 key={bIdx} hidden={bIdx === documentHeading}>{rendered}</h1>;
            if (blk.level === 2) return <h2 key={bIdx}>{rendered}</h2>;
            if (blk.level === 3) return <h3 key={bIdx}>{rendered}</h3>;
            return <h4 key={bIdx}>{rendered}</h4>;
          }

          if (blk.type === "quote") {
            return (
              <blockquote key={bIdx}>
                {blk.lines.map((line, lIdx) => {
                  const lineStart = lineOffsets[lIdx] ?? 0;
                  const visLen = visibleTextOfInline(line).length;
                  const local = sliceSpansForLine(lineStart, visLen);
                  return (
                    <React.Fragment key={lIdx}>
                      {renderInlineWithMarks(line, lineStart, local, ctx, `q-${bIdx}-${lIdx}`)}
                      {lIdx < blk.lines.length - 1 ? "\n" : null}
                    </React.Fragment>
                  );
                })}
              </blockquote>
            );
          }

          if (blk.type === "table") {
            const cols = Math.max(1, blk.tableCols ?? 1);
            const rowCount = Math.ceil(blk.lines.length / cols);
            const rows: number[] = Array.from({ length: rowCount }, (_, r) => r);
            const renderRow = (rIdx: number, header: boolean) => {
              const CellTag = header ? "th" : "td";
              return (
                <tr key={rIdx}>
                  {Array.from({ length: cols }, (_, cIdx) => {
                    const flatIdx = rIdx * cols + cIdx;
                    const cellLine = blk.lines[flatIdx] ?? "";
                    const cellStart = lineOffsets[flatIdx] ?? 0;
                    const visLen = visibleTextOfInline(cellLine).length;
                    const local = sliceSpansForLine(cellStart, visLen);
                    return (
                      <CellTag key={cIdx}>
                        {renderInlineWithMarks(cellLine, cellStart, local, ctx, `tb-${bIdx}-${rIdx}-${cIdx}`)}
                      </CellTag>
                    );
                  })}
                </tr>
              );
            };
            return (
              <div key={bIdx} className="t-table-wrap">
                <table className="t-md-table">
                  {blk.tableHasHeader && rows.length > 0 && (
                    <thead>{renderRow(0, true)}</thead>
                  )}
                  <tbody>
                    {(blk.tableHasHeader ? rows.slice(1) : rows).map((rIdx) => renderRow(rIdx, false))}
                  </tbody>
                </table>
              </div>
            );
          }

          if (blk.type === "ul" || blk.type === "ol") {
            const ListTag = blk.type;
            return (
              <ListTag key={bIdx}>
                {blk.lines.map((line, lIdx) => {
                  const lineStart = lineOffsets[lIdx] ?? 0;
                  const visLen = visibleTextOfInline(line).length;
                  const local = sliceSpansForLine(lineStart, visLen);
                  return (
                    <li key={lIdx}>
                      {renderInlineWithMarks(line, lineStart, local, ctx, `li-${bIdx}-${lIdx}`)}
                    </li>
                  );
                })}
              </ListTag>
            );
          }

          return (
            <p key={bIdx}>
              {blk.lines.map((line, lIdx) => {
                const lineStart = lineOffsets[lIdx] ?? 0;
                const visLen = visibleTextOfInline(line).length;
                const local = sliceSpansForLine(lineStart, visLen);
                return (
                  <React.Fragment key={lIdx}>
                    {renderInlineWithMarks(line, lineStart, local, ctx, `p-${bIdx}-${lIdx}`)}
                    {lIdx < blk.lines.length - 1 ? "\n" : null}
                  </React.Fragment>
                );
              })}
            </p>
          );
        })}
      </>
    );
  },
);

MarkdownText.displayName = "MarkdownText";
