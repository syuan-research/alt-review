import { createHash } from "node:crypto";
import fs from "node:fs";
import JSZip from "jszip";
import { StoreError } from "./errors.js";
import { quotedIds } from "./memos.js";
import type { PdfPageLayout, PdfTextRun } from "./pdf-layout.js";
import { resolveQuotationEvidence } from "./quotation-evidence.js";
import { codeGuid, description, element, refiCodes, refiGuid, xmlText, XML_HEADER } from "./refi-codebook.js";
import type { WorkspaceStore } from "./store.js";
import type { NormalizedBlock } from "./types.js";

export interface ExportQdpxOptions {
  source_ids?: string[];
  code_ids?: string[];
  line_endings?: "lf" | "crlf";
}

interface UnexportedQuotation {
  quotation_id: string;
  source_id: string;
  reason: "unresolved_anchor" | "no_text_selection" | "pdf_layout_unavailable" | "pdf_geometry_unavailable";
  missing_excerpts?: string[];
  skipped_block_ids?: string[];
}

interface TextRange {
  block_id: string;
  start_offset: number;
  end_offset: number;
}

export interface QdpxExportReport {
  source_count: number;
  code_count: number;
  note_count: number;
  selection_count: number;
  unexported_or_partial: UnexportedQuotation[];
  source_warnings: Array<{ source_id: string; reason: "original_unavailable" | "layout_unavailable" }>;
  approximate_pdf_selections: Array<{ quotation_id: string; page: number }>;
}

function named(tag: string, guid: string, name: string, content = "") {
  return element(tag, { guid, name }, content);
}

function noteRef(id: string) {
  return element("NoteRef", { targetGUID: id });
}

