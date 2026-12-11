import { execFile } from "node:child_process";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { WorkspaceStore } from "@tracecraft/core";
import { expect, it } from "vitest";
import { createTracecraftServer } from "../server.js";

const executable = fileURLToPath(new URL("../../dist/main.js", import.meta.url));

it("splits Quotations via REST and CLI and exports the scoped project through both", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tracecraft-wp-f-cli-"));
  const dataRoot = path.join(root, "data");
  const indexPath = path.join(root, "index.sqlite");
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(onedrive|tracecraft_)/i.test(key)));
  const run = promisify(execFile);
  const cli = async (...args: string[]) => {
    const { stdout } = await run(process.execPath, [
      executable, "--data-dir", dataRoot, "--index-path", indexPath, ...args,
    ], { env });
    return JSON.parse(stdout);
  };
  const store = new WorkspaceStore({ dataRoot, indexPath });
  const server = createTracecraftServer(store);
  try {
    await store.initProject("Test project", { slug: "study" });
    const source = await store.saveImportedSource({
      project_slug: "study", title: "Synthetic", harness: "synthetic", source_identity_kind: "content",
      blocks: [
        { block_id: "a", kind: "message", role: "user", turn_idx: 1, content: "A small observation" },
        { block_id: "b", kind: "thinking", role: "assistant", turn_idx: 2, content: "A thought" },
      ],
    });
    const code = await store.addCode("study", { name: "Observation" });
    const [span, range] = await Promise.all([
      store.upsertCoding("study", {
        source_id: source.meta.source_id, code_ids: [code.code_id],
        target: { kind: "text_span", block_id: "a", exact: "small observation", prefix: "A ", suffix: "" },
      }),
      store.upsertCoding("study", {
        source_id: source.meta.source_id, code_ids: [], memo: "Across blocks",
        target: { kind: "block_range", start_block_id: "a", end_block_id: "b" },
      }),
    ]);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/api/projects/study";
    const split = (input: object) => fetch(base + "/quotations/" + span.quotation.quotation_id + "/split", {
      method: "POST", body: JSON.stringify(input), headers: { "Content-Type": "application/json" },
    });
    expect((await split({ split_offset: 5, split_before_block_id: "b" })).status).toBe(400);
    const response = await split({ split_offset: 5, coding_policy: "keep_left" });
    expect(response.status).toBe(200);
    const splitBody = await response.json();
    expect(splitBody).toMatchObject({
      left: { quotation_id: span.quotation.quotation_id, target: { exact: "small" } },
      right: { target: { exact: " observation" } }, codings: { right: null },
    });
    const undoRes = await fetch(base + "/quotations/" + span.quotation.quotation_id + "/undo-split", {
      method: "POST", body: JSON.stringify(splitBody.undo_record), headers: { "Content-Type": "application/json" },
    });
    expect(undoRes.status).toBe(200);
    expect(store.listQuotations("study").some((q) => q.quotation_id === splitBody.right.quotation_id)).toBe(false);
    // Re-split so subsequent export checks still see split quotation state
    expect((await split({ split_offset: 5, coding_policy: "keep_left" })).status).toBe(200);
    await expect(cli("quotation", "split", "--project", "study", range.quotation.quotation_id, "--before-block", "b", "--coding-policy", "keep_right"))
      .resolves.toMatchObject({
        left: { quotation_id: range.quotation.quotation_id, target: { end_block_id: "a" } },
        right: { target: { start_block_id: "b" } },
        codings: { left: null, right: { coding_id: range.coding.coding_id } },
      });
    const out = path.join(root, "offline.html");
    const title = "Offline & scoped";
    const result = await cli("export-html", "study", "--out", out, "--sources", source.meta.source_id, "--codes", code.code_id, "--title", title);
    const file = fs.readFileSync(out, "utf8");
    expect(result).toEqual({ out, bytes: Buffer.byteLength(file) });
    const exportResponse = await fetch(base + "/export-html?" + new URLSearchParams({
      sources: source.meta.source_id, codes: code.code_id, title,
    }));
    expect(exportResponse.status).toBe(200);
    expect(exportResponse.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    expect(await exportResponse.text()).toBe(file);
    expect(file).toContain("<title>Offline &amp; scoped</title>");
    const blankParamsRes = await fetch(base + "/export-html?sources=&codes=&title=");
    expect(blankParamsRes.status).toBe(200);
    const blankParamsHtml = await blankParamsRes.text();
    expect(blankParamsHtml).toContain("<title>Test project</title>");
    expect(blankParamsHtml).toContain("Observation");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 15000);

it("reads the exact Quotation and returns only source evidence in blind mode", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tracecraft-blind-"));
  const dataRoot = path.join(root, "data");
  const indexPath = path.join(root, "index.sqlite");
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(onedrive|tracecraft_)/i.test(key)));
  const store = new WorkspaceStore({ dataRoot, indexPath });
  try {
    await store.initProject("Study", { slug: "study" });
    await store.initProject("Other", { slug: "other" });
    const { meta } = await store.saveImportedSource({
      project_slug: "study", title: "Synthetic", harness: "synthetic", source_identity_kind: "content",
      blocks: ["Prior turn", "The observation is here", "Following turn"].map((content, i) =>
        ({ block_id: "b" + i, turn_idx: i + 1, kind: "message" as const, role: "user" as const, content })),
    });
    const code = await store.addCode("study", { name: "Human label" });
    const { quotation } = await store.upsertCoding("study", {
      source_id: meta.source_id, code_ids: [code.code_id], memo: "Human assessment",
      target: { kind: "text_span", block_id: "b1", exact: "observation", prefix: "The ", suffix: " is here" },
    });
    await store.upsertExemplar("study", {
      code_id: code.code_id, quotation_id: quotation.quotation_id, role: "typical", rationale: "Human exemplar",
    });
    const show = async (...args: string[]) => JSON.parse((await promisify(execFile)(process.execPath, [
      executable, "--data-dir", dataRoot, "--index-path", indexPath, "quotation", "show", quotation.quotation_id, ...args,
    ], { env })).stdout);
    expect(await show("--project", "study")).toMatchObject({ source_id: meta.source_id, turn_idx: 2,
      coding: { code_ids: [code.code_id], memo: "Human assessment" },
    });
    const blind = await show("--blind", "--context", "1");
    expect(blind).toMatchObject({
      project_slug: "study", source_id: meta.source_id, turn_idx: 2, matched: true,
      segments: [{ block_id: "b1", start_offset: 4, end_offset: 15, content: "observation" }],
      context: { before: [{ content: "Prior turn" }], after: [{ content: "Following turn" }] },
    });
    expect(Object.keys(blind).sort()).toEqual([
      "context", "matched", "project_slug", "quotation_id", "segments", "source_id", "target", "turn_idx",
    ]);
    expect(JSON.stringify(blind)).not.toMatch(/Human assessment|Human exemplar|typical|code_ids|staging/);
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
