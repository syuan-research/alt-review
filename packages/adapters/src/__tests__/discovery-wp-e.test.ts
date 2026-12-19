import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { LocalSqliteIndex } from "@alt-review/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { discoverLocalSessions } from "../discover.js";
const { searchLocalSessions } = (await import(new URL("../../dist/index.js", import.meta.url).href)) as typeof import("../discovery-search.js");

let root: string;
let indexPath: string;

beforeEach(() => {
  for (const key of Object.keys(process.env)) {
    if (/^(onedrive|alt_review_)/i.test(key)) vi.stubEnv(key, undefined);
  }
  root = fs.mkdtempSync(path.join(os.tmpdir(), "alt-review-wp-e-"));
  indexPath = path.join(root, "cache.sqlite");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

function writeAt(file: string, text: string, seconds = 0): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  const timestamp = new Date(1_800_000_000_000 + seconds * 1000);
  fs.utimesSync(file, timestamp, timestamp);
  return file;
}

function codexRows(id: string, cwd: string, ...messages: string[]): string {
  return [
    { type: "session_meta", payload: { id, cwd } },
    ...messages.map((content) => ({ type: "response_item", payload: { type: "message", role: "user", content } })),
  ].map((row) => JSON.stringify(row)).join("\n") + "\n";
}

it("reopens a warm four-harness cache without file reads, refreshes mtime and WAL changes, and replaces a bad cache row", () => {
  const codexRoot = path.join(root, "codex");
  const atRoot = path.join(root, "at");
  const agyRoot = path.join(root, "agy");
  const file = writeAt(path.join(codexRoot, "first.jsonl"), codexRows("first", root, "alpha"));
  for (let i = 0; i < 12; i++) writeAt(path.join(codexRoot, "more-" + i + ".jsonl"), codexRows("more-" + i, root, "fixture"));
  writeAt(path.join(atRoot, "synthetic", "records", "session.json"), JSON.stringify({ title: "Alt fixture" }));
  writeAt(path.join(atRoot, "synthetic", "history", "session.jsonl"), '{"type":"message","message":{"role":"user","content":"Alt excerpt"}}\n');
  writeAt(path.join(agyRoot, "fixture", ".system_generated", "logs", "transcript.jsonl"), '{"type":"USER_INPUT","content":"agy fixture"}\n');
  const zcodeFile = path.join(root, "zcode.sqlite");
  const zcode = new DatabaseSync(zcodeFile);
  zcode.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE session (id TEXT, title TEXT, time_updated INTEGER, directory TEXT);
    CREATE TABLE message (session_id TEXT);
    INSERT INTO session VALUES ('z-fixture', 'ZCode fixture', 1800000000, NULL);
    INSERT INTO message VALUES ('z-fixture');
  `);
  const roots = { codex: [codexRoot], "alt-theory": [atRoot], agy: [agyRoot], zcode: [zcodeFile] };
  let index = new LocalSqliteIndex(indexPath);
  const reads = vi.spyOn(fs, "readSync");
  try {
    const cold = discoverLocalSessions({ roots, cache: index });
    expect(cold.sessions).toHaveLength(16);
    const coldReads = reads.mock.calls.length;
    expect(coldReads).toBeGreaterThanOrEqual(15);
    index.close();
    index = new LocalSqliteIndex(indexPath);
    reads.mockClear();
    expect(discoverLocalSessions({ roots, cache: index })).toEqual(cold);
    expect(reads).not.toHaveBeenCalled();

    writeAt(file, codexRows("first", root, "omega"), 5);
    const before = fs.statSync(zcodeFile).mtimeMs;
    zcode.exec("UPDATE session SET title = 'Changed via WAL'");
    expect(fs.statSync(zcodeFile).mtimeMs).toBe(before);
    const changed = discoverLocalSessions({ roots, cache: index });
    expect(changed.sessions).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: "omega" }), expect.objectContaining({ title: "Changed via WAL" }),
    ]));
    expect(reads).toHaveBeenCalledTimes(1);

    const corruptor = new DatabaseSync(indexPath);
    try {
      corruptor.prepare("UPDATE discovery_cache_v1 SET payload = ? WHERE file_path = ?").run("{broken", file);
    } finally {
      corruptor.close();
    }
    reads.mockClear();
    expect(discoverLocalSessions({ roots, cache: index })).toEqual(changed);
    expect(reads).toHaveBeenCalledTimes(1);
  } finally {
    index.close();
    zcode.close();
  }
});

it("searches beyond the preview, skips exclusions and other workspaces, and leaves later files unread at the limit", async () => {
  const sessions = path.join(root, "sessions");
  const workspace = path.join(root, "study");
  writeAt(path.join(sessions, "imported.jsonl"), codexRows("imported", workspace, "hidden needle"), 4);
  writeAt(path.join(sessions, "outside.jsonl"), codexRows("outside", root, "other needle"), 3);
  const hit = writeAt(path.join(sessions, "hit.jsonl"), codexRows("hit", path.join(workspace, "nested"), "x".repeat(170_000), "a late NEEDLE"), 2);
  const unread = writeAt(path.join(sessions, "later.jsonl"), codexRows("later", workspace, "later needle"), 1);
  expect(await searchLocalSessions({
    query: "needle", limit: 1, harness: "codex", cwd: workspace, indexPath,
    roots: { codex: [sessions] }, excluded: { native: ["codex:imported"], paths: [] },
  })).toMatchObject([{ import_target: hit, native_session_id: "hit", match: { snippet: "a late NEEDLE" } }]);
  const db = new DatabaseSync(indexPath, { readOnly: true });
  try {
    expect(db.prepare("SELECT 1 FROM discovery_cache_v1 WHERE file_path = ?").get(hit)).toBeDefined();
    expect(db.prepare("SELECT 1 FROM discovery_cache_v1 WHERE file_path = ?").get(unread)).toBeUndefined();
  } finally {
    db.close();
  }
});

it("cancels an in-flight search and permits a subsequent query", async () => {
  const sessions = path.join(root, "sessions");
  writeAt(path.join(sessions, "fixture.jsonl"), codexRows("fixture", root, "synthetic needle"));
  const controller = new AbortController();
  const options = { query: "needle", harness: "codex" as const, roots: { codex: [sessions] } };
  const request = searchLocalSessions({ ...options, signal: controller.signal });
  controller.abort();
  await expect(request).rejects.toMatchObject({ name: "AbortError" });
  await expect(searchLocalSessions(options)).resolves.toMatchObject([{ native_session_id: "fixture" }]);
});
