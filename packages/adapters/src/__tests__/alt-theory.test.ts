import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { WorkspaceStore } from "@tracecraft/core";
import { afterEach, expect, it } from "vitest";
import { buildTurnOutline, decodeSource, importPathIntoStore } from "../index.js";

const dirs: string[] = [];
const longOutput = "Start " + "full data ".repeat(9000) + "end";
const message = (id: string, parentId: string, role: string, content: unknown, fields = {}) => ({
  id, parentId, type: "message", message: { role, content, ...fields },
});

function createSession() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tracecraft-alt-theory-"));
  dirs.push(root);
  const records = path.join(root, "records");
  const history = path.join(root, "history");
  fs.mkdirSync(records);
  fs.mkdirSync(history);
  const json = (file: string, value: object) => fs.writeFileSync(file, JSON.stringify(value));
  const jsonl = (file: string, rows: object[]) =>
    fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
  const main = path.join(history, "main.jsonl");
  const other = path.join(history, "other.jsonl");
  jsonl(main, [
    { type: "session", id: "pi-example" },
    message("u0", "pi-example", "user", "Earlier question"),
    message("a0", "u0", "assistant", "Manifest default", { timestamp: "2026-01-01T09:00:00Z" }),
    message("u1", "a0", "user", "Question before the retry"),
    message("a1", "u1", "assistant", "Configuration fallback", { timestamp: "2026-01-01T11:00:00Z" }),
    { type: "model_change", id: "m1", parentId: "a1", modelId: "tree-model" },
    { type: "thinking_level_change", id: "t1", parentId: "m1", thinkingLevel: "high" },
    message("u2", "t1", "user", "Retry this"),
    message("old", "u2", "assistant", "Discarded attempt"),
    message("detached", "a1", "assistant", "Detached import context"),
    message("a2", "u2", "assistant", "Tree fallback", { timestamp: "2026-01-01T12:00:00Z", stopReason: "stop" }),
    { type: "context_edit", id: "edit", parentId: "a2", targetId: "u2", content: "Context before resubmission" },
    message("retry", "edit", "assistant", [
      { type: "thinking", thinking: "Check the entire result." },
      { type: "text", text: "Looking." },
      { type: "toolCall", id: "read-id", name: "read", arguments: { path: "example.txt" } },
      { type: "text", text: "" },
    ], { model: "entry-model", thinkingLevel: "medium", stopReason: "aborted", duration_ms: 35 }),
    message("return", "retry", "toolResult", [{ type: "text", text: longOutput }], { toolCallId: "read-id", isError: false }),
    { type: "compaction", id: "compact", parentId: "return", summary: "Old context", details: { displayAfterEntryId: "u2" } },
    { type: "custom_message", id: "mail", parentId: "compact", content: "Last idle notification" },
  ]);
  jsonl(other, [{ type: "session", id: "later-pi" }, message("later-user", "later-pi", "user", "Newest fallback file")]);
  fs.utimesSync(main, new Date("2026-01-01"), new Date("2026-01-01"));
  fs.utimesSync(other, new Date("2026-01-02"), new Date("2026-01-02"));
  const manifest = path.join(records, "assembly-manifest.json");
  json(manifest, { piSessionFile: "history/main.jsonl", model: "base-model", thinkingLevel: "minimal" });
  json(path.join(records, "session.json"), { sessionId: "example-alt-theory", forkedFrom: { sessionId: "example-parent", purpose: "side" } });
  jsonl(path.join(records, "runs.jsonl"), [
    { runId: "old-run", status: "accepted", userEntryId: "u2", assistantEntryIds: [] },
    { runId: "old-run", status: "completed", userEntryId: "u2", assistantEntryIds: ["old"] },
    { runId: "retry-run", status: "interrupted", userEntryId: "u2", assistantEntryIds: ["a2", "retry"] },
    { runId: "old-run", status: "superseded", userEntryId: "u2", assistantEntryIds: ["old"] },
  ]);
  jsonl(path.join(records, "config-events.jsonl"), [
    { recordType: "config-event", at: "2026-01-01T10:00:00Z", effective: { model: "fork-model", thinkingLevel: "low" } },
  ]);
  json(path.join(records, "marks.json"), {
    marks: [
      { id: "think-mark", row: "retry:0#thinking", quote: "entire result", prefix: "the ", suffix: ".", tags: ["evidence"], note: "Important thought" },
      { id: "result-mark", row: "retry:1", quote: "Start", prefix: "", suffix: " full" },
    ],
  });
  return { root, main, other, records, manifest, json };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

