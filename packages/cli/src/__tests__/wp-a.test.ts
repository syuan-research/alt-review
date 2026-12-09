import { execFile } from "node:child_process";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { WorkspaceStore, type NormalizedBlock } from "@tracecraft/core";
import { expect, it } from "vitest";
import { createTracecraftServer } from "../server.js";

const executable = fileURLToPath(new URL("../../dist/main.js", import.meta.url));
const run = promisify(execFile);
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(onedrive|tracecraft_)/i.test(key)));

function app(root: string) {
  const dataRoot = path.join(root, "data");
  const indexPath = path.join(root, "index.sqlite");
  return {
    dataRoot, indexPath,
    async cli(...args: string[]) {
      const { stdout } = await run(process.execPath, [
        "--disable-warning=ExperimentalWarning", executable, "--data-dir", dataRoot, "--index-path", indexPath, ...args,
      ], { env });
      return JSON.parse(stdout);
    },
  };
}

const msg = (text: string) => ({
  type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text }] },
});

function codexFile(file: string, ...messages: string[]) {
  fs.writeFileSync(file, [
    { type: "session_meta", payload: { id: "wp-a-synthetic", title: "WP-A sample" } }, ...messages.map(msg),
  ].map((row) => JSON.stringify(row)).join("\n") + "\n");
}

