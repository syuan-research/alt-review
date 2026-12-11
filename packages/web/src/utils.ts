import type {
  AnchoredQuotationDto,
  Coding,
  MultiSpanTarget,
  Quotation,
  QuotationTarget,
  ResolvedStagingItem,
  SourceBlockPreviewDto,
  TextSpanTarget,
} from "@tracecraft/core";

export interface TurnGroup {
  turn_idx: number;
  role: string;
  blocks: SourceBlockPreviewDto[];
  primaryBlock: SourceBlockPreviewDto;
  model: string | null;
  duration_ms: number | null;
  think_tokens: number | null;
  output_tokens: number | null;
  tool_count: number;
  tool_error_count: number;
  has_compaction: boolean;
}

export function groupBlocksByTurn(blocks: SourceBlockPreviewDto[]): TurnGroup[] {
  const byTurn = new Map<number, SourceBlockPreviewDto[]>();
  for (const b of blocks) {
    const arr = byTurn.get(b.turn_idx);
    if (arr) arr.push(b);
    else byTurn.set(b.turn_idx, [b]);
  }
  const turns: TurnGroup[] = [];
  for (const [turn_idx, list] of Array.from(byTurn.entries()).sort((a, b) => a[0] - b[0])) {
    const primaryBlock =
      list.find((b) => b.kind === "message") ??
      list.find((b) => b.kind !== "meta") ??
      list[0];
    let duration_ms: number | null = null;
    let think_tokens: number | null = null;
    let output_tokens: number | null = null;
    let tool_count = 0;
    let tool_error_count = 0;
    let has_compaction = false;
    let model: string | null = primaryBlock.model ?? null;

    for (const b of list) {
      if (!model && b.model) model = b.model;
      if (typeof b.duration_ms === "number") {
        duration_ms = (duration_ms ?? 0) + b.duration_ms;
      }
      if (typeof b.think_tokens === "number") {
        think_tokens = (think_tokens ?? 0) + b.think_tokens;
      }
      if (typeof b.output_tokens === "number") {
        output_tokens = (output_tokens ?? 0) + b.output_tokens;
      }
      if (b.kind === "tool_call") tool_count++;
      if (b.kind === "tool_result" && b.ok === false) tool_error_count++;
      if (b.kind === "meta" && b.meta_kind === "compaction") has_compaction = true;
    }

    turns.push({
      turn_idx,
      role: primaryBlock.role,
      blocks: list,
      primaryBlock,
      model,
      duration_ms,
      think_tokens,
      output_tokens,
      tool_count,
      tool_error_count,
      has_compaction,
    });
  }
  return turns;
}

export function formatDuration(ms: number | null | undefined): string | null {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return null;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  return s >= 10 ? `${Math.round(s)}s` : `${s.toFixed(1)}s`;
}

