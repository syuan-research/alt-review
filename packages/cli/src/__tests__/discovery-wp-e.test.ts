import { execFile } from "node:child_process";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { importPathIntoStore } from "@tracecraft/adapters";
import { WorkspaceStore } from "@tracecraft/core";
import { expect, it, vi } from "vitest";
import { createTracecraftServer } from "../server.js";

const executable = fileURLToPath(new URL("../../dist/main.js", import.meta.url));

it("searches local transcripts with project exclusions and reports read-only updates through REST and CLI", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tracecraft-wp-e-http-"));
  for (const key of Object.keys(process.env)) {
    if (/^(onedrive|tracecraft_)/i.test(key)) vi.stubEnv(key, undefined);
  }
  for (const key of ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "CODEX_HOME", "ALT_THEORY_DATA_DIR", "AGY_HOME", "ZCODE_HOME"]) {
    vi.stubEnv(key, path.join(root, "host"));
  }
  const dataRoot = path.join(root, "workspace");
  const indexPath = path.join(root, "cache.sqlite");
  const store = new WorkspaceStore({ dataRoot, indexPath });
  const server = createTracecraftServer(store);
  try {
    await store.initProject("Study");
    await store.initProject("Other");
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/api/projects/";
    const api = async (route: string) => {
      const response = await fetch(base + route);
      expect(response.status).toBe(200);
      return response.json();
    };
    const sessions = path.join(root, "host", "sessions");
    fs.mkdirSync(sessions, { recursive: true });
    const session = (name: string) => {
      const file = path.join(sessions, name + ".jsonl");
      fs.writeFileSync(file, [
        { type: "session_meta", payload: { id: name, cwd: path.join(root, "research") } },
        { type: "response_item", payload: { type: "message", role: "user", content: "first message" } },
        { type: "response_item", payload: { type: "message", role: "assistant", content: "synthetic needle reply" } },
      ].map((row) => JSON.stringify(row)).join("\n") + "\n");
      return file;
    };
    await importPathIntoStore(store, session("already-imported"), { project_slug: "study", adapter: "codex" });
    const pending = session("pending");
    const query = "/import/search?q=needle&harness=codex&limit=5&cwd=" + encodeURIComponent(path.join(root, "research"));
    expect(await api("study" + query)).toMatchObject({ sessions: [{ import_target: pending, match: { snippet: "synthetic needle reply" } }] });
    expect((await api("other" + query)).sessions).toHaveLength(2);
    expect((await api("study/import/discover?limit=5")).sessions).toContainEqual(expect.objectContaining({
      native_session_id: "already-imported", already_imported: true,
    }));

    const note = async (name: string, archive_raw = false) => {
      const file = path.join(root, name + ".md");
      fs.writeFileSync(file, "# " + name + "\n\nOriginal evidence.\n");
      const saved = await importPathIntoStore(store, file, { project_slug: "study", archive_raw });
      return { file, id: saved.meta.source_id };
    };
    const growing = await note("Growing", true);
    const unchanged = await note("Unchanged");
    const missing = await note("Missing", true);
    const changed = await note("Rewritten");
    const trashed = await note("Trash");
    await store.trashSource("study", trashed.id);
    fs.appendFileSync(growing.file, "## Follow-up\n\nA second turn.\n");
    fs.writeFileSync(changed.file, "# Rewritten\n\nA replacement.\n");
    fs.unlinkSync(missing.file);
    const report = await api("study/sources/check-updates");
    expect(report.sources).toEqual(expect.arrayContaining([
      expect.objectContaining({ source_id: growing.id, status: "updated", change: "append", new_turns: 1, import_target: growing.file }),
      expect.objectContaining({ source_id: unchanged.id, status: "unchanged", new_turns: 0 }),
      expect.objectContaining({ source_id: changed.id, status: "updated", change: "content_changed", new_turns: 0 }),
      expect.objectContaining({ source_id: missing.id, status: "inaccessible", reason: "missing", import_target: missing.file }),
    ]));
    expect(report.sources).not.toContainEqual(expect.objectContaining({ source_id: trashed.id }));
    expect(store.getSourceMeta("study", growing.id).turn_count).toBe(1);
    const { stdout } = await promisify(execFile)(process.execPath, [
      executable, "--data-dir", dataRoot, "--index-path", indexPath, "--project", "study", "source", "check-updates",
    ], { env: process.env });
    expect(JSON.parse(stdout)).toEqual(report);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 15000);
