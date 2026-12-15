import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { decodePdf, ensurePdfLayout } from "@tracecraft/adapters";
import { selectionTarget, targetState, projectedRanges, displayRanges } from "@tracecraft/core/evidence";
import { buildTextSpanAnchor, WorkspaceStore, type NormalizedBlock } from "@tracecraft/core";
import JSZip from "jszip";
import { expect, it, vi } from "vitest";
import { interview, syntheticPdf } from "./qda-fixtures.js";
import { createTracecraftServer } from "../server.js";

async function verifyExchange(file: string) {
  if (!process.env.TRACECRAFT_REFI_XSD_DIR && !process.env.TRACECRAFT_QUALCODER_REFI) return;
  const verifier = fileURLToPath(new URL("./verify-refi.py", import.meta.url));
  const { stdout } = await promisify(execFile)("python", ["-X", "utf8", verifier, file]);
  console.log(stdout.trim());
}

const cli = fileURLToPath(new URL("../../dist/main.js", import.meta.url));

async function workspace(run: (context: {
  root: string;
  store: WorkspaceStore;
  url: string;
  request: (route: string, data?: object) => Promise<Response>;
  command: (...args: string[]) => Promise<any>;
}) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tracecraft-qda-"));
  const dataRoot = path.join(root, "data");
  const indexPath = path.join(root, "index.sqlite");
  const store = new WorkspaceStore({ dataRoot, indexPath });
  const server = createTracecraftServer(store, root);
  try {
    await store.initProject("Study");
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/api/projects/study/";
    const request = (route: string, data?: object) => fetch(url + route, data && {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
    });
    const command = async (...args: string[]) => {
      const { stdout } = await promisify(execFile)(process.execPath, [
        cli, "--data-dir", dataRoot, "--index-path", indexPath, "--project", "study", ...args,
      ], { env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(onedrive|tracecraft_)/i.test(key))) });
      return JSON.parse(stdout);
    };
    await run({ root, store, request, command, url });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}

async function responseJson(response: Response) {
  const data = await response.json();
  expect(response.status, JSON.stringify(data)).toBe(200);
  return data;
}

function span(block: NormalizedBlock, exact: string) {
  const index = block.content.indexOf(exact);
  expect(index, block.content).toBeGreaterThanOrEqual(0);
  return buildTextSpanAnchor(block.content, index, index + exact.length, block.block_id);
}

