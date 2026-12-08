import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { zstdCompressSync } from "node:zlib";
import { WorkspaceStore } from "@tracecraft/core";
import { afterEach, describe, expect, it } from "vitest";
import { buildTurnOutline, decodeSource, detectAdapter, importPathIntoStore } from "../index.js";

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
  it("projects Codex rollouts with their raw records and native zstd support", () => {
    const original = path.join(fixtures, "codex.jsonl");
    const compressed = path.join(tempDir(), "codex.jsonl.zst");
    fs.writeFileSync(compressed, zstdCompressSync(fs.readFileSync(original)));
    expect(detectAdapter(original).harness).toBe("codex");
    expect(detectAdapter(compressed).harness).toBe("codex");
    const plain = decodeSource(original);
    const zstd = decodeSource(compressed);
    expect(plain).toMatchObject({
      harness: "codex", source_identity_kind: "native", native_session_id: "example-codex-id",
      primary_model: "example-model",
    });
    expect(zstd.blocks.map(({ raw_ref, ...block }) => block))
      .toEqual(plain.blocks.map(({ raw_ref, ...block }) => block));
    expect(plain.blocks.filter((block) => block.kind === "thinking")).toMatchObject([
      { content: "Check the long result.", model: "example-model", thinking_level: "low" },
    ]);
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
      { role: "assistant", preview_60: "Done.", tool_count: 2, tool_error_count: 1, think_tokens: 8, output_tokens: 21 },
    ]);
  });

  it("prefers the full Antigravity transcript and pairs same-turn results in order", () => {
    const directory = path.join(fixtures, "agy");
    const partial = path.join(directory, "transcript.jsonl");
    for (const input of [directory, partial]) {
      const result = decodeSource(input);
      expect(result).toMatchObject({ harness: "agy", source_truncated: false });
      expect(result.blocks).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: "thinking", content: "Compare both." }),
        expect.objectContaining({ kind: "message", content: "Full character sequence." }),
      ]));
      expect(result.blocks.filter((block) => block.kind === "tool_result")).toMatchObject([
        { tool_call_id: "first", ok: null, content: "The file says failed." },
        { tool_call_id: "second", ok: false },
        { tool_call_id: null, ok: null, content: "Unmatched output." },
      ]);
    }
    const isolated = path.join(tempDir(), "transcript.jsonl");
    fs.copyFileSync(partial, isolated);
    expect(decodeSource(isolated).source_truncated).toBe(true);
    fs.writeFileSync(isolated, '{"type":"MODEL","content":"<truncated 2 bytes>"}\n');
    expect(decodeSource(isolated).source_truncated).toBe(true);
    fs.writeFileSync(isolated, '{"type":"MODEL","content":"partial","truncated_fields":["content"]}\n');
    expect(decodeSource(isolated).source_truncated).toBe(true);
  });

  it("keeps complete Markdown, with YAML fields and heading boundaries outside code fences", () => {
    const file = path.join(fixtures, "note.md");
    const result = decodeSource(file);
    expect(result).toMatchObject({
      harness: "markdown", title: "Standalone note", source_identity_kind: "content",
      fields: { topic: "evaluation", labels: ["toy", "notes"] },
    });
    expect(result.blocks).toHaveLength(3);
    expect(result.blocks.map((block) => block.content).join("")).toBe(fs.readFileSync(file, "utf8"));
    expect(result.blocks[2].content).toContain("# This is inside a code fence");
    expect(result.blocks.every((block) => block.duration_ms === null && block.think_tokens === null)).toBe(true);
    expect(decodeSource(file).blocks.map((block) => block.block_id)).toEqual(result.blocks.map((block) => block.block_id));
  });

  it("falls back to JSONL and keeps ChatML rows, open fields, and unfamiliar records", () => {
    const file = path.join(tempDir(), "conversation.jsonl");
    fs.writeFileSync(file, [
      JSON.stringify({ role: "user", content: "Question", extra: 42 }),
      JSON.stringify({ messages: [{ role: "assistant", content: "Answer" }, { role: "tool", content: "error failed" }] }),
      JSON.stringify({ type: "model", text: "Another answer", think_tokens: 4 }),
      JSON.stringify({ type: "text", text: "Unattributed text" }),
      JSON.stringify({ type: "foreign", data: "opaque" }),
    ].join("\n"));
    expect(detectAdapter(file, "jsonl").harness).toBe("generic-jsonl");
    const decoded = decodeSource(file);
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
      fs.appendFileSync(file, '\n{"type":"response_item","payload":{"type":"message","role":"user","content":"Continue."}}\n');
      const appended = await importPathIntoStore(store, file, options);
      expect(appended).toMatchObject({ action: "appended", added_blocks: 1, meta: { source_id: created.meta.source_id } });
      const detail = store.getSourceDetail("example", created.meta.source_id);
      expect(detail.blocks.slice(0, -1).map((item) => item.block_id)).toEqual(original.map((item) => item.block_id));
      expect(detail.quotations[0]).toMatchObject({ quotation_id: quotation.quotation_id, anchor: { matched: true } });
    } finally {
      store.close();
    }
  });
});
