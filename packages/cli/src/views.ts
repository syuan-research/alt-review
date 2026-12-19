import {
  resolveQuotationEvidence, type NormalizedBlock, type QuotationTarget, type SourceDetailDto, type SourceBlockPreviewDto,
  type ReanchorResult, type TextSpanTarget, type WorkbenchSourceDetailDto, type WorkspaceStore,
} from "@alt-review/core";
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
    const inside = (id: string) => {
      const position = positions.get(id);
      return first >= 0 && position !== undefined && position >= first && position <= last;
    };
    switch (target.kind) {
      case "whole_source": return true;
      case "text_span":
      case "pdf_region": return inside(target.block_id);
      case "multi_span": return target.segments.some(seg => inside(seg.block_id));
      case "block_range": break;
      default: return false;
    }
    if (first < 0) return false;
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
  if (target.kind === "pdf_region") {
    const { page_number, rect_pt } = target;
    const region = { page_number, rect_pt, matched: resolved.evidence.matched };
    if (opts.blind) return region;
    const coding = store.listCodings(project, quote.source_id).find(c => c.quotation_id === quote.quotation_id);
    return { ...region, project_slug: project, quotation_id: quote.quotation_id, source_id: quote.source_id,
      target, evidence: resolved.evidence, coding: coding ?? null, segments: [] };
  }
  const segments = (() => {
    switch (target.kind) {
      case "text_span": return [span(target, {
        ...resolved.anchor, matched: resolved.evidence.located_segments.length > 0,
      })];
      case "multi_span": return target.segments.map((item, i) => span(item, resolved.segment_anchors![i]));
      case "whole_source": return blocks.map(block => ({ ...rawBlock(block), matched: true }));
      case "block_range": {
        const start = positions.get(target.start_block_id) ?? -1, end = positions.get(target.end_block_id) ?? -1;
        return start >= 0 && end >= start ? blocks.slice(start, end + 1).map(block => ({ ...rawBlock(block), matched: true })) : [];
      }
    }
  })();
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

/** One-shot export of all annotations (quotations, codes, segment memos) on a Source for efficient Agent/reviewer consumption. */
export function buildSourceAnnotationsView(
  store: WorkspaceStore,
  project: string,
  sourceId: string,
) {
  const meta = store.getSourceMeta(project, sourceId);
  const blocks = store.getSourceBlocks(project, sourceId);
  const byBlock = new Map(blocks.map((block) => [block.block_id, block]));
  const positions = new Map(blocks.map((block, index) => [block.block_id, index]));
  const codeMap = new Map(store.getCodebook(project).codes.map((code) => [code.code_id, code]));
  const quotations = store.listQuotations(project, sourceId);
  const codingByQuote = new Map(store.listCodings(project, sourceId).map((coding) => [coding.quotation_id, coding]));
  const isPdf = meta.harness === "pdf";
  const isDoc = meta.content_kind === "document" || isPdf || meta.harness === "docx" || meta.harness === "markdown" || meta.harness === "text";

  const formatLoc = (blockId: string) => {
    const blk = byBlock.get(blockId);
    if (!blk) return blockId;
    if (isPdf && typeof blk.fields?.page_number === "number") return `p.${blk.fields.page_number}`;
    return isDoc ? `§${blk.turn_idx}` : `Turn ${blk.turn_idx}`;
  };

  const items = quotations.map((quote) => {
    const resolved = resolveQuotationEvidence(quote, byBlock);
    const coding = codingByQuote.get(quote.quotation_id) ?? null;
    const t = quote.target;
    let location = "Whole Source";
    let sortKey = -1;
    let excerpt = "";
    if (t.kind === "pdf_region") {
      location = "p." + t.page_number;
      sortKey = positions.get(t.block_id) ?? 999_999;
      excerpt = t.excerpt || "PDF region";
    } else if (t.kind === "text_span") {
      location = formatLoc(t.block_id);
      sortKey = positions.get(t.block_id) ?? 999_999;
      excerpt = resolved.anchor.matched && byBlock.has(t.block_id)
        ? byBlock.get(t.block_id)!.content.slice(resolved.anchor.start_offset, resolved.anchor.end_offset)
        : t.exact;
    } else if (t.kind === "multi_span") {
      const firstLoc = formatLoc(t.segments[0].block_id);
      const lastLoc = formatLoc(t.segments.at(-1)!.block_id);
      location = firstLoc === lastLoc ? firstLoc : `${firstLoc}–${lastLoc}`;
      sortKey = positions.get(t.segments[0].block_id) ?? 999_999;
      excerpt = t.segments.map((seg, i) => {
        const a = resolved.segment_anchors?.[i];
        const b = byBlock.get(seg.block_id);
        return a?.matched && b ? b.content.slice(a.start_offset, a.end_offset) : seg.exact;
      }).join("\n…\n");
    } else if (t.kind === "block_range") {
      const firstLoc = formatLoc(t.start_block_id);
      const lastLoc = formatLoc(t.end_block_id);
      location = firstLoc === lastLoc ? firstLoc : `${firstLoc}–${lastLoc}`;
      sortKey = positions.get(t.start_block_id) ?? 999_999;
      const s = positions.get(t.start_block_id) ?? -1;
      const e = positions.get(t.end_block_id) ?? -1;
      excerpt = s >= 0 && e >= s ? blocks.slice(s, e + 1).map((b) => b.content).join("\n\n").slice(0, 800) : "";
    }
    const codes = (coding?.code_ids ?? []).map((cid) => ({
      code_id: cid,
      name: codeMap.get(cid)?.name ?? cid,
    }));
    return {
      sortKey,
      quotation_id: quote.quotation_id,
      location,
      target_kind: t.kind,
      matched: resolved.evidence.matched,
      excerpt,
      codes,
      segment_memo: coding?.memo ?? "",
      updated_at: coding?.updated_at ?? quote.updated_at,
    };
  });

  items.sort((a, b) => a.sortKey - b.sortKey);
  const annotations = items.map(({ sortKey: _s, ...rest }) => rest);

  return {
    project_slug: project,
    source_id: meta.source_id,
    title: meta.title,
    harness: meta.harness,
    original_path: meta.raw_ref?.original_path ?? null,
    annotation_count: annotations.length,
    annotations,
  };
}

export function formatSourceAnnotationsMarkdown(view: ReturnType<typeof buildSourceAnnotationsView>): string {
  const lines: string[] = [
    `# ${view.title} — Annotations (${view.annotation_count})`,
    `- source_id: \`${view.source_id}\` · project: \`${view.project_slug}\` · harness: \`${view.harness}\``,
    ...(view.original_path ? [`- original_path: \`${view.original_path}\``] : []),
    "",
  ];
  if (view.annotations.length === 0) {
    lines.push("（暂无标注或 Segment Memo）");
    return lines.join("\n") + "\n";
  }
  for (const [idx, item] of view.annotations.entries()) {
    const codeTags = item.codes.length ? item.codes.map((c) => `\`${c.name}\``).join(", ") : "`未编码`";
    const status = item.matched ? "" : " ⚠未完全定位";
    lines.push(`## ${idx + 1}. ${item.location} · ${codeTags} (\`${item.quotation_id}\`)${status}`);
    if (item.excerpt.trim()) {
      for (const qline of item.excerpt.trim().split(/\r?\n/)) {
        lines.push(`> ${qline}`);
      }
    }
    if (item.segment_memo.trim()) {
      lines.push("");
      lines.push(`**Segment Memo:** ${item.segment_memo.trim()}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}
