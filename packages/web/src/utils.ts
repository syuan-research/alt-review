import type {
  AnchoredQuotationDto,
  Coding,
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
  if (target.kind === "whole_source") return "整条轨迹";
  if (target.kind === "text_span") {
    const t = blockToTurn.get(target.block_id);
    const clip = target.exact.length > 26 ? `${target.exact.slice(0, 26)}…` : target.exact;
    return `${t ? `#${t} ` : ""}「${clip}」`;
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

/**
 * Muted, low-saturation code colors for new codes (never garish neon).
 */
export const MUTED_CODE_COLORS = [
  "#a84a42",
  "#a87a28",
  "#3f7d52",
  "#3a7a75",
  "#466a94",
  "#6e5688",
  "#8c5a3c",
  "#5a6b7c",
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

  // Compute plain text offset inside container by walking text nodes up to range start
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let fullText = "";
  let startOffset = -1;
  let endOffset = -1;

  let node: Node | null;
  while ((node = walker.nextNode())) {
    if (node.parentElement?.closest(".reanchor-warn")) continue;
    const val = node.nodeValue ?? "";
    if (node === range.startContainer) {
      startOffset = fullText.length + range.startOffset;
    }
    if (node === range.endContainer) {
      endOffset = fullText.length + range.endOffset;
    }
    fullText += val;
  }

  if (startOffset < 0 || endOffset <= startOffset) {
    // Fallback when range anchor is an element node
    const preRange = document.createRange();
    preRange.selectNodeContents(container);
    preRange.setEnd(range.startContainer, range.startOffset);
    startOffset = preRange.toString().length;
    endOffset = startOffset + exact.length;
    fullText = container.textContent ?? "";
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
  return false;
}

export type { Quotation };
