import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { zstdCompressSync } from "node:zlib";
import { WorkspaceStore } from "@tracecraft/core";
import { afterEach, describe, expect, it } from "vitest";
import { buildTurnOutline, checkSourceUpdates, decodeSource, detectAdapter, importPathIntoStore } from "../index.js";

const fixtures = fileURLToPath(new URL("../../fixtures/", import.meta.url));
const dirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tracecraft-adapters-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("trajectory and note adapters", () => {
  it("projects Codex rollouts with their raw records and native zstd support", async () => {
    const original = path.join(fixtures, "codex.jsonl");
    const compressed = path.join(tempDir(), "codex.jsonl.zst");
    fs.writeFileSync(compressed, zstdCompressSync(fs.readFileSync(original)));
    expect(detectAdapter(original).harness).toBe("codex");
    expect(detectAdapter(compressed).harness).toBe("codex");
    const plain = await decodeSource(original);
    const zstd = await decodeSource(compressed);
    expect(plain).toMatchObject({
      harness: "codex", source_identity_kind: "native", native_session_id: "example-codex-id",
      primary_model: "example-model",
    });
    expect(zstd.blocks.map(({ raw_ref, ...block }) => block))
      .toEqual(plain.blocks.map(({ raw_ref, ...block }) => block));
    expect(plain.blocks.filter((block) => block.kind === "thinking")).toMatchObject([
      { content: "Check the long result.", model: "example-model", thinking_level: "low" },
    ]);
    expect(plain.blocks.find((block) => block.meta_kind === "encrypted_reasoning")).toMatchObject({
      kind: "meta", meta_data: { payload: { encrypted_content: "opaque-only-example" } },
    });
    expect(plain.blocks.filter((block) => block.kind === "tool_result")).toMatchObject([
      { tool_call_id: "c1", tool_name: "read", ok: null, content: "The word failed appears in this file." },
      { tool_call_id: "c2", tool_name: "custom", ok: false },
    ]);
    expect(plain.blocks.filter((block) => block.meta_kind === "unknown_record")).toMatchObject([
      { kind: "meta", meta_data: { payload: { type: "future_item", data: { value: 42 } } } },
      { kind: "meta", meta_data: { payload: { new_key: "keep this" } } },
    ]);
    expect(buildTurnOutline(plain.blocks)).toMatchObject([
      { role: "user", preview_60: "Read the toy file.", duration_ms: null, think_tokens: null },
      { role: "assistant", preview_60: "Done.", tool_count: 2, tool_error_count: 1, think_tokens: 8, output_tokens: 21, has_compaction: true },
    ]);
  });

  it("prefers the full Antigravity transcript and pairs same-turn results in order", async () => {
    const uuid = "a061f99f-730e-485b-b252-1c5251f69a20";
    const directory = path.join(fixtures, "agy", uuid);
    const partial = path.join(directory, ".system_generated", "logs", "transcript.jsonl");
    for (const input of [directory, partial]) {
      const result = await decodeSource(input);
      expect(result).toMatchObject({
        harness: "agy", source_truncated: false, source_identity_kind: "native", native_session_id: uuid,
        title: "Read both toy files.",
      });
      expect(result.blocks).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: "message", role: "user", timestamp: "2026-01-01T09:00:00.000Z" }),
        expect.objectContaining({ kind: "thinking", content: "Compare both.", timestamp: "2026-01-01T09:00:01.000Z" }),
        expect.objectContaining({ kind: "message", role: "assistant", content: "Full character sequence." }),
        expect.objectContaining({ kind: "meta", meta_kind: "system_message" }),
        expect.objectContaining({ kind: "meta", meta_kind: "checkpoint" }),
      ]));
      const calls = result.blocks.filter((block) => block.kind === "tool_call");
      expect(calls.map((call) => call.tool_args)).toEqual([{ path: "first.txt" }, { path: "second.txt" }]);
      expect(result.blocks.filter((block) => block.kind === "tool_result")).toMatchObject([
        { tool_call_id: calls[0].tool_call_id, ok: null, content: "The file says failed.", timestamp: "2026-01-01T09:00:02.000Z" },
        { tool_call_id: calls[1].tool_call_id, ok: false },
        { tool_call_id: null, ok: null, content: "Unmatched output." },
      ]);
    }
    const isolated = path.join(tempDir(), "transcript.jsonl");
    fs.copyFileSync(partial, isolated);
    expect((await decodeSource(isolated)).source_truncated).toBe(true);
    fs.writeFileSync(isolated, '{"type":"MODEL","content":"<truncated 2 bytes>"}\n');
    expect((await decodeSource(isolated)).source_truncated).toBe(true);
    fs.writeFileSync(isolated, '{"type":"MODEL","content":"partial","truncated_fields":["content"]}\n');
    expect((await decodeSource(isolated)).source_truncated).toBe(true);
  });

  it("keeps complete Markdown, with YAML fields and heading boundaries outside code fences", async () => {
    const file = path.join(fixtures, "note.md");
    const result = await decodeSource(file);
    expect(result).toMatchObject({
      harness: "markdown", content_kind: "document", title: "Standalone note", source_identity_kind: "content",
      fields: { topic: "evaluation", labels: ["toy", "notes"] },
    });
    expect(result.blocks).toHaveLength(3);
    expect(result.blocks.map((block) => block.content).join("")).toBe(fs.readFileSync(file, "utf8"));
    expect(buildTurnOutline(result.blocks)[0].preview_60).toBe("# Standalone note");
    expect(result.blocks[2].content).toContain("# This is inside a code fence");
    expect(result.blocks.every((block) => block.duration_ms === null && block.think_tokens === null)).toBe(true);
    expect((await decodeSource(file)).blocks.map((block) => block.block_id)).toEqual(result.blocks.map((block) => block.block_id));
  });

  it("chunks long headingless Markdown notes and long lists naturally while preserving byte-exact content", async () => {
    const file = path.join(tempDir(), "long-note.md");
    const shortParas = ["短句一。", "", "短句二。", ""];
    const longList = Array.from({ length: 14 }, (_, idx) =>
      `- 第 ${idx + 1} 条观察记录：当模型面对多约束社会科学写作提示时，如果缺少显式结构化提纲，往往会在结论段把本来对立的理论立场平滑折中并拉长篇幅。`,
    );
    const content = [...shortParas, ...longList].join("\n") + "\n";
    fs.writeFileSync(file, content, "utf8");
    const result = await decodeSource(file);
    expect(result.content_kind).toBe("document");
    expect(result.blocks.map((b) => b.content).join("")).toBe(content);
    // Should split into 2-4 comfortable chunks rather than 1 giant block or 16 tiny fragments
    expect(result.blocks.length).toBeGreaterThanOrEqual(2);
    expect(result.blocks.length).toBeLessThanOrEqual(5);
    // Two tiny opening sentences must stay merged together in block 0
    expect(result.blocks[0].content).toContain("短句一。");
    expect(result.blocks[0].content).toContain("短句二。");
  });

  it("falls back to JSONL and keeps ChatML rows, open fields, and unfamiliar records", async () => {
    const file = path.join(tempDir(), "conversation.jsonl");
    fs.writeFileSync(file, [
      JSON.stringify({ role: "user", content: "Question", extra: 42 }),
      JSON.stringify({ messages: [{ role: "assistant", content: "Answer" }, { role: "tool", content: "error failed" }] }),
      JSON.stringify({ type: "model", text: "Another answer", think_tokens: 4 }),
      JSON.stringify({ type: "text", text: "Unattributed text" }),
      JSON.stringify({ type: "foreign", data: "opaque" }),
    ].join("\n"));
    expect(detectAdapter(file, "jsonl").harness).toBe("generic-jsonl");
    const decoded = await decodeSource(file);
    expect(decoded.source_identity_kind).toBe("content");
    expect(decoded.blocks).toMatchObject([
      { role: "user", content: "Question", meta_data: { extra: 42 }, timestamp: null },
      { role: "assistant", content: "Answer" },
      { kind: "tool_result", ok: null, duration_ms: null },
      { role: "assistant", content: "Another answer", think_tokens: 4 },
      { kind: "message", content: "Unattributed text" },
      { kind: "meta", meta_kind: "unknown_record", meta_data: { data: "opaque" } },
    ]);
  });

  it("reimports a growing native source in place and keeps an existing quotation anchored", async () => {
    const dir = tempDir();
    const file = path.join(dir, "codex.jsonl");
    fs.copyFileSync(path.join(fixtures, "codex.jsonl"), file);
    const store = new WorkspaceStore({ dataRoot: path.join(dir, "workspace"), indexPath: ":memory:" });
    try {
      await store.initProject("Example");
      const options = { project_slug: "example" };
      const created = await importPathIntoStore(store, file, options);
      expect(created.action).toBe("created");
      const original = store.getSourceBlocks("example", created.meta.source_id);
      const block = original.find((item) => item.content === "Done.")!;
      const { quotation } = await store.upsertCoding("example", {
        source_id: created.meta.source_id, code_ids: [], memo: "Keep it",
        target: { kind: "text_span", block_id: block.block_id, exact: "Done", prefix: "", suffix: "." },
      });
      expect((await importPathIntoStore(store, file, options)).action).toBe("unchanged");
      fs.appendFileSync(file, '\n' + [
        { type: "response_item", payload: { type: "message", role: "user", content: "Read the toy file." } },
        { type: "event_msg", payload: { type: "user_message", message: "Read the toy file." } },
      ].map((row) => JSON.stringify(row)).join("\n") + "\n");
      const appended = await importPathIntoStore(store, file, options);
      expect(appended).toMatchObject({ action: "appended", added_blocks: 2, meta: { source_id: created.meta.source_id } });
      const detail = store.getSourceDetail("example", created.meta.source_id);
      expect(detail.blocks.slice(0, -2)).toEqual(original);
      expect(detail.blocks.slice(-2).map((item) => item.kind)).toEqual(["message", "meta"]);
      expect(detail.quotations[0]).toMatchObject({ quotation_id: quotation.quotation_id, anchor: { matched: true } });
      const hits = store.search("Read the toy file", { project_slug: "example" });
      expect(hits.map((hit) => hit.role)).toEqual(["user", "user"]);
    } finally {
      store.close();
    }
  });

  it("joins the recorded byte prefix of inherited Codex rollouts and reports a missing earlier segment", async () => {
    const root = tempDir();
    const sessions = path.join(root, "sessions");
    const archives = path.join(root, "archived_sessions");
    fs.mkdirSync(sessions);
    fs.mkdirSync(archives);
    const rootId = "ba7c67dd-c594-4192-97ad-8f8ba2da66d4";
    const segmentId = "20f0a98c-741f-44e0-b731-0cad607a529a";
    const currentId = "7afe6a44-5efc-4a90-9187-8d28dccbf1c3";
    const rollout = (dir: string, id: string) => path.join(dir, `rollout-2026-01-01T09-00-00-${id}.jsonl`);
    const jsonl = (rows: object[]) => rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
    const header = (id: string, history_base?: object) => ({ type: "session_meta", payload: { id, history_base } });
    const message = (role: string, content: string) => ({
      type: "response_item", ordinal: 1, payload: { type: "message", id: "msg-1", role, content },
    });
    const earlier = jsonl([header(rootId), message("user", "Earlier question.")]);
    const parent = jsonl([
      header(rootId, { thread_id: rootId, end_byte_offset: Buffer.byteLength(earlier) }),
      message("assistant", "前史回答。"),
    ]);
    const oldestFile = rollout(archives, rootId);
    fs.writeFileSync(oldestFile, earlier);
    const parentFile = rollout(archives, rootId + "_" + segmentId) + ".zst";
    fs.writeFileSync(parentFile, zstdCompressSync(Buffer.from(parent + jsonl([message("user", "Later parent edit.")]))));
    const current = rollout(sessions, currentId);
    fs.writeFileSync(current, jsonl([
      header(currentId, { thread_id: segmentId, end_byte_offset: Buffer.byteLength(parent), end_ordinal_exclusive: 2 }),
      message("user", "Current question."),
    ]));
    const complete = await decodeSource(current);
    expect(complete).toMatchObject({ native_session_id: currentId, source_truncated: false });
    const messages = complete.blocks.filter((block) => block.kind === "message");
    expect(messages.map((block) => block.content)).toEqual(["Earlier question.", "前史回答。", "Current question."]);
    expect(new Set(messages.map((block) => block.block_id)).size).toBe(3);
    const store = new WorkspaceStore({ dataRoot: path.join(root, "workspace"), indexPath: ":memory:" });
    try {
      await store.initProject("Study");
      const saved = await importPathIntoStore(store, current, { project_slug: "study" });
      expect(await checkSourceUpdates([saved.meta], store.dataRoot)).toMatchObject([
        { import_target: current, status: "unchanged" },
      ]);
    } finally {
      store.close();
    }
    fs.unlinkSync(oldestFile);
    const incomplete = await decodeSource(current);
    expect(incomplete).toMatchObject({
      native_session_id: currentId, source_truncated: true, fields: { codex_history_gap: expect.any(String) },
    });
    expect(incomplete.blocks[0].meta_kind).toBe("history_gap");
    expect(incomplete.blocks.filter((block) => block.kind === "message")).toEqual(messages.slice(1).map(
      ({ turn_idx, ...block }, index) => ({ ...block, turn_idx: index + 1 }),
    ));
  });

  it("keeps a bounded Codex rollback out of the transcript and retains its raw rows", async () => {
    const pathToRollout = path.join(tempDir(), "codex.jsonl");
    const task = (turn_id: string) => ({ type: "event_msg", payload: { type: "task_started", turn_id } });
    const user = (content: string) => ({ type: "response_item", payload: { type: "message", role: "user", content } });
    fs.writeFileSync(pathToRollout, [
      { type: "session_meta", payload: { id: "rollback-example" } },
      task("kept"), user("Read this."),
      task("rolled-back"), user("Accidental request."),
      { type: "event_msg", payload: { type: "thread_rolled_back", num_turns: 1 } },
      task("next"), user("Continue reading."),
    ].map((row) => JSON.stringify(row)).join("\n"));
    const { blocks } = await decodeSource(pathToRollout);
    expect(blocks.filter((block) => block.kind === "message").map((block) => block.content))
      .toEqual(["Read this.", "Continue reading."]);
    expect(blocks).toContainEqual(expect.objectContaining({
      kind: "meta", meta_kind: "rolled_back", content: "", meta_data: { type: "response_item", payload: { type: "message", role: "user", content: "Accidental request." } },
    }));
  });

  it("preserves unprojected image_generation_call.result in Codex tool_call meta_data while stripping tool_result duplicates", async () => {
    const pathToRollout = path.join(tempDir(), "codex-img.jsonl");
    const fakePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    fs.writeFileSync(pathToRollout, [
      { type: "session_meta", payload: { id: "codex-img-example" } },
      {
        type: "response_item",
        payload: {
          type: "image_generation_call",
          id: "img_1",
          status: "completed",
          revised_prompt: "a simple chart",
          result: fakePng,
        },
      },
      {
        type: "response_item",
        payload: {
          type: "function_call_output",
          call_id: "call_1",
          output: "huge projected output body",
        },
      },
    ].map((row) => JSON.stringify(row)).join("\n"));

    const { blocks } = await decodeSource(pathToRollout);
    const imgBlock = blocks.find((b) => b.kind === "tool_call" && b.tool_name === "image_generation_call");
    expect(imgBlock).toBeDefined();
    expect((imgBlock?.meta_data as { payload?: { result?: string } })?.payload?.result).toBe(fakePng);

    const outBlock = blocks.find((b) => b.kind === "tool_result" && b.tool_call_id === "call_1");
    expect(outBlock?.content).toBe("huge projected output body");
    expect((outBlock?.meta_data as { payload?: { output?: string } })?.payload?.output).toBeUndefined();
  });
});