export function formatTokens(n: number | null | undefined): string | null {
  if (n === null || n === undefined || Number.isNaN(n)) return null;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k tok`;
  return `${Math.round(n)} tok`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function roleLabel(role: string): string {
  switch (role) {
    case "user":
      return "用户";
    case "assistant":
      return "助手";
    case "system":
      return "系统";
    case "tool":
      return "工具";
    default:
      return role;
  }
}

export function quotationExcerpt(target: QuotationTarget): string {
  switch (target.kind) {
    case "text_span":
      return target.exact;
    case "multi_span":
      return target.segments.map((s) => s.exact).join(" … ");
    case "block_range":
      return "";
    case "whole_source":
      return "";
  }
}

export function targetTouchesTurn(
  target: QuotationTarget | null | undefined,
  turnIdx: number,
  blockToTurn: Map<string, number>,
): boolean {
  if (!target) return false;
  if (target.kind === "whole_source") return false;
  if (target.kind === "text_span") {
    return blockToTurn.get(target.block_id) === turnIdx;
  }
  if (target.kind === "multi_span") {
    return target.segments.some((seg) => blockToTurn.get(seg.block_id) === turnIdx);
  }
  const s = blockToTurn.get(target.start_block_id);
  const e = blockToTurn.get(target.end_block_id);
  if (s === undefined || e === undefined) return false;
  const lo = Math.min(s, e);
  const hi = Math.max(s, e);
  return turnIdx >= lo && turnIdx <= hi;
}

export function targetFirstTurn(
  target: QuotationTarget | null | undefined,
  blockToTurn: Map<string, number>,
): number | null {
  if (!target || target.kind === "whole_source") return null;
  if (target.kind === "text_span") {
    return blockToTurn.get(target.block_id) ?? null;
  }
  if (target.kind === "multi_span") {
    let minTurn: number | null = null;
    for (const seg of target.segments) {
      const t = blockToTurn.get(seg.block_id);
      if (t !== undefined && (minTurn === null || t < minTurn)) minTurn = t;
    }
    return minTurn;
  }
  const s = blockToTurn.get(target.start_block_id);
  const e = blockToTurn.get(target.end_block_id);
  if (s === undefined && e === undefined) return null;
  if (s === undefined) return e ?? null;
  if (e === undefined) return s;
  return Math.min(s, e);
}

export function describeQuotationTarget(
  target: QuotationTarget,
  blockToTurn: Map<string, number>,
): string {
  if (target.kind === "whole_source") return "整篇/整条";
  if (target.kind === "text_span") {
    const t = blockToTurn.get(target.block_id);
    const clip = target.exact.length > 26 ? `${target.exact.slice(0, 26)}…` : target.exact;
    return `${t ? `#${t} ` : ""}「${clip}」`;
  }
  if (target.kind === "multi_span") {
    const firstT = blockToTurn.get(target.segments[0]?.block_id ?? "");
    const lastT = blockToTurn.get(target.segments[target.segments.length - 1]?.block_id ?? "");
    const rangeLbl =
      firstT !== undefined && lastT !== undefined
        ? firstT === lastT
          ? `#${firstT} `
          : `#${Math.min(firstT, lastT)}–#${Math.max(firstT, lastT)} `
        : "";
    const joined = target.segments.map((s) => s.exact).join(" … ");
    const clip = joined.length > 26 ? `${joined.slice(0, 26)}…` : joined;
    return `${rangeLbl}「${clip}」`;
  }
  const s = blockToTurn.get(target.start_block_id);
  const e = blockToTurn.get(target.end_block_id);
  if (s !== undefined && e !== undefined) {
    return s === e ? `轮次 #${s}` : `区间 #${Math.min(s, e)}–#${Math.max(s, e)}`;
  }
  return `块范围`;
}

export function resolveStagingTarget(
  item: ResolvedStagingItem,
  quotationMap: Map<string, AnchoredQuotationDto>,
): QuotationTarget | null {
  if (!item.target) return null;
  if ("inline_target" in item.target) return item.target.inline_target;
  return quotationMap.get(item.target.quotation_id)?.target ?? null;
}

export function buildQuotationLookup(quotations: AnchoredQuotationDto[]) {
  const map = new Map<string, AnchoredQuotationDto>();
  for (const q of quotations) map.set(q.quotation_id, q);
  return map;
}

export function buildCodingByQuotation(codings: Coding[]) {
  const map = new Map<string, Coding>();
  for (const c of codings) map.set(c.quotation_id, c);
  return map;
}

export interface UndoEntry {
  label: string;
  undo: () => Promise<void>;
}

export function isDocumentSource(
  meta: { content_kind?: "conversation" | "document"; harness?: string } | null | undefined,
): boolean {
  if (!meta) return false;
  if (meta.content_kind) return meta.content_kind === "document";
  return meta.harness === "markdown";
}

/**
 * 18 distinct, low-saturation code colors (plus custom color picker in UI).
 */
export const MUTED_CODE_COLORS = [
  "#a84a42", // 砖红
  "#c2643d", // 陶橙
  "#b57b28", // 琥珀
  "#9a8b2e", // 橄榄金
  "#5f803c", // 苔绿
  "#3f7d52", // 松绿
  "#2f7d6d", // 青碧
  "#3a7a85", // 鸭青
  "#466a94", // 钢蓝
  "#4c5c9e", // 靛蓝
  "#6e5688", // 紫丁香
  "#8e4e7c", // 梅紫
  "#a4536b", // 豆沙红
  "#8c5a3c", // 焦褐
  "#7b6a58", // 暖灰褐
  "#5a6b7c", // 石板灰
  "#4a6b5d", // 黛绿
  "#86694a", // 砂岩
];

