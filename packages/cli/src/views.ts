import type {
  NormalizedBlock, QuotationTarget, SourceDetailDto, SourceBlockPreviewDto, WorkbenchSourceDetailDto,
} from "@tracecraft/core";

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
