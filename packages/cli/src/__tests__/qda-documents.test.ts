import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { buildTextSpanAnchor, WorkspaceStore, type NormalizedBlock } from "@tracecraft/core";
import JSZip from "jszip";
import { expect, it } from "vitest";
import { createTracecraftServer } from "../server.js";

const cli = fileURLToPath(new URL("../../dist/main.js", import.meta.url));

async function workspace(run: (context: {
  root: string;
  store: WorkspaceStore;
  request: (route: string, data?: object) => Promise<Response>;
  command: (...args: string[]) => Promise<any>;
}) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tracecraft-qda-"));
  const dataRoot = path.join(root, "data");
  const indexPath = path.join(root, "index.sqlite");
  const store = new WorkspaceStore({ dataRoot, indexPath });
  const server = createTracecraftServer(store);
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
    await run({ root, store, request, command });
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

async function interview(firstAnswer = "First speaker explains the fieldwork.") {
  const zip = new JSZip();
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const relBody = (targets: [string, string][]) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${targets.map(
    ([type, target], i) => `<Relationship Id="rId${i}" Type="${rel}/${type}" Target="${target}"/>`,
  ).join("")}</Relationships>`;
  zip.file("[Content_Types].xml", `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>
    <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
    </Types>`);
  zip.file("_rels/.rels", relBody([["officeDocument", "word/document.xml"]]));
  zip.file("word/_rels/document.xml.rels", relBody([["styles", "styles.xml"], ["numbering", "numbering.xml"]]));
  zip.file("word/styles.xml", `<w:styles xmlns:w="${w}"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>`);
  zip.file("word/numbering.xml", `<w:numbering xmlns:w="${w}"><w:abstractNum w:abstractNumId="0">
    <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl>
    <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="◦"/></w:lvl>
    </w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`);
  const paragraph = (text: string, props = "") => `<w:p><w:pPr>${props}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const list = (text: string, level: number) => paragraph(text, `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="1"/></w:numPr>`);
  const row = (cells: string[], header = false) => `<w:tr>${header ? "<w:trPr><w:tblHeader/></w:trPr>" : ""}${cells.map(
    (cell) => "<w:tc>" + paragraph(cell) + "</w:tc>",
  ).join("")}</w:tr>`;
  zip.file("word/document.xml", `<w:document xmlns:w="${w}"><w:body>
    ${paragraph("Field interview", '<w:pStyle w:val="Heading1"/>')}
    ${paragraph(firstAnswer)}${paragraph("Second speaker recalls the market.")}
    ${list("Field sites", 0)}${list("Nested market site", 1)}
    <w:tbl>${row(["Site", "Evidence"], true)}${row(["Station", "Recorded observation"])}</w:tbl>
    </w:body></w:document>`);
  return zip.generateAsync({ type: "nodebuffer" });
}

function syntheticPdf({ shift = 0, empty = false, padding = 0 } = {}): Buffer {
  const line = (x: number, y: number, value: string) => `1 0 0 1 ${x + shift} ${y} Tm (${value}) Tj\n`;
  const pageA = line(150, 750, "Fieldwork report with a full-width heading") + line(45, 720, "Left column first") + line(320, 720, "Right column first") +
    line(45, 700, "Left column second") + line(320, 700, "Right column second") + line(160, 40, "Fieldwork report footer across the columns");
  const pageB = line(45, 710, "Second page field notes");
  const stream = (text: string) => `<< /Length ${text.length} >>\nstream\n${text}\nendstream`;
  const drawing = (content: string) => stream(empty ? "" : "BT /F1 12 Tf\n" + content + "ET");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    ...[6, 7].map((ref) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792]
      /Resources << /Font << /F1 5 0 R >> >> /Contents ${ref} 0 R >>`),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    drawing(pageA), drawing(pageB),
    ...(padding ? [stream(" ".repeat(padding))] : []),
  ];
  let body = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const start = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return start;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets.map((offset) => String(offset).padStart(10, "0") + " 00000 n \n").join("");
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "ascii");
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
