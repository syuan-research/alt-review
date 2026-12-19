import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import { decodeSource, detectAdapter } from "../index.js";

const dirs: string[] = [];
const start = Date.UTC(2026, 0, 1);

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "alt-review-zcode-"));
  dirs.push(root);
  const file = path.join(root, "cli", "db", "db.sqlite");
  const index = path.join(root, "v2", "tasks-index.sqlite");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.mkdirSync(path.dirname(index), { recursive: true });
  fs.closeSync(fs.openSync(index, "w"));
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE zcode_database_identity (scope TEXT PRIMARY KEY, identity TEXT NOT NULL);
    CREATE TABLE session (id TEXT PRIMARY KEY, title TEXT, parent_id TEXT, time_updated INTEGER, revert TEXT);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, sequence INTEGER, time_created INTEGER, data TEXT);
    CREATE TABLE part (id TEXT PRIMARY KEY, session_id TEXT, message_id TEXT, sequence INTEGER, time_created INTEGER, data TEXT);
    INSERT INTO session VALUES ('session-demo', 'Toy session', 'session-parent', 100, NULL);
  `);
  return { root, file, index, db };
}

function message(db: DatabaseSync, id: string, seq: number, data: object, sessionId = "session-demo") {
  db.prepare("INSERT INTO message VALUES (?, ?, ?, ?, ?)").run(id, sessionId, seq, start, JSON.stringify(data));
}

function part(db: DatabaseSync, owner: string, id: string, seq: number, data: object, sessionId = "session-demo") {
  db.prepare("INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)").run(id, sessionId, owner, seq, start, JSON.stringify(data));
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

it("auto detects the native store and accepts a session ID through each local input path", async () => {
  const { root, file, index, db } = fixture();
  try {
    db.exec("INSERT INTO session VALUES ('session-other', 'Another toy session', NULL, 200, NULL)");
    message(db, "msg-first", 1, { role: "user" });
    part(db, "msg-first", "prt-first", 1, { type: "text", text: "Check the toy output." });
    message(db, "msg-other", 1, { role: "user" }, "session-other");
    part(db, "msg-other", "prt-other", 1, { type: "text", text: "A different session." }, "session-other");
    for (const input of [root, path.dirname(index), index, file]) {
      expect(detectAdapter(input).harness).toBe("zcode");
      expect((await decodeSource(`${input}::session-demo`)).native_session_id).toBe("session-demo");
    }
    await expect(decodeSource(root)).rejects.toThrow(/multiple sessions.*Recent sessions/s);
    await expect(decodeSource(`${file}::absent`, "zcode")).rejects.toThrow("ZCode session not found");
    const other = path.join(root, "unrelated.sqlite");
    fs.copyFileSync(file, other);
    const otherDb = new DatabaseSync(other);
    try {
      otherDb.exec("DROP TABLE zcode_database_identity");
    } finally {
      otherDb.close();
    }
    expect(() => detectAdapter(other)).toThrow("No adapter recognizes");
  } finally {
    db.close();
  }
});

it("preserves the native order, body anchor, metrics, and tool relationships without discarding image results", async () => {
  const { file, db } = fixture();
  try {
    message(db, "msg-user", 1, { role: "user", modelSelection: { modelId: "toy-model" }, tools: { read_image: true } });
    part(db, "msg-user", "prt-user", 1, { type: "text", text: "Read the toy image." });
    message(db, "msg-reply", 2, {
      role: "assistant", parentID: "msg-user", modelId: "toy-model", reasoningLevel: "high",
      time: { created: start + 1000, completed: start + 4000 },
      tokens: { input: 20, output: 8, reasoning: 3, cache: { read: 4 } }, tools: { read_image: true },
    });
    const image = { type: "file", mime: "image/png", url: "data:image/png;base64,dG95" };
    part(db, "msg-reply", "prt-answer", 5, { type: "text", text: "The toy result is ready." });
    part(db, "msg-reply", "prt-thinking", 4, { type: "reasoning", text: "Inspect the toy output." });
    part(db, "msg-reply", "prt-tool", 6, {
      type: "tool", callID: "call-image", tool: "read_image",
      state: {
        status: "completed", input: { path: "toy.png" }, output: "One toy image.",
        time: { start: start + 2000, end: start + 3000 }, attachments: [image],
        metadata: { resultDisplay: { type: "image", image } },
      },
    });
    part(db, "msg-reply", "prt-error", 7, {
      type: "tool", callID: "call-error", tool: "read",
      state: { status: "error", input: { path: "absent.txt" }, error: "Toy file absent." },
    });
    part(db, "msg-reply", "prt-pending", 8, {
      type: "tool", callID: "call-pending", tool: "read", state: { status: "running", input: {} },
    });
    message(db, "msg-child", 3, { role: "assistant", parentID: "msg-reply" });
    part(db, "msg-child", "prt-child", 1, { type: "text", text: "Finished." });

    const decoded = await decodeSource(file, "zcode");
    expect(decoded).toMatchObject({
      source_identity_kind: "native", native_session_id: "session-demo", primary_model: "toy-model",
      lineage: { parent_session_id: "session-parent" },
    });
    const [user, thinking, body, call, result, errorCall, errorResult, pending, child] = decoded.blocks;
    expect(decoded.blocks).toHaveLength(9);
    expect(user).toMatchObject({ content: "Read the toy image.", model: "toy-model", timestamp: new Date(start).toISOString() });
    expect(user.meta_data).not.toHaveProperty("tools");
    expect(thinking).toMatchObject({ kind: "thinking", parent_id: body.block_id, think_tokens: null });
    expect(body).toMatchObject({
      kind: "message", parent_id: user.block_id, duration_ms: 3000, think_tokens: 3, output_tokens: 8,
      thinking_level: "high", raw_ref: { path: file, entry_id: "prt-answer" },
    });
    expect(child.parent_id).toBe(body.block_id);
    expect(body.meta_data).not.toHaveProperty("message.tools");
    expect(call).toMatchObject({ kind: "tool_call", tool_call_id: "call-image", tool_args: { path: "toy.png" } });
    expect(result).toMatchObject({
      kind: "tool_result", tool_call_id: call.tool_call_id, parent_id: call.block_id, ok: true,
      timestamp: new Date(start + 3000).toISOString(), content: "One toy image.",
      meta_data: { state: { attachments: [image], metadata: { resultDisplay: { type: "image", image } } } },
    });
    expect(errorResult).toMatchObject({ parent_id: errorCall.block_id, content: "Toy file absent.", ok: false });
    expect(pending).toMatchObject({ kind: "tool_call", tool_call_id: "call-pending" });
    expect(JSON.stringify(decoded.blocks.map((block) => block.meta_data))).not.toMatch(
      /Read the toy image|Inspect the toy output|The toy result is ready|One toy image|Toy file absent/,
    );
  } finally {
    db.close();
  }
});

it("moves reasoning ahead of text within each segment while preserving tool boundaries", async () => {
  const { file, db } = fixture();
  try {
    message(db, "msg-agent", 1, { role: "assistant" });
    part(db, "msg-agent", "prt-start", 1, { type: "step-start" });
    part(db, "msg-agent", "prt-before-text", 2, { type: "text", text: "I will look up the value." });
    part(db, "msg-agent", "prt-before-thinking", 3, { type: "reasoning", text: "Check the reference." });
    part(db, "msg-agent", "prt-tool", 4, {
      type: "tool", tool: "lookup", callID: "call-lookup",
      state: { status: "completed", input: {}, output: "42" },
    });
    part(db, "msg-agent", "prt-after-thinking", 5, { type: "reasoning", text: "The reference gave a number." });
    part(db, "msg-agent", "prt-after-text", 6, { type: "text", text: "The value is 42." });
    part(db, "msg-agent", "prt-finish", 7, { type: "step-finish", reason: "stop", cost: 0 });

    const { blocks } = await decodeSource(file);
    expect(blocks.map(({ block_id }) => block_id)).toEqual([
      "prt-before-thinking", "prt-before-text", "prt-tool:call", "prt-tool:result",
      "prt-after-thinking", "prt-after-text",
    ]);
  } finally {
    db.close();
  }
});

it("follows the active rewind branch, and keeps runtime context separate from repeated user text", async () => {
  const { root, db } = fixture();
  try {
    message(db, "msg-original", 1, { role: "user" });
    part(db, "msg-original", "prt-original", 1, { type: "text", text: "Continue." });
    message(db, "msg-rewound", 2, { role: "assistant" });
    part(db, "msg-rewound", "prt-rewound", 1, { type: "text", text: "Yesterday's toy answer." });
    message(db, "msg-reminder", 3, { role: "user", semantics: { origin: "agent_runtime", kind: "system_reminder" } });
    part(db, "msg-reminder", "prt-reminder", 1, { type: "text", text: "A runtime-only reminder." });
    message(db, "msg-summary", 4, {
      role: "user", semantics: { kind: "compact_summary" },
      summary: { title: "Toy summary", body: "The toy lookup finished." },
    });
    part(db, "msg-summary", "prt-summary", 1, { type: "text", text: "Provider wrapper: The toy lookup finished.", synthetic: true });
    part(db, "msg-summary", "prt-compact", 2, { type: "compaction", auto: true });
    db.prepare("UPDATE session SET revert = ?").run(JSON.stringify({
      targetMessageID: "msg-rewound", keptMessageIDs: ["msg-original"], branchCutAfterMessageID: "msg-rewound",
    }));
    const before = await decodeSource(root);
    expect(before.blocks).toMatchObject([
      { kind: "message", role: "user", content: "Continue." },
      { kind: "meta", role: "system", meta_kind: "system_reminder" },
      {
        kind: "meta", role: "system", meta_kind: "compaction", content: "The toy lookup finished.",
        meta_data: { parts: [{ synthetic: true }, { type: "compaction", auto: true }] },
      },
    ]);
    expect(JSON.stringify(before.blocks[2].meta_data)).not.toContain("The toy lookup finished.");
    message(db, "msg-new", 5, { role: "user" });
    part(db, "msg-new", "prt-new", 1, { type: "text", text: "Continue." });
    const after = await decodeSource(root);
    expect(after.blocks.slice(0, before.blocks.length)).toEqual(before.blocks);
    expect(after.blocks.filter((block) => block.kind === "message").map((block) => block.block_id)).toEqual(["msg-original", "msg-new"]);
  } finally {
    db.close();
  }
});
