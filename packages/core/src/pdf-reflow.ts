import { displayRanges, type CanonicalRange, type ProjectionSlice } from "./anchoring.js";
import { resolveQuotationEvidence } from "./quotation-evidence.js";
import type { NormalizedBlock, Quotation, PdfRegionTarget } from "./types.js";
import type { PdfBox, PdfItemRun, PdfLayout, PdfPageLayoutV2 } from "./pdf-layout.js";

export interface ReflowText {
  kind: "heading" | "paragraph" | "list_item" | "caption";
  level?: number;
  display_text: string;
  slices: ProjectionSlice[];
  seams: (CanonicalRange & { bridgeable: boolean })[];
  page_numbers: number[];
}
export interface ComplexBlock {
  kind: "complex_block";
  page_number: number;
  role: string;
  bbox?: PdfBox;
  caption_text?: string;
  caption_box?: PdfBox;
  has_bbox: boolean;
}
export interface PdfReflowDocument {
  status: "ready" | "legacy-v1" | "degraded";
  nodes: (ReflowText | ComplexBlock)[];
  omitted_regions: (CanonicalRange & { page_number: number })[];
}
type Line = CanonicalRange & {
  text: string;
  page: PdfPageLayoutV2;
  runs: PdfItemRun[];
  x: number;
  y: number;
  size: number;
  margin: string;
  tag?: string;
  path?: string;
};
function median(values: number[]) {
  return values.sort((a, b) => a - b)[Math.floor(values.length / 2)] || 10;
}
function pageLines(block: NormalizedBlock, page: PdfPageLayoutV2): Line[] {
  const lines: Line[] = [];
  let i = 0;
  for (const match of block.content.matchAll(/[^\r\n]+/g)) {
    const text = match[0].trim();
    if (!text) continue;
    const start = match.index! + match[0].indexOf(text),
      end = start + text.length;
    while (i < page.runs.length && page.runs[i].end_offset <= start) i++;
    const runs: PdfItemRun[] = [];
    for (let j = i; j < page.runs.length && page.runs[j].start_offset < end; j++) runs.push(page.runs[j]);
    const first = runs[0];
    const x = first?.x_pt ?? 0,
      y = first?.y_pt ?? page.height_pt / 2;
    const band = y > page.height_pt * 0.9 ? "top" : y < page.height_pt * 0.1 ? "bottom" : "";
    const path = first?.structure_path ?? [];
    const tagged = path.findLastIndex((s) => /^(H[1-6]?|P|LI|Caption|Figure|Table|Formula|Artifact):/.test(s));
    lines.push({
      block_id: block.block_id,
      start_offset: start,
      end_offset: end,
      page,
      text,
      x,
      y,
      runs,
      size: median(runs.map((r) => r.font_size_pt)),
      tag: tagged >= 0 ? path[tagged].split(":")[0] : first?.role,
      path: tagged >= 0 ? path.slice(0, tagged + 1).join("/") : undefined,
      margin: band && band + ":" + text.replace(/\d+/g, "#").replace(/\s+/g, " ").toLowerCase(),
    });
  }
  return lines;
}

const caption = /^(fig(?:ure)?\.?|table|algorithm|图|表)\s*[\dIVX]+[a-z]?(?:[.:：]|\s*\(continued\)|$)/i;
function classify(line: Line, bodySize: number): ReflowText["kind"] {
  if (/^H[1-6]?$/.test(line.tag ?? "")) return "heading";
  if (line.tag === "Caption") return "caption";
  if (line.tag === "LI") return "list_item";
  if (caption.test(line.text)) return "caption";
  if (line.tag === "P") return "paragraph";
  if (
    line.text.length < 125 &&
    (line.size >= bodySize * 1.17 ||
      /^\d+(?:\.\d+)*\.\s+[A-Z][^.!?]{2,65}$/.test(line.text) ||
      /^(?:\d+(?:\.\d+)*\.?\s+)?(?:abstract|introduction|methods?|results?|discussion|conclusions?|references|acknowledg[e]?ments?)$/i.test(
        line.text,
      ))
  )
    return "heading";
  if (/^(?:[•▪◦‣]|[-–]|\(?\d+[.)])\s+/.test(line.text)) return "list_item";
  return "paragraph";
}