function getArchive(store: WorkspaceStore, project: string, id: string): Buffer | undefined {
  try {
    return fs.readFileSync(store.getArchivedSourceFile(project, id));
  } catch (error) {
    if (error instanceof StoreError && error.code === "NOT_FOUND") return undefined;
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** REFI addresses Unicode code points in the emitted file; Tracecraft spans address stored UTF-16. */
function textProjection(blocks: readonly NormalizedBlock[], newline: string) {
  let length = 0;
  const normalize = (text: string) => text.replace(/\r\n|\r|\n/g, newline);
  const entries = new Map<string, { content: string; start: number }>();
  const chunks: string[] = [];
  for (const block of blocks) {
    if (block.fields?.has_text_layer === false || !block.content) continue;
    if (chunks.length && !/[\r\n]$/.test(chunks.at(-1)!) && !/^[\r\n]/.test(block.content)) {
      chunks.push(newline);
      length += newline.length;
    }
    entries.set(block.block_id, { content: block.content, start: length });
    const chunk = normalize(block.content);
    chunks.push(chunk);
    length += Array.from(chunk).length;
  }
  return {
    content: chunks.join(""),
    offset(blockId: string, offset: number) {
      const entry = entries.get(blockId);
      if (!entry) return undefined;
      // If an anchor ends between CR and LF, there is only one logical line break.
      return entry.start + Array.from(normalize(entry.content.slice(0, offset))).length;
    },
  };
}

// The v1 sidecar's unrotated CropBox uses bottom-left points. Keep PDF-space
// orientation here (including rotated pages), with outward integer bounds.
function pdfSelectionBounds(page: PdfPageLayout, run: PdfTextRun) {
  const clamp = (value: number, limit: number) => Math.max(0, Math.min(Math.floor(limit), value));
  const firstX = clamp(Math.floor(run.x_pt), page.width_pt);
  const firstY = clamp(Math.floor(run.y_pt), page.height_pt);
  const secondX = clamp(Math.ceil(run.x_pt + run.width_pt), page.width_pt);
  const secondY = clamp(Math.ceil(run.y_pt + run.height_pt), page.height_pt);
  if (secondX <= firstX || secondY <= firstY) return undefined;
  return { page: page.page_number - 1, firstX, firstY, secondX, secondY };
}

export async function exportQdpx(
  store: WorkspaceStore, project: string, opts: ExportQdpxOptions = {},
): Promise<{ bytes: Buffer; report: QdpxExportReport }> {
  const config = store.getProject(project);
  const zip = new JSZip();
  const newline = opts.line_endings === "crlf" ? "\r\n" : "\n";
  const researcher = refiGuid("researcher", config.slug);
  const report: QdpxExportReport = {
    source_count: 0, code_count: 0, note_count: 0, selection_count: 0,
    unexported_or_partial: [], source_warnings: [], approximate_pdf_selections: [],
  };
  const allCodes = store.getCodebook(project).codes.filter((code) => !code.merged_into);
  const selectedCodes = opts.code_ids && new Set(opts.code_ids);
  if (selectedCodes) {
    for (const id of selectedCodes) {
      if (!allCodes.some((code) => code.code_id === id)) throw new StoreError("NOT_FOUND", "Active Code not found: " + id);
    }
    for (let size = -1; size !== selectedCodes.size;) {
      size = selectedCodes.size;
      for (const { code_id, parent_id } of allCodes) {
        if (parent_id && selectedCodes.has(parent_id)) selectedCodes.add(code_id);
      }
    }
  }
  const byCode = new Map(allCodes.map((code) => [code.code_id, code]));
  const exportCodes = new Set(selectedCodes ?? byCode.keys());
  for (const id of exportCodes) {
    const parent = byCode.get(id)?.parent_id;
    if (parent && byCode.has(parent)) exportCodes.add(parent);
  }
  const codes = allCodes.filter((code) => exportCodes.has(code.code_id));
  const codeRefs = new Map(codes.filter((code) => !selectedCodes || selectedCodes.has(code.code_id))
    .map((code) => [code.code_id, codeGuid(code)]));
  report.code_count = codes.length;

  const selectedSources = opts.source_ids && new Set(opts.source_ids);
  const sources = store.listSourceMetas(project).filter((meta) => !selectedSources || selectedSources.has(meta.source_id));
  const quotesBySource = new Map<string, ReturnType<WorkspaceStore["listQuotations"]>>();
  for (const quote of store.listQuotations(project)) {
    const quotes = quotesBySource.get(quote.source_id) ?? [];
    quotes.push(quote);
    quotesBySource.set(quote.source_id, quotes);
  }
  const codingByQuote = new Map(store.listCodings(project).map((coding) => [coding.quotation_id, coding]));
  const memos = store.listMemos(project).map((memo) => ({ ...memo, quotes: new Set(quotedIds(memo.markdown)) }));
  const memoByQuote = new Map<string, typeof memos>();
  for (const memo of memos) {
    for (const id of memo.quotes) {
      const linked = memoByQuote.get(id) ?? [];
      linked.push(memo);
      memoByQuote.set(id, linked);
    }
  }
  const notes = new Map<string, string>();
  const noteLinks = new Map<string, string>();
  const linkedMemos = new Set<string>();
  const groups = new Map<string, string[]>();
  const sourceXml: string[] = [];

  const addNote = (id: string, name: string, text: string) => {
    const guid = refiGuid("note", id);
    notes.set(guid, element("Note", { guid, name, creatingUser: researcher },
      element("PlainTextContent", {}, xmlText(text))));
    return noteRef(guid);
  };

  const file = (name: string, content: string | Buffer) => {
    zip.file("sources/" + name, content);
    return "internal://" + name;
  };

  for (const source of sources) {
    const id = source.source_id;
    const guid = refiGuid("source", id);
    const blocks = store.getSourceBlocks(project, id);
    const positions = new Map(blocks.map((block, index) => [block.block_id, index]));
    const byBlock = new Map(blocks.map((block) => [block.block_id, block]));
    const binary = source.harness === "pdf" || source.harness === "docx";
    const archived = binary ? getArchive(store, project, id) : undefined;
    if (binary && !archived) report.source_warnings.push({ source_id: id, reason: "original_unavailable" });
    const pdf = source.harness === "pdf" && archived;
    let pages: Map<string, PdfPageLayout> | undefined;
    if (pdf) {
      try {
        const layout = store.getSourcePdfLayout(project, id);
        if (createHash("sha256").update(pdf).digest("hex") !== layout.raw_sha256) {
          throw new StoreError("CONFLICT", "Archived PDF no longer matches its layout.");
        }
        pages = new Map(layout.pages.map((page) => [page.block_id, page]));
      } catch (error) {
        if (!(error instanceof StoreError) || !["NOT_FOUND", "CONFLICT"].includes(error.code)) throw error;
        report.source_warnings.push({ source_id: id, reason: "layout_unavailable" });
      }
    }
    const projection = textProjection(blocks, newline);
    const attrs = { guid, name: source.title, creatingUser: researcher };
    const selections: string[] = [];
    const textRepresentationSelections: string[] = [];
    const sourceCodings: string[] = [];
    const sourceNotes: string[] = [];

    for (const quote of quotesBySource.get(id) ?? []) {
      const coding = codingByQuote.get(quote.quotation_id);
      const refCodes = coding?.code_ids.flatMap((code) => codeRefs.get(code) ?? []) ?? [];
      if (selectedCodes && !refCodes.length) continue;
      const qid = quote.quotation_id;
      const elementCodings = (selection: string) => refCodes.map((code) => element("Coding", {
        guid: refiGuid("coding", selection + ":" + code), creatingUser: researcher,
        creationDateTime: coding?.created_at,
      }, element("CodeRef", { targetGUID: code }))).join("");
      const annotationNotes = () => {
        const segmentNote = coding?.memo ? addNote("segment:" + qid, "Segment Memo", coding.memo) : "";
        const linked = (memoByQuote.get(qid) ?? []).filter((memo) => memo.scope === "free" ||
          (memo.code_id && codeRefs.has(memo.code_id)));
        return segmentNote + linked.map((memo) => {
          linkedMemos.add(memo.memo_id);
          return addNote(memo.memo_id, memo.title, memo.markdown);
        }).join("");
      };
      const { evidence } = resolveQuotationEvidence(quote, byBlock);
      if (!evidence.matched) {
        report.unexported_or_partial.push({ quotation_id: qid, source_id: id,
          reason: "unresolved_anchor", missing_excerpts: evidence.missing_excerpts });
        // Keep the memo and identify its evidence in the report even when no Selection is safe.
        sourceNotes.push(annotationNotes());
        continue;
      }
      if (quote.target.kind === "whole_source") {
        sourceCodings.push(elementCodings(qid));
        sourceNotes.push(annotationNotes());
        continue;
      }
      const range = evidence.located_range;
      const first = range ? positions.get(range.start_block_id)! : -1;
      const last = range ? positions.get(range.end_block_id)! : -1;
      const ranges: TextRange[] = range
        ? blocks.slice(first, last + 1).map((block) => ({ block_id: block.block_id, start_offset: 0, end_offset: block.content.length }))
        : evidence.located_segments;

      const appendTextSelections = (spans: TextRange[], into: string[], contiguous: boolean) => {
        const textRanges = spans.flatMap((span) => {
          const start = projection.offset(span.block_id, span.start_offset);
          const end = projection.offset(span.block_id, span.end_offset);
          return start !== undefined && end !== undefined && end > start ? [{ start, end }] : [];
        });
        const places = contiguous && textRanges.length ? [{
          start: textRanges[0].start, end: textRanges.at(-1)!.end,
        }] : textRanges;
        if (!places.length) return false;
        const refs = annotationNotes();
        for (const [index, place] of places.entries()) {
          const selection = refiGuid("text-selection", qid + ":" + index);
          into.push(element("PlainTextSelection", { guid: selection, creatingUser: researcher,
            startPosition: place.start, endPosition: place.end }, elementCodings(selection) + refs));
          report.selection_count++;
        }
        return true;
      };

      if (pdf) {
        const missingBlocks: string[] = [];
        const boxes: Array<{ attrs: NonNullable<ReturnType<typeof pdfSelectionBounds>>; text: string; approximate: boolean }> = [];
        for (const span of ranges) {
          const page = pages?.get(span.block_id);
          const block = byBlock.get(span.block_id)!;
          const before = boxes.length;
          for (const run of page?.runs ?? []) {
            const start = Math.max(span.start_offset, run.start_offset);
            const end = Math.min(span.end_offset, run.end_offset);
            if (start >= end) continue;
            const box = pdfSelectionBounds(page!, run);
            if (!box) continue;
            boxes.push({
              attrs: box, text: block.content.slice(start, end),
              approximate: start !== run.start_offset || end !== run.end_offset,
            });
          }
          if (boxes.length === before) missingBlocks.push(span.block_id);
        }
        if (missingBlocks.length || !boxes.length) {
          report.unexported_or_partial.push({ quotation_id: qid, source_id: id,
            reason: pages ? "pdf_geometry_unavailable" : "pdf_layout_unavailable", skipped_block_ids: missingBlocks });
        }
        const refs = annotationNotes();
        const missing = new Set(missingBlocks);
        const textFallback = appendTextSelections(ranges.filter((span) => missing.has(span.block_id)),
          textRepresentationSelections, false);
        if (!boxes.length && !textFallback) sourceNotes.push(refs);
        for (const [index, box] of boxes.entries()) {
          const selection = refiGuid("selection", qid + ":" + index);
          if (box.approximate) report.approximate_pdf_selections.push({ quotation_id: qid, page: box.attrs.page });
          selections.push(element("PDFSelection", { guid: selection, creatingUser: researcher, ...box.attrs },
            element("Representation", { guid: refiGuid("selection-text", selection) },
              element("PlainTextContent", {}, xmlText(box.text))) + elementCodings(selection) + refs));
          report.selection_count++;
        }
      } else if (!appendTextSelections(ranges, selections, Boolean(range))) {
        report.unexported_or_partial.push({ quotation_id: qid, source_id: id, reason: "no_text_selection" });
        sourceNotes.push(annotationNotes());
      }
    }

    const annotations = sourceCodings.join("") + [...new Set(sourceNotes.filter(Boolean))].join("");
    if (pdf) {
      const representation = projection.content ? element("Representation", {
        guid: refiGuid("pdf-text", id), name: source.title, plainTextPath: file(guid + ".txt", projection.content),
      }, textRepresentationSelections.join("")) : "";
      sourceXml.push(element("PDFSource", { ...attrs, path: file(guid + ".pdf", pdf) },
        selections.join("") + representation + annotations));
    } else {
      sourceXml.push(element("TextSource", {
        ...attrs, plainTextPath: file(guid + ".txt", projection.content),
        richTextPath: source.harness === "docx" && archived ? file(guid + ".docx", archived) : undefined,
      }, selections.join("") + annotations));
    }
    const group = typeof source.fields.group === "string" ? source.fields.group.trim() : "";
    if (group) groups.set(group, [...(groups.get(group) ?? []), guid]);
  }

  const freeNotes: string[] = [];
  for (const memo of memos) {
    if (memo.scope === "code" && memo.code_id && codeRefs.has(memo.code_id)) {
      const links = noteLinks.get(memo.code_id) ?? "";
      noteLinks.set(memo.code_id, links + addNote(memo.memo_id, memo.title, memo.markdown));
    } else if (memo.scope === "free" && !linkedMemos.has(memo.memo_id) && !selectedSources && !selectedCodes) {
      freeNotes.push(addNote(memo.memo_id, memo.title, memo.markdown));
    }
  }
  report.source_count = sourceXml.length;
  report.note_count = notes.size;
  const xml = XML_HEADER + element("Project", {
    xmlns: "urn:QDA-XML:project:1.0", origin: "Tracecraft", name: config.name,
    creatingUserGUID: researcher, creationDateTime: config.created_at,
  }, element("Users", {}, named("User", researcher, "Researcher")) +
    (codes.length ? element("CodeBook", {}, refiCodes(codes, noteLinks)) : "") +
    (sourceXml.length ? element("Sources", {}, sourceXml.join("")) : "") +
    (notes.size ? element("Notes", {}, [...notes.values()].join("")) : "") +
    (groups.size ? element("Sets", {}, [...groups].map(([group, ids]) =>
      named("Set", refiGuid("source-group", config.slug + ":" + group), group,
        ids.map((targetGUID) => element("MemberSource", { targetGUID })).join(""))).join("")) : "") +
    description(config.description) + freeNotes.join(""));
  zip.file("project.qde", xml);
  return { bytes: await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }), report };
}