it("uses the CLI for reviewed imports, trim, Memos, Key Cases, merge Undo and trash", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tracecraft-wp-a-cli-"));
  const { cli } = app(root);
  try {
    const file = path.join(root, "rollout.jsonl");
    codexFile(file, "A synthetic observation");
    await cli("init", "Study");
    const flags = ["--adapter", "codex"];
    const { meta } = await cli("import", file, ...flags);
    const source = meta.source_id;
    const { blocks } = await cli("show", source);
    const block = (blocks as NormalizedBlock[]).find((b) => b.content === "A synthetic observation")!;
    await cli("source", "state", source, "--status", "reviewed");
    codexFile(file, "A synthetic observation", "Another synthetic turn");
    await expect(cli("import", file, ...flags)).rejects.toMatchObject({
      code: 1, stderr: expect.stringContaining('"code":"REVIEWED_APPEND_CONFIRM"'),
    });
    expect(await cli("import", file, ...flags, "--update-policy", "append_in_progress"))
      .toMatchObject({ action: "appended", meta: { source_id: source, review_state: "in_progress" } });
    const from = await cli("code", "add", "Original");
    const to = await cli("code", "add", "Destination");
    const { quotation } = await cli("annotate", source, "--target", "source", "--codes", from.code_id);
    const qid = quotation.quotation_id;
    expect(await cli("quotation", "trim", qid, "--target", "span:" + block.block_id + ":synthetic"))
      .toMatchObject({ quotation_id: qid, target: { exact: "synthetic" } });
    const memo = await cli("memo", "add", "Notebook", "--code", from.code_id, "--markdown", "[[quote:" + qid + "]]");
    const competingSaves = await Promise.allSettled(["First draft", "Second draft"].map((title) =>
      cli("memo", "edit", memo.memo_id, "--title", title, "--expected-updated-at", memo.updated_at)));
    expect(competingSaves.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(competingSaves.find((result) => result.status === "rejected")).toMatchObject({
      reason: { code: 1, stderr: expect.stringContaining('"code":"CONFLICT"') },
    });
    const proposal = await cli("stage", "add", "--source", source, "--kind", "exemplar_proposal", "--quotation", qid,
      "--code", from.code_id, "--role", "typical", "--rationale", "Clear case", "--force");
    expect(await cli("stage", "decide", proposal.staging_id, "approve")).toMatchObject({ applied_exemplar: { quotation_id: qid } });
    expect(await cli("code", "judge-slice", from.code_id))
      .toMatchObject({ warnings: [{ code: "MISSING_CLOSE_BUT_NO" }] });
    expect(await cli("code", "merge-preview", from.code_id, to.code_id)).toMatchObject({ union_count: 1, migrated_memos: 1 });
    const op = await cli("code", "merge", from.code_id, to.code_id);
    expect(await cli("code", "undo", op.op_id)).toMatchObject({ undone: true });
    expect(await cli("memo", "show", memo.memo_id)).toMatchObject({ code_id: from.code_id });
    await cli("trash", "add", source);
    expect(await cli("trash", "preview", source)).toMatchObject({ broken_memo_refs: [{ memo_id: memo.memo_id, count: 1 }] });
    expect(await cli("memo", "links", memo.memo_id)).toMatchObject([{ status: "trashed" }]);
    await expect(cli("import", file, ...flags)).rejects.toMatchObject({ stderr: expect.stringContaining('"code":"TRASHED_DUPLICATE"') });
    const fresh = (await cli("import", file, ...flags, "--trashed-policy", "import_new")).meta.source_id;
    expect(await cli("import", file, ...flags, "--trashed-policy", "restore")).toMatchObject({ meta: { source_id: source, trashed_at: null } });
    codexFile(file, "A synthetic observation", "Another synthetic turn", "One more synthetic turn");
    await expect(cli("import", file, ...flags)).rejects.toMatchObject({
      code: 1, stderr: expect.stringContaining('"code":"AMBIGUOUS_IMPORT_TARGET"'),
    });
    expect(await cli("import", file, ...flags, "--target-source", fresh)).toMatchObject({
      action: "appended", meta: { source_id: fresh, turn_count: 3 },
    });
    expect(await cli("show", source)).toMatchObject({ meta: { turn_count: 2 } });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 30000);

it("exposes REST conflict details, in-place trim, Key Case approval and recoverable trash", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tracecraft-wp-a-api-"));
  const { dataRoot, indexPath } = app(root);
  const store = new WorkspaceStore({ dataRoot, indexPath });
  await store.initProject("Study");
  const server = createTracecraftServer(store);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/api/projects/study";
    const api = async (route: string, status = 200, value?: object, method = value === undefined ? "GET" : "POST") => {
      const response = await fetch(base + route, {
        method, ...(value === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) }),
      });
      const result = await response.json();
      expect(response.status, JSON.stringify(result)).toBe(status);
      return result;
    };
    const file = path.join(root, "rollout.jsonl");
    codexFile(file, "A first observation");
    const { meta } = await api("/import", 200, { path: file, adapter: "codex" });
    const source = meta.source_id;
    const sourcePath = "/sources/" + source;
    const blocks = store.getSourceBlocks("study", source);
    const block = blocks.find((item) => item.content === "A first observation")!;
    await api(sourcePath, 200, { review_state: "reviewed" }, "PATCH");
    codexFile(file, "A first observation", "A later observation");
    expect(await api("/import", 409, { path: file })).toMatchObject({ code: "REVIEWED_APPEND_CONFIRM", existing_source_id: source });
    expect(await api("/import", 200, { path: file, target_source_id: source, update_policy: "append_in_progress" })).toMatchObject({
      action: "appended", meta: { source_id: source, review_state: "in_progress" },
    });
    codexFile(file, "Rewound starting point");
    expect(await api("/import", 409, { path: file })).toMatchObject({ code: "HISTORY_DIVERGED", first_divergence: { block_index: expect.any(Number) } });
    const fork = await api("/import", 200, { path: file, update_policy: "fork_new" });
    expect(fork.meta.source_id).not.toBe(source);
    const code = await api("/codes", 201, { name: "Evidence" });
    const { quotation } = await api("/codings", 200, { source_id: source, target: { kind: "whole_source" }, code_ids: [code.code_id] });
    const qid = quotation.quotation_id;
    expect(await api("/quotations/" + qid + "/target", 200, {
      target: { kind: "text_span", block_id: block.block_id, exact: "first" },
    }, "PATCH")).toMatchObject({ quotation_id: qid, target: { exact: "first" } });
    const memo = await api("/memos", 201, { title: "First finding", markdown: "Observation [[quote:" + qid + "]]" });
    const pollBefore = await api("/poll");
    await api("/memos/" + memo.memo_id, 200, { title: "Edited finding", expected_updated_at: memo.updated_at }, "PATCH");
    const pollAfter = await api("/poll");
    expect(pollAfter.etag).not.toBe(pollBefore.etag);
    expect(await api("/memos/" + memo.memo_id, 409, { title: "Stale", expected_updated_at: memo.updated_at }, "PATCH"))
      .toMatchObject({ code: "CONFLICT", current: { title: "Edited finding" } });
    expect(await api("/memos?q=observation")).toMatchObject([{ memo_id: memo.memo_id }]);
    const proposal = await api("/staging", 201, {
      source_id: source, kind: "exemplar_proposal", target: { quotation_id: qid },
      code_id: code.code_id, role: "typical", rationale: "Good representative case", force: true,
    });
    expect(await api("/staging/" + proposal.staging_id + "/decide", 200, { action: "approve" })).toMatchObject({
      applied_exemplar: { role: "typical", quotation_id: qid },
    });
    expect(await api("/annotations")).toMatchObject({
      quotations: [{ quotation_id: qid }],
      codings: [{ quotation_id: qid }],
      exemplars: [{ quotation_id: qid, role: "typical" }],
    });
    const snapshot = await api("/snapshots", 201, { name: "Checkpoint" });
    await api(sourcePath + "/trash", 200, {});
    expect(await api("/annotations")).toEqual({ quotations: [], codings: [], exemplars: [] });
    expect((await api("/annotations?include_trashed=true")).quotations).toHaveLength(1);
    expect((await api("/sources")).map((item: { source_id: string }) => item.source_id)).toEqual([fork.meta.source_id]);
    expect(await api("/sources?include_trashed=true")).toHaveLength(2);
    expect(await api(sourcePath + "/purge-preview")).toMatchObject({ broken_memo_refs: [{ memo_id: memo.memo_id, count: 1 }] });
    await api(sourcePath + "/purge", 400, { confirm: false });
    expect(await api("/snapshots/" + snapshot.snapshot_id + "/restore", 200, undefined, "POST"))
      .toMatchObject({ trashed_referenced_sources: [source] });
    expect(await api("/snapshots/" + snapshot.snapshot_id + "/restore", 200, { also_restore_trashed_sources: [source] }))
      .toMatchObject({ trashed_referenced_sources: [], deleted_referenced_sources: [] });
    await api(sourcePath + "/trash", 200, {});
    await api(sourcePath + "/purge", 200, { confirm: true });
    expect(await api("/memos/resolve-links", 200, { markdown: memo.markdown }))
      .toMatchObject([{ quotation_id: qid, status: "purged" }]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 15000);
