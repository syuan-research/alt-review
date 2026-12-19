import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { WorkspaceStore, type NormalizedBlock, type QuotationTarget } from "../index.js";

const project = "study";
let root: string;
let store: WorkspaceStore;

function openStore() {
  return new WorkspaceStore({ dataRoot: path.join(root, "data"), indexPath: path.join(root, "local.sqlite") });
}

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "alt-review-wp-a-"));
  store = openStore();
  await store.initProject("Study");
});

afterEach(() => {
  store.close();
  fs.rmSync(root, { recursive: true, force: true });
});

function block(id: string, turn_idx: number, content: string): NormalizedBlock {
  return { block_id: id, turn_idx, kind: "message", role: "user", content };
}

const first = block("b1", 1, "Evidence before the second turn");
const second = block("b2", 2, "Evidence from the second turn");
const third = block("b3", 3, "Evidence from the third turn");
const whole = { kind: "whole_source" } as const;
const trimTarget: QuotationTarget = { kind: "text_span", block_id: "b1", exact: "before", prefix: "Evidence ", suffix: " the" };
const mark = { origin_mark_id: "bookmark-1", target: whole, tags: ["evidence"], memo: "Imported observation" };

function imported(id: string, blocks: NormalizedBlock[], opts: {
  target_source_id?: string;
  update_policy?: "auto" | "append_in_progress" | "fork_new" | "skip";
  trashed_policy?: "restore" | "import_new";
} = {}) {
  return store.saveImportedSource({
    project_slug: project, title: "Synthetic " + id, harness: "alt-theory",
    source_identity_kind: "native", native_session_id: id, blocks, ...opts,
  });
}

