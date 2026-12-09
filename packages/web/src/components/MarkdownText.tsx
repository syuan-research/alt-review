import React, { useMemo } from "react";
import type { AnchoredQuotationDto, TextSpanTarget } from "@tracecraft/core";
import {
  locateTextSpanInText,
  sliceTextWithHighlights,
  type HighlightSpan,
} from "../utils.js";

interface HighlightedTextProps {
  text: string;
  quotations: AnchoredQuotationDto[];
  pendingSpan: TextSpanTarget | null;
  activeQuotationId: string | null;
  onClickQuotation: (quotationId: string, allQuotationIds?: string[], anchorRect?: DOMRect) => void;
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

function renderSegmentMark(
  seg: { text: string; spans: HighlightSpan[] },
  key: React.Key,
  activeQuotationId: string | null,
  onClickQuotation: (quotationId: string, allQuotationIds?: string[], anchorRect?: DOMRect) => void,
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
  const isActive = activeQuotationId !== null && savedIds.includes(activeQuotationId);
  return (
    <mark
      key={key}
      className={`span-hl span-depth-${depth}${isActive ? " active-hl" : ""}${hasPending ? " has-pending" : ""}`}
      data-qid={primaryId}
      data-qids={savedIds.join(",")}
      data-depth={depth}
      title={savedIds.length > 1 ? `此处有 ${savedIds.length} 条重叠批注，点击选择` : undefined}
      onClick={(e) => {
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed && sel.toString().trim()) return;
        e.stopPropagation();
        onClickQuotation(primaryId, savedIds, e.currentTarget.getBoundingClientRect());
      }}
    >
      {seg.text}
    </mark>
  );
}

function renderInlineWithMarks(
  text: string,
  spans: HighlightSpan[],
  activeQuotationId: string | null,
  onClickQuotation: (quotationId: string, allQuotationIds?: string[], anchorRect?: DOMRect) => void,
  keyPrefix: string,
): React.ReactNode {
  // First strip inline markdown into runs while preserving visible text offsets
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
    const content = segs.map((seg, sIdx) =>
      renderSegmentMark(seg, sIdx, activeQuotationId, onClickQuotation),
    );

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
 * Uses `<mark className="span-hl">` / `<mark className="pending-highlight">` directly in React
 * so there are zero DOM mutations and zero `CSS.highlights` repaint regressions.
 */
export const MarkdownText: React.FC<HighlightedTextProps> = React.memo(
  ({ text, quotations, pendingSpan, activeQuotationId, onClickQuotation }) => {
    const blocks = useMemo(() => parseMarkdownBlocks(text), [text]);

    // Build flattened visible text map across blocks so spans can match cleanly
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

    const { allSpans, unmatchedLocalQuotations } = useMemo(() => {
      const spans: HighlightSpan[] = [];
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
        } else if (q.anchor.matched) {
          // Server matched raw markdown, but client stripped-markdown lookup failed -> surface badge instead of silent drop!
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
      return { allSpans: spans, unmatchedLocalQuotations: unmatched };
    }, [flatVisible, quotations, pendingSpan]);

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
            return (
              <pre key={bIdx}>
                <code>
                  {segs.map((seg, idx) =>
                    renderSegmentMark(seg, idx, activeQuotationId, onClickQuotation),
                  )}
                </code>
              </pre>
            );
          }

          if (blk.type === "heading") {
            const line = blk.lines[0] ?? "";
            const visLen = visibleTextOfInline(line).length;
            const local = sliceSpansForLine(lineOffsets[0] ?? 0, visLen);
            const rendered = renderInlineWithMarks(
              line,
              local,
              activeQuotationId,
              onClickQuotation,
              `h-${bIdx}`,
            );
            if (blk.level === 1) return <h1 key={bIdx}>{rendered}</h1>;
            if (blk.level === 2) return <h2 key={bIdx}>{rendered}</h2>;
            if (blk.level === 3) return <h3 key={bIdx}>{rendered}</h3>;
            return <h4 key={bIdx}>{rendered}</h4>;
          }

          if (blk.type === "quote") {
            return (
              <blockquote key={bIdx}>
                {blk.lines.map((line, lIdx) => {
                  const visLen = visibleTextOfInline(line).length;
                  const local = sliceSpansForLine(lineOffsets[lIdx] ?? 0, visLen);
                  return (
                    <React.Fragment key={lIdx}>
                      {renderInlineWithMarks(
                        line,
                        local,
                        activeQuotationId,
                        onClickQuotation,
                        `q-${bIdx}-${lIdx}`,
                      )}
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
                  const visLen = visibleTextOfInline(line).length;
                  const local = sliceSpansForLine(lineOffsets[lIdx] ?? 0, visLen);
                  return (
                    <li key={lIdx}>
                      {renderInlineWithMarks(
                        line,
                        local,
                        activeQuotationId,
                        onClickQuotation,
                        `li-${bIdx}-${lIdx}`,
                      )}
                    </li>
                  );
                })}
              </ListTag>
            );
          }

          // Paragraph
          return (
            <p key={bIdx}>
              {blk.lines.map((line, lIdx) => {
                const visLen = visibleTextOfInline(line).length;
                const local = sliceSpansForLine(lineOffsets[lIdx] ?? 0, visLen);
                return (
                  <React.Fragment key={lIdx}>
                    {renderInlineWithMarks(
                      line,
                      local,
                      activeQuotationId,
                      onClickQuotation,
                      `p-${bIdx}-${lIdx}`,
                    )}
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
