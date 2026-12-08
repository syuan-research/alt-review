import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { WorkspaceStore } from "@tracecraft/core";
import { afterEach, expect, it } from "vitest";
import { createTracecraftServer } from "../server.js";

const tmpDirs: string[] = [];

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tracecraft-import-picker-"));
  tmpDirs.push(root);
  const store = new WorkspaceStore({
    dataRoot: path.join(root, "data"),
    indexPath: path.join(root, "index.sqlite"),
  });
  return { root, store };
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore transient Windows handle
    }
  }
});

it("supports folder scanning, live preview, and file/folder upload import via REST", async () => {
  const { root, store } = setup();
  const project = await store.initProject("Picker Test");

  // Create a local folder containing a Markdown note + a JSONL conversation
  const sampleFolder = path.join(root, "notes-bundle");
  fs.mkdirSync(sampleFolder, { recursive: true });
  const mdPath = path.join(sampleFolder, "field-note.md");
  fs.writeFileSync(mdPath, "# Field Note\n\nParticipants preferred visual pickers over typing paths.\n", "utf8");
  const jsonlPath = path.join(sampleFolder, "chat.jsonl");
  fs.writeFileSync(
    jsonlPath,
    [
      JSON.stringify({ role: "user", content: "Compare option A and option B." }),
      JSON.stringify({ role: "assistant", content: "Option A focuses on direct visual scanning." }),
    ].join("\n") + "\n",
    "utf8",
  );

  const server = createTracecraftServer(store);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Scan folder
    const scanRes = await fetch(`${base}/api/projects/${project.slug}/import/scan-folder`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: sampleFolder }),
    });
    expect(scanRes.status).toBe(200);
    const scanned = (await scanRes.json()) as {
      folder: string;
      sessions: Array<{ import_target: string; harness: string; already_imported: boolean }>;
    };
    expect(scanned.sessions.length).toBe(2);
    expect(scanned.sessions.every((s) => s.already_imported === false)).toBe(true);

    // 2. Preview a scanned target
    const chatTarget = scanned.sessions.find((s) => s.harness === "generic-jsonl")!.import_target;
    const prevRes = await fetch(
      `${base}/api/projects/${project.slug}/import/preview?target=${encodeURIComponent(chatTarget)}`,
    );
    expect(prevRes.status).toBe(200);
    const preview = (await prevRes.json()) as { total_turns: number; turns: Array<{ text: string }> };
    expect(preview.total_turns).toBe(2);
    expect(preview.turns[0].text).toContain("Compare option A");

    // 3. Upload a file directly (simulating browser drag-and-drop / file picker)
    const uploadRes = await fetch(`${base}/api/projects/${project.slug}/import/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        files: [
          {
            relative_path: "dropped-memo.md",
            content_base64: Buffer.from("# Dropped Memo\n\nDirect browser upload works.\n", "utf8").toString("base64"),
          },
        ],
        archive_raw: true,
      }),
    });
    expect(uploadRes.status).toBe(200);
    const uploaded = (await uploadRes.json()) as {
      imported: Array<{ meta: { title: string; raw_ref?: { archived_path?: string } } }>;
      errors: unknown[];
    };
    expect(uploaded.errors).toEqual([]);
    expect(uploaded.imported.length).toBe(1);
    expect(uploaded.imported[0].meta.title).toBe("Dropped Memo");
    expect(uploaded.imported[0].meta.raw_ref?.archived_path).toMatch(/^raw-library\//);

    // 4. Local discovery endpoint responds cleanly with 4 harness buckets
    const discRes = await fetch(`${base}/api/projects/${project.slug}/import/discover?limit=5`);
    expect(discRes.status).toBe(200);
    const disc = (await discRes.json()) as { harnesses: Array<{ harness: string }> };
    expect(disc.harnesses.map((h) => h.harness)).toEqual(["alt-theory", "codex", "agy", "zcode"]);
  } finally {
    server.close();
    store.close();
  }
});
