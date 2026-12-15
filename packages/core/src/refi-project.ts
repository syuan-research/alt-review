import { createHash } from "node:crypto";
import fs from "node:fs";
import { Readable } from "node:stream";
import JSZip from "jszip";
import { PDFDocument, PDFName, PDFNumber } from "pdf-lib";
import { StoreError } from "./errors.js";
import { quotedIds } from "./memos.js";
import type { PdfLayout } from "./pdf-layout.js";
import { resolveQuotationEvidence } from "./quotation-evidence.js";
import { codeGuid, codesByGuid, description, element, refiCodes, refiGuid, xmlText, XML_HEADER } from "./refi-codebook.js";
import type { WorkspaceStore } from "./store.js";
import type { NormalizedBlock, PdfRegionTarget, SourceMeta } from "./types.js";

export interface ExportQdpxOptions {
  source_ids?: string[];
  code_ids?: string[];
  line_endings?: "lf" | "crlf";
}

interface QuotationRef {
  quotation_id: string;
  source_id: string;
}

interface UnexportedQuotation extends QuotationRef {
  reason: "unresolved_anchor" | "no_text_selection" | "pdf_region_unavailable" | "pdf_region_unsupported";
  missing_excerpts?: string[];
  skipped_block_ids?: string[];
}

interface TextRange {
  block_id: string;
  start_offset: number;
  end_offset: number;
}

type OriginalStatus = "ok" | "missing" | "version_mismatch";

export interface QdpxExportReport {
  source_count: number;
  code_count: number;
  quotation_count: number;
  coding_count: number;
  memo_count: number;
  selection_count: number;
  exported_coding_count: number;
  note_count: number;
  complete: QuotationRef[];
  split_multi_span: Array<QuotationRef & { selection_count: number }>;
  partial: UnexportedQuotation[];
  unexported: UnexportedQuotation[];
  memo_relinked: QuotationRef[];
  unexported_or_partial: UnexportedQuotation[];
  originals: Array<{ source_id: string; status: OriginalStatus }>;
  source_warnings: Array<{ source_id: string; reason: "original_unavailable" | "original_version_mismatch" }>;
  staging_count: number;
  exemplar_count: number;
  merged_code_count: number;
  calibration_count: number;
}

function named(tag: string, guid: string, name: string, content = "") {
  return element(tag, { guid, name }, content);
}

function noteRef(id: string) {
  return element("NoteRef", { targetGUID: id });
}

function checkSize(name: string, bytes: number) {
  if (bytes > 2_147_483_647) {
    throw new StoreError("INVALID_INPUT", "REFI-QDA file exceeds 2,147,483,647 bytes: " + name);
  }
}

