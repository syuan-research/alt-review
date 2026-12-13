import type { NormalizedBlock, ReanchorResult, TextSpanTarget } from "./types.js";

const CONTEXT_WINDOW = 32;

function findAllOccurrences(haystack: string, needle: string): number[] {
  if (!needle) return [];
  const positions: number[] = [];
  let from = 0;
  while (from <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, from);
    if (idx === -1) break;
    positions.push(idx);
    from = idx + 1;
  }
  return positions;
}

/**
 * Normalize text for cross-surface matching (Markdown raw source vs. rendered browser DOM):
 * strips inline markdown wrappers (`**`, `__`, `` ` ``, `*`) and collapses whitespace while
 * retaining a character-to-original-offset map so matched spans map back to raw offsets.
 */
function normalizeWithMap(raw: string, markdown = true): { norm: string; rawOffsets: number[] } {
  let norm = "";
  const rawOffsets: number[] = [];
  let inSpace = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    // Skip lightweight inline markdown formatting markers
    if (markdown && (ch === "`" || ch === "*" || ch === "_")) {
      continue;
    }
    if (/\s/.test(ch)) {
      if (!inSpace && norm.length > 0) {
        norm += " ";
        rawOffsets.push(i);
        inSpace = true;
      }
      continue;
    }
    inSpace = false;
    const lower = ch.toLowerCase();
    norm += lower;
    for (let j = 0; j < lower.length; j++) rawOffsets.push(i);
  }
  if (norm.endsWith(" ")) {
    norm = norm.slice(0, -1);
    rawOffsets.pop();
  }
  return { norm, rawOffsets };
}

function scoreContext(
  haystack: string,
  pos: number,
  len: number,
  prefix: string,
  suffix: string,
): number {
  let score = 0;
  if (prefix) {
    const before = haystack.slice(Math.max(0, pos - prefix.length), pos);
    const minLen = Math.min(before.length, prefix.length);
    for (let i = 1; i <= minLen; i++) {
      if (before[before.length - i] === prefix[prefix.length - i]) score++;
      else break;
    }
  }
  if (suffix) {
    const after = haystack.slice(pos + len, pos + len + suffix.length);
    const minLen = Math.min(after.length, suffix.length);
    for (let i = 0; i < minLen; i++) {
      if (after[i] === suffix[i]) score++;
      else break;
    }
  }
  return score;
}

/**
 * Construct a W3C TextQuoteSelector-compatible anchor from raw character offsets in a block.
 */
export function buildTextSpanAnchor(
  blockText: string,
  startOffset: number,
  endOffset: number,
  blockId: string,
): TextSpanTarget {
  const start = Math.max(0, Math.min(startOffset, blockText.length));
  const end = Math.max(start, Math.min(endOffset, blockText.length));
  const exact = blockText.slice(start, end);
  const prefix = blockText.slice(Math.max(0, start - CONTEXT_WINDOW), start);
  const suffix = blockText.slice(end, Math.min(blockText.length, end + CONTEXT_WINDOW));
  const all = findAllOccurrences(blockText, exact);
  const occurrence = all.indexOf(start);
  return {
    kind: "text_span",
    block_id: blockId,
    exact,
    prefix,
    suffix,
    occurrence: occurrence >= 0 ? occurrence : 0,
  };
}

/**
 * Compact cross-block normalization: strips line-leading Markdown block prefixes
 * (`# `, `> `, `- `, `* `, `+ `, `1. `), inline formatting markers, and ALL whitespace
 * so selections dragged across paragraphs/list items/headings re-anchor cleanly.
 */