it("reads the manifest history and preserves the active retry, full tail, display order and model lineage", async () => {
  const session = createSession();
  const decoded = await decodeSource(session.root);
  expect(decoded).toMatchObject({
    harness: "alt-theory", source_identity_kind: "native", native_session_id: "example-alt-theory",
    lineage: { parent_session_id: "example-parent", origin: "side" }, primary_model: "entry-model",
  });
  const blocks = decoded.blocks;
  const ids = blocks.map((block) => block.block_id);
  const byId = new Map(blocks.map((block) => [block.block_id, block]));
  expect(blocks[0].raw_ref?.path).toBe(session.main);
  expect(ids).not.toContain("old:0");
  expect(ids).not.toContain("detached:0");
  expect(ids).toContain("u2:0");
  expect(ids[ids.indexOf("u2:0") + 1]).toBe("compact:0");
  expect(byId.get("compact:0")).toMatchObject({ meta_kind: "compaction", parent_id: "return:0" });
  expect(byId.get("edit:0")).toMatchObject({ meta_kind: "context_edit", content: "Context before resubmission" });
  expect(byId.get("retry:stop-reason")).toMatchObject({ meta_kind: "stop_reason", content: "aborted" });
  expect(ids).not.toContain("a2:stop-reason");
  expect(byId.get("a2:0")?.meta_data).toMatchObject({ message: { stopReason: "stop" } });
  expect(blocks.filter((block) => block.raw_ref?.entry_id === "retry").map((block) => block.block_id))
    .toEqual(["retry:0#thinking", "retry:0", "retry:1", "retry:stop-reason"]);
  expect(byId.get("retry:0")).toMatchObject({ duration_ms: 35, meta_data: { message: { stopReason: "aborted" } } });
  expect(byId.get("return:0")).toMatchObject({ kind: "tool_result", parent_id: "retry:0", tool_call_id: "read-id", tool_name: "read", ok: true, content: longOutput });
  expect(JSON.stringify(byId.get("return:0")?.meta_data ?? {}).length).toBeLessThan(1024);
  expect(byId.get("mail:0")).toMatchObject({ content: "Last idle notification" });
  expect(["a0:0", "a1:0", "a2:0", "retry:0"].map((id) => [byId.get(id)?.model, byId.get(id)?.thinking_level]))
    .toEqual([["base-model", "minimal"], ["fork-model", "low"], ["tree-model", "high"], ["entry-model", "medium"]]);
  expect(buildTurnOutline(blocks).find((turn) => turn.turn_id === "u2:0")).toMatchObject({ has_compaction: true });
  expect(decoded.imported_marks).toMatchObject([
    { origin_mark_id: "think-mark", target: { kind: "text_span", block_id: "retry:0#thinking" } },
    { origin_mark_id: "result-mark", target: { kind: "text_span", block_id: "return:0" } },
  ]);
});

it("retains detached imported history and falls back to the newest file when the manifest path is missing", async () => {
  const session = createSession();
  session.json(path.join(session.records, "session-import-source.json"), { harness: "codex", sourceSessionId: "external-example" });
  const imported = (await decodeSource(session.root)).blocks.map((block) => block.block_id);
  expect(imported).toContain("detached:0");
  expect(imported).not.toContain("old:0");
  session.json(session.manifest, { piSessionFile: "history/missing.jsonl" });
  const fallback = await decodeSource(session.root);
  expect(fallback.blocks[0].raw_ref?.path).toBe(session.other);
  expect(fallback.blocks.find((block) => block.kind === "message")?.content).toBe("Newest fallback file");
});

it("imports opted-in marks once and preserves the user's deletion after reimport", async () => {
  const session = createSession();
  const store = new WorkspaceStore({ dataRoot: path.join(session.root, "workspace"), indexPath: ":memory:" });
  try {
    await store.initProject("Example");
    const opts = { project_slug: "example" };
    const saved = await importPathIntoStore(store, session.root, opts);
    const sourceId = saved.meta.source_id;
    expect(saved.imported_marks_count).toBe(0);
    expect(store.listCodings("example", sourceId)).toEqual([]);
    const skipped = await importPathIntoStore(store, session.root, { ...opts, import_marks: true, on_duplicate: "skip" });
    expect(skipped).toMatchObject({ action: "skipped", imported_marks_count: 0 });
    const importMarks = () => importPathIntoStore(store, session.root, { ...opts, import_marks: true });
    expect((await importMarks()).imported_marks_count).toBe(2);
    const detail = store.getSourceDetail("example", sourceId);
    const quote = detail.quotations.find((item) => item.origin_mark_id === "think-mark")!;
    const coding = detail.codings.find((item) => item.quotation_id === quote.quotation_id)!;
    expect(quote.anchor.matched).toBe(true);
    expect(coding).toMatchObject({ memo: "Important thought", fields: { tags: ["evidence"] } });
    await store.deleteCoding("example", coding.coding_id);
    expect((await importMarks()).imported_marks_count).toBe(0);
    expect(store.listCodings("example", sourceId)).toHaveLength(1);
  } finally {
    store.close();
  }
});
