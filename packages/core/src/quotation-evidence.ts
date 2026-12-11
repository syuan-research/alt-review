import { reanchorTextSpan } from "./anchoring.js";
import type { NormalizedBlock, Quotation, ReanchorResult } from "./types.js";

const fallback: ReanchorResult = {
  matched: false, start_offset: 0, end_offset: 0, strategy: "fallback_block",
};

export interface QuotationEvidenceResolution {
  matched: boolean;
  located_segments: Array<{ block_id: string; start_offset: number; end_offset: number }>;
  located_range?: { start_block_id: string; end_block_id: string };
  missing_excerpts: string[];
}

/** Resolve once against the stored source, preserving incomplete migration evidence. */
export function resolveQuotationEvidence(
  quotation: Quotation,
  blocks: ReadonlyMap<string, NormalizedBlock>,
): { anchor: ReanchorResult; segment_anchors?: ReanchorResult[]; evidence: QuotationEvidenceResolution } {
  const { target, fields } = quotation;
  const missing = new Set(
    Array.isArray(fields?.migration_unmatched_segments)
      ? fields.migration_unmatched_segments.filter((entry): entry is string => typeof entry === "string")
      : [],
  );
  const located_segments: QuotationEvidenceResolution["located_segments"] = [];
  const spans = target.kind === "multi_span" ? target.segments : target.kind === "text_span" ? [target] : [];
  const anchors = spans.map((span) => {
    const block = blocks.get(span.block_id);
    const anchor = block ? reanchorTextSpan(block.content, span) : fallback;
    if (anchor.matched) {
      located_segments.push({
        block_id: span.block_id, start_offset: anchor.start_offset, end_offset: anchor.end_offset,
      });
    } else {
      missing.add(span.exact);
    }
    return anchor;
  });
  const targetMatched = target.kind === "whole_source" ||
    (target.kind === "block_range"
      ? blocks.has(target.start_block_id) && blocks.has(target.end_block_id)
      : anchors.length > 0 && anchors.every((anchor) => anchor.matched));
  const matched = targetMatched && fields?.migration_needs_reanchor !== true && missing.size === 0;
  const first = anchors[0];
  const anchor: ReanchorResult = {
    matched, start_offset: first?.start_offset ?? 0,
    end_offset: target.kind === "multi_span" ? (anchors.at(-1)?.end_offset ?? 0) : (first?.end_offset ?? 0),
    strategy: matched ? (first?.strategy ?? "exact") : "fallback_block",
  };
  return {
    anchor,
    ...(target.kind === "multi_span" ? { segment_anchors: anchors } : {}),
    evidence: {
      matched, located_segments, missing_excerpts: [...missing],
      ...(matched && target.kind === "block_range" ? {
        located_range: { start_block_id: target.start_block_id, end_block_id: target.end_block_id },
      } : {}),
    },
  };
}
