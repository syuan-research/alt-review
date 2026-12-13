export * from "./anchoring.js";
import { reanchorBlockSpan } from "./anchoring.js";
import type { NormalizedBlock, Quotation, ReanchorResult } from "./types.js";

const fallback: ReanchorResult = {
  matched: false, start_offset: 0, end_offset: 0, strategy: "fallback_block",
};

export interface QuotationEvidenceResolution {
  completeness: "complete" | "partial" | "unmatched";
  matched: boolean;
  located_segments: Array<{ block_id: string; start_offset: number; end_offset: number }>;
  located_range?: { start_block_id: string; end_block_id: string };
  missing_excerpts: string[];
}

/** Resolve once against the stored source, preserving incomplete migration evidence. */
export function resolveQuotationEvidence(
  quotation: Pick<Quotation, "target" | "fields">,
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
    const anchor = block ? reanchorBlockSpan(block, span) : fallback;
    if (anchor.matched) {
      located_segments.push({
        block_id: span.block_id, start_offset: anchor.start_offset, end_offset: anchor.end_offset,
      });
    } else {
      missing.add(span.exact);
    }
    return anchor;
  });
  let targetMatched: boolean;
  switch (target.kind) {
    case "whole_source": targetMatched = true; break;
    case "pdf_region": targetMatched = blocks.has(target.block_id); break;
    case "block_range": targetMatched = blocks.has(target.start_block_id) && blocks.has(target.end_block_id); break;
    case "text_span":
    case "multi_span": targetMatched = anchors.length > 0 && anchors.every((anchor) => anchor.matched); break;
    default: throw new Error("Unknown quotation target");
  }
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
      completeness: matched ? "complete" : located_segments.length ? "partial" : "unmatched",
      matched, located_segments, missing_excerpts: [...missing],
      ...(matched && target.kind === "block_range" ? {
        located_range: { start_block_id: target.start_block_id, end_block_id: target.end_block_id },
      } : {}),
    },
  };
}

/** Transient presentation limits never change the stored evidence verdict. */
export type ProjectionStatus = "visible" | "hidden" | "unmounted" | "original_unavailable" | "mapping_degraded";

export function targetState({ target, fields }: Pick<Quotation, "target" | "fields">) {
  return {
    target,
    migration_needs_reanchor: fields?.migration_needs_reanchor === true,
    migration_unmatched_segments: Array.isArray(fields?.migration_unmatched_segments)
      ? fields.migration_unmatched_segments.filter((v): v is string => typeof v === "string") : [],
  };
}
export type TargetState = ReturnType<typeof targetState>;

export function quotationContext(quote: Quotation, blocks: readonly NormalizedBlock[]) {
  const { target } = quote;
  switch (target.kind) {
    case "whole_source":
      return { excerpt: blocks[0]?.content ?? "", block_id: blocks[0]?.block_id, context: blocks.slice() };
    case "block_range": {
      const start = blocks.findIndex(b => b.block_id === target.start_block_id);
      const end = blocks.findIndex(b => b.block_id === target.end_block_id);
      const context = start >= 0 && end >= start ? blocks.slice(start, end + 1) : [];
      return { excerpt: context.map(b => b.content).join("\n"), block_id: target.start_block_id, context };
    }
    case "pdf_region":
      return { excerpt: target.excerpt || "PDF p." + target.page_number, block_id: target.block_id,
        context: blocks.filter(b => b.block_id === target.block_id) };
    case "multi_span":
    case "text_span": {
      const spans = target.kind === "text_span" ? [target] : target.segments;
      const byId = new Map(blocks.map(b => [b.block_id, b]));
      const { evidence } = resolveQuotationEvidence(quote, byId);
      const turns = new Set(evidence.located_segments.map(s => byId.get(s.block_id)?.turn_idx));
      return { excerpt: spans.map(s => s.exact).join("\n…\n"), block_id: spans[0]?.block_id,
        context: blocks.filter(b => turns.has(b.turn_idx)) };
    }
  }
}