function normalizeCompactWithMap(raw: string): { norm: string; rawOffsets: number[] } {
  let norm = "";
  const rawOffsets: number[] = [];
  let lineStart = true;
  let inFence: { char: string; len: number } | null = null;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "\n" || ch === "\r") {
      lineStart = true;
      continue;
    }
    if (lineStart) {
      const rest = raw.slice(i);
      const fenceLine = rest.match(/^[ \t]*(`{3,}|~{3,})([^\r\n]*)/);
      if (fenceLine) {
        const marker = fenceLine[1];
        const trailing = fenceLine[2];
        if (!inFence) {
          inFence = { char: marker[0], len: marker.length };
          i += fenceLine[0].length - 1;
          lineStart = false;
          continue;
        }
        if (marker[0] === inFence.char && marker.length >= inFence.len && trailing.trim() === "") {
          inFence = null;
          i += fenceLine[0].length - 1;
          lineStart = false;
          continue;
        }
      }
      if (!inFence) {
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
      }
      if (!/[ \t]/.test(ch)) {
        lineStart = false;
      }
    }
    if (ch === "`" || ch === "*" || ch === "_" || (!inFence && ch === "|") || /\s/.test(ch)) {
      continue;
    }
    norm += ch.toLowerCase();
    rawOffsets.push(i);
  }
  return { norm, rawOffsets };
}

/** Convert a cut in an existing selector to one boundary in the original block. */
export function textSpanSplitBoundary(blockText: string, target: TextSpanTarget, offset: number, anchor: ReanchorResult): number {
  if (!anchor.matched) return -1;
  if (anchor.strategy !== "normalized_fuzzy") return anchor.start_offset + offset;
  const rawSlice = blockText.slice(anchor.start_offset, anchor.end_offset);
  for (const fn of [normalizeWithMap, normalizeCompactWithMap]) {
    const selected = fn(target.exact);
    const raw = fn(rawSlice);
    const boundary = selected.rawOffsets.findIndex((i) => i >= offset);
    const rawCut = raw.rawOffsets[boundary];
    if (selected.norm === raw.norm && boundary > 0 && rawCut !== undefined) {
      return anchor.start_offset + rawCut;
    }
  }
  return -1;
}

/**
 * Re-anchor a `TextSpanTarget` inside a block's text.
 * Never throws or silently drops; returns `strategy: "fallback_block"` with `matched: false`
 * if the text cannot be located so the UI can show a graceful "needs re-anchor" badge on the block.
 */
export function reanchorBlockSpan(block: NormalizedBlock, target: TextSpanTarget): ReanchorResult {
  return reanchorTextSpan(block.content, target, typeof block.fields?.page_number !== "number");
}

export function reanchorTextSpan(blockText: string, target: TextSpanTarget, markdown = true): ReanchorResult {
  const { exact, prefix, suffix, occurrence } = target;
  if (!exact || !blockText) {
    return { matched: false, start_offset: 0, end_offset: 0, strategy: "fallback_block" };
  }

  const hits = findAllOccurrences(blockText, exact);
  if (hits.length === 1) {
    return {
      matched: true,
      start_offset: hits[0],
      end_offset: hits[0] + exact.length,
      strategy: "exact",
    };
  }

  if (hits.length > 1) {
    // Prefer context match if prefix/suffix gives a clear winner; else fall back to occurrence index.
    let bestPos = hits[0];
    let bestScore = -1;
    let tied = false;
    for (const pos of hits) {
      const s = scoreContext(blockText, pos, exact.length, prefix, suffix);
      if (s > bestScore) {
        bestScore = s;
        bestPos = pos;
        tied = false;
      } else if (s === bestScore) {
        tied = true;
      }
    }
    if (bestScore > 0 && !tied) {
      return {
        matched: true,
        start_offset: bestPos,
        end_offset: bestPos + exact.length,
        strategy: "context",
      };
    }
    const idx =
      typeof occurrence === "number" && occurrence >= 0 && occurrence < hits.length
        ? occurrence
        : 0;
    return {
      matched: true,
      start_offset: hits[idx],
      end_offset: hits[idx] + exact.length,
      strategy: "occurrence",
    };
  }

  // Normalized fuzzy match (bridges rendered DOM text vs raw Markdown source, including cross-block selections)
  const normalizers = markdown ? [normalizeWithMap, normalizeCompactWithMap] : [(raw: string) => normalizeWithMap(raw, false)];
  for (const normFn of normalizers) {
    const hay = normFn(blockText);
    const needle = normFn(exact).norm;
    if (!needle) continue;
    const normHits = findAllOccurrences(hay.norm, needle);
    if (normHits.length > 0) {
      let chosen = normHits[0];
      if (normHits.length > 1) {
        const normPref = normFn(prefix).norm;
        const normSuff = normFn(suffix).norm;
        let bestScore = -1;
        for (const nh of normHits) {
          const s = scoreContext(hay.norm, nh, needle.length, normPref, normSuff);
          if (s > bestScore) {
            bestScore = s;
            chosen = nh;
          }
        }
      }
      const startOffset = hay.rawOffsets[chosen] ?? 0;
      const lastNormIdx = chosen + needle.length - 1;
      const endOffset = Math.min(blockText.length, (hay.rawOffsets[lastNormIdx] ?? startOffset) + 1);
      return {
        matched: true,
        start_offset: startOffset,
        end_offset: endOffset,
        strategy: "normalized_fuzzy",
      };
    }
  }

  return { matched: false, start_offset: 0, end_offset: 0, strategy: "fallback_block" };
}