it("keeps Source trash, dedupe, imported mark anti-revival and snapshot recovery consistent", async () => {
  const empty = await store.saveSnapshot(project, { name: "Before importing marks" });
  const old = (await imported("annotated", [first])).meta.source_id;
  const code = await store.addCode(project, { name: "Evidence" });
  expect(await store.importMarksBatch(project, old, [mark])).toBe(1);
  const quote = store.listQuotations(project, old)[0];
  const coding = store.listCodings(project, old)[0];
  await store.upsertCoding(project, { source_id: old, quotation_id: quote.quotation_id, code_ids: [code.code_id] });
  await store.upsertExemplar(project, { code_id: code.code_id, quotation_id: quote.quotation_id, role: "typical" });
  const markdown = `[[quote:${quote.quotation_id}]] twice [[quote:${quote.quotation_id}]]`;
  const memo = await store.createMemo(project, { scope: "free", title: "Evidence links", markdown });
  const annotated = await store.saveSnapshot(project, { name: "Annotated" });
  const expectedPreview = {
    coding_count: 1, exemplar_count: 1, broken_memo_refs: [{ memo_id: memo.memo_id, title: memo.title, count: 2 }],
  };

  await store.trashSource(project, old);
  expect(store.listSources(project)).toEqual([]);
  expect(store.listSources(project, { include_trashed: true })).toMatchObject([{ source_id: old, trashed_at: expect.any(String) }]);
  expect(store.search("Evidence")).toEqual([]);
  store.reindex();
  expect(store.search("Evidence")).toEqual([]);
  expect(store.exportCodeJudgeSlice(project, code.code_id).samples.typical).toEqual([]);
  expect(store.getCodebookStats(project).codes[0].own_count).toBe(0);
  expect(store.resolveMemoLinks(project, markdown)).toMatchObject([{ quotation_id: quote.quotation_id, status: "trashed", source_id: old }]);
  expect(store.previewPurgeSource(project, old)).toEqual(expectedPreview);
  await expect(store.purgeSource(project, old, { confirm: false })).rejects.toMatchObject({ code: "INVALID_INPUT" });
  await expect(imported("annotated", [first])).rejects.toMatchObject({
    code: "TRASHED_DUPLICATE", details: { existing_source_id: old, coding_count: 1, trashed_at: expect.any(String) },
  });

  expect((await imported("annotated", [first], { trashed_policy: "restore" })).meta).toMatchObject({ source_id: old, trashed_at: null });
  expect(store.search("Evidence")).toMatchObject([{ source_id: old }]);
  await store.deleteCoding(project, coding.coding_id);
  expect(await store.importMarksBatch(project, old, [mark])).toBe(0);
  await store.restoreSnapshot(project, empty.snapshot_id);
  expect(store.listQuotations(project, old)).toEqual([]);
  expect(await store.importMarksBatch(project, old, [mark])).toBe(0);
  await store.restoreSnapshot(project, annotated.snapshot_id);

  await store.trashSource(project, old);
  const fresh = (await imported("annotated", [first], { trashed_policy: "import_new" })).meta.source_id;
  expect(fresh).not.toBe(old);
  expect(await store.importMarksBatch(project, fresh, [mark])).toBe(1);
  expect(store.listCodings(project, fresh)[0].quotation_id).not.toBe(quote.quotation_id);
  expect((await imported("annotated", [first])).meta.source_id).toBe(fresh);
  const originalBlocks = store.getSourceBlocks(project, old);
  expect(await store.restoreSnapshot(project, annotated.snapshot_id)).toMatchObject({
    trashed_referenced_sources: [old], deleted_referenced_sources: [],
  });
  expect(await store.restoreSnapshot(project, annotated.snapshot_id, { also_restore_trashed_sources: [old] }))
    .toMatchObject({ trashed_referenced_sources: [], deleted_referenced_sources: [] });
  expect(store.getSourceBlocks(project, old)).toEqual(originalBlocks);
  expect(store.resolveMemoLinks(project, markdown)).toMatchObject([{ status: "active" }]);
  await expect(imported("annotated", [first, second])).rejects.toMatchObject({
    code: "AMBIGUOUS_IMPORT_TARGET",
    details: { candidates: expect.arrayContaining([
      expect.objectContaining({ source_id: old }), expect.objectContaining({ source_id: fresh }),
    ]) },
  });
  expect(store.getSourceBlocks(project, fresh)).toEqual([first]);
  expect(store.getSourceBlocks(project, old)).toEqual([first]);
  await expect(imported("different-session", [first, second], { target_source_id: fresh }))
    .rejects.toMatchObject({ code: "INVALID_INPUT", details: { target_source_id: fresh } });
  expect(await imported("annotated", [first, second], { target_source_id: fresh }))
    .toMatchObject({ action: "appended", meta: { source_id: fresh } });
  expect(store.getSourceBlocks(project, fresh)).toEqual([first, second]);
  expect(store.getSourceBlocks(project, old)).toEqual([first]);
  await expect(store.purgeSource(project, old, { confirm: true })).rejects.toMatchObject({ code: "CONFLICT" });

  await store.trashSource(project, old);
  const proposed = store.addStagingItem({
    project_slug: project, source_id: old, kind: "exemplar_proposal", code_id: code.code_id,
    role: "typical", target: { quotation_id: quote.quotation_id }, agent: "test", rationale: "Test proposal", force: true,
  });
  expect(await store.purgeSource(project, old, { confirm: true })).toEqual(expectedPreview);
  expect(store.listQuotations(project, old)).toEqual([]);
  expect(store.listCodings(project, old)).toEqual([]);
  expect(store.listExemplars(project, { include_trashed: true })).toEqual([]);
  expect(store.listStagingItems(project, { include_trashed: true }).some((item) => item.staging_id === proposed.staging_id)).toBe(false);
  expect(store.getMemo(project, memo.memo_id).markdown).toBe(markdown);
  expect(store.resolveMemoLinks(project, markdown)).toMatchObject([{ status: "purged" }]);
  expect(await store.restoreSnapshot(project, annotated.snapshot_id)).toMatchObject({
    trashed_referenced_sources: [], deleted_referenced_sources: [old],
  });
  expect(store.listCodings(project, old)).toMatchObject([{ coding_id: coding.coding_id }]);
  expect(store.resolveMemoLinks(project, markdown)).toMatchObject([{ status: "purged", source_id: old }]);
  expect(fs.existsSync(path.join(store.projectDir(project), "sources", old))).toBe(false);
});

