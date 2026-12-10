import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Script } from "node:vm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  buildTextSpanAnchor, exportProjectHtml, WorkspaceStore, type NormalizedBlock, type QuotationTarget,
} from "../index.js";

let root: string;
let store: WorkspaceStore;
const project = "study";

beforeEach(async () => {
  for (const key of Object.keys(process.env)) {
    if (/^(onedrive|tracecraft_)/i.test(key)) vi.stubEnv(key, undefined);
  }
  root = fs.mkdtempSync(path.join(os.tmpdir(), "tracecraft-wp-f-"));
  store = new WorkspaceStore({ dataRoot: path.join(root, "data"), indexPath: path.join(root, "index.sqlite") });
  await store.initProject("Study");
});

afterEach(() => {
  store.close();
  fs.rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

function block(block_id: string, content: string, turn_idx = 1, kind: NormalizedBlock["kind"] = "message"): NormalizedBlock {
  return { block_id, content, turn_idx, kind, role: "user" };
}

async function source(title: string, blocks: NormalizedBlock[]) {
  return (await store.saveImportedSource({
    title, project_slug: project, harness: "synthetic", source_identity_kind: "content", blocks,
  })).meta.source_id;
}

it("splits a repeated text span at the selected occurrence and keeps the left evidence identity", async () => {
  const text = "echo echo — echo echo";
  const start = text.lastIndexOf("echo echo");
  const sourceId = await source("Repeated words", [block("b1", text)]);
  const code = await store.addCode(project, { name: "Evidence" });
  const target = buildTextSpanAnchor(text, start, text.length, "b1");
  await store.importMarksBatch(project, sourceId, [{ origin_mark_id: "m-1", target, tags: [], memo: "Original" }]);
  const [quote] = store.listQuotations(project, sourceId);
  const { coding } = await store.upsertCoding(project, {
    source_id: sourceId, quotation_id: quote.quotation_id, code_ids: [code.code_id], memo: "Observation", fields: { certainty: 2 },
  });
  const memo = await store.createMemo(project, { scope: "free", title: "Linked memo", markdown: "[[quote:" + quote.quotation_id + "]]" });
  const exemplar = await store.upsertExemplar(project, { code_id: code.code_id, quotation_id: quote.quotation_id, role: "typical" });
  await expect(store.splitQuotation(project, quote.quotation_id, { split_offset: 0 })).rejects.toMatchObject({ code: "INVALID_INPUT" });
  await expect(store.splitQuotation(project, quote.quotation_id, { split_offset: target.exact.length })).rejects.toMatchObject({ code: "INVALID_INPUT" });
  const result = await store.splitQuotation(project, quote.quotation_id, { split_offset: 5 });
  expect(result.left).toMatchObject({
    quotation_id: quote.quotation_id, origin_mark_id: "m-1", target: buildTextSpanAnchor(text, start, start + 5, "b1"),
    anchor: { start_offset: start, end_offset: start + 5 },
  });
  expect(result.right).toMatchObject({
    target: buildTextSpanAnchor(text, start + 5, text.length, "b1"),
    anchor: { start_offset: start + 5, end_offset: text.length },
  });
  expect(result.right).not.toHaveProperty("origin_mark_id");
  expect(result.codings.left).toEqual(coding);
  expect(result.codings.right).toMatchObject({
    quotation_id: result.right.quotation_id, code_ids: coding.code_ids, memo: coding.memo, fields: coding.fields,
  });
  expect(result.codings.right?.coding_id).not.toBe(coding.coding_id);
  expect(result.undo_record).toMatchObject({ quotation: quote, coding, right_quotation_id: result.right.quotation_id });
  expect(store.resolveMemoLinks(project, memo.markdown)).toMatchObject([{ quotation_id: quote.quotation_id, status: "active" }]);
  expect(store.listExemplars(project)).toEqual([exemplar]);
  expect(store.getSourceAnnotations(project, sourceId).quotations.map((item) => item.anchor.start_offset)).toEqual([start, start + 5]);
});

it("maps a displayed Markdown cut to the raw block and leaves a keep-left Coding in place", async () => {
  const text = "Start Alpha **Beta** end";
  const sourceId = await source("Markdown quotation", [block("b1", text)]);
  const { quotation, coding } = await store.upsertCoding(project, {
    source_id: sourceId, code_ids: [], memo: "Short comment",
    target: { kind: "text_span", block_id: "b1", exact: "Alpha Beta", prefix: "Start ", suffix: " end" },
  });
  const result = await store.splitQuotation(project, quotation.quotation_id, { split_offset: 6, coding_policy: "keep_left" });
  expect(result.left.anchor.end_offset).toBe(result.right.anchor.start_offset);
  expect(result.right.target).toMatchObject({ exact: "Beta", prefix: "Start Alpha **" });
  expect(store.listCodings(project, sourceId)).toEqual([coding]);
  expect(result.codings).toEqual({ left: coding, right: null });
});

it("splits consecutive block ranges and moves an existing Coding without duplicating it", async () => {
  const sourceId = await source("Three turns", [block("a", "First"), block("b", "Second", 2), block("c", "Third", 3)]);
  const target = { kind: "block_range", start_block_id: "a", end_block_id: "c" } as const;
  const { quotation, coding } = await store.upsertCoding(project, { source_id: sourceId, code_ids: [], target, memo: "Keep" });
  await expect(store.splitQuotation(project, quotation.quotation_id, { split_before_block_id: "a" }))
    .rejects.toMatchObject({ code: "INVALID_INPUT" });
  const result = await store.splitQuotation(project, quotation.quotation_id, { split_before_block_id: "b", coding_policy: "keep_right" });
  expect(result.left).toMatchObject({ quotation_id: quotation.quotation_id, target: { ...target, end_block_id: "a" } });
  expect(result.right.target).toEqual({ ...target, start_block_id: "b" });
  expect(result.codings.left).toBeNull();
  expect(store.listCodings(project, sourceId)).toMatchObject([{ coding_id: coding.coding_id, quotation_id: result.right.quotation_id }]);
});

it("exports scoped evidence, offline scripts and inert text without trashed Sources", async () => {
  const payload = '</script><script>window.forged=true</script>& \u2028';
  const parent = await store.addCode(project, { name: "Parent" });
  const child = await store.addCode(project, { name: "Child", parent_id: parent.code_id });
  const other = await store.addCode(project, { name: "Other" });
  const active = await source("Active", [block("b1", "Evidence " + payload), block("tool", "Local output", 1, "tool_result")]);
  const unrelated = await source("Outside code", [block("b1", "Other evidence")]);
  const trashed = await source("Trashed evidence", [block("b1", "Not exported")]);
  const target: QuotationTarget = { kind: "whole_source" };
  const { quotation: kept } = await store.upsertCoding(project, { source_id: active, code_ids: [child.code_id], target, memo: payload });
  await store.upsertCoding(project, { source_id: unrelated, code_ids: [other.code_id], target });
  const { quotation: discarded } = await store.upsertCoding(project, { source_id: trashed, code_ids: [child.code_id], target });
  await store.upsertExemplar(project, { code_id: child.code_id, quotation_id: kept.quotation_id, role: "close_but_no", rationale: payload });
  const markdown = payload + " [[quote:" + kept.quotation_id + "]] and [[quote:" + discarded.quotation_id + "]]";
  await store.createMemo(project, { scope: "free", title: "Synthesis", markdown });
  await store.trashSource(project, trashed);
  const html = exportProjectHtml(store, project, { title: payload, code_ids: [parent.code_id] });
  const [, data, script] = /<script type="application\/json" id="tracecraft-data">([\s\S]*?)<\/script>\n<script>([\s\S]*?)<\/script>/.exec(html)!;
  expect(html).toContain("&lt;/script&gt;");
  expect(html).not.toContain(payload);
  expect(html).not.toMatch(/\b(?:src|href)="https?:\/\//i);
  expect(data).not.toContain("<");
  expect(() => new Script(script)).not.toThrow();
  expect(JSON.parse(data)).toMatchObject({
    codes: [{ code_id: parent.code_id, descendants: [parent.code_id, child.code_id] }, { code_id: child.code_id }],
    sources: [{ source_id: active, blocks: [{ content: "Evidence " + payload }, { kind: "tool_result" }],
      quotations: [{ quotation_id: kept.quotation_id, coding: { memo: payload } }] }],
    memos: [{ markdown }],
    exemplars: [{ quotation_id: kept.quotation_id, role: "close_but_no", rationale: payload }],
  });
  const selected = exportProjectHtml(store, project, {
    source_ids: [active, trashed], include_memos: false, include_exemplars: false,
  });
  expect(selected).not.toContain("Trashed evidence");
  expect(selected).not.toContain("Outside code");
  expect(selected).toContain('"memos":[],"exemplars":[]');
});

it("rejects whitespace-only split halves and cleanly undoes split for keep_left", async () => {
  const sourceId = await source("Whitespace", [block("b1", "Hello   world")]);
  const code = await store.addCode(project, { name: "Obs" });
  const { quotation, coding } = await store.upsertCoding(project, {
    source_id: sourceId,
    code_ids: [code.code_id],
    target: { kind: "text_span", block_id: "b1", exact: "Hello   ", prefix: "", suffix: "world" },
    memo: "Original",
  });
  await expect(store.splitQuotation(project, quotation.quotation_id, { split_offset: 5 }))
    .rejects.toMatchObject({ code: "INVALID_INPUT" });

  const { quotation: q2, coding: c2 } = await store.upsertCoding(project, {
    source_id: sourceId,
    code_ids: [code.code_id],
    target: { kind: "text_span", block_id: "b1", exact: "Hello   world", prefix: "", suffix: "" },
    memo: "Keep left",
  });
  const split = await store.splitQuotation(project, q2.quotation_id, { split_offset: 5, coding_policy: "keep_left" });
  expect(split.codings.right).toBeNull();
  expect(store.listQuotations(project, sourceId).some((q) => q.quotation_id === split.right.quotation_id)).toBe(true);

  await store.undoSplitQuotation(project, split.undo_record);
  const afterQuots = store.listQuotations(project, sourceId);
  expect(afterQuots.some((q) => q.quotation_id === split.right.quotation_id)).toBe(false);
  expect(afterQuots.find((q) => q.quotation_id === q2.quotation_id)?.target).toEqual(q2.target);
  expect(store.listCodings(project, sourceId).find((c) => c.coding_id === c2.coding_id)).toEqual(c2);
  expect(coding.coding_id).toBeTruthy();
});