it("imports a DOCX with structural positions, codes and migrates its evidence, and scans text files", async () => workspace(async ({
  root, store, request, command,
}) => {
  const file = path.join(root, "interview.docx");
  await fs.writeFile(file, await interview());
  const text = ("A long plain text field note with additional context. ".repeat(13) + "\n\n").repeat(4);
  const txt = path.join(root, "notes.txt");
  await fs.writeFile(txt, text);
  const doc = path.join(root, "legacy.doc");
  await fs.writeFile(doc, "Legacy fixture");
  const scan = await responseJson(await request("import/scan-folder", { path: root }));
  expect(scan.sessions.map((item: { harness: string }) => item.harness)).toEqual(expect.arrayContaining(["text", "docx"]));
  expect((await (await request("import", { path: doc })).json()).error).toContain("Save the document as .docx");
  const plain = await responseJson(await request("import", { path: txt }));
  const textSource = store.getSourceDetail("study", plain.meta.source_id);
  expect(textSource.meta.content_kind).toBe("document");
  expect(textSource.blocks.length).toBeGreaterThan(1);
  expect(textSource.blocks.map((block) => block.content).join("")).toBe(text);

  const saved = await command("import", file);
  const id = saved.meta.source_id;
  expect(saved.meta).toMatchObject({ title: "Field interview", content_kind: "document", harness: "docx" });
  expect(saved.meta.raw_ref.archived_path).toMatch(/^raw-library\/docx\//);
  const detail = store.getSourceDetail("study", id);
  const [, answer1, answer2, list, table] = detail.blocks;
  expect(list.content).toMatch(/- Field sites\n +\- Nested market site/);
  expect(table).toMatchObject({ fields: { structure: "table", table_index: 1 } });
  expect(table.content).toContain("| Station | Recorded observation |");
  expect(store.search("market", { project_slug: "study" }).some((hit) => hit.source_id === id)).toBe(true);
  const code = await store.addCode("study", { name: "Fieldwork" });
  const cross = await store.upsertCoding("study", {
    source_id: id, target: { kind: "multi_span", segments: [span(answer1, "the fieldwork"), span(answer2, "the market")] },
    code_ids: [code.code_id],
  });
  await store.upsertCoding("study", { source_id: id, target: span(table, "Recorded observation"), code_ids: [code.code_id] });
  const memo = await store.createMemo("study", { title: "Study synthesis", scope: "free", markdown: "[[quote:" + cross.quotation.quotation_id + "]]" });
  await fs.writeFile(file, await interview("After a pause, the first speaker explains the fieldwork."));
  const updates = await responseJson(await request("sources/check-updates"));
  expect(updates.sources).toContainEqual(expect.objectContaining({ source_id: id, status: "updated", change: "content_changed" }));
  const migrated = await command("import", file, "--target-source", id, "--update-policy", "fork_migrate");
  expect(migrated.migration).toMatchObject({ migrated_quotations: 2, unmatched_quotations: 0, updated_memos: 1 });
  const resolved = store.resolveMemoLinks("study", store.getMemo("study", memo.memo_id).markdown);
  expect(resolved[0]).toMatchObject({ source_id: migrated.meta.source_id, status: "active" });
  const exported = await (await request("export-html?sources=" + migrated.meta.source_id)).text();
  expect(exported).toContain("Recorded observation");
  expect(exported).toContain('"label":"§');
  expect(exported).not.toMatch(/Turn \d+ · user/);
}), 30000);

it("reads two PDF columns and cross-page evidence, preserves layout revisions, and accepts large and blank PDFs", async () => workspace(async ({
  root, store, request, command,
}) => {
  const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  const original = syntheticPdf();
  const file = path.join(root, "fieldwork.pdf");
  await fs.writeFile(file, original);
  const saved = await responseJson(await request("import", { path: file }));
  const id = saved.meta.source_id;
  expect(saved.meta.raw_ref.sha256).toBe(sha(original));
  const layout = await responseJson(await request("sources/" + id + "/pdf-layout"));
  expect(layout).toMatchObject({ raw_sha256: sha(original), page_count: 2, pages: [
    { block_id: "page-1", width_pt: 612, height_pt: 792 }, { block_id: "page-2", width_pt: 612, height_pt: 792 },
  ] });
  const detail = store.getSourceDetail("study", id);
  const [page1, page2] = detail.blocks;
  expect(page1.content.split("\n")).toEqual(["Fieldwork report with a full-width heading", "Left column first", "Left column second", "Right column first", "Right column second", "Fieldwork report footer across the columns"]);
  const first = layout.pages[0].runs.find((run: { start_offset: number }) => run.start_offset === page1.content.indexOf("Left column first"));
  expect(first.x_pt).toBeCloseTo(45);
  expect(first.y_pt).toBeCloseTo(717.5, 0);
  expect(first.width_pt).toBeGreaterThan(10);
  expect(page1.content.slice(first.start_offset, first.end_offset)).toBe("Left column first");
  expect(Buffer.from(await (await request("sources/" + id + "/original")).arrayBuffer())).toEqual(original);
  expect(await command("source", "pdf-layout", id)).toEqual(layout);
  const clean = await command("show", id, "--reflow", "--pages", "1-1", "--json");
  expect(clean.status).toBe("ready");
  expect(clean.nodes.map((n: any) => n.display_text).join(" ")).toContain("Left column first");
  expect(clean.nodes.flatMap((n: any) => n.page_numbers)).not.toContain(2);
  const copy = path.join(root, "download.pdf");
  await command("source", "original", id, "--out", copy);
  expect(await fs.readFile(copy)).toEqual(original);
  const code = await store.addCode("study", { name: "Field note" });
  await store.upsertCoding("study", {
    source_id: id, code_ids: [code.code_id],
    target: { kind: "multi_span", segments: [span(page1, "Right column second"), span(page2, "field notes")] },
  });
  expect(store.getSourceDetail("study", id).quotations[0].evidence).toMatchObject({
    matched: true, located_segments: [{ block_id: "page-1" }, { block_id: "page-2" }],
  });

  const shifted = syntheticPdf({ shift: 12 });
  await fs.writeFile(file, shifted);
  expect((await responseJson(await request("sources/check-updates"))).sources[0]).toMatchObject({
    status: "updated", change: "content_changed", new_turns: 0,
  });
  const next = await responseJson(await request("import", {
    path: file, update_policy: "fork_migrate", target_source_id: id,
  }));
  expect(next.action).toBe("created");
  const nextId = next.meta.source_id;
  const nextDetail = store.getSourceDetail("study", nextId);
  expect(nextDetail.blocks.map((block) => block.content)).toEqual(detail.blocks.map((block) => block.content));
  expect(nextDetail.quotations[0].evidence?.matched).toBe(true);
  expect(next.meta.content_hash).not.toBe(saved.meta.content_hash);
  const nextLayout = store.getSourcePdfLayout("study", nextId);
  expect(nextLayout.pages[0].runs[1].x_pt).toBeCloseTo(first.x_pt + 12);
  expect(nextLayout.raw_sha256).toBe(sha(shifted));
  expect(await fs.readFile(store.getArchivedSourceFile("study", id))).toEqual(original);

  // A Markdown formatting fallback would erase this literal pipe and anchor to unrelated PDF text.
  const oldLiteral = await store.forkMigrateSourceBlocks("study", nextId, {
    blocks: [{ ...page1, content: "Interview code A|B is literal." }],
    trash_old_source: false,
  });
  await store.upsertCoding("study", {
    source_id: oldLiteral.meta.source_id, code_ids: [code.code_id],
    target: span({ ...page1, content: "Interview code A|B is literal." }, "A|B"),
  });
  const changedLiteral = await store.forkMigrateSourceBlocks("study", oldLiteral.meta.source_id, {
    blocks: [{ ...page1, content: "Interview code A B is a different value." }],
  });
  const literalQuote = store.getSourceDetail("study", changedLiteral.meta.source_id).quotations
    .find((quote) => quote.target.kind === "text_span" && quote.target.exact === "A|B");
  expect((await command("quotation", "show", literalQuote!.quotation_id, "--blind")).segments)
    .toEqual([{ matched: false }]);
  expect(literalQuote?.evidence).toMatchObject({ matched: false, missing_excerpts: ["A|B"] });
  expect(await fs.readFile(path.join(store.dataRoot, "projects", "study", "sources", nextId, "pdf-layout.json"), "utf8"))
    .toContain(sha(shifted));
  const html = await (await request("export-html?sources=" + nextId)).text();
  expect(html).toContain('"label":"p.2"');

  const blank = syntheticPdf({ empty: true, padding: 12 * 1024 * 1024 });
  const uploaded = await responseJson(await request("import/upload", {
    archive_raw: false,
    files: [{ relative_path: "blank.pdf", content_base64: blank.toString("base64") }],
  }));
  expect(uploaded.errors).toEqual([]);
  const blankId = uploaded.imported[0].meta.source_id;
  expect(uploaded.imported[0].meta).toMatchObject({
    raw_ref: { sha256: sha(blank) }, fields: { has_text_layer: false, scanned_pages: [1, 2] },
  });
  expect(store.getSourceDetail("study", blankId).blocks.map((block) => block.fields)).toEqual([
    { page_number: 1, has_text_layer: false }, { page_number: 2, has_text_layer: false },
  ]);
  expect((await fs.stat(store.getArchivedSourceFile("study", blankId))).size).toBe(blank.length);
}), 30000);

it("exchanges a nested, bilingual QDC codebook and safely merges repeat imports by GUID", async () => workspace(async ({
  root, store, request, command,
}) => {
  const categoryGuid = "51ab31cb-d337-4fcd-b267-b0a0b404bb1f";
  const childGuid = "5aab3100-d337-4fcd-b267-b0a0b404bb1f";
  const seed = '<q:CodeBook xmlns:q="urn:QDA-XML:codebook:1.0"><q:Codes>' +
    '<q:Code guid="{' + categoryGuid.toUpperCase() + '}" name="分類 &amp; category" isCodable="false" color="#abc">' +
    '<q:Code guid="' + childGuid + '" name="訪談 Evidence" isCodable="true" color="#a0b1c2">' +
    '<q:Description>中英文 &lt;definition&gt;</q:Description></q:Code></q:Code></q:Codes></q:CodeBook>';
  expect(await responseJson(await request("import-qdc", { xml: seed }))).toMatchObject({ added: 2, updated: 0, skipped: 0 });
  const [category, child] = store.getCodebook("study").codes;
  const historical = await store.addCode("study", { name: "Archived label", parent_id: category.code_id });
  await store.mergeCode("study", { from_code_id: historical.code_id, to_code_id: child.code_id });
  const leaf = await store.addCode("study", { name: "第三層 / Leaf", parent_id: child.code_id, color: "#123456" });
  const out = path.join(root, "book.qdc");
  await command("export-qdc", "study", "--out", out);
  await verifyExchange(out);
  const xml = await fs.readFile(out, "utf8");
  expect(xml).not.toContain("Archived label");
  expect(xml).toContain('guid="' + categoryGuid + '"');
  expect(await (await request("export-qdc", {})).text()).toBe(xml);
  await store.initProject("Roundtrip");
  expect(await command("import-qdc", "roundtrip", out)).toMatchObject({ added: 3, updated: 0, skipped: 0 });
  const codes = store.getCodebook("roundtrip").codes;
  expect(codes).toMatchObject([
    { name: "分類 & category", is_codable: false, color: "#aabbcc", refi_guid: categoryGuid },
    { name: "訪談 Evidence", definition: "中英文 <definition>", color: "#a0b1c2", parent_id: codes[0].code_id },
    { name: leaf.name, parent_id: codes[1].code_id, color: "#123456" },
  ]);
  expect(await command("import-qdc", "roundtrip", out)).toMatchObject({ added: 0, updated: 0, skipped: 3 });
  expect(store.getCodebook("roundtrip").codes).toEqual(codes);
  const changes = seed.replace("#a0b1c2", "#112233").replace("訪談 Evidence", "Revised")
    .replace("中英文", "Changed").replace('isCodable="false"', 'isCodable="true"')
    .replace("</q:CodeBook>", '<q:Sets><q:Set name="Group" guid="eeb3ffb9-fab4-4bda-8b24-703f66e436bf"/></q:Sets></q:CodeBook>');
  await store.renameCode("study", child.code_id, { definition: "" });
  const localParent = await store.addCode("study", { name: "Local category" });
  await store.moveCode("study", child.code_id, localParent.code_id);
  const preview = await responseJson(await request("import-qdc", { xml: changes, dry_run: true }));
  expect(preview).toMatchObject({ added: 0, updated: 1, skipped: 1, omitted_sets_count: 1 });
  expect(preview.conflicts).toContainEqual({
    code_id: child.code_id, guid: childGuid, field: "color", local: "#a0b1c2", incoming: "#112233",
  });
  expect(preview.conflicts.map((conflict: { field: string }) => conflict.field)).toEqual(["is_codable", "name", "parent_id", "color"]);
  expect(store.getCodebook("study").codes[1].definition).toBe("");
  await fs.writeFile(out, changes);
  expect(await command("import-qdc", "study", out, "--dry-run")).toEqual(preview);
  expect(await store.importQdc("study", changes)).toEqual(preview);
  expect(store.getCodebook("study").codes[1]).toMatchObject({
    color: "#a0b1c2", name: child.name, definition: "Changed <definition>", parent_id: localParent.code_id,
  });
  await responseJson(await request("import-qdc", { xml: changes, overwrite_fields: ["color"] }));
  expect(store.getCodebook("study").codes[1]).toMatchObject({ color: "#112233", name: child.name });
  expect(store.getCodebook("study").codes[0].is_codable).toBe(false);
}), 30000);

it("exports a mixed QDPX project with resolvable reference paths, exact text and PDF evidence", async () => workspace(async ({
  root, store, request, command,
}) => {
  const create = async (name: string, bytes: Buffer | string) => {
    const file = path.join(root, name);
    await fs.writeFile(file, bytes);
    return (await responseJson(await request("import", { path: file }))).meta.source_id as string;
  };
  const md = await create("notes.md", "# 田野筆記 📝\r\n\r\n第一段 apples\r\nkeep\r\n\r\n## Follow-up\r\n\r\n第二段 oranges");
  const docx = await create("interview.docx", await interview());
  const pdf = await create("report.pdf", syntheticPdf({ rotateSecond: true }));
  const txt = "文".repeat(799) + "🌱" + "字".repeat(67) + "末尾";
  const plain = await create("plain.txt", txt);
  const trashed = await create("trash.txt", "Omit this material");
  await store.trashSource("study", trashed);
  await store.updateSourceState("study", docx, { fields: { group: "Interview material" } });
  await store.updateSourceState("study", pdf, { fields: { group: "Interview material" } });
  const parent = await store.addCode("study", { name: "Research" });
  const code = await store.addCode("study", { name: "Field work", parent_id: parent.code_id });
  const other = await store.addCode("study", { name: "Outside filter" });
  const saveCoding = (id: string, target: Parameters<WorkspaceStore["upsertCoding"]>[1]["target"], memo = "") =>
    store.upsertCoding("study", { source_id: id, target, code_ids: [code.code_id], memo });
  const tail = store.getSourceBlocks("study", plain).at(-1)!;
  await saveCoding(plain, span(tail, "末尾"));
  const mdBlocks = store.getSourceBlocks("study", md);
  const cross = await saveCoding(md, { kind: "multi_span", segments: [
    span(mdBlocks[0], "第一段 apples\r\nkeep"), span(mdBlocks[1], "第二段 oranges"),
  ] }, "Segment analysis");
  const table = store.getSourceBlocks("study", docx).find((block) => block.fields?.structure === "table")!;
  await saveCoding(docx, span(table, "Recorded observation"));
  const [page1, page2] = store.getSourceBlocks("study", pdf);
  await saveCoding(pdf, { kind: "multi_span", segments: [span(page1, "Right column second"), span(page2, "field notes")] });
  await saveCoding(pdf, span(page1, "Left column first\nLeft column second\nRight column first\nRight column second"), "PDF comment");
  await saveCoding(pdf, { kind: "multi_span", segments: [
    span(page1, "footer across the columns"), span(page2, "Second page"),
  ] });
  await store.createMemo("study", { title: "Free Memo", scope: "free", markdown: "Study-wide memo." });
  await store.createMemo("study", {
    title: "Code Memo", scope: "code", code_id: code.code_id,
    markdown: "[[quote:" + cross.quotation.quotation_id + "]]",
  });

  const prior = await create("revision.txt", "Removed landmark." + " ".repeat(790) + "\n\nSurviving evidence.");
  const [removed, survived] = store.getSourceBlocks("study", prior);
  await saveCoding(prior, { kind: "multi_span", segments: [span(removed, "Removed landmark"), span(survived, "Surviving evidence")] }, "Pending review");
  const revision = await store.forkMigrateSourceBlocks("study", prior, {
    blocks: [{ ...survived, content: "Surviving evidence." }],
  });
  const partial = store.getSourceDetail("study", revision.meta.source_id).quotations[0];
  expect(partial.evidence?.matched).toBe(false);
  const blind = await command("quotation", "show", partial.quotation_id, "--blind");
  expect(blind.matched).toBe(false);
  expect(blind.segments).toMatchObject([{ matched: true, content: "Surviving evidence" }]);
  expect(JSON.stringify(blind)).not.toMatch(/Removed landmark|missing_excerpts|coding|memo|migration_/i);

  const out = path.join(root, "study.qdpx");
  const report = await command("export-qdpx", "study", "--out", out, "--line-endings", "crlf");
  await verifyExchange(out);
  expect(report).toMatchObject({
    quotation_count: 7, coding_count: 7, memo_count: 5, note_count: 5,
    selection_count: 8, exported_coding_count: 8,
    partial: [{ quotation_id: partial.quotation_id }], memo_relinked: [{ quotation_id: partial.quotation_id }],
    unexported: [], staging_count: 0, calibration_count: 0, exemplar_count: 0, merged_code_count: 0,
  });
  expect(report.split_multi_span).toHaveLength(2);
  expect(report.complete).toHaveLength(4);
  expect(report.unexported_or_partial).toContainEqual(expect.objectContaining({
    quotation_id: partial.quotation_id, reason: "unresolved_anchor", missing_excerpts: ["Removed landmark"],
  }));
  const zip = await JSZip.loadAsync(await fs.readFile(out));
  const xml = await zip.file("project.qde")!.async("string");
  expect(xml).toContain('xmlns="urn:QDA-XML:project:1.0"');
  expect(xml).toContain("<Users>");
  expect(xml).toContain("<MemberSource ");
  expect(xml).not.toContain("Omit this material");
  expect(xml).not.toContain("Removed landmark");
  expect(xml.match(/<NoteRef\b/g)!.length).toBeGreaterThan(3);
  for (const name of ["Free Memo", "Code Memo", "Segment Memo"]) expect(xml).toContain('name="' + name + '"');
  for (const match of xml.matchAll(/internal:\/\/([^"]+)/g)) expect(zip.file("sources/" + match[1])).not.toBeNull();
  const first = [...xml.matchAll(/<TextSource\b([^>]+)>(.*?)<\/TextSource>/gs)].find(([, attrs]) => attrs.includes('name="田野筆記 📝"'))!;
  const file = first[1].match(/plainTextPath="internal:\/\/([^"]+)"/)![1];
  const text = [...await zip.file("sources/" + file)!.async("string")];
  const selectionTexts = [...first[2].matchAll(/startPosition="(\d+)" endPosition="(\d+)"/g)]
    .map(([, start, end]) => text.slice(Number(start), Number(end)).join(""));
  expect(selectionTexts).toEqual(["第一段 apples\r\nkeep", "第二段 oranges"]);
  const representation = xml.match(/<PDFSource\b[^>]*><Representation\b([^>]+)>(.*?)<\/Representation>/s)!;
  expect(xml).not.toContain("<PDFSelection");
  const pdfText = [...await zip.file("sources/" + representation[1].match(/plainTextPath="internal:\/\/([^"]+)"/)![1])!.async("string")];
  const selections = [...representation[2].matchAll(/startPosition="(\d+)" endPosition="(\d+)"/g)]
    .map(([, start, end]) => pdfText.slice(+start, +end).join(""));
  expect(selections).toEqual(["Right column second", "field notes",
    "Left column first\r\nLeft column second\r\nRight column first\r\nRight column second",
    "footer across the columns\r\nSecond page"]);
  expect(xml.match(/<Description>Segment analysis<\/Description>/g)).toHaveLength(2);
  const notes = [...xml.matchAll(/<Note\b([^>]+)>/g)].map((match) => match[1]);
  expect(notes).toHaveLength(5);
  for (const note of notes) {
    expect(note).toMatch(/creationDateTime="[^"]+" modifiedDateTime="[^"]+"/);
    if (!note.includes('name="Segment Memo"')) expect(note).toContain('plainTextPath="internal://');
  }
  const segment = notes.find((note) => note.includes(cross.coding.created_at) && note.includes('name="Segment Memo"'))!;
  expect(segment).toContain('modifiedDateTime="' + cross.coding.updated_at + '"');
  const docFiles = xml.match(/plainTextPath="internal:\/\/([^"]+)\.txt" richTextPath="internal:\/\/([^"]+)\.docx"/)!;
  expect(docFiles[1]).not.toBe(docFiles[2]);
  const plainSource = xml.match(/name="plain"[^>]*plainTextPath="internal:\/\/([^"]+)"[^>]*><PlainTextSelection[^>]+startPosition="(\d+)" endPosition="(\d+)"/)!;
  const plainText = await zip.file("sources/" + plainSource[1])!.async("string");
  expect(plainText).toBe(txt);
  expect([...plainText]).toHaveLength(869);
  expect([...plainText].slice(+plainSource[2], +plainSource[3]).join("")).toBe("末尾");

  const preview = await responseJson(await request("export-qdpx", { response: "report", line_endings: "crlf" }));
  expect({ path: out, ...preview }).toEqual(report);
  for (const missing of [trashed, "src_deadbeef"]) {
    const response = await request("export-qdpx", { source_ids: [md, missing] });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "NOT_FOUND" });
  }
  const body = await responseJson(await request("export-qdpx", { sources: [md], codes: [code.code_id], response: "json" }));
  expect(body.report).toMatchObject({ source_count: 1, code_count: 2, selection_count: 2 });
  const filtered = await JSZip.loadAsync(Buffer.from(body.content_base64, "base64"));
  const filteredXml = await filtered.file("project.qde")!.async("string");
  expect(filteredXml).not.toContain(other.name);
  expect(filteredXml).not.toContain("<PDFSource");
  expect(filteredXml).not.toContain('name="Free Memo"');
  const lf = await filtered.file("sources/" + file)!.async("string");
  expect(lf).toContain("apples\nkeep");
  const binary = await request("export-qdpx", {});
  expect(binary.headers.get("content-type")).toBe("application/zip");
  const downloaded = Buffer.from(await binary.arrayBuffer());
  expect((await JSZip.loadAsync(downloaded)).file("project.qde")).not.toBeNull();
  await fs.writeFile(out, downloaded);
  await verifyExchange(out);

  await fs.unlink(path.join(store.dataRoot, "projects", "study", "sources", pdf, "pdf-layout.json"));
  const withoutLayout = await responseJson(await request("export-qdpx", { sources: [pdf], response: "report" }));
  expect(withoutLayout).toMatchObject({ originals: [{ status: "ok" }], selection_count: 4 });
  // Simulate the file metadata at the REFI size boundary without allocating 2 GiB.
  const archivePath = store.getArchivedSourceFile("study", pdf);
  const stat = nodeFs.statSync;
  const oversized = vi.spyOn(nodeFs, "statSync").mockImplementation((file, options) => {
    const info = stat(file, options);
    if (file === archivePath && info) info.size = 2_147_483_648;
    return info;
  });
  try {
    const rejected = await request("export-qdpx", { sources: [pdf], response: "report" });
    expect(rejected.status).toBe(400);
    expect((await rejected.json()).error).toContain("2,147,483,647");
  } finally {
    oversized.mockRestore();
  }
  for (const id of [pdf, docx]) await fs.writeFile(store.getArchivedSourceFile("study", id), "wrong revision");
  const mismatch = await responseJson(await request("export-qdpx", { sources: [pdf, docx], response: "json" }));
  expect(mismatch.report.originals).toMatchObject([{ status: "version_mismatch" }, { status: "version_mismatch" }]);
  expect(mismatch.report.source_warnings).toMatchObject([
    { reason: "original_version_mismatch" }, { reason: "original_version_mismatch" },
  ]);
  const textOnly = await JSZip.loadAsync(Buffer.from(mismatch.content_base64, "base64"));
  expect(Object.keys(textOnly.files).filter((name) => /\.(pdf|docx)$/.test(name))).toEqual([]);
  expect(mismatch.report.selection_count).toBe(5);
  await fs.unlink(archivePath);
  expect(await responseJson(await request("export-qdpx", { sources: [pdf], response: "report" })))
    .toMatchObject({ originals: [{ source_id: pdf, status: "missing" }], selection_count: 4 });
}), 30000);

it("keeps text on opposite sides of a scanned page in separate selections", async () => workspace(async ({
  root, store, request,
}) => {
  const file = path.join(root, "scan.pdf");
  await fs.writeFile(file, syntheticPdf({ blankMiddle: true }));
  const { meta } = await responseJson(await request("import", { path: file }));
  const [first, blank, last] = store.getSourceBlocks("study", meta.source_id);
  expect(blank.fields?.has_text_layer).toBe(false);
  const code = await store.addCode("study", { name: "Paragraph" });
  const { quotation } = await store.upsertCoding("study", {
    source_id: meta.source_id, code_ids: [code.code_id], target: { kind: "multi_span", segments: [
      span(first, "across the columns"), span(last, "Second page"),
    ] },
  });
  const result = await responseJson(await request("export-qdpx", { response: "json" }));
  expect(result.report).toMatchObject({
    quotation_count: 1, coding_count: 1, selection_count: 2, exported_coding_count: 2,
    split_multi_span: [{ quotation_id: quotation.quotation_id, selection_count: 2 }],
  });
  const zip = await JSZip.loadAsync(Buffer.from(result.content_base64, "base64"));
  expect((await zip.file("project.qde")!.async("string")).match(/<PlainTextSelection /g)).toHaveLength(2);
}), 30000);

it("reuses local QDC identities for Snapshot children, Codings, Memos and Exemplars", async () => workspace(async ({
  store, request, root,
}) => {
  const file = path.join(root, "identity.txt");
  await fs.writeFile(file, "Shared source");
  const { meta } = await responseJson(await request("import", { path: file }));
  const empty = await store.saveSnapshot("study", { name: "Before coding" });
  const parent = await store.addCode("study", { name: "Topic" });
  const child = await store.addCode("study", { name: "Detail", parent_id: parent.code_id });
  const xml = await (await request("export-qdc", {})).text();
  const leaf = await store.addCode("study", { name: "Example", parent_id: child.code_id });
  const { quotation } = await store.upsertCoding("study", {
    source_id: meta.source_id, target: { kind: "whole_source" }, code_ids: [child.code_id, leaf.code_id],
  });
  const memo = await store.createMemo("study", { scope: "code", code_id: child.code_id, title: "Definition",
    markdown: "[[quote:" + quotation.quotation_id + "]]" });
  await store.upsertExemplar("study", { code_id: child.code_id, quotation_id: quotation.quotation_id, role: "typical" });
  const saved = await store.saveSnapshot("study", { name: "Coded" });
  await store.restoreSnapshot("study", empty.snapshot_id);
  await store.importQdc("study", xml);
  const [, local] = store.getCodebook("study").codes;
  expect(local.code_id).not.toBe(child.code_id);
  const opts = { snapshot_id: saved.snapshot_id, code_ids: [parent.code_id] };
  await store.renameCode("study", local.code_id, { is_codable: false });
  await expect(store.importFromSnapshot("study", opts)).rejects.toThrow("non-codable");
  expect(store.getCodebook("study").codes).toHaveLength(2);
  expect(store.listQuotations("study")).toHaveLength(0);
  await store.renameCode("study", local.code_id, { is_codable: true });
  expect(await store.importFromSnapshot("study", opts)).toMatchObject({
    imported_codes: 1, imported_codings: 1, imported_memos: 1, imported_exemplars: 1,
  });
  expect(store.getCodebook("study").codes[2].parent_id).toBe(local.code_id);
  expect(store.listCodings("study")[0].code_ids).toEqual([local.code_id, leaf.code_id]);
  expect(store.getMemo("study", memo.memo_id).code_id).toBe(local.code_id);
  expect(store.listExemplars("study")[0].code_id).toBe(local.code_id);
  expect(await store.importFromSnapshot("study", opts)).toMatchObject({
    imported_codes: 0, imported_codings: 0, imported_memos: 0, imported_exemplars: 0, skipped_identical: 1,
  });
  // Simulate a legacy duplicate between active and archived Codes.
  const book = path.join(store.dataRoot, "projects", "study", "codebook.yaml");
  await store.mergeCode("study", { from_code_id: leaf.code_id, to_code_id: local.code_id });
  const yaml = await fs.readFile(book, "utf8");
  await fs.writeFile(book, yaml.replace("code_id: " + leaf.code_id, "code_id: " + leaf.code_id + "\n    refi_guid: " + local.refi_guid));
  for (const route of ["export-qdc", "export-qdpx"]) {
    const response = await request(route, {});
    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain("Duplicate REFI GUID");
  }
}), 30000);

it("rejects direct category assignment before changing evidence or accepting proposals", async () => workspace(async ({
  store, request, root, command,
}) => {
  const file = path.join(root, "category.txt");
  await fs.writeFile(file, "First answer and second answer.");
  const { meta } = await responseJson(await request("import", { path: file }));
  const source_id = meta.source_id;
  const [block] = store.getSourceBlocks("study", source_id);
  const category = await store.addCode("study", { name: "Topic" });
  const child = await store.addCode("study", { name: "Child", parent_id: category.code_id });
  const { quotation, coding } = await store.upsertCoding("study", {
    source_id, target: span(block, "First answer"), code_ids: [category.code_id],
  });
  const saved = await store.saveSnapshot("study", { name: "Before classification" });
  await store.upsertCoding("study", { source_id, quotation_id: quotation.quotation_id, code_ids: [child.code_id] });
  await store.updateQuotationTarget("study", quotation.quotation_id, span(block, "second answer"));
  await store.renameCode("study", category.code_id, { is_codable: false, definition: "Parent only" });
  await store.createMemo("study", { scope: "code", code_id: category.code_id, title: "Category", markdown: "Context" });
  const assignment = { source_id, target: { kind: "whole_source" }, code_ids: [category.code_id] };
  expect((await request("codings", assignment)).status).toBe(400);
  await expect(command("annotate", source_id, "--target", "source", "--codes", category.code_id))
    .rejects.toMatchObject({ stderr: expect.stringContaining("non-codable") });
  await expect(store.restoreCoding("study", { coding })).rejects.toThrow("non-codable");
  await expect(store.mergeCode("study", { from_code_id: child.code_id, to_code_id: category.code_id }))
    .rejects.toThrow("non-codable");
  const proposal = store.addStagingItem({
    project_slug: "study", source_id, kind: "code_suggestion", suggested_code_id: category.code_id,
    agent: "trial", rationale: "Example", force: true, target: { inline_target: { kind: "whole_source" } },
  });
  await expect(store.decideStagingItem("study", proposal.staging_id, { action: "approve" })).rejects.toThrow("non-codable");
  await expect(store.decideStagingItem("study", proposal.staging_id, {
    action: "reassign", confirmed_code_id: category.code_id,
  })).rejects.toThrow("non-codable");
  await expect(store.importFromSnapshot("study", { snapshot_id: saved.snapshot_id, conflict_policy: "overwrite" }))
    .rejects.toThrow("non-codable");
  await store.importFromSnapshot("study", { snapshot_id: saved.snapshot_id });
  const conflict = store.listStagingItems("study").find((item) => item.kind === "merge_conflict")!;
  await expect(store.decideStagingItem("study", conflict.staging_id, { action: "approve" })).rejects.toThrow("non-codable");
  expect(store.listQuotations("study")).toMatchObject([{ target: { exact: "second answer" } }]);
  expect(store.listCodings("study")).toMatchObject([{ code_ids: [child.code_id] }]);
  expect(store.listCalibrationEvents("study")).toEqual([]);
  await command("code", "rename", category.code_id, "--is-codable", "true");
  await store.decideStagingItem("study", conflict.staging_id, { action: "approve" });
  expect(store.listCodings("study")[0].code_ids).toEqual([category.code_id]);
  expect(await responseJson(await request("export-qdpx", { response: "report" })))
    .toMatchObject({ staging_count: 2, calibration_count: 1 });
}), 30000);

it("maps explicit projection seams and retains disjoint repeated cells through migration and split", async () =>
  workspace(async ({ store, request }) => {
    const content = "neigh-\nbourhoods  Yes  No  Yes  No  Yes";
    const block: NormalizedBlock = { block_id: "page-1", content, turn_idx: 1, role: "user", kind: "message", fields: { page_number: 1 } };
    const range = (start_offset: number, end_offset: number) => ({ block_id: block.block_id, start_offset, end_offset });
    const slices = [{ ...range(0, 5), display_start: 0, display_end: 5 }, { ...range(7, 16), display_start: 5, display_end: 14 }];
    const selected = projectedRanges(slices, 0, 14);
    const seam = { ...range(5, 7), bridgeable: true };
    expect(selectionTarget([block], selected, [seam])).toMatchObject({ kind: "text_span", exact: "neigh-\nbourhoods" });
    expect(selectionTarget([block], selected).kind).toBe("multi_span");
    expect(selectionTarget([block], [range(0, 5)], [seam])).toMatchObject({ exact: "neigh" });
    expect(displayRanges(slices, range(3, 9))).toEqual([{ start: 3, end: 5 }, { start: 5, end: 7 }]);
    const ranges = [...content.matchAll(/Yes/g)].map(m => range(m.index!, m.index! + 3));
    const target = selectionTarget([block], ranges);
    if (target.kind !== "multi_span") throw Error("Expected disjoint cells");
    const { meta } = await store.saveImportedSource({ project_slug: "study", title: "Cells", harness: "pdf",
      source_identity_kind: "content", blocks: [block] });
    const code = await store.addCode("study", { name: "Cell" });
    const input = { source_id: meta.source_id, code_ids: [code.code_id] };
    const [a, b] = target.segments;
    for (const segments of [[a, a], [b, a], [a, span(block, "es  No")]]) {
      await expect(store.upsertCoding("study", { ...input, target: { kind: "multi_span", segments } })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    }
    await store.upsertCoding("study", { ...input, target });
    const revised = await store.forkMigrateSourceBlocks("study", meta.source_id, {
      blocks: [{ ...block, content: content + " end" }], trash_old_source: false,
    });
    const [q] = store.getSourceDetail("study", revised.meta.source_id).quotations;
    expect(q.evidence).toMatchObject({ completeness: "complete", located_segments: ranges });
    const split = await responseJson(await request("quotations/" + q.quotation_id + "/split", { split_before_segment_index: 2 }));
    expect(split.left.evidence.located_segments).toEqual(ranges.slice(0, 2));
    expect(split.right.evidence.located_segments).toEqual(ranges.slice(2));
    await store.undoSplitQuotation("study", split.undo_record);
    const lost = await store.forkMigrateSourceBlocks("study", revised.meta.source_id, {
      blocks: [{ ...block, content: content.replace("Yes  No  Yes", "Yes") }, { ...block, block_id: "page-2", content: "Unrelated" }],
    });
    const partial = store.getSourceDetail("study", lost.meta.source_id).quotations[0];
    expect(partial.evidence?.completeness).toBe("partial");
    expect(partial.evidence?.located_segments.every(r => r.block_id === "page-1")).toBe(true);
    const halves = await store.splitQuotation("study", partial.quotation_id, { split_before_segment_index: 1 });
    expect(halves.left.evidence?.completeness).toBe("partial");
    expect(halves.right.evidence?.completeness).toBe("complete");
  }));

it("keeps legacy text immutable, rebuilds once, and upgrades from the archive in tagged or geometric order", async () =>
  workspace(async ({ root, store, request, command }) => {
    const tagged = await decodePdf("tagged.pdf", syntheticPdf({ tagged: true }));
    expect(tagged.blocks[1].content).toBe("First tagged\nSecond tagged");
    expect(tagged.pdf_layout.pages[1].runs[0]).toMatchObject({ role: "H1", structure_order: 0 });
    const raw = syntheticPdf({ paper: true }), file = path.join(root, "paper.pdf");
    const legacy = await decodePdf(file, raw, "legacy-v1");
    const { raw_sha256, page_count, pages } = legacy.pdf_layout;
    const archived_path = "raw-library/paper.pdf";
    await fs.mkdir(path.join(store.dataRoot, "raw-library"), { recursive: true });
    await fs.writeFile(path.join(store.dataRoot, archived_path), raw);
    await fs.writeFile(file, raw);
    const { meta } = await store.saveImportedSource({ ...legacy, project_slug: "study",
      raw_document_version: raw_sha256, raw_ref: { path: archived_path, archived_path, sha256: raw_sha256, original_path: file },
      pdf_layout: { version: 1, raw_sha256, page_count, pages },
    });
    const id = meta.source_id;
    const blocks = store.getSourceBlocks("study", id);
    const code = await store.addCode("study", { name: "Original" });
    await store.upsertCoding("study", { source_id: id, code_ids: [code.code_id], target: {
      kind: "pdf_region", raw_sha256, block_id: "page-1", page_number: 1, rect_pt: { x: 1, y: 1, width: 40, height: 50 },
    } });
    const saved = await responseJson(await request("import", { path: file }));
    expect(saved).toMatchObject({ action: "unchanged", meta: { source_id: id } });
    const publish = vi.spyOn(store, "publishPdfLayout");
    const layouts = await Promise.all(Array.from({ length: 4 }, () => ensurePdfLayout(store, "study", id)));
    expect(publish).toHaveBeenCalledTimes(1);
    const layout = layouts[0];
    expect(layout).toMatchObject({ canonical_version: "legacy-v1", layout_version: 2, raw_sha256 });
    expect(layout.pages[0]).toMatchObject({ view_box: [0, 0, 612, 792], user_unit: 1, mapping_status: "exact" });
    expect(layout.pages[0].runs[0]).toMatchObject({ item_index: 0, item_start: 0, dir: "ltr", hasEOL: expect.any(Boolean),
      vertical: false, font_size_pt: 12, transform: expect.any(Array), font_name: expect.any(String) });
    expect(layout.pages[0].synthetic[0].kind).toBe("newline");
    expect(store.getSourceBlocks("study", id)).toEqual(blocks);
    const another = await responseJson(await request("import", { path: file, on_duplicate: "as_new" }));
    expect(another.meta.source_id).not.toBe(id);
    await fs.unlink(file);
    const next = await command("source", "fork-upgrade-pdf", id);
    expect(next.meta.canonical_version).toBe("band-v2");
    const upgraded = store.getSourceDetail("study", next.meta.source_id);
    expect(upgraded.quotations[0].evidence?.matched).toBe(true);
    const text = upgraded.blocks[1].content;
    expect(text).not.toBe(blocks[1].content);
    expect(text).toContain("First left\nSecond left\nFirst right\nSecond right");
    expect(text).toContain("R0C0 R0C1 R0C2 R0C3 R0C4 R0C5 R0C6 R0C7\nR1C0");
    expect(text).toContain("Bottom left A\nBottom left B\nBottom right A\nBottom right B");
    const partial = await store.saveImportedSource({ ...legacy, project_slug: "study", as_new: true,
      blocks: [blocks[0], { ...blocks[1], content: "Older extraction" }], raw_document_version: raw_sha256,
      raw_ref: meta.raw_ref, pdf_layout: { version: 1, page_count, raw_sha256, pages },
    });
    const degraded = await ensurePdfLayout(store, "study", partial.meta.source_id);
    expect(degraded.pages.map(p => p.mapping_status)).toEqual(["exact", "degraded"]);
    expect(degraded.pages[1].runs).toEqual([]);
  }), 30000);

it("binds region evidence to the original and guards snapshot approval, Undo and blind reads", async () =>
  workspace(async ({ store, root, url, request, command }) => {
    const file = path.join(root, "scan.pdf");
    await fs.writeFile(file, syntheticPdf({ blankMiddle: true }));
    const { meta } = await responseJson(await request("import", { path: file }));
    const code = await store.addCode("study", { name: "Diagram" });
    const rect_pt = { x: 10.25, y: 36, width: 170, height: 80 };
    const target = { kind: "pdf_region" as const, page_number: 2, block_id: "page-2", rect_pt,
      raw_sha256: meta.raw_ref.sha256, excerpt: "Research label" };
    const input = { source_id: meta.source_id, code_ids: [code.code_id], memo: "Confidential diagram comment" };
    for (const invalid of [{ ...target, raw_sha256: "old" }, { ...target, block_id: "page-1" },
      { ...target, rect_pt: { ...rect_pt, width: 650 } }]) {
      await expect(store.upsertCoding("study", { ...input, target: invalid })).rejects.toMatchObject({ code: "INVALID_INPUT" });
      expect(() => store.addStagingItem({ project_slug: "study", source_id: meta.source_id, force: true,
        kind: "exemplar_proposal", role: "typical", code_id: code.code_id, agent: "test", rationale: "Diagram",
        target: { inline_target: invalid } })).toThrow();
    }
    const { quotation, coding } = await store.upsertCoding("study", { ...input, target });
    const qid = quotation.quotation_id;
    expect(await command("quotation", "show", qid, "--blind")).toEqual({ page_number: 2, rect_pt, matched: true });
    expect((await request("quotations/" + qid + "/split", { split_offset: 1 })).status).toBe(400);
    const key = await store.upsertExemplar("study", { code_id: code.code_id, quotation_id: qid, role: "typical" });
    const trimmed = await store.updateQuotationTarget("study", qid, { ...target, rect_pt: { ...rect_pt, x: 12 } });
    expect(trimmed.quotation_id).toBe(qid);
    expect(store.listExemplars("study")).toEqual([key]);
    expect(store.listCodings("study")).toEqual([coding]);
    const result = await responseJson(await request("export-qdpx", { response: "json" }));
    expect(result.report.unexported).toEqual([]);
    expect(result.report.complete).toMatchObject([{ quotation_id: qid }]);
    const zip = await JSZip.loadAsync(Buffer.from(result.content_base64, "base64"));
    const qde = await zip.file("project.qde")!.async("string");
    expect(qde).toContain('<PDFSelection ');
    expect(qde).toContain('page="1" firstX="12" firstY="36" secondX="182" secondY="116"');
    expect(qde.indexOf("<PDFSelection")).toBeLessThan(qde.indexOf("<Representation"));
    expect(qde).toContain(input.memo);

    await fs.writeFile(file, syntheticPdf({ blankMiddle: true, shift: 4 }));
    const next = await responseJson(await request("import", { path: file, target_source_id: meta.source_id, update_policy: "fork_migrate" }));
    const id = next.meta.source_id;
    const read = () => store.getSourceDetail("study", id).quotations[0];
    const lost = read();
    expect(lost.evidence?.completeness).toBe("unmatched");
    expect((await command("quotation", "show", lost.quotation_id, "--blind")).matched).toBe(false);
    const lostExport = await responseJson(await request("export-qdpx", { response: "json" }));
    expect(lostExport.report.unexported).toMatchObject([{ quotation_id: lost.quotation_id, reason: "unresolved_anchor" }]);
    expect(lostExport.report.memo_relinked).toMatchObject([{ quotation_id: lost.quotation_id }]);
    const { snapshot_id } = await store.saveSnapshot("study", { name: "Needs review" });
    const patch = (body: object) => fetch(url + "quotations/" + lost.quotation_id + "/target", {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const current = { ...target, raw_sha256: next.meta.raw_ref.sha256 };
    const confirmed = await responseJson(await patch({ target: current, expected: targetState(lost) }));
    const undo = { expected: targetState(confirmed), restore: targetState(lost) };
    expect((await patch(undo)).status).toBe(200);
    expect(targetState(read())).toEqual(targetState(lost));
    expect((await patch(undo)).status).toBe(409);
    const confirm = () => store.updateQuotationTarget("study", lost.quotation_id, current);
    await confirm();
    const stage = async () => {
      await store.importFromSnapshot("study", { snapshot_id, source_ids: [id], conflict_policy: "stage" });
      return store.listStagingItems("study", { source_id: id, status: "pending" }).at(-1)!.staging_id;
    };
    const proposal = await stage();
    await store.decideStagingItem("study", proposal, { action: "approve" });
    expect(targetState(read())).toEqual(targetState(lost));
    await store.retractCalibration("study", proposal);
    expect(targetState(read())).toEqual(targetState(confirmed));
    const stale = await stage();
    await store.updateQuotationTarget("study", lost.quotation_id, { ...current, excerpt: "Edited later" });
    await expect(store.decideStagingItem("study", stale, { action: "approve" })).rejects.toMatchObject({ code: "CONFLICT" });
    await store.importFromSnapshot("study", { snapshot_id, source_ids: [id], conflict_policy: "overwrite" });
    expect(targetState(read())).toEqual(targetState(lost));
    // A reviewed original can also have an unchanged rectangle and a pending flag.
    const valid = await confirm();
    const pending = { ...targetState(valid), migration_needs_reanchor: true };
    await store.updateQuotationTarget("study", valid.quotation_id, current, { expected: targetState(valid), restore: pending });
    const before = await store.saveSnapshot("study", { name: "Same coordinates" });
    await confirm();
    expect(read().evidence?.completeness).toBe("complete");
    expect(store.diffSnapshots("study", before.snapshot_id).quotations.modified).toHaveLength(1);
  }), 30000);

it("serves verified single PDF byte ranges, handles cancellation and serves module and WASM assets", async () =>
  workspace(async ({ root, url, request, store }) => {
    const file = path.join(root, "read.pdf"), raw = syntheticPdf({ padding: 256 * 1024 });
    await fs.writeFile(file, raw);
    const { meta } = await responseJson(await request("import", { path: file }));
    const original = url + "sources/" + meta.source_id + "/original";
    const head = await fetch(original, { method: "HEAD" });
    expect(head.headers.get("content-length")).toBe(String(raw.length));
    expect(head.headers.get("content-encoding")).toBe("identity");
    expect(head.headers.get("accept-ranges")).toBe("bytes");
    for (const [range, start, end] of [["bytes=3-20", 3, 20], ["bytes=-15", raw.length - 15, raw.length - 1],
      ["bytes=" + (raw.length - 16) + "-", raw.length - 16, raw.length - 1]] as const) {
      const res = await fetch(original, { headers: { range } });
      expect(res.status).toBe(206);
      expect(res.headers.get("content-range")).toBe("bytes " + start + "-" + end + "/" + raw.length);
      expect(Buffer.from(await res.arrayBuffer())).toEqual(raw.subarray(start, end + 1));
    }
    const bad = await fetch(original, { headers: { range: "bytes=" + raw.length + "-" } });
    expect(bad.status).toBe(416);
    expect(bad.headers.get("content-range")).toBe("bytes */" + raw.length);
    await (await fetch(original)).body!.cancel();
    for (const [name, mime] of [["worker.mjs", "text/javascript"], ["decode.wasm", "application/wasm"]]) {
      await fs.writeFile(path.join(root, name), "fixture");
      expect((await fetch(new URL("/" + name, url))).headers.get("content-type")).toBe(mime);
    }
    await fs.writeFile(store.getArchivedSourceFile("study", meta.source_id), "different original");
    expect((await fetch(original, { headers: { range: "bytes=0-5" } })).status).toBe(409);
  }));

it("exports pdf_region as REFI PDFSelection using inherited MediaBox offset and outward rounding before Representation", async () =>
  workspace(async ({ root, request, store }) => {
    // Inherited MediaBox [10 20 622 812] on /Pages, page CropBox [46 92 586 740] -> offset (36, 72)
    const content = "BT /F1 12 Tf 72 600 Td (Inherited MediaBox sample text) Tj ET";
    const objs = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [10 20 622 812] >>",
      "<< /Type /Page /Parent 2 0 R /CropBox [46 92 586 740] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
      `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    ];
    let pdf = "%PDF-1.4\n";
    const offsets: number[] = [0];
    objs.forEach((body, idx) => {
      offsets.push(Buffer.byteLength(pdf));
      pdf += `${idx + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = Buffer.byteLength(pdf);
    pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
    for (let i = 1; i <= objs.length; i++) pdf += String(offsets[i]).padStart(10, "0") + " 00000 n \n";
    pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;

    const file = path.join(root, "inherited-mediabox.pdf");
    await fs.writeFile(file, Buffer.from(pdf, "ascii"));
    const { meta } = await responseJson(await request("import", { path: file }));
    const code = await store.addCode("study", { name: "FigureBox" });
    const rect_pt = { x: 10.25, y: 5.4, width: 100.3, height: 50.2 };
    const { quotation } = await store.upsertCoding("study", {
      source_id: meta.source_id,
      code_ids: [code.code_id],
      memo: "Cropped figure note",
      target: {
        kind: "pdf_region",
        page_number: 1,
        block_id: "page-1",
        raw_sha256: meta.raw_ref.sha256,
        rect_pt,
        excerpt: "Figure 1",
      },
    });
    const res = await responseJson(await request("export-qdpx", { response: "json" }));
    expect(res.report.unexported).toEqual([]);
    expect(res.report.complete).toMatchObject([{ quotation_id: quotation.quotation_id }]);
    const zip = await JSZip.loadAsync(Buffer.from(res.content_base64, "base64"));
    const xml = await zip.file("project.qde")!.async("string");
    // dx = 46 - 10 = 36, dy = 92 - 20 = 72 -> [46.25, 77.4, 146.55, 127.6] -> outward [46, 77, 147, 128]
    expect(xml).toContain('page="0" firstX="46" firstY="77" secondX="147" secondY="128" name="Figure 1"');
    expect(xml.indexOf("<PDFSelection")).toBeLessThan(xml.indexOf("<Representation"));
    expect(xml).toContain("<Description>Cropped figure note</Description>");
  }));