// Hash without retaining the archive in memory. Recheck during ZIP generation
// so replacing a file after preflight cannot produce a valid, mismatched ZIP.
async function verifiedOriginal(store: WorkspaceStore, project: string, source: SourceMeta, report: QdpxExportReport) {
  const source_id = source.source_id;
  let status: OriginalStatus = "missing";
  try {
    const path = store.getArchivedSourceFile(project, source_id);
    checkSize(source.title, fs.statSync(path).size);
    const expected = source.raw_ref?.sha256?.toLowerCase();
    const hash = createHash("sha256");
    for await (const chunk of fs.createReadStream(path)) hash.update(chunk);
    if (hash.digest("hex") === expected) {
      report.originals.push({ source_id, status: "ok" });
      return {
        path,
        stream: async function* () {
          const digest = createHash("sha256");
          for await (const chunk of fs.createReadStream(path)) {
            digest.update(chunk);
            yield chunk as Buffer;
          }
          if (digest.digest("hex") !== expected) {
            throw new StoreError("CONFLICT", "Original changed during export: " + source_id);
          }
        },
      };
    }
    status = "version_mismatch";
  } catch (error) {
    if (!(error instanceof StoreError && error.code === "NOT_FOUND") &&
        (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  report.originals.push({ source_id, status });
  report.source_warnings.push({ source_id,
    reason: status === "missing" ? "original_unavailable" : "original_version_mismatch" });
  return undefined;
}

function codePointLength(text: string) {
  let length = 0;
  for (const _ of text) length++;
  return length;
}

async function loadPdfRegionProjector(pdfPath: string, layout: PdfLayout | null) {
  try {
    const bytes = await fs.promises.readFile(pdfPath);
    const pdfDoc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    const pages = pdfDoc.getPages();
    return (target: PdfRegionTarget) => {
      try {
        const idx = target.page_number - 1;
        const pdfPage = pages[idx];
        if (!pdfPage) return undefined;
        const mediaBox = pdfPage.getMediaBox();
        const layoutPage = layout?.version === 2 ? layout.pages[idx] : undefined;
        const rawUserUnit = pdfPage.node.lookupMaybe(PDFName.of("UserUnit"), PDFNumber)?.asNumber();
        const userUnit = layoutPage?.user_unit ?? (rawUserUnit && rawUserUnit > 0 ? rawUserUnit : 1);
        let viewX0: number;
        let viewY0: number;
        if (layoutPage?.view_box && layoutPage.view_box.length === 4) {
          viewX0 = layoutPage.view_box[0];
          viewY0 = layoutPage.view_box[1];
        } else {
          const crop = pdfPage.getCropBox();
          viewX0 = Math.max(mediaBox.x, crop.x);
          viewY0 = Math.max(mediaBox.y, crop.y);
        }
        const dx = (viewX0 - mediaBox.x) * userUnit;
        const dy = (viewY0 - mediaBox.y) * userUnit;
        const mediaW = Math.ceil(mediaBox.width * userUnit);
        const mediaH = Math.ceil(mediaBox.height * userUnit);
        const x0 = dx + target.rect_pt.x;
        const y0 = dy + target.rect_pt.y;
        const x1 = x0 + target.rect_pt.width;
        const y1 = y0 + target.rect_pt.height;
        const clamp = (value: number, limit: number) => Math.max(0, Math.min(limit, value));
        const firstX = clamp(Math.floor(x0), mediaW);
        const firstY = clamp(Math.floor(y0), mediaH);
        const secondX = clamp(Math.ceil(x1), mediaW);
        const secondY = clamp(Math.ceil(y1), mediaH);
        if (secondX <= firstX || secondY <= firstY) return undefined;
        return { page: idx, firstX, firstY, secondX, secondY };
      } catch {
        return undefined;
      }
    };
  } catch {
    return undefined;
  }
}

/** REFI counts Unicode code points in the emitted file. Stored spans address UTF-16. */
function textProjection(blocks: readonly NormalizedBlock[], newline: string, harness: string) {
  const sliced = harness === "text" || harness === "markdown";
  const normalize = (text: string) => text.replace(/\r\n|\r|\n/g, newline);
  const entries = new Map<string, { block: NormalizedBlock; index: number; start: number; skip: number }>();
  const chunks: string[] = [];
  let length = 0;
  for (const [index, block] of blocks.entries()) {
    if (block.fields?.has_text_layer === false || !block.content) continue;
    if (!sliced && chunks.length && !/[\r\n]$/.test(chunks.at(-1)!) && !/^[\r\n]/.test(block.content)) {
      chunks.push(newline);
      length += newline.length;
    }
    // A length-based TXT split can fall between the CR and LF of one newline.
    const skip = sliced && blocks[index - 1]?.content.endsWith("\r") && block.content.startsWith("\n") ? 1 : 0;
    entries.set(block.block_id, { block, index, start: length, skip });
    const chunk = normalize(block.content.slice(skip));
    chunks.push(chunk);
    length += codePointLength(chunk);
  }
  return {
    content: chunks.join(""),
    selections(spans: TextRange[], blockRange: boolean) {
      const places: Array<{ start: number; end: number }> = [];
      const skipped: string[] = [];
      let previous: TextRange | undefined;
      for (const span of spans) {
        const entry = entries.get(span.block_id);
        if (!entry) {
          skipped.push(span.block_id);
          previous = undefined;
          continue;
        }
        const offset = (n: number) => entry.start + codePointLength(normalize(entry.block.content.slice(entry.skip, n)));
        const start = offset(span.start_offset);
        const end = offset(span.end_offset);
        if (end <= start) {
          skipped.push(span.block_id);
          previous = undefined;
          continue;
        }
        const prev = previous && entries.get(previous.block_id);
        const prevPage = prev?.block.fields?.page_number;
        const consecutivePages = typeof prevPage === "number" && entry.block.fields?.page_number === prevPage + 1;
        const adjacent = previous && prev && prev.index + 1 === entry.index &&
          previous.end_offset === prev.block.content.length && span.start_offset === 0;
        if (adjacent && (harness === "pdf" ? consecutivePages : blockRange)) {
          places.at(-1)!.end = end;
        } else {
          places.push({ start, end });
        }
        previous = span;
      }
      return { places, skipped };
    },
  };
}

async function projectQdpx(
  store: WorkspaceStore, project: string, opts: ExportQdpxOptions, zip?: JSZip,
): Promise<QdpxExportReport> {
  const config = store.getProject(project);
  const newline = opts.line_endings === "crlf" ? "\r\n" : "\n";
  const researcher = refiGuid("researcher", config.slug);
  const all = store.getCodebook(project).codes;
  codesByGuid(all);
  const allCodes = all.filter((code) => !code.merged_into);
  const report: QdpxExportReport = {
    source_count: 0, code_count: 0, quotation_count: 0, coding_count: 0, memo_count: 0,
    selection_count: 0, exported_coding_count: 0, note_count: 0,
    complete: [], split_multi_span: [], partial: [], unexported: [], memo_relinked: [],
    unexported_or_partial: [], originals: [], source_warnings: [],
    staging_count: 0, exemplar_count: 0, merged_code_count: all.length - allCodes.length, calibration_count: 0,
  };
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
  const active = new Set(sources.map((source) => source.source_id));
  for (const id of selectedSources ?? []) {
    if (!active.has(id)) throw new StoreError("NOT_FOUND", "Active Source not found: " + id);
  }
  report.staging_count = store.listStagingItems(project).filter((item) => active.has(item.source_id)).length;
  report.exemplar_count = store.listExemplars(project).filter((item) =>
    active.has(item.source_id) && codeRefs.has(item.code_id)).length;
  report.calibration_count = store.listCalibrationEvents(project).filter((item) => active.has(item.source_id)).length;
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

  const file = (name: string, content: string | (() => AsyncGenerator<Buffer>)) => {
    if (typeof content === "string") {
      checkSize(name, Buffer.byteLength(content));
      zip?.file("sources/" + name, content);
    } else {
      zip?.file("sources/" + name, Readable.from(content(), { objectMode: false }));
    }
    return "internal://" + name;
  };

  const freeNotes = new Set<string>();
  const addNote = (
    id: string, name: string, text: string, dates: { created_at: string; updated_at: string }, inline = false,
  ) => {
    const guid = refiGuid("note", id);
    if (!notes.has(guid)) {
      notes.set(guid, element("Note", {
        guid, name, creatingUser: researcher, modifyingUser: researcher,
        creationDateTime: dates.created_at, modifiedDateTime: dates.updated_at,
        plainTextPath: inline ? undefined : file(refiGuid("note-file", id) + ".txt", text),
      }, inline ? element("PlainTextContent", {}, xmlText(text)) : ""));
      report.memo_count++;
    }
    return noteRef(guid);
  };

  for (const source of sources) {
    const id = source.source_id;
    const guid = refiGuid("source", id);
    const blocks = store.getSourceBlocks(project, id);
    const positions = new Map(blocks.map((block, index) => [block.block_id, index]));
    const byBlock = new Map(blocks.map((block) => [block.block_id, block]));
    const binary = source.harness === "pdf" || source.harness === "docx";
    const archived = binary ? await verifiedOriginal(store, project, source, report) : undefined;
    const projection = textProjection(blocks, newline, source.harness);
    const attrs = { guid, name: source.title, creatingUser: researcher };
    const selections: string[] = [];
    const pdfSelections: string[] = [];
    const sourceCodings: string[] = [];
    const sourceNotes: string[] = [];
    const sourceQuotes = quotesBySource.get(id) ?? [];
    let pdfRegionProjector: Awaited<ReturnType<typeof loadPdfRegionProjector>> | undefined;
    if (source.harness === "pdf" && archived && sourceQuotes.some((q) => q.target.kind === "pdf_region")) {
      let layout: PdfLayout | null = null;
      try { layout = store.getSourcePdfLayout(project, id); } catch { /* fall back to pdf-lib CropBox */ }
      pdfRegionProjector = await loadPdfRegionProjector(archived.path, layout);
    }

    for (const quote of sourceQuotes) {
      const coding = codingByQuote.get(quote.quotation_id);
      const refCodes = coding?.code_ids.flatMap((code) => codeRefs.get(code) ?? []) ?? [];
      if (selectedCodes && !refCodes.length) continue;
      const qid = quote.quotation_id;
      report.quotation_count++;
      if (coding) report.coding_count++;
      const ref = { quotation_id: qid, source_id: id };
      const elementCodings = (selection: string) => {
        report.exported_coding_count += refCodes.length;
        return refCodes.map((code) => element("Coding", {
          guid: refiGuid("coding", selection + ":" + code), creatingUser: researcher,
          creationDateTime: coding?.created_at,
        }, element("CodeRef", { targetGUID: code }))).join("");
      };
      const annotationNotes = (onSelection: boolean) => {
        const refs: string[] = [];
        // A file-backed Note is a journal entry in QualCoder. Keep a selected
        // Segment Memo inline because its Description already carries the comment.
        if (coding?.memo) refs.push(addNote("segment:" + qid, "Segment Memo", coding.memo, coding, onSelection));
        for (const memo of memoByQuote.get(qid) ?? []) {
          if (memo.scope === "code" && (!memo.code_id || !codeRefs.has(memo.code_id))) continue;
          linkedMemos.add(memo.memo_id);
          refs.push(addNote(memo.memo_id, memo.title, memo.markdown, memo));
        }
        return refs;
      };
      const { evidence } = resolveQuotationEvidence(quote, byBlock);
      const omit = (issue: UnexportedQuotation, partial: boolean) => {
        report.unexported_or_partial.push(issue);
        (partial ? report.partial : report.unexported).push(issue);
        const refs = annotationNotes(false);
        if (refs.length) {
          // Source-level NoteRefs are interpreted as positioned annotations by QualCoder.
          for (const link of refs) freeNotes.add(link);
          report.memo_relinked.push(ref);
        }
      };
      if (quote.target.kind === "pdf_region") {
        if (!evidence.matched || quote.target.raw_sha256.toLowerCase() !== source.raw_ref?.sha256?.toLowerCase()) {
          omit({ ...ref, reason: "unresolved_anchor" }, false);
          continue;
        }
        const bounds = source.harness === "pdf" && archived && pdfRegionProjector
          ? pdfRegionProjector(quote.target)
          : undefined;
        if (!bounds) {
          omit({ ...ref, reason: "pdf_region_unavailable" }, false);
          continue;
        }
        const selection = refiGuid("pdf-selection", qid);
        const refs = annotationNotes(true).join("");
        pdfSelections.push(element("PDFSelection", {
          guid: selection,
          page: bounds.page,
          firstX: bounds.firstX,
          firstY: bounds.firstY,
          secondX: bounds.secondX,
          secondY: bounds.secondY,
          name: quote.target.excerpt || undefined,
          creatingUser: researcher,
          creationDateTime: quote.created_at,
          modifiedDateTime: quote.updated_at,
        }, description(coding?.memo) + elementCodings(selection) + refs));
        report.selection_count++;
        report.complete.push(ref);
        continue;
      }
      if (!evidence.matched) {
        omit({ ...ref, reason: "unresolved_anchor", missing_excerpts: evidence.missing_excerpts },
          evidence.located_segments.length > 0);
        continue;
      }
      if (quote.target.kind === "whole_source") {
        sourceCodings.push(elementCodings(qid));
        sourceNotes.push(...annotationNotes(false));
        report.complete.push(ref);
        continue;
      }
      const range = evidence.located_range;
      const first = range ? positions.get(range.start_block_id)! : -1;
      const last = range ? positions.get(range.end_block_id)! : -1;
      const ranges: TextRange[] = range
        ? blocks.slice(first, last + 1).map((block) => ({ block_id: block.block_id, start_offset: 0, end_offset: block.content.length }))
        : evidence.located_segments;

      const { places, skipped } = projection.selections(ranges, Boolean(range));
      if (!places.length || skipped.length) {
        omit({ ...ref, reason: "no_text_selection", skipped_block_ids: skipped }, places.length > 0);
        continue;
      }
      if (places.length > 1) report.split_multi_span.push({ ...ref, selection_count: places.length });
      else report.complete.push(ref);
      const refs = annotationNotes(true).join("");
      for (const [index, place] of places.entries()) {
        const selection = refiGuid("text-selection", qid + ":" + index);
        selections.push(element("PlainTextSelection", {
          guid: selection, creatingUser: researcher, creationDateTime: quote.created_at,
          modifiedDateTime: quote.updated_at, startPosition: place.start, endPosition: place.end,
        }, description(coding?.memo) + elementCodings(selection) + refs));
        report.selection_count++;
      }
    }

    const annotations = sourceCodings.join("") + [...new Set(sourceNotes.filter(Boolean))].join("");
    const plainText = () => file(refiGuid("source-text", id) + ".txt", projection.content);
    if (source.harness === "pdf" && archived) {
      const representation = projection.content ? element("Representation", {
        guid: refiGuid("pdf-text", id), name: source.title, plainTextPath: plainText(),
      }, selections.join("")) : "";
      sourceXml.push(element("PDFSource", { ...attrs, path: file(guid + ".pdf", archived.stream) },
        pdfSelections.join("") + representation + annotations));
    } else {
      sourceXml.push(element("TextSource", {
        ...attrs, plainTextPath: plainText(),
        richTextPath: source.harness === "docx" && archived ? file(guid + ".docx", archived.stream) : undefined,
      }, selections.join("") + annotations));
    }
    const group = typeof source.fields.group === "string" ? source.fields.group.trim() : "";
    if (group) groups.set(group, [...(groups.get(group) ?? []), guid]);
  }

  for (const code of codes) {
    if (code.memo?.trim()) {
      const links = noteLinks.get(code.code_id) ?? "";
      noteLinks.set(code.code_id, links + addNote("code-memo:" + code.code_id, `${code.name} Memo`, code.memo, code));
    }
  }
  for (const memo of memos) {
    if (memo.scope === "code" && memo.code_id && codeRefs.has(memo.code_id)) {
      const links = noteLinks.get(memo.code_id) ?? "";
      noteLinks.set(memo.code_id, links + addNote(memo.memo_id, memo.title, memo.markdown, memo));
    } else if (memo.scope === "free" && !linkedMemos.has(memo.memo_id) && !selectedSources && !selectedCodes) {
      freeNotes.add(addNote(memo.memo_id, memo.title, memo.markdown, memo));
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
    description(config.description) + [...freeNotes].join(""));
  checkSize("project.qde", Buffer.byteLength(xml));
  zip?.file("project.qde", xml);
  return report;
}

export function previewQdpx(store: WorkspaceStore, project: string, opts: ExportQdpxOptions = {}) {
  return projectQdpx(store, project, opts);
}

export async function prepareQdpx(store: WorkspaceStore, project: string, opts: ExportQdpxOptions = {}) {
  const zip = new JSZip();
  const report = await projectQdpx(store, project, opts, zip);
  return {
    report,
    stream: () => zip.generateNodeStream({ streamFiles: true, compression: "DEFLATE" }),
    bytes: () => zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }),
  };
}

export async function exportQdpx(store: WorkspaceStore, project: string, opts: ExportQdpxOptions = {}) {
  const prepared = await prepareQdpx(store, project, opts);
  return { bytes: await prepared.bytes(), report: prepared.report };
}
