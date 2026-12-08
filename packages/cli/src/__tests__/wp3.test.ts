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

it("runs the CLI on a fresh workspace through import, Coding, Staging, calibration and reindex", async () => {
  const { root, cli } = workspace();
  const file = path.join(root, "study.md");
  fs.writeFileSync(file, "# Reading sample\n\nThe participant explained the decision.\n");
  await expect(cli("init", "Example")).resolves.toMatchObject({ slug: "example" });
  const { meta } = await cli("import", file, "--project", "example");
  const source = meta.source_id;
  const outline = await cli("outline", source);
  expect(outline.turn_outline).toMatchObject([{ preview_60: "# Reading sample The participant explained the decision." }]);
  const show = await cli("show", source, "--turns", "1");
  expect(show.blocks).toMatchObject([{ block_index: 1, block_id: outline.turn_outline[0].turn_id }]);
  const code = await cli("code", "add", "Decision evidence", "--definition", "A reason given for a decision");
  const target = `span:${show.blocks[0].block_id}:explained the decision`;
  const coding = await cli("annotate", source, "--target", target, "--codes", code.code_id, "--memo", "Direct account");
  expect(coding).toMatchObject({ quotation: { target: { exact: "explained the decision" } } });
  const stage = ["stage", "add", "--source", source, "--target", "blocks:1", "--code", code.code_id, "--rationale", "The participant gives a reason."];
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
    sources: [{ source_id: source, coding_count: 1, pending_ai_count: 1 }],
  });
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
    const code = await (await api(project + "/codes", request({ name: "Interpretation" }))).json();
    const original = await api(project + "/poll");
    const tag = original.headers.get("etag")!;
    const poll = (previous: string) => api(project + "/poll", { headers: { "If-None-Match": previous } });
    expect((await poll(tag)).status).toBe(304);

    const [suggestion, parallelPoll] = await Promise.all([
      cli("stage", "add", "--project", "workbench", "--source", source, "--target", "source",
        "--code", code.code_id, "--rationale", "The Source addresses interpretation.", "--force"),
      poll(tag),
    ]);
    await parallelPoll.arrayBuffer();
    const changed = await poll(tag);
    expect(changed.status).toBe(200);
    expect(changed.headers.get("etag")).not.toBe(tag);
    const listing = await (await api(project + "/staging?status=pending")).json();
    expect(listing).toMatchObject([{ staging_id: suggestion.staging_id, status: "pending" }]);
    const stage = project + "/staging/" + suggestion.staging_id;
    const decision = await (await api(stage + "/decide", request({ action: "approve" }))).json();
    expect(decision).toMatchObject({
      event: { action: "approve" }, applied_coding: { code_ids: [code.code_id] },
    });
    const stateTag = (await api(project + "/poll")).headers.get("etag")!;
    const detail = await (await api(project + "/sources/" + source, request({ review_state: "reviewed" }, "PATCH"))).json();
    expect(detail.review_state).toBe("reviewed");
    expect((await poll(stateTag)).status).toBe(200);
    expect(await (await api("/search?q=interpretation")).json()).toMatchObject([{ project_slug: "workbench", source_id: source }]);
    const codingRoute = project + "/codings/" + decision.applied_coding.coding_id;
    const deleted = await (await api(codingRoute, { method: "DELETE" })).json();
    expect((await api(project + "/codings/restore", request({ coding: deleted }))).status).toBe(200);
    expect((await api(codingRoute, { method: "DELETE" })).status).toBe(200);
    expect((await api(stage + "/retract", { method: "POST" })).status).toBe(200);
    const undone = await (await api(project + "/sources/" + source)).json();
    expect(undone).toMatchObject({ codings: [], staging: [{ status: "pending" }] });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    store.close();
  }
}, 15000);