/* ==================== PURE TEXT-SPAN HIGHLIGHTING (ZERO CSS.highlights!) ==================== */

export interface HighlightSpan {
  start: number;
  end: number;
  id: string;
  kind: "saved" | "pending";
  color?: string;
}

function findAll(haystack: string, needle: string): number[] {
  if (!needle) return [];
  const res: number[] = [];
  let from = 0;
  while (from <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, from);
    if (idx === -1) break;
    res.push(idx);
    from = idx + 1;
  }
  return res;
}

function contextScore(
  hay: string,
  pos: number,
  len: number,
  prefix: string,
  suffix: string,
): number {
  let score = 0;
  if (prefix) {
    const before = hay.slice(Math.max(0, pos - prefix.length), pos);
    const n = Math.min(before.length, prefix.length);
    for (let i = 1; i <= n; i++) {
      if (before[before.length - i] === prefix[prefix.length - i]) score++;
      else break;
    }
  }
  if (suffix) {
    const after = hay.slice(pos + len, pos + len + suffix.length);
    const n = Math.min(after.length, suffix.length);
    for (let i = 0; i < n; i++) {
      if (after[i] === suffix[i]) score++;
      else break;
    }
  }
  return score;
}

export function locateTextSpanInText(
  text: string,
  target: Pick<TextSpanTarget, "exact" | "prefix" | "suffix" | "occurrence">,
): { start: number; end: number } | null {
  if (!text || !target.exact) return null;
  const hits = findAll(text, target.exact);
  if (hits.length === 1) {
    return { start: hits[0], end: hits[0] + target.exact.length };
  }
  if (hits.length > 1) {
    let best = hits[0];
    let bestScore = -1;
    let tied = false;
    for (const h of hits) {
      const s = contextScore(text, h, target.exact.length, target.prefix, target.suffix);
      if (s > bestScore) {
        bestScore = s;
        best = h;
        tied = false;
      } else if (s === bestScore) {
        tied = true;
      }
    }
    if (bestScore > 0 && !tied) {
      return { start: best, end: best + target.exact.length };
    }
    const idx =
      typeof target.occurrence === "number" &&
      target.occurrence >= 0 &&
      target.occurrence < hits.length
        ? target.occurrence
        : 0;
    return { start: hits[idx], end: hits[idx] + target.exact.length };
  }
  // Fallback: normalize whitespace (handles cross-paragraph / cross-list-item selections cleanly)
  const normChars: string[] = [];
  const rawIdxForNorm: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (/\s/.test(ch)) continue;
    normChars.push(ch);
    rawIdxForNorm.push(i);
  }
  const normHay = normChars.join("");
  const normNeedle = target.exact.replace(/\s+/g, "");
  if (!normNeedle) return null;
  const normHits = findAll(normHay, normNeedle);
  if (normHits.length > 0) {
    const normPrefix = target.prefix.replace(/\s+/g, "");
    const normSuffix = target.suffix.replace(/\s+/g, "");
    let best = normHits[0];
    let bestScore = -1;
    let tied = false;
    for (const h of normHits) {
      const s = contextScore(normHay, h, normNeedle.length, normPrefix, normSuffix);
      if (s > bestScore) {
        bestScore = s;
        best = h;
        tied = false;
      } else if (s === bestScore) {
        tied = true;
      }
    }
    const chosen =
      bestScore > 0 && !tied
        ? best
        : normHits[
            typeof target.occurrence === "number" &&
            target.occurrence >= 0 &&
            target.occurrence < normHits.length
              ? target.occurrence
              : 0
          ];
    const start = rawIdxForNorm[chosen];
    const end = rawIdxForNorm[chosen + normNeedle.length - 1] + 1;
    return { start, end };
  }

  // Fallback 2: strip Markdown block prefixes (`- `, `* `, `+ `, `1. `, `# `, `> `) & inline syntax
  // so raw-Markdown migrated exact spans (e.g. `- 让ai...` or `foo\n- bar`) anchor cleanly inside rendered DOM text.
  const stripMdCompact = (raw: string): { norm: string; rawIdx: number[] } => {
    let norm = "";
    const rawIdx: number[] = [];
    let lineStart = true;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (ch === "\n" || ch === "\r") {
        lineStart = true;
        continue;
      }
      if (lineStart) {
        const rest = raw.slice(i);
        const fenceLine = rest.match(/^[ \t]*(?:`{3,}|~{3,})[^\r\n]*/);
        if (fenceLine) {
          i += fenceLine[0].length - 1;
          lineStart = false;
          continue;
        }
        const tableSep = rest.match(/^[ \t]*\|?(?:[ \t]*:?-{3,}:?[ \t]*\|)+[ \t]*:?-{3,}:?[ \t]*\|?[ \t]*(?=\r?\n|$)/);
        if (tableSep) {
          i += tableSep[0].length - 1;
          lineStart = false;
          continue;
        }
        const m = rest.match(/^[ \t]*(?:#{1,6}[ \t]+|(?:>[ \t]*)+|[-*+][ \t]+|\d+\.[ \t]+)/);
        if (m) {
          i += m[0].length - 1;
          lineStart = false;
          continue;
        }
        if (!/[ \t]/.test(ch)) lineStart = false;
      }
      if (ch === "`" || ch === "*" || ch === "_" || ch === "|" || /\s/.test(ch)) continue;
      norm += ch.toLowerCase();
      rawIdx.push(i);
    }
    return { norm, rawIdx };
  };

  const mdHay = stripMdCompact(text);
  const mdNeedle = stripMdCompact(target.exact).norm;
  if (mdNeedle) {
    const mdHits = findAll(mdHay.norm, mdNeedle);
    if (mdHits.length > 0) {
      const mdPref = stripMdCompact(target.prefix).norm;
      const mdSuff = stripMdCompact(target.suffix).norm;
      let best = mdHits[0];
      let bestScore = -1;
      let tied = false;
      for (const h of mdHits) {
        const s = contextScore(mdHay.norm, h, mdNeedle.length, mdPref, mdSuff);
        if (s > bestScore) {
          bestScore = s;
          best = h;
          tied = false;
        } else if (s === bestScore) {
          tied = true;
        }
      }
      const chosen =
        bestScore > 0 && !tied
          ? best
          : mdHits[
              typeof target.occurrence === "number" &&
              target.occurrence >= 0 &&
              target.occurrence < mdHits.length
                ? target.occurrence
                : 0
            ];
      const start = mdHay.rawIdx[chosen];
      const end = mdHay.rawIdx[chosen + mdNeedle.length - 1] + 1;
      return { start, end };
    }
  }
  return null;
}

export interface TextSegment {
  text: string;
  /** All spans covering this atomic slice, ordered innermost-first (pending first, then shortest). */
  spans: HighlightSpan[];
  /** Primary (innermost) span for convenience. */
  span?: HighlightSpan;
}

/**
 * Atomic boundary-point slicing for overlapping & nested spans (zero CSS.highlights).
 * Never drops nested spans or chops overlapping spans; deterministic ordering on same-start ties.
 */
export function sliceTextWithHighlights(text: string, spans: HighlightSpan[]): TextSegment[] {
  if (!spans.length || !text) return [{ text, spans: [] }];
  const valid = spans
    .map((s) => ({
      ...s,
      start: Math.max(0, Math.min(text.length, s.start)),
      end: Math.max(0, Math.min(text.length, s.end)),
    }))
    .filter((s) => s.end > s.start);

  if (!valid.length) return [{ text, spans: [] }];

  const pointSet = new Set<number>([0, text.length]);
  for (const sp of valid) {
    pointSet.add(sp.start);
    pointSet.add(sp.end);
  }
  const points = Array.from(pointSet).sort((a, b) => a - b);

  const out: TextSegment[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (b <= a) continue;
    const covering = valid
      .filter((sp) => sp.start <= a && sp.end >= b)
      .sort((x, y) => {
        if (x.kind !== y.kind) return x.kind === "pending" ? -1 : 1;
        const lenDiff = x.end - x.start - (y.end - y.start);
        if (lenDiff !== 0) return lenDiff;
        if (x.start !== y.start) return x.start - y.start;
        return x.id.localeCompare(y.id);
      });
    out.push({
      text: text.slice(a, b),
      spans: covering,
      span: covering[0],
    });
  }
  return out;
}

/* ==================== LOCAL-ONLY DUAL READING POSITION (NEVER IN ONEDRIVE meta.json!) ==================== */

export interface LocalReadingPosition {
  readingTurn: number;
  lastJumpFromTurn: number | null;
  updatedAt: number;
}

function readPosKey(slug: string, sourceId: string): string {
  return `tracecraft:readpos:v1:${slug}:${sourceId}`;
}

export function loadLocalReadingPosition(slug: string, sourceId: string): LocalReadingPosition | null {
  try {
    const raw = window.localStorage.getItem(readPosKey(slug, sourceId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LocalReadingPosition>;
    if (typeof parsed.readingTurn !== "number" || !Number.isFinite(parsed.readingTurn)) return null;
    return {
      readingTurn: parsed.readingTurn,
      lastJumpFromTurn:
        typeof parsed.lastJumpFromTurn === "number" && Number.isFinite(parsed.lastJumpFromTurn)
          ? parsed.lastJumpFromTurn
          : null,
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

export function saveLocalReadingPosition(slug: string, sourceId: string, pos: LocalReadingPosition): void {
  try {
    window.localStorage.setItem(readPosKey(slug, sourceId), JSON.stringify(pos));
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Capture a W3C TextQuoteSelector-compatible TextSpanTarget from a browser Selection
 * constrained inside a `[data-block-id]` container.
 */
export function extractSelectionTarget(
  container: HTMLElement,
  blockId: string,
  selection: Selection,
): { target: TextSpanTarget; rect: DOMRect } | null {
  if (selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) {
    return null;
  }
  const exact = range.toString();
  if (!exact.trim()) return null;

  // Compute plain text offset inside container by walking filtered text nodes (skipping UI badges & warnings)
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let fullText = "";
  let startOffset = -1;
  let endOffset = -1;
  let endResolvedExact = false;

  let node: Node | null;
  while ((node = walker.nextNode())) {
    if (node.parentElement?.closest(".reanchor-warn, .code-inline-badge, .hl-drag-handle")) continue;
    const val = node.nodeValue ?? "";
    const base = fullText.length;
    if (node === range.startContainer) {
      startOffset = base + range.startOffset;
    } else if (startOffset < 0 && val.length > 0 && range.comparePoint(node, 0) === 0) {
      startOffset = base;
    }
    if (node === range.endContainer) {
      endOffset = base + range.endOffset;
      endResolvedExact = true;
    } else if (!endResolvedExact && val.length > 0 && range.comparePoint(node, val.length) === 0) {
      endOffset = base + val.length;
    }
    fullText += val;
  }

  if (startOffset < 0 || endOffset <= startOffset) {
    const fallbackIdx = fullText.indexOf(exact);
    if (fallbackIdx >= 0) {
      startOffset = fallbackIdx;
      endOffset = fallbackIdx + exact.length;
    } else {
      startOffset = 0;
      endOffset = fullText.length;
    }
  }

  const exactFromContainer = fullText.slice(startOffset, endOffset) || exact;
  const prefix = fullText.slice(Math.max(0, startOffset - 32), startOffset);
  const suffix = fullText.slice(endOffset, Math.min(fullText.length, endOffset + 32));
  const hits = findAll(fullText, exactFromContainer);
  const occurrence = Math.max(0, hits.indexOf(startOffset));
  const rect = range.getBoundingClientRect();

  return {
    target: {
      kind: "text_span",
      block_id: blockId,
      exact: exactFromContainer,
      prefix,
      suffix,
      occurrence,
    },
    rect,
  };
}

export interface FilteredBlockTextMap {
  fullText: string;
  nodes: Array<{ node: Text; start: number; end: number }>;
}

export function collectFilteredBlockText(container: HTMLElement): FilteredBlockTextMap {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let fullText = "";
  const nodes: Array<{ node: Text; start: number; end: number }> = [];
  let node: Node | null;
  while ((node = walker.nextNode())) {
    if (node.parentElement?.closest(".reanchor-warn, .code-inline-badge, .hl-drag-handle")) continue;
    const val = node.nodeValue ?? "";
    if (!val) continue;
    const start = fullText.length;
    fullText += val;
    nodes.push({ node: node as Text, start, end: fullText.length });
  }
  return { fullText, nodes };
}

export function caretOffsetFromPointInBlock(
  container: HTMLElement,
  x: number,
  y: number,
  textMap?: FilteredBlockTextMap,
): number | null {
  const map = textMap ?? collectFilteredBlockText(container);
  if (map.nodes.length === 0) return null;

  let hitNode: Node | null = null;
  let hitOffset = 0;

  const docAny = document as Document & {
    caretPositionFromPoint?: (px: number, py: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (px: number, py: number) => Range | null;
  };
  if (typeof docAny.caretPositionFromPoint === "function") {
    const pos = docAny.caretPositionFromPoint(x, y);
    if (pos) {
      hitNode = pos.offsetNode;
      hitOffset = pos.offset;
    }
  } else if (typeof docAny.caretRangeFromPoint === "function") {
    const rng = docAny.caretRangeFromPoint(x, y);
    if (rng) {
      hitNode = rng.startContainer;
      hitOffset = rng.startOffset;
    }
  }

  if (!hitNode || !container.contains(hitNode)) return null;
  const hitEl = hitNode instanceof HTMLElement ? hitNode : hitNode.parentElement;
  if (hitEl?.closest(".reanchor-warn, .code-inline-badge, .hl-drag-handle")) return null;

  if (hitNode.nodeType === Node.TEXT_NODE) {
    const entry = map.nodes.find((n) => n.node === hitNode);
    if (!entry) return null;
    return entry.start + Math.max(0, Math.min(hitOffset, entry.end - entry.start));
  }

  // Element node hit (e.g. pointer slightly past line end or between paragraphs): resolve cleanly via Range
  try {
    const ptRange = document.createRange();
    const maxOff = hitNode.childNodes.length;
    ptRange.setStart(hitNode, Math.max(0, Math.min(hitOffset, maxOff)));
    ptRange.collapse(true);
    for (const entry of map.nodes) {
      const cmp = ptRange.comparePoint(entry.node, 0);
      if (cmp >= 0) return entry.start;
    }
    return map.fullText.length;
  } catch {
    return null;
  }
}

export function buildTextSpanFromBlockOffsets(
  fullText: string,
  blockId: string,
  rawStart: number,
  rawEnd: number,
): TextSpanTarget | null {
  const start = Math.max(0, Math.min(rawStart, fullText.length));
  const end = Math.max(start, Math.min(rawEnd, fullText.length));
  if (end <= start) return null;
  const exact = fullText.slice(start, end);
  if (!exact.trim()) return null;
  const prefix = fullText.slice(Math.max(0, start - 32), start);
  const suffix = fullText.slice(end, Math.min(fullText.length, end + 32));
  const hits = findAll(fullText, exact);
  const occurrence = Math.max(0, hits.indexOf(start));
  return {
    kind: "text_span",
    block_id: blockId,
    exact,
    prefix,
    suffix,
    occurrence,
  };
}

function visibleSelectionAnchorRect(range: Range): DOMRect {
  const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 || r.height > 0);
  for (let i = rects.length - 1; i >= 0; i--) {
    const r = rects[i];
    if (r.top >= 40 && r.bottom <= window.innerHeight - 20) return r;
  }
  return rects[rects.length - 1] ?? range.getBoundingClientRect();
}

function extractSpanFromRangeInBlock(
  container: HTMLElement,
  blockId: string,
  subRange: Range,
): TextSpanTarget | null {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let fullText = "";
  let startOffset = -1;
  let endOffset = -1;
  let endResolvedExact = false;

  let node: Node | null;
  while ((node = walker.nextNode())) {
    if (node.parentElement?.closest(".reanchor-warn, .code-inline-badge, .hl-drag-handle")) continue;
    const val = node.nodeValue ?? "";
    const base = fullText.length;
    if (node === subRange.startContainer) {
      startOffset = base + subRange.startOffset;
    } else if (startOffset < 0 && val.length > 0 && subRange.comparePoint(node, 0) === 0) {
      startOffset = base;
    }
    if (node === subRange.endContainer) {
      endOffset = base + subRange.endOffset;
      endResolvedExact = true;
    } else if (!endResolvedExact && val.length > 0 && subRange.comparePoint(node, val.length) === 0) {
      endOffset = base + val.length;
    }
    fullText += val;
  }

  if (startOffset < 0 || endOffset <= startOffset) return null;
  return buildTextSpanFromBlockOffsets(fullText, blockId, startOffset, endOffset);
}

/**
 * Extract single-block `TextSpanTarget` OR cross-block Zotero-style `MultiSpanTarget`
 * from a live DOM Selection inside a reading stage.
 */
export function extractMultiBlockSelectionTarget(
  stageRoot: HTMLElement,
  selection: Selection,
): { target: TextSpanTarget | MultiSpanTarget; rect: DOMRect; truncatedBlockId?: string } | null {
  if (selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!stageRoot.contains(range.startContainer) || !stageRoot.contains(range.endContainer)) {
    return null;
  }
  if (!range.toString().trim()) return null;

  const startEl =
    range.startContainer instanceof HTMLElement
      ? range.startContainer
      : range.startContainer.parentElement;
  const endEl =
    range.endContainer instanceof HTMLElement
      ? range.endContainer
      : range.endContainer.parentElement;
  const startBlock = startEl?.closest<HTMLElement>("[data-block-id]") ?? null;
  const endBlock = endEl?.closest<HTMLElement>("[data-block-id]") ?? null;

  if (startBlock && startBlock === endBlock && stageRoot.contains(startBlock)) {
    const bid = startBlock.dataset.blockId;
    if (!bid) return null;
    const single = extractSelectionTarget(startBlock, bid, selection);
    if (!single) return null;
    return {
      target: single.target,
      rect: single.rect,
      truncatedBlockId: startBlock.dataset.truncated === "true" ? bid : undefined,
    };
  }

  const proseBlocks = Array.from(stageRoot.querySelectorAll<HTMLElement>(".t-prose[data-block-id]"));
  const segments: TextSpanTarget[] = [];

  for (const el of proseBlocks) {
    const bid = el.dataset.blockId;
    if (!bid) continue;
    const blockRange = document.createRange();
    blockRange.selectNodeContents(el);
    if (range.compareBoundaryPoints(Range.END_TO_START, blockRange) >= 0) continue;
    if (range.compareBoundaryPoints(Range.START_TO_END, blockRange) <= 0) continue;

    const sub = document.createRange();
    if (range.compareBoundaryPoints(Range.START_TO_START, blockRange) > 0) {
      sub.setStart(range.startContainer, range.startOffset);
    } else {
      sub.setStart(blockRange.startContainer, blockRange.startOffset);
    }
    if (range.compareBoundaryPoints(Range.END_TO_END, blockRange) < 0) {
      sub.setEnd(range.endContainer, range.endOffset);
    } else {
      sub.setEnd(blockRange.endContainer, blockRange.endOffset);
    }

    const seg = extractSpanFromRangeInBlock(el, bid, sub);
    if (seg) segments.push(seg);
  }

  if (segments.length === 0) return null;
  const rect = visibleSelectionAnchorRect(range);
  if (segments.length === 1) {
    return { target: segments[0], rect };
  }
  return {
    target: { kind: "multi_span", segments },
    rect,
  };
}

export function isQuotationTargetEqual(a: QuotationTarget, b: QuotationTarget): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "whole_source") return true;
  if (a.kind === "block_range" && b.kind === "block_range") {
    return a.start_block_id === b.start_block_id && a.end_block_id === b.end_block_id;
  }
  if (a.kind === "text_span" && b.kind === "text_span") {
    return (
      a.block_id === b.block_id &&
      a.exact === b.exact &&
      a.prefix === b.prefix &&
      a.suffix === b.suffix &&
      (a.occurrence ?? 0) === (b.occurrence ?? 0)
    );
  }
  if (a.kind === "multi_span" && b.kind === "multi_span") {
    return (
      a.segments.length === b.segments.length &&
      a.segments.every((seg, i) => isQuotationTargetEqual(seg, b.segments[i]))
    );
  }
  return false;
}

export type { Quotation };
