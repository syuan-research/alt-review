import { execFile } from "node:child_process";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { WorkspaceStore } from "@tracecraft/core";
import { afterEach, expect, it } from "vitest";
import { createTracecraftServer } from "../server.js";

const executable = fileURLToPath(new URL("../../dist/main.js", import.meta.url));
const run = promisify(execFile);
const workspaces: string[] = [];

function workspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tracecraft-wp3-"));
  workspaces.push(root);
  const dataRoot = path.join(root, "data");
  const indexPath = path.join(root, "index.sqlite");
  const cli = async (...args: string[]) => {
    const { stdout } = await run(process.execPath, [
      "--disable-warning=ExperimentalWarning", executable, "--data-dir", dataRoot, "--index-path", indexPath, ...args,
    ]);
    return JSON.parse(stdout);
  };
  return { root, dataRoot, indexPath, cli };
}

afterEach(() => {
  for (const root of workspaces.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

it("defaults to ~/.tracecraft/data, supports config/status/projects, and runs independent annotate-batch", async () => {
  const { root, indexPath } = workspace();
  const fakeHome = path.join(root, "home");
  const customDir = path.join(root, "custom-data");
  const configPath = path.join(fakeHome, ".tracecraft", "config.json");
  fs.mkdirSync(fakeHome, { recursive: true });
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(onedrive|tracecraft_)/i.test(k)) continue;
    env[k] = v;
  }
  env.HOME = fakeHome;
  env.USERPROFILE = fakeHome;
  env.TRACECRAFT_CONFIG_PATH = configPath;

  const runCli = async (...args: string[]) => {
    const { stdout } = await run(process.execPath, [
      "--disable-warning=ExperimentalWarning", executable, "--index-path", indexPath, ...args,
    ], { env });
    return JSON.parse(stdout);
  };

  // Default data root is ~/.tracecraft/data
  const status0 = await runCli("status");
  expect(status0).toMatchObject({
    data_dir: path.join(fakeHome, ".tracecraft", "data"),
    data_dir_source: "default",
    project_count: 0,
  });

  // Persist custom data-dir via config set
  await runCli("config", "set", "data-dir", customDir);
  await runCli("init", "Alpha");
  const projects = await runCli("projects");
  expect(projects).toMatchObject({
    data_dir: customDir,
    projects: [{ slug: "alpha", name: "Alpha", source_count: 0 }],
  });

  // Independent quotations on same block + compact annotate-batch
  const doc = path.join(root, "note.md");
  fs.writeFileSync(doc, "# One\n\nFirst paragraph.\n\n## Two\n\nSecond paragraph.\n");
  const imp = await runCli("import", doc, "--project", "alpha");
  const sourceId = imp.meta.source_id;
  const a1 = await runCli("annotate", sourceId, "--project", "alpha", "--target", "blocks:1..1", "--memo", "Note 1");
  expect(a1).toMatchObject({ action: "created", location: "§1" });
  expect(a1.coexisting_on_target).toBeUndefined();

  const a2 = await runCli("annotate", sourceId, "--project", "alpha", "--target", "blocks:1..1", "--memo", "Note 2");
  expect(a2).toMatchObject({ action: "created", location: "§1", coexisting_on_target: 1 });
  expect(a2.quotation_id).not.toBe(a1.quotation_id);

  const batchFile = path.join(root, "batch.json");
  fs.writeFileSync(batchFile, JSON.stringify([
    { target: "blocks:1..1", memo: "Note 3" },
    { quotation_id: a1.quotation_id, memo: "Note 1 edited" },
  ]));
  const batchRes = await runCli("annotate-batch", "--project", "alpha", "--source", sourceId, "--file", batchFile);
  expect(batchRes).toMatchObject({
    project_slug: "alpha",
    source_id: sourceId,
    created: 1,
    updated: 1,
    coexisting_targets: 2,
  });
  expect(batchRes.items).toHaveLength(2);
  expect(batchRes.items[0]).toMatchObject({ action: "created", location: "§1", coexisting_on_target: 2 });
  expect(batchRes.items[1]).toMatchObject({ quotation_id: a1.quotation_id, action: "updated", location: "§1" });

  // Atomic rollback: a failing second item must not persist the first item
  const category = await runCli("code", "add", "OnlyGroup", "--project", "alpha");
  await runCli("code", "rename", category.code_id, "OnlyGroup", "--project", "alpha", "--is-codable", "false");
  const badBatchFile = path.join(root, "bad-batch.json");
  fs.writeFileSync(badBatchFile, JSON.stringify([
    { target: "blocks:2..2", memo: "Should roll back" },
    { target: "blocks:2..2", codes: [category.code_id], memo: "Fails non-codable check" },
  ]));
  await expect(runCli("annotate-batch", "--project", "alpha", "--source", sourceId, "--file", badBatchFile)).rejects.toThrow();
  const afterBad = await runCli("annotations", sourceId, "--project", "alpha", "--format", "json");
  expect(afterBad.annotation_count).toBe(3);

  // Unset returns to default ~/.tracecraft/data
  const unset = await runCli("config", "unset", "data-dir");
  expect(unset.effective).toMatchObject({
    data_dir: path.join(fakeHome, ".tracecraft", "data"),
    data_dir_source: "default",
  });
}, 20000);

it("runs the CLI on a fresh workspace through import, Coding, Staging, calibration and reindex", async () => {
  const { root, cli } = workspace();
  const file = path.join(root, "study.md");
  fs.writeFileSync(file, "# Reading sample\n\nThe participant explained the decision.\n\n## Later context\n\nA different observation.\n");
  await expect(cli("init", "Example")).resolves.toMatchObject({ slug: "example" });
  const { meta } = await cli("import", file, "--project", "example");
  const source = meta.source_id;
  const outline = await cli("outline", source);
  expect(outline.turn_outline).toMatchObject([
    { preview_60: "# Reading sample The participant explained the decision." },
    { preview_60: "## Later context A different observation." },
  ]);
  const show = await cli("show", source, "--turns", "1");
  expect(show.blocks).toMatchObject([{ block_index: 1, block_id: outline.turn_outline[0].turn_id }]);
  const code = await cli("code", "add", "Decision evidence", "--definition", "A reason given for a decision");
  const target = `span:${show.blocks[0].block_id}:explained the decision`;
  const coding = await cli("annotate", source, "--target", target, "--codes", code.code_id, "--memo", "Direct account");
  expect(coding).toMatchObject({ quotation: { target: { exact: "explained the decision" } } });
  const updated = await cli("annotate", source, "--quotation", coding.quotation.quotation_id, "--memo", "Updated account");
  expect(updated.coding).toMatchObject({ memo: "Updated account", code_ids: [code.code_id] });
  await cli("annotate", source, "--target", "turns:2", "--memo", "Later observation");
  const clipped = await cli("show", source, "--turns", "1");
  expect(clipped).toMatchObject({
    shown_turns: [1], total_turns: 2,
    quotations: [{ quotation_id: coding.quotation.quotation_id }],
    codings: [{ coding_id: coding.coding.coding_id }],
  });
  expect(clipped).not.toHaveProperty("turn_outline");
  expect(await cli("search", "explained the decision", "--role", "user", "--limit", "5")).toMatchObject([
    { source_id: source, turn_idx: 1, block_id: show.blocks[0].block_id },
  ]);
  const stage = ["stage", "add", "--source", source, "--target", "turns:1", "--code", code.code_id, "--rationale", "The participant gives a reason."];
  await expect(cli(...stage)).rejects.toMatchObject({
    code: 1, stdout: "", stderr: expect.stringContaining("Cold-start guard"),
  });
  await expect(cli(...stage, "--force")).resolves.toMatchObject({
    target: { inline_target: { kind: "block_range", start_block_id: show.blocks[0].block_id } },
  });
  await expect(cli("calibrate", "stats")).resolves.toMatchObject({ pending: 1, staging_total: 1 });
  await expect(cli("drift-context", code.code_id)).resolves.toMatchObject({
    positive_examples: [{ source_id: source, excerpt: "explained the decision" }],
  });
  await expect(cli("reindex")).resolves.toMatchObject({ projects: 1, sources: 1 });
  await expect(cli("list", "--q", "participant", "--code", code.code_id)).resolves.toMatchObject({
    sources: [{ source_id: source, coding_count: 2, pending_ai_count: 1 }],
  });
  await expect(cli("stage", "add", "--source", source, "--kind", "criteria_proposal", "--rationale", "Distinguish recording from inference.", "--force"))
    .resolves.toMatchObject({ kind: "criteria_proposal", target: null });
}, 15000);

it("lets the local workbench see CLI Staging appends and perform human decisions and Undo", async () => {
  const { root, dataRoot, indexPath, cli } = workspace();
  const store = new WorkspaceStore({ dataRoot, indexPath });
  const webRoot = path.join(root, "web");
  fs.mkdirSync(webRoot);
  fs.writeFileSync(path.join(webRoot, "index.html"), "<title>Workbench sample</title>");
  const file = path.join(root, "source.md");
  fs.writeFileSync(file, "# Source\n\nA finding about interpretation.");
  const server = createTracecraftServer(store, webRoot);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const api = (route: string, init?: RequestInit) => fetch(url + "/api" + route, init);
    const project = "/projects/workbench";
    const request = (value: object, method = "POST") => ({
      method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(value),
    });
    expect(await (await fetch(url)).text()).toContain("Workbench sample");
    expect((await api("/projects", request({ name: "Workbench" }))).status).toBe(201);
    const imported = await (await api(project + "/import", request({ path: file }))).json();
    const source = imported.meta.source_id;
    const code = await (await api(project + "/codes", request({ name: "Interpretation", parent_id: null, eval_method: "llm_judge" }))).json();
    expect(code).toMatchObject({ parent_id: null, eval_method: "llm_judge" });
    expect(await (await api(project + "/codes/" + code.code_id, request({ eval_method: null }, "PATCH"))).json())
      .toMatchObject({ code_id: code.code_id, eval_method: null });
    const manual = await (await api(project + "/codings", request({
      source_id: source, target: { kind: "whole_source" }, code_ids: [code.code_id], memo: "Reviewed by hand",
    }))).json();
    const pollRoute = project + "/poll?source_id=" + source;
    const original = await api(pollRoute);
    const tag = original.headers.get("etag")!;
    const poll = (previous: string) => api(pollRoute, { headers: { "If-None-Match": previous } });
    expect((await poll(tag)).status).toBe(304);

    const [suggestion, parallelPoll] = await Promise.all([
      cli("stage", "add", "--project", "workbench", "--source", source, "--target", "source",
        "--code-name", "Interpretive ambiguity", "--rationale", "The Source addresses interpretation.", "--force"),
      poll(tag),
    ]);
    await parallelPoll.arrayBuffer();
    const changed = await poll(tag);
    expect(changed.status).toBe(200);
    expect(changed.headers.get("etag")).not.toBe(tag);
    const listing = await (await api(project + "/staging?status=pending")).json();
    expect(listing).toMatchObject([{ staging_id: suggestion.staging_id, status: "pending", suggested_code_name: "Interpretive ambiguity" }]);
    const stage = project + "/staging/" + suggestion.staging_id;
    expect((await api(stage + "/decide", request({ action: "approve" }))).status).toBe(409);
    expect(store.getCalibrationStats("workbench")).toMatchObject({ approved: 0, pending: 1 });
    const confirmed = await (await api(project + "/codes", request({ name: suggestion.suggested_code_name }))).json();
    const decision = await (await api(stage + "/decide", request({ action: "approve", confirmed_code_id: confirmed.code_id }))).json();
    expect(decision).toMatchObject({
      event: { action: "approve", confirmed_code_id: confirmed.code_id, applied_coding_id: manual.coding.coding_id },
      applied_coding: { code_ids: [code.code_id, confirmed.code_id], memo: "Reviewed by hand" },
      previous_coding: manual.coding,
    });
    const stateTag = (await api(pollRoute)).headers.get("etag")!;
    const detail = await (await api(project + "/sources/" + source, request({ review_state: "reviewed" }, "PATCH"))).json();
    expect(detail.review_state).toBe("reviewed");
    expect((await poll(stateTag)).status).toBe(200);
    expect(await (await api("/search?q=interpretation")).json()).toMatchObject([{ project_slug: "workbench", source_id: source }]);
    expect((await api(project + "/codings/restore", request({ coding: decision.previous_coding }))).status).toBe(200);
    expect((await api(stage + "/retract", { method: "POST" })).status).toBe(200);
    const annotations = project + "/sources/" + source + "/annotations";
    const undone = await (await api(annotations)).json();
    expect(undone).toMatchObject({ codings: [manual.coding], staging: [{ status: "pending" }] });
    expect(undone).not.toHaveProperty("blocks");

    const criterion = await (await api(project + "/criteria", request({ title: "Initial criterion", linked_code_id: code.code_id }))).json();
    const criterionRoute = project + "/criteria/" + criterion.criterion_id;
    const patched = await (await api(criterionRoute, request({ title: "Revised criterion", linked_code_id: null }, "PATCH"))).json();
    expect(patched).toMatchObject({ title: "Revised criterion", linked_code_id: null });
    expect((await api(criterionRoute + "/grade", request({ source_id: source, grade: "pass" }))).status).toBe(200);
    expect(await (await api(annotations)).json()).toMatchObject({ criteria_grades: { [criterion.criterion_id]: "pass" } });
    expect((await api(criterionRoute, { method: "DELETE" })).status).toBe(200);
    expect(await (await api(project + "/criteria")).json()).toMatchObject({ criteria: [] });

    const rollout = path.join(root, "rollout.jsonl");
    const full = "Start " + "中🧠".repeat(8000) + " end";
    fs.writeFileSync(rollout, [
      { type: "session_meta", payload: { id: "long-tool-output" } },
      { type: "response_item", payload: { type: "function_call_output", call_id: "long", output: full } },
    ].map((row) => JSON.stringify(row)).join("\n"));
    const longImport = await (await api(project + "/import", request({ path: rollout }))).json();
    const longSource = project + "/sources/" + longImport.meta.source_id;
    const read = await (await api(longSource)).json();
    const preview = read.blocks.find((block: { kind: string }) => block.kind === "tool_result");
    expect(preview).toMatchObject({ content_truncated: true, content_length: Buffer.byteLength(full) });
    expect(preview.content).toMatch(/^Start .*….* end$/s);
    expect(preview.content).not.toContain("\uFFFD");
    expect(preview).not.toHaveProperty("meta_data");
    expect(await (await api(longSource + "/blocks/" + encodeURIComponent(preview.block_id))).json())
      .toMatchObject({ content: full });

    // Poll exposes separate blocks_etag so UI distinguishes annotation updates from block growth
    const pollBody = await (await api(pollRoute)).json();
    expect(typeof pollBody.blocks_etag).toBe("string");
    expect(Array.isArray(pollBody.watched_files)).toBe(true);

    // Lightweight QDA snapshots via REST (Chinese name, diff, restore, and full merge_conflict approval)
    const snap = await (await api(project + "/snapshots", request({ name: "初步编码", note: "Before changes" }))).json();
    expect(snap.name).toBe("初步编码");
    expect(snap.snapshot_id).toMatch(/^[a-zA-Z0-9_-]+$/);
    expect((await (await api(project + "/snapshots")).json()).length).toBe(1);
    const snapDiff = await (await api(project + "/snapshots/" + snap.snapshot_id + "/diff?to=current")).json();
    expect(snapDiff.codings).toMatchObject({ added: 0, removed: 0, modified: 0 });

    // Mutate coding to diverge from snapshot, stage conflict, and approve via REST without losing memo
    const altCode = await (await api(project + "/codes", request({ name: "Alternative Lens" }))).json();
    await api(project + "/codings", request({
      source_id: source,
      quotation_id: manual.quotation.quotation_id,
      code_ids: [altCode.code_id],
      memo: "New memo after snapshot",
    }));
    const importedSnap = await (await api(project + "/snapshots/" + snap.snapshot_id + "/import", request({ conflict_policy: "stage" }))).json();
    expect(importedSnap.backup.auto).toBe(true);
    expect(importedSnap.staged_conflicts).toBe(1);
    const stagedList = await (await api(project + "/staging?status=pending")).json();
    const conflict = stagedList.find((s: { kind: string }) => s.kind === "merge_conflict");
    expect(conflict).toBeDefined();
    const approvedConflict = await (await api(project + "/staging/" + conflict.staging_id + "/decide", request({ action: "approve" }))).json();
    expect(approvedConflict.applied_coding).toMatchObject({
      code_ids: manual.coding.code_ids,
      memo: manual.coding.memo,
    });
    expect(approvedConflict.previous_coding).toMatchObject({
      code_ids: [altCode.code_id],
      memo: "New memo after snapshot",
    });

    const restored = await (await api(project + "/snapshots/" + snap.snapshot_id + "/restore", { method: "POST" })).json();
    expect(restored.backup.auto).toBe(true);

    // Project working_doc + raw-library archiving via REST
    const workingDocFile = path.join(root, "coding-journal.md");
    fs.writeFileSync(workingDocFile, "# Coding Journal\n\nTracking key themes.\n", "utf8");
    const patchedProj = await (await api(project, request({
      fields: { working_doc: workingDocFile, archive_raw: true },
    }, "PATCH"))).json();
    expect(patchedProj.fields).toMatchObject({ working_doc: workingDocFile, archive_raw: true });
    const docResp = await (await api(project + "/working-doc")).json();
    expect(docResp).toMatchObject({ exists: true, path: workingDocFile, truncated: false });
    expect(docResp.content).toContain("Tracking key themes.");

    const archivedImport = await (await api(project + "/import", request({ path: rollout }))).json();
    expect(archivedImport.raw_archive?.archived_path).toMatch(/^raw-library\/codex\//);
    expect(fs.existsSync(path.join(store.dataRoot, archivedImport.raw_archive.archived_path))).toBe(true);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    store.close();
  }
}, 15000);
