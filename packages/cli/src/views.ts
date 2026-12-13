import {
  resolveQuotationEvidence, type NormalizedBlock, type QuotationTarget, type SourceDetailDto, type SourceBlockPreviewDto,
  type ReanchorResult, type TextSpanTarget, type WorkbenchSourceDetailDto, type WorkspaceStore,
} from "@tracecraft/core";
import { InputError, projectSlug } from "./inputs.js";

const TOOL_PREVIEW_HALF = 16 * 1024;

function previewBlock(block: NormalizedBlock): SourceBlockPreviewDto {
  const { meta_data, ...visible } = block;
  if (block.kind !== "tool_result" || Buffer.byteLength(block.content) <= TOOL_PREVIEW_HALF * 2) return visible;
  const content = Buffer.from(block.content, "utf8");
  let head = TOOL_PREVIEW_HALF;
  let tail = content.length - TOOL_PREVIEW_HALF;
  while ((content[head] & 0xc0) === 0x80) head--;
  while ((content[tail] & 0xc0) === 0x80) tail++;
  return {
    ...visible,
    content: content.toString("utf8", 0, head) + "\n…\n" + content.toString("utf8", tail),
    content_truncated: true,
    content_length: content.length,
  };
}

export function workbenchSource(detail: SourceDetailDto): WorkbenchSourceDetailDto {
  return { ...detail, blocks: detail.blocks.map(previewBlock) };
}

export function windowAnnotations(detail: SourceDetailDto, start: number, end: number) {
  const positions = new Map(detail.blocks.map((block, index) => [block.block_id, index]));
  const first = detail.blocks.findIndex((block) => block.turn_idx >= start && block.turn_idx <= end);
  const last = detail.blocks.findLastIndex((block) => block.turn_idx >= start && block.turn_idx <= end);
  const touchesWindow = (target: QuotationTarget) => {
    if (target.kind === "whole_source") return true;
    if (first < 0) return false;
    if (target.kind === "text_span") {
      const position = positions.get(target.block_id);
      return position !== undefined && position >= first && position <= last;
    }
    if (target.kind === "multi_span") {
      return target.segments.some((seg) => {
        const position = positions.get(seg.block_id);
        return position !== undefined && position >= first && position <= last;
      });
    }
    const left = positions.get(target.start_block_id);
    const right = positions.get(target.end_block_id);
    return left !== undefined && right !== undefined && left <= last && right >= first;
  };
  const quotations = detail.quotations.filter((quote) => touchesWindow(quote.target));
  const ids = new Set(quotations.map((quote) => quote.quotation_id));
  return {
    quotations,
    codings: detail.codings.filter((coding) => ids.has(coding.quotation_id)),
    staging: detail.staging.filter(({ target }) =>
      !target || ("quotation_id" in target ? ids.has(target.quotation_id) : touchesWindow(target.inline_target))),
  };
}

/** Read evidence without exporting annotation metadata into a blind-review prompt. */
export function showQuotation(
  store: WorkspaceStore,
  quotationId: string,
  opts: { project?: string; blind?: boolean; context: number },
) {
  const projects = opts.project ? [projectSlug(store, opts.project)] : store.listProjects().map(({ slug }) => slug);
  const matches = projects.flatMap((project) =>
    store.listQuotations(project).filter((quote) => quote.quotation_id === quotationId).map((quote) => ({ project, quote })));
  if (!matches.length) throw new InputError("Quotation not found.", 404);
  if (matches.length > 1) throw new InputError("Specify the Quotation's project with --project.");
  const { project, quote } = matches[0];
  const meta = store.getSourceMeta(project, quote.source_id);
  if (meta.trashed_at) throw new InputError("Restore the Source before reading its Quotations.", 409);
  const blocks = store.getSourceBlocks(project, quote.source_id);
  const positions = new Map(blocks.map((block, index) => [block.block_id, index]));
  const rawBlock = ({ block_id, turn_idx, kind, role, content }: NormalizedBlock) =>
    ({ block_id, turn_idx, kind, role, content });
  const resolved = resolveQuotationEvidence(quote, new Map(blocks.map((block) => [block.block_id, block])));
  const span = (target: TextSpanTarget, anchor: ReanchorResult) => {
    if (opts.blind && !anchor.matched) return { matched: false } as const;
    const index = positions.get(target.block_id);
    const block = index === undefined ? undefined : blocks[index];
    return {
      block_id: target.block_id, turn_idx: block?.turn_idx ?? null,
      matched: anchor.matched,
      ...(anchor.matched ? {
        start_offset: anchor.start_offset, end_offset: anchor.end_offset,
        content: block!.content.slice(anchor.start_offset, anchor.end_offset),
      } : { content: target.exact }),
    };
  };
  const target = quote.target;
  let start = 0;
  let end = blocks.length - 1;
  if (target.kind === "block_range") {
    start = positions.get(target.start_block_id) ?? -1;
    end = positions.get(target.end_block_id) ?? -1;
  }
  const segments = target.kind === "text_span" ? [span(target, {
    ...resolved.anchor, matched: resolved.evidence.located_segments.length > 0,
  })] :
    target.kind === "multi_span" ? target.segments.map((item, i) => span(item, resolved.segment_anchors![i])) :
    start >= 0 && end >= start ? blocks.slice(start, end + 1).map((block) => ({ ...rawBlock(block), matched: true })) : [];
  const selectedTurns = new Set(segments.flatMap((part) => "turn_idx" in part && part.turn_idx != null ? [part.turn_idx] : []));
  const allTurns = [...new Set(blocks.map(({ turn_idx }) => turn_idx))];
  const first = allTurns.findIndex((turn) => selectedTurns.has(turn));
  const last = allTurns.findLastIndex((turn) => selectedTurns.has(turn));
  const context = opts.context && first >= 0 ? {
    before: new Set(allTurns.slice(Math.max(0, first - opts.context), first)),
    after: new Set(allTurns.slice(last + 1, last + 1 + opts.context)),
  } : undefined;
  const result = {
    project_slug: project, quotation_id: quote.quotation_id, source_id: quote.source_id,
    turn_idx: allTurns[first] ?? null,
    target: opts.blind
      ? target.kind === "multi_span" ? { kind: target.kind, block_ids: target.segments.map((item) => item.block_id) }
        : target.kind === "text_span" ? { kind: target.kind, block_id: target.block_id }
        : target.kind === "block_range" ? { kind: target.kind, start_block_id: target.start_block_id, end_block_id: target.end_block_id }
        : { kind: target.kind }
      : target,
    segments,
    matched: resolved.evidence.matched,
    ...(context ? { context: {
      before: blocks.filter((block) => context.before.has(block.turn_idx)).map(rawBlock),
      after: blocks.filter((block) => context.after.has(block.turn_idx)).map(rawBlock),
    } } : {}),
  };
  if (opts.blind) return result;
  const coding = store.listCodings(project, quote.source_id).find((item) => item.quotation_id === quote.quotation_id);
  return { ...result, evidence: resolved.evidence, coding: coding ? { coding_id: coding.coding_id, code_ids: coding.code_ids, memo: coding.memo } : null };
}
