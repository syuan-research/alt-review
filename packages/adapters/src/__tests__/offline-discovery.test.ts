import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { zstdCompressSync } from "node:zlib";
import { LocalSqliteIndex } from "@alt-review/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { codexUserText } from "../codex.js";
import { discoverLocalSessions } from "../discover.js";
import { decodeSource } from "../index.js";
const { searchLocalSessions } = (await import(new URL("../../dist/index.js", import.meta.url).href)) as typeof import("../discovery-search.js");

let root: string;
let home: string;

// Every default location resolves into the temporary home; the real ~/.alt-theory and ~/.codex are never read.
beforeEach(() => {
  for (const key of Object.keys(process.env)) {
    if (/^(onedrive|alt_review_)/i.test(key)) vi.stubEnv(key, undefined);
  }
  root = fs.mkdtempSync(path.join(os.tmpdir(), "alt-review-offline-discovery-"));
  home = path.join(root, "host");
  fs.mkdirSync(home);
  for (const key of ["HOME", "USERPROFILE"]) vi.stubEnv(key, home);
  for (const key of ["APPDATA", "LOCALAPPDATA"]) vi.stubEnv(key, path.join(root, "appdata"));
  for (const key of ["CODEX_HOME", "ALT_THEORY_DATA_DIR", "AGY_HOME", "ZCODE_HOME"]) vi.stubEnv(key, undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  // A search worker that is still exiting can hold the index open for a moment on Windows.
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const jsonl = (rows: object[]) => rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
const sessionMeta = (payload: object) => ({ type: "session_meta", payload });
const user = (content: string) => ({ type: "response_item", payload: { type: "message", role: "user", content } });
const sizeOf = (...files: string[]) => files.reduce((total, file) => total + fs.statSync(file).size, 0);

function writeAt(file: string, data: string | Buffer, seconds: number): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  const at = new Date(Date.UTC(2026, 7, 28) + seconds * 1000);
  fs.utimesSync(file, at, at);
  return file;
}

function writeAltTheorySession(dir: string, records: object, history?: string[]): string {
  writeAt(path.join(dir, "records", "session.json"), JSON.stringify(records), 0);
  fs.mkdirSync(path.join(dir, "history"), { recursive: true });
  for (const [index, text] of (history ?? []).entries()) writeAt(path.join(dir, "history", `history-${index}.jsonl`), text, 0);
  return dir;
}

it("lists ~/.alt-theory/data/sessions first among the default Alt Theory roots, and an explicit root replaces them", () => {
  expect(os.homedir()).toBe(home);
  const dataSessions = path.join(home, ".alt-theory", "data", "sessions");
  const real = writeAltTheorySession(path.join(dataSessions, "20261219-101010__demo__real"), { sessionId: "real-session" }, [
    '{"type":"message","message":{"role":"user","content":"Real question from the data root"}}\n',
  ]);
  const homeSessions = path.join(home, ".alt-theory", "sessions");
  const older = writeAltTheorySession(path.join(homeSessions, "20261219-101009__demo__older"), { sessionId: "older-session" }, [
    '{"type":"message","message":{"role":"user","content":"Question from the older home root"}}\n',
  ]);
  const empty = path.join(dataSessions, "20261219-101011__demo__shell");
  fs.mkdirSync(path.join(empty, "history"), { recursive: true });
  fs.mkdirSync(path.join(empty, "records"), { recursive: true });

  const found = discoverLocalSessions();
  expect(found.harnesses.find((item) => item.harness === "alt-theory")).toMatchObject({
    roots: [path.resolve(dataSessions), path.resolve(homeSessions)], count: 2,
  });
  expect([...found.sessions].sort((a, b) => a.import_target.localeCompare(b.import_target))
    .map((session) => [session.import_target, session.preview])).toEqual([
    [real, "Real question from the data root"],
    [older, "Question from the older home root"],
  ]);

  const custom = path.join(root, "elsewhere");
  const elsewhere = writeAltTheorySession(path.join(custom, "20261219-101012__demo__custom"), { sessionId: "custom-session" }, [
    '{"type":"message","message":{"role":"user","content":"Question from the chosen folder"}}\n',
  ]);
  const overridden = discoverLocalSessions({ roots: { "alt-theory": [custom] } });
  expect(overridden.harnesses.find((item) => item.harness === "alt-theory")).toMatchObject({ roots: [path.resolve(custom)] });
  expect(overridden.sessions.map((session) => session.import_target)).toEqual([elsewhere]);
});

it("skips Alt Theory sessions that have no history file and decodes one explicitly as empty instead of failing", async () => {
  const sessions = path.join(root, "sessions");
  const empty = writeAltTheorySession(path.join(sessions, "20261219-101011__demo__shell"), {
    sessionId: "shell-session", title: "Shell session title",
  });
  writeAt(path.join(empty, "records", "assembly-manifest.json"), JSON.stringify({
    piSessionFile: "history/never-written.jsonl", model: "base-model",
  }), 0);
  const written = writeAltTheorySession(path.join(sessions, "20261219-101012__demo__written"), {}, [
    '{"type":"message","message":{"role":"user","content":"Written later"}}\n',
  ]);

  expect(discoverLocalSessions({ roots: { "alt-theory": [sessions] } }).sessions.map((session) => session.import_target))
    .toEqual([written]);
  expect(await decodeSource(empty)).toMatchObject({
    harness: "alt-theory", native_session_id: "shell-session", title: "Shell session title", primary_model: "base-model",
    blocks: [], warnings: ["Alt Theory session has no history JSONL entries yet"],
  });

  // A folder that is not a session at all is still an error.
  const bare = path.join(root, "not-a-session");
  fs.mkdirSync(path.join(bare, "history"), { recursive: true });
  await expect(decodeSource(bare)).rejects.toThrow(/No adapter recognizes/);
});

it("lists every Codex rollout when the limit is 0 or Infinity and includes archived_sessions by default", () => {
  expect(os.homedir()).toBe(home);
  const live = path.join(home, ".codex", "sessions", "2026", "08", "28");
  const archived = path.join(home, ".codex", "archived_sessions");
  for (let i = 0; i < 70; i++) {
    writeAt(path.join(live, `flat-${i}.jsonl`), jsonl([sessionMeta({ id: `flat-${i}`, cwd: root }), user(`message ${i}`)]), i);
  }
  writeAt(path.join(archived, "old.jsonl"), jsonl([sessionMeta({ id: "archived-one", cwd: root }), user("archived question")]), -1);
  const others = { "alt-theory": [], agy: [], zcode: [] };
  const cache = new LocalSqliteIndex(path.join(root, "cache.sqlite"));
  try {
    const all = discoverLocalSessions({ limitPerHarness: 0, roots: others, cache });
    expect(all.harnesses.find((item) => item.harness === "codex")).toMatchObject({
      count: 71, roots: [path.resolve(path.join(home, ".codex", "sessions")), path.resolve(archived)],
    });
    expect(all.sessions.map((session) => session.native_session_id)).toContain("archived-one");
    expect(all.sessions.at(-1)).toMatchObject({ native_session_id: "archived-one" });
    expect(all.sessions[0]).toMatchObject({ native_session_id: "flat-69" });
    expect(discoverLocalSessions({ limitPerHarness: Infinity, roots: others, cache }).sessions).toEqual(all.sessions);
    expect(discoverLocalSessions({ roots: others, cache }).sessions).toHaveLength(60);
  } finally {
    cache.close();
  }
});

it("lists a Codex thread once at its newest rollout, joins forks through history_base and keeps every segment path", () => {
  const sessions = path.join(root, "sessions");
  const thread = "01a039fd-7b2e-7c31-9a52-6f3f1f2a9c01";
  const forkId = "7afe6a44-5efc-4a90-9187-8d28dccbf1c3";
  const other = "ba7c67dd-c594-4192-97ad-8f8ba2da66d4";
  const compressed = "20f0a98c-741f-44e0-b731-0cad607a529a";
  const revertId = "c4d3a2b1-0f9e-4d7c-8b6a-5e4f3210abcd";
  const rollout = (day: string, id: string) => path.join(sessions, `rollout-2026-08-${day}T09-00-00-${id}.jsonl`);
  const opening = writeAt(rollout("28", thread), jsonl([sessionMeta({ id: thread, cwd: root }), user("First real question")]), 1);
  const resumed = writeAt(rollout("29", thread) + ".zst",
    zstdCompressSync(Buffer.from(jsonl([sessionMeta({ id: thread }), user("Resumed question")]))), 3.5);
  const fork = writeAt(rollout("31", forkId), jsonl([
    sessionMeta({ id: forkId, history_base: { thread_id: thread } }), user("Fork continuation"),
  ]), 4);
  const alone = writeAt(rollout("28", other), jsonl([sessionMeta({ id: other }), user("Unrelated conversation")]), 3);
  // Compression rewrote the older rollout last: the name, not the mtime, decides the newest rollout.
  // The thread's first rollout was closed before the user typed anything.
  const unopened = writeAt(rollout("27", compressed), jsonl([
    sessionMeta({ id: compressed }), user("<environment_context>\n<cwd>/work</cwd>\n</environment_context>"),
  ]), 0.5);
  const compressedLast = writeAt(rollout("28", compressed), jsonl([
    sessionMeta({ id: compressed }), user("Compressed last"),
  ]), 10);
  const newestByName = writeAt(rollout("30", `${compressed}_${revertId}`), jsonl([
    sessionMeta({ id: compressed }), user("Continued after a revert"),
  ]), 5);
  const roots = { codex: [sessions], "alt-theory": [], agy: [], zcode: [] };
  const cache = new LocalSqliteIndex(path.join(root, "cache.sqlite"));
  try {
    const cold = discoverLocalSessions({ roots, cache });
    const [reverted, joined, single] = cold.sessions;
    expect(reverted).toMatchObject({
      import_target: newestByName, native_session_id: compressed, title: "Compressed last",
      segment_count: 3, size_bytes: sizeOf(unopened, compressedLast, newestByName),
    });
    expect(reverted.segment_paths).toEqual([unopened, compressedLast, newestByName]);
    expect(joined).toMatchObject({
      import_target: fork, native_session_id: forkId, title: "First real question", preview: "First real question",
      segment_count: 3, size_bytes: sizeOf(opening, resumed, fork),
    });
    expect(joined.segment_paths).toEqual([opening, resumed, fork]);
    expect(single).toMatchObject({ import_target: alone, title: "Unrelated conversation" });
    expect(single).not.toHaveProperty("segment_count");
    for (const session of [reverted, joined, single]) expect(session).not.toHaveProperty("history_base");
    // A warm cache joins the same lineages from what it recorded per file.
    expect(discoverLocalSessions({ roots, cache })).toEqual(cold);
    const flat = discoverLocalSessions({ roots, cache, groupCodexLineage: false }).sessions;
    expect(flat.map((session) => session.import_target).sort())
      .toEqual([opening, resumed, fork, alone, unopened, compressedLast, newestByName].sort());
    expect(flat.every((session) => session.segment_count === undefined && !("history_base" in session))).toBe(true);
  } finally {
    cache.close();
  }
});

it("gives every fork of one thread the rollouts and opening words it shares with its siblings", () => {
  const sessions = path.join(root, "sessions");
  const parent = "01a039fd-7b2e-7c31-9a52-6f3f1f2a9c01";
  const firstBranch = "7afe6a44-5efc-4a90-9187-8d28dccbf1c3";
  const secondBranch = "ba7c67dd-c594-4192-97ad-8f8ba2da66d4";
  const rollout = (day: string, id: string) => path.join(sessions, `rollout-2026-08-${day}T09-00-00-${id}.jsonl`);
  const opening = writeAt(rollout("28", parent), jsonl([sessionMeta({ id: parent }), user("Opening prompt")]), 1);
  const first = writeAt(rollout("29", firstBranch), jsonl([
    sessionMeta({ id: firstBranch, history_base: { thread_id: parent } }), user("Branch one"),
  ]), 2);
  const second = writeAt(rollout("30", secondBranch), jsonl([
    sessionMeta({ id: secondBranch, history_base: { thread_id: parent } }),
  ]), 3);

  expect(discoverLocalSessions({ roots: { codex: [sessions] } }).sessions.map((session) =>
    [session.import_target, session.segment_paths, session.title, session.segment_count])).toEqual([
    [second, [opening, second], "Opening prompt", 2],
    [first, [opening, first], "Opening prompt", 2],
  ]);
});

it("titles Codex rollouts by the user's own words and keeps injected context out of the conversation blocks", async () => {
  const heading = "# AGENTS.md instructions are ignored in my repo";
  expect([
    "  <environment_context>\n<cwd>/work</cwd>\n</environment_context>",
    "<INSTRUCTIONS>Be terse.\n</INSTRUCTIONS>\n<recommended_plugins>\n- PDF tools (pdf)\n</recommended_plugins>",
    "<permissions instructions>Ask first.</permissions instructions>\n\nFix the parser bug",
    "Fix the parser bug\n\n<recommended_plugins>\n- PDF tools (pdf)\n</recommended_plugins>\n",
    // A marker the user only mentions, or that never closes, is the user's own words.
    heading,
    "Why does Codex inject <environment_context> before every turn?",
    "Check <AGENTS.md> when </INSTRUCTIONS> shows up",
  ].map(codexUserText)).toEqual([
    "", "", "Fix the parser bug", "Fix the parser bug", heading,
    "Why does Codex inject <environment_context> before every turn?",
    "Check <AGENTS.md> when </INSTRUCTIONS> shows up",
  ]);

  const sessions = path.join(root, "sessions");
  const environment = "<environment_context>\n  <cwd>/work</cwd>\n</environment_context>\n" +
    "<recommended_plugins>\n- PDF tools (pdf)\n</recommended_plugins>";
  const agents = "# AGENTS.md instructions for /work\n\n<INSTRUCTIONS>\nBe terse.\n</INSTRUCTIONS>";
  const mixed = "<recommended_plugins>\n  <user_instructions>\n- x\n</user_instructions>\n</recommended_plugins>\nFix the parser bug";
  const file = writeAt(path.join(sessions, "rollout-2026-08-28T09-00-00-11111111-2222-3333-4444-555555555555.jsonl"), jsonl([
    sessionMeta({ id: "context-example", cwd: root, model: "example-model" }),
    user(environment), user(agents), user(mixed), user(heading),
    { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Fixed." }] } },
  ]), 2);
  const silentName = "rollout-2026-08-27T09-00-00-66666666-7777-8888-9999-000000000000";
  writeAt(path.join(sessions, silentName + ".jsonl"), jsonl([sessionMeta({ id: "silent" }), user(environment)]), 1);

  const [titled, silent] = discoverLocalSessions({ roots: { codex: [sessions] } }).sessions;
  expect(titled).toMatchObject({ import_target: file, title: "Fix the parser bug", preview: "Fix the parser bug" });
  expect(silent).toMatchObject({ title: silentName, preview: silentName });

  const { blocks } = await decodeSource(file);
  expect(blocks.map((block) => [block.kind, block.role, block.meta_kind ?? null])).toEqual([
    ["meta", "system", "session_meta"],
    ["meta", "system", "codex_context"],
    ["meta", "system", "codex_context"],
    ["message", "user", null],
    ["message", "user", null],
    ["message", "assistant", null],
  ]);
  expect(blocks.filter((block) => block.meta_kind === "codex_context").map((block) => block.content))
    .toEqual([environment, agents]);
  // A message that carries context and the user's words keeps both, undamaged, and a heading the
  // user typed themselves stays a user message.
  expect(blocks.filter((block) => block.kind === "message").map((block) => [block.role, block.content]))
    .toEqual([["user", mixed], ["user", heading], ["assistant", "Fixed."]]);
  expect(blocks.find((block) => block.kind === "message")?.turn_idx).toBe(1);
});

it("finds an older conversation under recent tool noise when the search is limited to conversation messages", async () => {
  const sessions = path.join(root, "sessions");
  const noise = Array.from({ length: 40 }, (_, i) => ({ type: "response_item", payload: i % 2 === 0
    ? { type: "function_call", name: "read", arguments: '{"path":"needle.txt"}', call_id: `call-${i}` }
    : { type: "reasoning", summary: [{ type: "summary_text", text: "thinking about the needle" }] } }));
  writeAt(path.join(sessions, "recent.jsonl"), jsonl([
    sessionMeta({ id: "recent", cwd: root }), user("start"), ...noise,
    { type: "response_item", payload: { type: "message", role: "assistant", content: "done" } },
  ]), 5);
  writeAt(path.join(sessions, "older.jsonl"), jsonl([
    sessionMeta({ id: "older", cwd: root }), user("please find the needle in our conversation"),
  ]), 1);
  const options = {
    query: "needle", limit: 1, harness: "codex" as const, roots: { codex: [sessions] }, indexPath: path.join(root, "cache.sqlite"),
  };

  expect(await searchLocalSessions(options))
    .toMatchObject([{ native_session_id: "recent", block_kind: "tool_call", block_role: "tool" }]);
  expect(await searchLocalSessions({ ...options, blockKinds: ["message"], roles: ["user", "assistant"] })).toMatchObject([{
    native_session_id: "older", block_kind: "message", block_role: "user",
    match: { snippet: "please find the needle in our conversation" },
  }]);

  // An explicit larger limit is honoured past the old cap of 200.
  for (let i = 0; i < 210; i++) {
    writeAt(path.join(sessions, `hit-${i}.jsonl`), jsonl([sessionMeta({ id: `hit-${i}` }), user(`needle number ${i}`)]), 10 + i);
  }
  expect(await searchLocalSessions({ ...options, limit: 500, blockKinds: ["message"] })).toHaveLength(211);
}, 30000);