it("persists append markers, blocks silent reviewed updates and forks divergent history", async () => {
  for (const state of ["unreviewed", "in_progress", "deferred"] as const) {
    const original = (await imported(state, [first])).meta;
    await store.updateSourceState(project, original.source_id, { review_state: state });
    expect(await imported(state, [first, second])).toMatchObject({
      action: "appended", meta: {
        source_id: original.source_id, review_state: state,
        append_markers: [{ before_block_id: "b2", added_blocks: 1, added_at: expect.any(String) }],
      },
    });
  }
  const original = (await imported("reviewed-session", [first])).meta;
  const sourceId = original.source_id;
  const { quotation } = await store.upsertCoding(project, { source_id: sourceId, target: trimTarget, code_ids: [] });
  const reviewed = await store.updateSourceState(project, sourceId, { review_state: "reviewed" });
  await expect(imported("reviewed-session", [first, second])).rejects.toMatchObject({
    code: "REVIEWED_APPEND_CONFIRM", details: { existing_source_id: sourceId, before_block_id: "b2", added_blocks: 1 },
  });
  expect(store.getSourceMeta(project, sourceId)).toEqual(reviewed);
  expect(store.getSourceBlocks(project, sourceId)).toEqual([first]);
  expect((await imported("reviewed-session", [first, second], { update_policy: "skip" })).action).toBe("skipped");
  const appendFork = await imported("reviewed-session", [first, second], { update_policy: "fork_new" });
  expect(appendFork.meta).toMatchObject({ review_state: "unreviewed", lineage: { parent_session_id: "reviewed-session" } });
  expect(appendFork.meta.dedupe_key).not.toBe(reviewed.dedupe_key);
  expect(await imported("reviewed-session", [first, second, third], { target_source_id: appendFork.meta.source_id }))
    .toMatchObject({ action: "appended", meta: { source_id: appendFork.meta.source_id } });
  expect(store.getSourceBlocks(project, sourceId)).toEqual([first]);
  expect(await imported("reviewed-session", [first, second], { update_policy: "append_in_progress" }))
    .toMatchObject({ meta: { source_id: sourceId, review_state: "in_progress", reviewed_at: null } });
  await imported("reviewed-session", [first, second, third]);
  const compacted: NormalizedBlock = { ...second, kind: "meta", meta_kind: "compaction", content: "Condensed history" };
  await expect(imported("reviewed-session", [first, compacted, third])).rejects.toMatchObject({
    code: "HISTORY_DIVERGED",
    details: { first_divergence: { block_index: 2, existing_block_id: "b2", incoming_block_id: "b2" } },
  });
  await expect(imported("reviewed-session", [first])).rejects.toMatchObject({
    code: "HISTORY_DIVERGED", details: { first_divergence: { block_index: 2, incoming_block_id: null } },
  });
  const divergent = await imported("reviewed-session", [first, compacted, third], { update_policy: "fork_new" });
  expect(divergent.meta.source_id).not.toBe(sourceId);
  expect(store.getSourceBlocks(project, divergent.meta.source_id)).toEqual([first, compacted, third]);
  store.close();
  store = openStore();
  expect(store.getSourceMeta(project, sourceId).append_markers).toMatchObject([
    { before_block_id: "b2", added_blocks: 1 }, { before_block_id: "b3", added_blocks: 1 },
  ]);
  expect(store.getSourceBlocks(project, sourceId)).toEqual([first, second, third]);
  expect(store.listQuotations(project, sourceId)).toEqual([quotation]);
});