function continues(prev: Line, next: Line) {
  if (prev.path && next.path && prev.path !== next.path) return false;
  const closed = /[.?!:。？！：]["'”’)]?$/.test(prev.text);
  if (next.page !== prev.page)
    return (
      next.page.page_number === prev.page.page_number + 1 &&
      !closed &&
      /^[a-z]/.test(next.text) &&
      next.x <= next.page.width_pt * 0.14
    );
  if (prev.path && prev.path === next.path) return true;
  const dx = next.x - prev.x,
    dy = prev.y - next.y;
  if (Math.abs(dx) > next.page.width_pt * 0.3 || dy < -prev.size) return !closed && /^[a-z]/.test(next.text);
  return dy <= 1.85 * prev.size && !(closed && (dx > prev.size * 0.6 || dy > 1.45 * prev.size));
}

// Only remove a visible hyphen with corroborating evidence. A lexical hyphen stays visible.
function softHyphen(left: string, right: string, words: Set<string>) {
  if (left.endsWith("\u00ad")) return true;
  const a = /([a-z]{2,})-$/.exec(left)?.[1],
    b = /^[a-z]+/.exec(right)?.[0];
  if (!a || !b || /^(?:non|well|self|high|low|long|short|real|cross|state|pre|post|multi|co|re|data)$/.test(a))
    return false;
  return (
    !words.has(a + "-" + b) &&
    (words.has(a + b) ||
      /^(?:tion|tions|ing|ment|ments|ness|ity|ities|able|ably|tive|tively|ical|ically|ally|ously|ated|ating|ation|ations|ences|ence|ance|ization|izing|ual|uals|pants|lation|lated)$/.test(
        b,
      ))
  );
}
function appendLine(node: ReflowText, line: Line, words: Set<string>) {
  const last = node.slices.at(-1);
  if (last) {
    const hyphen = /[-\u00ad]$/.test(node.display_text);
    if (hyphen && softHyphen(node.display_text, line.text, words)) {
      node.display_text = node.display_text.slice(0, -1);
      last.end_offset--;
      last.display_end--;
    } else if (!hyphen && !(/\p{Script=Han}$/u.test(node.display_text) && /^\p{Script=Han}/u.test(line.text))) {
      node.display_text += " ";
    }
    if (last.block_id === line.block_id)
      node.seams.push({
        block_id: line.block_id,
        start_offset: last.end_offset,
        end_offset: line.start_offset,
        bridgeable: true,
      });
  }
  if (node.page_numbers.at(-1) !== line.page.page_number) node.page_numbers.push(line.page.page_number);
  const display_start = node.display_text.length;
  node.display_text += line.text;
  node.slices.push({
    block_id: line.block_id,
    start_offset: line.start_offset,
    end_offset: line.end_offset,
    display_start,
    display_end: node.display_text.length,
  });
}

export function buildPdfReflowDocument(blocks: readonly NormalizedBlock[], layout: PdfLayout): PdfReflowDocument {
  const doc: PdfReflowDocument = { status: "ready", nodes: [], omitted_regions: [] };
  if (layout.version !== 2 || layout.canonical_version !== "band-v2") return { ...doc, status: "legacy-v1" };
  const byId = new Map(blocks.map((b) => [b.block_id, b]));
  if (layout.pages.some((p) => (p.has_text_layer && p.mapping_status !== "exact") || !byId.has(p.block_id)))
    return { ...doc, status: "degraded" };
  const pages = layout.pages.map((page) => (page.has_text_layer ? pageLines(byId.get(page.block_id)!, page) : []));
  const margins = new Map<string, Set<number>>();
  const words = new Set<string>();
  for (const lines of pages)
    for (const l of lines) {
      for (const word of l.text.match(/[A-Za-z]+(?:-[A-Za-z]+)*/g) ?? []) words.add(word.toLowerCase());
      if (!l.margin) continue;
      const seen = margins.get(l.margin) ?? new Set<number>();
      seen.add(l.page.page_number);
      margins.set(l.margin, seen);
    }
  // Dense tables can outnumber body lines on a page. Use the document's text-weighted
  // median as the floor so ordinary paragraphs do not turn into dozens of headings.
  const weights = new Map<number, number>();
  let total = 0;
  for (const page of layout.pages)
    for (const r of page.runs) {
      const count = r.end_offset - r.start_offset;
      weights.set(r.font_size_pt, (weights.get(r.font_size_pt) ?? 0) + count);
      total += count;
    }
  let bodySize = 0;
  for (const [size, weight] of [...weights].sort(([a], [b]) => a - b)) {
    total -= 2 * weight;
    if (total <= 0) {
      bodySize = size;
      break;
    }
  }
  let prev: Line | undefined;
  for (const [index, page] of layout.pages.entries()) {
    const lines = pages[index],
      size = Math.max(bodySize, median(lines.map((l) => l.size)));
    // Keep multi-panel diagrams intact. Their labels otherwise become dozens
    // of disconnected paragraphs before the drawing in the reading view.
    const figureCaption = lines.find(l => l.y < page.height_pt * .45 && /^(fig(?:ure)?\.?|图)\s*\d+/i.test(l.text));
    const panels = figureCaption && lines.filter(l => l.y > figureCaption.y && /^\([A-Z]\)(?:\s|$)/.test(l.text));
    let panelBox: PdfBox | undefined;
    if (figureCaption && panels && panels.length >= 2) {
      const top = Math.min(page.height_pt, Math.max(...panels.map(p => p.y + p.size)) + 14);
      const bottom = figureCaption.y + figureCaption.size;
      const left = Math.max(0, Math.min(...panels.map(p=>p.x))-14);
      panelBox = { x_pt:left, y_pt:bottom, width_pt:page.width_pt - 2*left, height_pt:top-bottom };
      if (panelBox.width_pt < page.width_pt * .65 || panelBox.height_pt < size*4) panelBox = undefined;
    }
    const objects = (page.complex_blocks ?? []).map((o) => ({ ...o, added: false }));
    const addObject = (obj: (typeof objects)[number] | undefined, role: string, label?: string) => {
      if (obj) obj.added = true;
      doc.nodes.push({
        kind: "complex_block",
        page_number: page.page_number,
        role,
        bbox: obj?.bbox,
        has_bbox: !!obj,
        caption_text: label,
      });
    };
    if (!page.has_text_layer) addObject(undefined, "Scan");
    let visible = !page.has_text_layer;
    for (const l of lines) {
      if (
        (panelBox && l.y >= panelBox.y_pt && l.y < panelBox.y_pt + panelBox.height_pt) ||
        (l.margin && ((margins.get(l.margin)?.size ?? 0) >= 2 || /^[-–—]?\s*\d+\s*[-–—]?$/.test(l.text))) ||
        l.tag === "Artifact" ||
        (l.runs.length &&
          l.runs.every(
            (r) =>
              r.vertical ||
              (Math.abs(r.transform[1]) > Math.abs(r.transform[0]) * 3 &&
                (r.x_pt < page.width_pt * 0.09 || r.x_pt > page.width_pt * 0.91)),
          ))
      ) {
        doc.omitted_regions.push({
          block_id: l.block_id,
          start_offset: l.start_offset,
          end_offset: l.end_offset,
          page_number: page.page_number,
        });
        continue;
      }
      visible = true;
      const kind = classify(l, size);
      const object = objects.find((o) =>
        l.runs.some(
          (r) => o.structure_path.length && o.structure_path.every((p, i) => p === r.structure_path?.[i]),
        ),
      );
      if (!object && /^(Figure|Formula|Table)$/.test(l.tag ?? "") && kind !== "caption") {
        if (!prev || prev.path !== l.path) addObject(undefined, l.tag!);
        prev = l;
        continue;
      }
      if (object && kind !== "caption") {
        if (!object.added) addObject(object, object.role);
        prev = undefined;
        continue;
      }
      if (kind === "caption") {
        const role = /^(table|表)/i.test(l.text) ? "Table" : "Figure";
        const near = objects
          .filter(
            (o) => o.role === role && l.x <= o.bbox.x_pt + o.bbox.width_pt + size && l.x >= o.bbox.x_pt - size * 3,
          )
          .map((o) => ({
            o,
            d: Math.min(Math.abs(l.y - o.bbox.y_pt), Math.abs(l.y - o.bbox.y_pt - o.bbox.height_pt)),
          }))
          .sort((a, b) => a.d - b.d)[0];
        const related = near && near.d < size * 5 ? near.o : undefined;
        const existing = related && doc.nodes.find((n) => n.kind === "complex_block" && n.bbox === related.bbox);
        if (existing?.kind === "complex_block") existing.caption_text = l.text;
        else addObject(related, role, l.text);
        const figure = existing ?? doc.nodes.at(-1);
        if (figure?.kind === "complex_block") {
          const right = Math.max(l.x, ...l.runs.map(r => r.x_pt + r.width_pt));
          figure.caption_box = { x_pt: l.x, y_pt: l.y, width_pt: right - l.x, height_pt: l.size };
          if (panelBox && l === figureCaption) {
            figure.bbox = panelBox;
            figure.has_bbox = true;
          }
        }
      }
      const last = doc.nodes.at(-1);
      if (
        !prev ||
        !last ||
        last.kind === "complex_block" ||
        last.kind === "heading" ||
        kind !== "paragraph" ||
        !continues(prev, l)
      ) {
        doc.nodes.push({
          kind,
          display_text: "",
          slices: [],
          seams: [],
          page_numbers: [],
          ...(kind === "heading" ? { level: Number(l.tag?.[1]) || (l.size > size * 1.45 ? 1 : 2) } : {}),
        });
      }
      appendLine(doc.nodes.at(-1) as ReflowText, l, words);
      prev = l;
    }
    for (const o of objects) if (!o.added) addObject(o, o.role);
    if (!visible && !objects.length) addObject(undefined, "Page");
  }
  return doc;
}

export function extractPdfRegionText(
  block: NormalizedBlock,
  page: PdfPageLayoutV2,
  rect: PdfRegionTarget["rect_pt"],
) {
  if (!page.has_text_layer) return { text: "", reason: "no_text_layer" as const };
  if (page.mapping_status !== "exact" || block.block_id !== page.block_id)
    return { text: "", reason: "degraded" as const };
  let text = "",
    end = -1;
  for (const { x_pt: x, y_pt: y, width_pt: w, height_pt: h, start_offset: a, end_offset: b } of page.runs) {
    const dx = Math.min(x + w, rect.x + rect.width) - Math.max(x, rect.x);
    const dy = Math.min(y + h, rect.y + rect.height + 0.5) - Math.max(y, rect.y - 0.5);
    const center =
      x + w / 2 >= rect.x &&
      x + w / 2 <= rect.x + rect.width &&
      y + h / 2 >= rect.y - 0.5 &&
      y + h / 2 <= rect.y + rect.height + 0.5;
    if (!center && !(dx > 0 && dy > 0 && dx * dy >= (w * h) / 2)) continue;
    if (end >= 0 && a > end) text += block.content.slice(end, a).includes("\n") ? "\n" : " ";
    text += block.content.slice(a, b);
    end = b;
  }
  return text.trim() ? { text: text.trim() } : { text: "", reason: "empty_region" as const };
}

const omission = "\n[…]\n";
function textNodes(doc: PdfReflowDocument) {
  return doc.nodes.filter((n): n is ReflowText => n.kind !== "complex_block");
}
function excerpts(nodes: ReflowText[], ranges: readonly CanonicalRange[]) {
  return nodes.flatMap((node, index) => {
    const spans = ranges.flatMap((r) => displayRanges(node.slices, r));
    if (!spans.length) return [];
    let end = spans[0].start,
      text = "";
    for (const s of spans) {
      const gap = node.display_text.slice(end, s.start);
      text += (gap.trim() ? omission : gap) + node.display_text.slice(s.start, s.end);
      end = s.end;
    }
    return [{ index, text }];
  });
}
export function extractCleanTextForRanges(doc: PdfReflowDocument, ranges: readonly CanonicalRange[]) {
  const nodes = textNodes(doc);
  return excerpts(nodes, ranges)
    .map((e) => e.text)
    .join("\n\n");
}

type CopyOptions = {
  blocks: readonly NormalizedBlock[];
  quotation: Pick<Quotation, "target" | "fields">;
  title: string;
  reflow?: PdfReflowDocument;
  codes?: string[];
  memo?: string;
  context?: "paragraph" | "neighbors";
  useClean?: boolean;
};
export function formatEvidenceCopyPayload(opts: CopyOptions) {
  const { blocks, quotation, reflow, title } = opts;
  const byId = new Map(blocks.map((b) => [b.block_id, b]));
  const { evidence } = resolveQuotationEvidence(quotation, byId);
  const t = quotation.target;
  let ranges = evidence.located_segments;
  if (t.kind === "whole_source" || (t.kind === "block_range" && evidence.matched)) {
    const selected =
      t.kind === "whole_source"
        ? blocks
        : blocks.slice(
            blocks.findIndex((b) => b.block_id === t.start_block_id),
            blocks.findIndex((b) => b.block_id === t.end_block_id) + 1,
          );
    ranges = selected.map((b) => ({ block_id: b.block_id, start_offset: 0, end_offset: b.content.length }));
  }
  const warn =
    evidence.completeness === "partial"
      ? "[部分证据待核对，缺 " + Math.max(1, evidence.missing_excerpts.length) + " 段]"
      : evidence.completeness === "unmatched"
        ? "[证据未定位]"
        : "";
  const join = (...parts: (string | undefined)[]) => parts.filter(Boolean).join("\n");
  const selected = ranges.map((r) => byId.get(r.block_id)!);
  const pdf = typeof selected[0]?.fields?.page_number === "number";
  const location = selected.map((b) => (pdf ? Number(b.fields?.page_number) : blocks.indexOf(b) + 1));
  const citation =
    title +
    (location.length
      ? " · " + (pdf ? "p." : "§") + location[0] + (location.at(-1) !== location[0] ? "–" + location.at(-1) : "")
      : "");
  const continuous = (i: number) => {
    if (!i || t.kind !== "multi_span") return true;
    const prev = ranges[i - 1],
      next = ranges[i];
    if (
      reflow?.nodes.some(
        (n) =>
          n.kind !== "complex_block" &&
          n.slices.some(
            (s, j) =>
              s.block_id === prev.block_id &&
              s.end_offset === prev.end_offset &&
              n.slices[j + 1]?.block_id === next.block_id &&
              n.slices[j + 1].start_offset === next.start_offset,
          ),
      )
    )
      return true;
    return selected[i] === selected[i - 1]
      ? prev.end_offset === next.start_offset
      : blocks.indexOf(selected[i]) === blocks.indexOf(selected[i - 1]) + 1 &&
          !selected[i - 1].content.slice(prev.end_offset).trim() &&
          !selected[i].content.slice(0, next.start_offset).trim();
  };
  const raw = join(
    ranges
      .map(
        (r, i) =>
          (i ? (continuous(i) ? "\n" : omission) : "") + selected[i].content.slice(r.start_offset, r.end_offset),
      )
      .join(""),
    warn,
  );
  const nodes = reflow?.status === "ready" ? textNodes(reflow) : [];
  const hits = excerpts(nodes, ranges);
  const clean = nodes.length
    ? join(
        hits
          .map((e, i) => {
            if (!i) return e.text;
            const previous = hits[i - 1];
            const split = ranges.some(
              (r, j) =>
                !continuous(j) &&
                displayRanges(nodes[e.index].slices, r).length &&
                displayRanges(nodes[previous.index].slices, ranges[j - 1]).length,
            );
            return (split ? omission : "\n\n") + e.text;
          })
          .join(""),
        warn,
      )
    : raw;
  const with_citation = join(opts.useClean && clean ? clean : raw, "— " + citation);
  const contextIndexes = new Set<number>();
  if (opts.context) {
    const delta = opts.context === "neighbors" ? 1 : 0;
    const indexes = nodes.length ? hits.map((h) => h.index) : selected.map((b) => blocks.indexOf(b));
    for (const i of indexes) for (let j = i - delta; j <= i + delta; j++) if (j >= 0) contextIndexes.add(j);
  }
  const context = [...contextIndexes]
    .map((i) => (nodes.length ? nodes[i]?.display_text : blocks[i]?.content))
    .filter(Boolean)
    .join("\n\n");
  return {
    raw,
    clean,
    with_citation,
    for_agent: join(
      with_citation,
      context && "\n上下文\n" + context,
      opts.codes?.length ? "编码 · " + opts.codes.join("、") : "",
      opts.memo && "Memo · " + opts.memo,
    ),
  };
}
export function extractCleanTextForQuotation(
  doc: PdfReflowDocument,
  blocks: readonly NormalizedBlock[],
  quotation: CopyOptions["quotation"],
) {
  return formatEvidenceCopyPayload({ blocks, quotation, reflow: doc, title: "" }).clean;
}