export interface CanonicalRange { block_id: string; start_offset: number; end_offset: number }
export interface ProjectionSlice extends CanonicalRange { display_start: number; display_end: number }

/** Map a selection across verbatim projection slices. Omitted characters are explicit gaps. */
export function projectedRanges(slices: readonly ProjectionSlice[], start: number, end: number): CanonicalRange[] {
  return slices.flatMap(s => {
    const lo = Math.max(start, s.display_start), hi = Math.min(end, s.display_end);
    if (lo >= hi) return [];
    if (s.display_end - s.display_start !== s.end_offset - s.start_offset) throw new Error("Non-verbatim slice");
    return [{ block_id: s.block_id, start_offset: s.start_offset + lo - s.display_start,
      end_offset: s.start_offset + hi - s.display_start }];
  });
}

export function displayRanges(slices: readonly ProjectionSlice[], range: CanonicalRange) {
  return slices.flatMap(s => {
    const lo = Math.max(range.start_offset, s.start_offset), hi = Math.min(range.end_offset, s.end_offset);
    return s.block_id !== range.block_id || lo >= hi ? [] :
      [{ start: s.display_start + lo - s.start_offset, end: s.display_start + hi - s.start_offset }];
  });
}

/** Block iteration order is canonical. Bridge only a fully enclosed, explicitly soft seam. */
export function selectionTarget(blocks: readonly NormalizedBlock[], ranges: readonly CanonicalRange[],
  seams: readonly (CanonicalRange & { bridgeable: boolean })[] = []) {
  const byId = new Map(blocks.map((block, index) => [block.block_id, { block, index }]));
  const parts: CanonicalRange[] = [];
  for (const range of ranges) {
    const { block_id, start_offset: start, end_offset: end } = range;
    const entry = byId.get(block_id), prev = parts.at(-1);
    if (!entry || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start ||
        end > entry.block.content.length || (prev && byId.get(prev.block_id)!.index > entry.index))
      throw new Error("Invalid canonical selection order or range");
    if (prev?.block_id === block_id) {
      if (prev.end_offset > start) throw new Error("Overlapping canonical selection");
      if (prev.end_offset === start || seams.some(gap => gap.bridgeable && gap.block_id === block_id &&
          gap.start_offset === prev.end_offset && gap.end_offset === start)) {
        prev.end_offset = end;
        continue;
      }
    }
    parts.push({ ...range });
  }
  if (!parts.length) throw new Error("Empty selection");
  const segments = parts.map(({ block_id, start_offset, end_offset }) => {
    const { block } = byId.get(block_id)!;
    const span = buildTextSpanAnchor(block.content, start_offset, end_offset, block_id);
    const hit = reanchorBlockSpan(block, span);
    if (!hit.matched || hit.start_offset !== start_offset || hit.end_offset !== end_offset)
      throw new Error("Ambiguous text selection");
    return span;
  });
  return segments.length === 1 ? segments[0] : { kind: "multi_span" as const, segments };
}