it("previews distinct active hits and restores all affected records on merge Undo after reopening the store", async () => {
  const from = await store.addCode(project, { name: "Feature evidence" });
  const child = await store.addCode(project, { name: "Feature evidences", parent_id: from.code_id });
  const to = await store.addCode(project, { name: "Accepted", parent_id: child.code_id, definition: "Approved signal" });
  const source = (await imported("active", [first, second])).meta.source_id;
  const trashed = (await imported("trashed", [third])).meta.source_id;
  const { quotation: shared } = await store.upsertCoding(project, {
    source_id: source, target: whole, code_ids: [to.code_id, from.code_id, child.code_id], memo: "Keep this",
  });
  const { quotation: separate } = await store.upsertCoding(project, {
    source_id: source, target: trimTarget, code_ids: [from.code_id],
  });
  await store.upsertCoding(project, { source_id: trashed, target: whole, code_ids: [to.code_id, from.code_id] });
  await store.trashSource(project, trashed);
  await store.createMemo(project, { scope: "code", code_id: from.code_id, title: "Old worldview", markdown: "Merge content" });
  await store.upsertCriterion(project, { title: "Evidence", description: "", eval_method: "code", linked_code_id: from.code_id });
  await store.upsertExemplar(project, { code_id: from.code_id, quotation_id: shared.quotation_id, role: "atypical" });
  await store.upsertExemplar(project, { code_id: from.code_id, quotation_id: separate.quotation_id, role: "atypical" });
  const destinationCase = await store.upsertExemplar(project, {
    code_id: to.code_id, quotation_id: shared.quotation_id, role: "typical", rationale: "Destination choice",
  });
  expect(store.previewMergeCode(project, from.code_id, to.code_id)).toEqual({
    from_count: 2, to_count: 1, overlap_count: 1, union_count: 2,
    moved_children: 1, migrated_memos: 1, migrated_exemplars: 2, updated_criteria: 1,
  });
  expect(store.getCodebookStats(project)).toMatchObject({
    codes: expect.arrayContaining([{ code_id: from.code_id, own_count: 2, branch_total_count: 2 }]),
    health: { undefined_code_ids: [from.code_id, child.code_id], similar_names: [[from.code_id, child.code_id]] },
  });
  const before = {
    codes: store.getCodebook(project).codes, codings: store.listCodings(project),
    criteria: store.getCriteria(project).criteria, exemplars: store.listExemplars(project),
    memos: store.listMemos(project),
  };
  const merged = await store.mergeCode(project, { from_code_id: from.code_id, to_code_id: to.code_id });
  expect(merged.migrated_codings).toBe(3);
  expect(store.getCodebook(project).codes).toMatchObject([
    { merged_into: to.code_id }, { parent_id: to.code_id }, { parent_id: null },
  ]);
  expect(store.listMemos(project, { code_id: to.code_id })).toHaveLength(1);
  expect(store.getCriteria(project).criteria[0].linked_code_id).toBe(to.code_id);
  expect(store.listExemplars(project, { code_id: to.code_id })).toMatchObject([
    { quotation_id: separate.quotation_id, role: "atypical" }, destinationCase,
  ]);
  const unrelated = await store.addCode(project, { name: "Unrelated" });
  store.close();
  store = openStore();
  await expect(store.undoCodebookOp(project, merged.op_id)).resolves.toMatchObject({ undone: true });
  expect(store.listCodings(project)).toEqual(before.codings);
  expect(store.getCriteria(project).criteria).toEqual(before.criteria);
  expect(store.listExemplars(project)).toEqual(before.exemplars);
  expect(store.getCodebook(project).codes).toEqual([...before.codes, unrelated]);
  expect(store.listMemos(project)).toMatchObject(before.memos.map(({ updated_at, ...memo }) => memo));
  const mergedAgain = await store.mergeCode(project, { from_code_id: from.code_id, to_code_id: to.code_id });
  await store.renameCode(project, child.code_id, { definition: "Later edit" });
  await expect(store.undoCodebookOp(project, mergedAgain.op_id)).rejects.toMatchObject({ code: "CONFLICT" });
  expect(store.getCodebook(project).codes.find((c) => c.code_id === child.code_id)?.definition).toBe("Later edit");
});

it("edits the Quotation in place and diffs Memo and Exemplar edits with snapshot recovery", async () => {
  const source = (await imported("edit", [first, second])).meta.source_id;
  const code = await store.addCode(project, { name: "Evidence" });
  const { quotation, coding } = await store.upsertCoding(project, { source_id: source, target: whole, code_ids: [code.code_id] });
  const memo = await store.createMemo(project, { scope: "free", title: "Memo", markdown: `Préface\n\n[[quote:${quotation.quotation_id}]]\n` });
  const oldCase = await store.upsertExemplar(project, { code_id: code.code_id, quotation_id: quotation.quotation_id, role: "typical" });
  const snapshot = await store.saveSnapshot(project, { name: "Before trim" });
  const trimmed = await store.updateQuotationTarget(project, quotation.quotation_id, trimTarget);
  expect(trimmed).toMatchObject({ quotation_id: quotation.quotation_id, target: trimTarget });
  await expect(store.updateQuotationTarget(project, quotation.quotation_id, { ...trimTarget, exact: "wrong text" }))
    .rejects.toMatchObject({ code: "INVALID_INPUT" });
  await expect(store.updateQuotationTarget(project, quotation.quotation_id, { kind: "block_range", start_block_id: "b2", end_block_id: "b1" }))
    .rejects.toMatchObject({ code: "INVALID_INPUT" });
  expect(store.listCodings(project)).toEqual([coding]);
  expect(store.resolveMemoLinks(project, memo.markdown)).toMatchObject([{ status: "active", excerpt: "before" }]);
  expect(store.listExemplars(project)).toEqual([oldCase]);
  const changed = await store.updateMemo(project, memo.memo_id, { title: "Changed title", expected_updated_at: memo.updated_at });
  const extra = await store.createMemo(project, { scope: "code", code_id: code.code_id, title: "Extra", markdown: "New material" });
  const newCase = await store.upsertExemplar(project, { code_id: code.code_id, quotation_id: quotation.quotation_id, role: "atypical" });
  expect(newCase.exemplar_id).toBe(oldCase.exemplar_id);
  expect(store.diffSnapshots(project, snapshot.snapshot_id)).toMatchObject({
    quotations: { modified: [{ before: { target: whole }, after: { target: trimTarget } }] },
    memos: { added: [{ memo_id: extra.memo_id }], modified: [{ after: { title: changed.title } }] },
    exemplars: { modified: [{ before: oldCase, after: newCase }] },
  });
  const backup = (await store.restoreSnapshot(project, snapshot.snapshot_id)).backup;
  expect(store.listMemos(project)).toMatchObject([{ memo_id: memo.memo_id, title: memo.title, markdown: memo.markdown }]);
  expect(store.diffSnapshots(project, backup.snapshot_id)).toMatchObject({ memos: { removed: [{ memo_id: extra.memo_id }] } });
  expect(store.listExemplars(project)).toEqual([oldCase]);
  expect(store.listQuotations(project)).toEqual([quotation]);
});

