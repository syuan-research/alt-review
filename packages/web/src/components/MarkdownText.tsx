import React, { useMemo, useState } from "react";
import type { AnchoredQuotationDto, TextSpanTarget } from "@tracecraft/core";
import {
  locateTextSpanInText,
  sliceTextWithHighlights,
  type HighlightSpan,
} from "../utils.js";

export type CodeLabelDisplayMode = "none" | "short" | "full";

export interface QuotationHighlightMeta {
  codes: Array<{ id: string; name: string; color: string }>;
  memo?: string;
}

interface HighlightedTextProps {
  text: string;
  quotations: AnchoredQuotationDto[];
  pendingSpan: TextSpanTarget | null;
  activeQuotationId: string | null;
  codeLabelMode?: CodeLabelDisplayMode;
  quotationMetaMap?: Map<string, QuotationHighlightMeta>;
  onClickQuotation: (quotationId: string, allQuotationIds?: string[], anchorRect?: DOMRect) => void;
  onDropCodeOnQuotation?: (quotationId: string, codeId: string, mode: "append" | "replace") => void;
}

interface MarkdownBlock {
  type: "heading" | "code" | "quote" | "ul" | "ol" | "p";
  level?: number;
  lang?: string;
  lines: string[];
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

    // Paragraph
    const pLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^```/.test(lines[i]) &&
      !/^#{1,4}\s+/.test(lines[i]) &&
      !/^>\s?/.test(lines[i]) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      pLines.push(lines[i]);
      i++;
    }
    blocks.push({ type: "p", lines: pLines });
  }

  return blocks;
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
  spanEndsMap: Map<string, number>;
  dragHoverQid: string | null;
  setDragHoverQid: (qid: string | null) => void;
  onClickQuotation: (quotationId: string, allQuotationIds?: string[], anchorRect?: DOMRect) => void;
  onDropCodeOnQuotation?: (quotationId: string, codeId: string, mode: "append" | "replace") => void;
}

function renderSegmentMark(
  seg: { text: string; spans: HighlightSpan[]; absEnd: number },
  key: React.Key,
  ctx: RenderCtx,
): React.ReactNode {
  if (seg.spans.length === 0) return <React.Fragment key={key}>{seg.text}</React.Fragment>;
  const hasPending = seg.spans.some((s) => s.kind === "pending");
  const savedIds = seg.spans.filter((s) => s.kind === "saved").map((s) => s.id);
  if (hasPending && savedIds.length === 0) {
    return (
      <mark key={key} className="pending-highlight">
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
    tipParts.push(`此处有 ${savedIds.length} 条重叠片段（点击选择）`);
  }
  if (meta?.codes.length) {
    tipParts.push(`编码：${meta.codes.map((c) => c.name).join(" · ")}`);
  } else {
    tipParts.push("仅短评（点击可添加编码或编辑）");
  }
  if (meta?.memo?.trim()) {
    tipParts.push(`短评：${meta.memo.trim().slice(0, 80)}`);
  }

  // Render inline code badges strictly at the final character of each ending quotation
  const endingBadges: React.ReactNode[] = [];
  if (ctx.codeLabelMode !== "none") {
    for (const qid of savedIds) {
      if (ctx.spanEndsMap.get(qid) !== seg.absEnd) continue;
      const qMeta = ctx.quotationMetaMap?.get(qid);
      if (!qMeta || qMeta.codes.length === 0) continue;
      for (const c of qMeta.codes) {
        const label = ctx.codeLabelMode === "short" ? shortCodeLabel(c.name) : c.name;
        endingBadges.push(
          <span
            key={`badge-${qid}-${c.id}`}
            className="code-inline-badge"
            data-code-badge="1"
            data-testid={`inline-code-badge-${qid}`}
            title={`编码：${c.name}`}
            style={{
              background: hexToSoftBg(c.color, 0.14),
              color: c.color,
              borderColor: hexToSoftBg(c.color, 0.35),
            }}
            onClick={(e) => {
              e.stopPropagation();
              ctx.onClickQuotation(qid, [qid], e.currentTarget.getBoundingClientRect());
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

  return (
    <React.Fragment key={key}>
      <mark
        className={`span-hl span-depth-${depth}${isActive ? " active-hl" : ""}${hasPending ? " has-pending" : ""}${
          ctx.dragHoverQid === primaryId ? " drop-code-hover" : ""
        }`}
        style={inlineStyle}
        data-qid={primaryId}
        data-qids={savedIds.join(",")}
        data-depth={depth}
        title={tipParts.join("\n")}
        onClick={(e) => {
          const sel = window.getSelection();
          if (sel && !sel.isCollapsed && sel.toString().trim()) return;
          e.stopPropagation();
          ctx.onClickQuotation(primaryId, savedIds, e.currentTarget.getBoundingClientRect());
        }}
        onDragOver={(e) => {
          if (!ctx.onDropCodeOnQuotation) return;
          if (!e.dataTransfer.types.includes("application/x-tracecraft-code")) return;
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = e.altKey ? "move" : "copy";
          if (ctx.dragHoverQid !== primaryId) ctx.setDragHoverQid(primaryId);
        }}
        onDragLeave={() => {
          if (ctx.dragHoverQid === primaryId) ctx.setDragHoverQid(null);
        }}
        onDrop={(e) => {
          if (!ctx.onDropCodeOnQuotation) return;
          const codeId = e.dataTransfer.getData("application/x-tracecraft-code");
          if (!codeId) return;
          e.preventDefault();
          e.stopPropagation();
          ctx.setDragHoverQid(null);
          ctx.onDropCodeOnQuotation(primaryId, codeId, e.altKey ? "replace" : "append");
        }}
      >
        {seg.text}
      </mark>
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
      const absEnd = lineAbsStart + run.start + offsetInRun + seg.text.length;
      offsetInRun += seg.text.length;
      return renderSegmentMark({ ...seg, absEnd }, sIdx, ctx);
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
    text,
    quotations,
    pendingSpan,
    activeQuotationId,
    codeLabelMode = "none",
    quotationMetaMap,
    onClickQuotation,
    onDropCodeOnQuotation,
  }) => {
    const [dragHoverQid, setDragHoverQid] = useState<string | null>(null);
    const blocks = useMemo(() => parseMarkdownBlocks(text), [text]);

    // Build flattened visible text map across blocks so spans (including cross-paragraph/list) match cleanly
    const { blockOffsets, flatVisible } = useMemo(() => {
      const offsets: Array<{ blockIdx: number; lineOffsets: number[] }> = [];
      let combined = "";
      blocks.forEach((blk, bIdx) => {
        const lineOffsets: number[] = [];
        blk.lines.forEach((line, lIdx) => {
          lineOffsets.push(combined.length);
          const vis = blk.type === "code" ? line : visibleTextOfInline(line);
          combined += vis;
          if (lIdx < blk.lines.length - 1) combined += "\n";
        });
        offsets.push({ blockIdx: bIdx, lineOffsets });
      });
      return { blockOffsets: offsets, flatVisible: combined };
    }, [blocks]);

    const { allSpans, spanEndsMap, unmatchedLocalQuotations } = useMemo(() => {
      const spans: HighlightSpan[] = [];
      const ends = new Map<string, number>();
      const unmatched: AnchoredQuotationDto[] = [];
      for (const q of quotations) {
        if (q.target.kind !== "text_span") continue;
        const loc = locateTextSpanInText(flatVisible, q.target);
        if (loc) {
          spans.push({
            start: loc.start,
            end: loc.end,
            id: q.quotation_id,
            kind: "saved",
          });
          ends.set(q.quotation_id, loc.end);
        } else if (q.anchor.matched) {
          unmatched.push(q);
        }
      }
      if (pendingSpan) {
        const loc = locateTextSpanInText(flatVisible, pendingSpan);
        if (loc) {
          spans.push({
            start: loc.start,
            end: loc.end,
            id: "__pending__",
            kind: "pending",
          });
        }
      }
      return { allSpans: spans, spanEndsMap: ends, unmatchedLocalQuotations: unmatched };
    }, [flatVisible, quotations, pendingSpan]);

    const ctx: RenderCtx = {
      activeQuotationId,
      codeLabelMode,
      quotationMetaMap,
      spanEndsMap,
      dragHoverQid,
      setDragHoverQid,
      onClickQuotation,
      onDropCodeOnQuotation,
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
            <span>高亮未能在当前排版定位（点此查看或重框边界）：</span>
            <span>「{q.target.kind === "text_span" ? q.target.exact.slice(0, 40) : ""}」</span>
          </div>
        ))}
        {blocks.map((blk, bIdx) => {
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
                    const absEnd = start0 + cur + seg.text.length;
                    cur += seg.text.length;
                    return renderSegmentMark({ ...seg, absEnd }, idx, ctx);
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
            if (blk.level === 1) return <h1 key={bIdx}>{rendered}</h1>;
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
