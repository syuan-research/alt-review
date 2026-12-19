import { translate } from "./i18n/index.js";
import { buildTextSpanAnchor, reanchorTextSpan } from "@alt-review/core/evidence";
import type {
  AnchoredQuotationDto,
  Coding,
  MultiSpanTarget,
  Quotation,
  QuotationTarget,
  ResolvedStagingItem,
  SourceBlockPreviewDto,
  TextSpanTarget,
} from "@alt-review/core";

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
      return translate("k0738");
    case "assistant":
      return translate("k0739");
    case "system":
      return translate("k0265");
    case "tool":
      return translate("k0740");
    default:
      return role;
  }
}

export function quotationExcerpt(target: QuotationTarget): string {
  switch (target.kind) {
    case "pdf_region": return `PDF p.${target.page_number} ${target.excerpt ?? translate("k0307")}`;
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
  switch (target.kind) {
    case "whole_source": return false;
    case "text_span":
    case "pdf_region": return blockToTurn.get(target.block_id) === turnIdx;
    case "multi_span": return target.segments.some(seg => blockToTurn.get(seg.block_id) === turnIdx);
    case "block_range": {
      const start = blockToTurn.get(target.start_block_id), end = blockToTurn.get(target.end_block_id);
      return start !== undefined && end !== undefined && turnIdx >= Math.min(start, end) && turnIdx <= Math.max(start, end);
    }
  }
}

export function targetFirstTurn(
  target: QuotationTarget | null | undefined,
  blockToTurn: Map<string, number>,
): number | null {
  if (!target) return null;
  switch (target.kind) {
    case "whole_source": return null;
    case "text_span":
    case "pdf_region": return blockToTurn.get(target.block_id) ?? null;
    case "multi_span": {
      for (const span of target.segments) {
        const turn = blockToTurn.get(span.block_id);
        if (turn !== undefined) return turn;
      }
      return null;
    }
    case "block_range": return blockToTurn.get(target.start_block_id) ?? blockToTurn.get(target.end_block_id) ?? null;
  }
}

export function describeQuotationTarget(
  target: QuotationTarget,
  blockToTurn: Map<string, number>,
): string {
  if (target.kind === "pdf_region") return quotationExcerpt(target);
  if (target.kind === "whole_source") return translate("k1133");
  if (target.kind === "text_span") {
    const t = blockToTurn.get(target.block_id);
    const clip = target.exact.length > 26 ? `${target.exact.slice(0, 26)}…` : target.exact;
    return `${t ? `#${t} ` : ""}${translate("k1305", { v0: clip })}`;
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
    return `${rangeLbl}${translate("k1305", { v0: clip })}`;
  }
  if (target.kind !== "block_range") return translate("k1134");
  const s = blockToTurn.get(target.start_block_id);
  const e = blockToTurn.get(target.end_block_id);
  if (s !== undefined && e !== undefined) {
    return s === e ? translate("k1297", { v0: s }) : translate("k1298", { v0: Math.min(s, e), v1: Math.max(s, e) });
  }
  return translate("k1299");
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

export function locateTextSpanInText(
  text: string, target: TextSpanTarget,
): { start: number; end: number } | null {
  const hit = reanchorTextSpan(text, target);
  return hit.matched ? { start: hit.start_offset, end: hit.end_offset } : null;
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
  return `alt-review:readpos:v1:${slug}:${sourceId}`;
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

  const target = buildTextSpanFromBlockOffsets(fullText, blockId, startOffset, endOffset);
  return target ? { target, rect: range.getBoundingClientRect() } : null;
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
  const target = buildTextSpanAnchor(fullText, start, end, blockId);
  const hit = reanchorTextSpan(fullText, target);
  return hit.matched && hit.start_offset === start && hit.end_offset === end ? target : null;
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
  if (a.kind === "pdf_region" && b.kind === "pdf_region") {
    return a.raw_sha256 === b.raw_sha256 && a.page_number === b.page_number && a.excerpt === b.excerpt &&
      a.rect_pt.x === b.rect_pt.x && a.rect_pt.y === b.rect_pt.y &&
      a.rect_pt.width === b.rect_pt.width && a.rect_pt.height === b.rect_pt.height;
  }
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