it("uses Markdown frontmatter, detects a concurrent and an external save, and rebuilds Memo search", async () => {
  const markdown = "# Sylvan observation\n\n- Markdown stays intact.\n";
  const memo = await store.createMemo(project, { scope: "free", title: "A field memo", markdown });
  const file = path.join(store.projectDir(project), "memos", memo.memo_id + ".md");
  expect(fs.readFileSync(file, "utf8")).toMatch(/^---\nmemo_id: memo_\w+\n|^---\nscope: free\n/);
  expect(store.searchMemos(project, "Sylvan")).toMatchObject([{ memo_id: memo.memo_id }]);
  const [saved, stale] = await Promise.allSettled([
    store.updateMemo(project, memo.memo_id, { markdown: "Revised evidence\n", expected_updated_at: memo.updated_at }),
    store.updateMemo(project, memo.memo_id, { markdown: "Stale draft", expected_updated_at: memo.updated_at }),
  ]);
  expect(saved.status).toBe("fulfilled");
  expect(stale).toMatchObject({ status: "rejected", reason: { code: "CONFLICT", details: { current: { markdown: "Revised evidence\n" } } } });
  const editTime = store.getMemo(project, memo.memo_id).updated_at;
  fs.appendFileSync(file, "\nExternal edit: Redwing\n");
  const externalTime = new Date(Date.parse(editTime) + 1000);
  fs.utimesSync(file, externalTime, externalTime);
  await expect(store.updateMemo(project, memo.memo_id, { title: "Stale title", expected_updated_at: editTime }))
    .rejects.toMatchObject({ code: "CONFLICT", details: { current: { markdown: expect.stringContaining("Redwing") } } });
  store.reindex();
  expect(store.index.searchMemos(project, "Redwing")).toMatchObject([{ memo_id: memo.memo_id }]);
  expect(await store.deleteMemo(project, memo.memo_id)).toBe(true);
  expect(store.searchMemos(project, "Redwing")).toEqual([]);
});

it("applies Key Case staging without replacing Coding and reports a skewed judge slice", async () => {
  const code = await store.addCode(project, { name: "Evidence", definition: "Clear statement" });
  const instances = [];
  for (let i = 0; i < 5; i++) {
    const source = (await imported("candidate" + i, [first])).meta.source_id;
    instances.push(await store.upsertCoding(project, { source_id: source, target: trimTarget, code_ids: [code.code_id] }));
  }
  const { quotation, coding } = instances[0];
  const proposal = store.addStagingItem({
    project_slug: project, source_id: quotation.source_id, kind: "exemplar_proposal", code_id: code.code_id,
    agent: "test", target: { quotation_id: quotation.quotation_id }, role: "close_but_no", rationale: "Too broad",
  });
  expect(await store.decideStagingItem(project, proposal.staging_id, { action: "approve" })).toMatchObject({
    event: { action: "approve", source_id: quotation.source_id, applied_exemplar_id: expect.any(String) },
    applied_exemplar: { code_id: code.code_id, quotation_id: quotation.quotation_id, role: "close_but_no", rationale: "Too broad" },
  });
  expect(store.listCodings(project, quotation.source_id)).toEqual([coding]);
  for (const instance of instances.slice(1)) {
    await store.upsertExemplar(project, { code_id: code.code_id, quotation_id: instance.quotation.quotation_id, role: "typical" });
  }
  const judge = store.exportCodeJudgeSlice(project, code.code_id);
  expect(judge.samples.close_but_no).toMatchObject([{ excerpt: "before", context: [first] }]);
  expect(judge.warnings).toEqual([{ code: "IMBALANCED_ROLES", counts: { typical: 4, atypical: 0, close_but_no: 1 } }]);
  await store.retractCalibration(project, proposal.staging_id);
  expect(store.listStagingItems(project)[0].status).toBe("pending");
  expect(store.exportCodeJudgeSlice(project, code.code_id).warnings.map((item) => item.code)).toContain("MISSING_CLOSE_BUT_NO");
});
