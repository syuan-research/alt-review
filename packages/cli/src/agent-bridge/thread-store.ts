import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { resolveDefaultIndexPath, type WorkspaceStore } from "@alt-review/core";
import { AgentError, type AgentThread, type Provider } from "./types.js";

function physical(p: string): string {
  if (existsSync(p)) return realpathSync.native(p);
  const parent = path.dirname(p);
  return parent === p ? p : path.join(physical(parent), path.basename(p));
}

function inside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep));
}

function onOneDrive(candidate: string): boolean {
  const syncName = /(?:^|[\\/])OneDrive(?:[- ][^\\/]*)?(?:[\\/]|$)/i;
  const actual = physical(candidate);
  return syncName.test(candidate) || syncName.test(actual) ||
    Object.entries(process.env).some(([key, value]) => /^onedrive(?:consumer|commercial)?$/i.test(key) &&
      Boolean(value && inside(physical(path.resolve(value)), actual)));
}

export class ThreadStore {
  private db?: DatabaseSync;
  readonly workspaceKey: string;
  readonly filename: string;

  constructor(store: WorkspaceStore) {
    let root = physical(path.resolve(store.dataRoot));
    if (process.platform === "win32") root = root.toLowerCase();
    this.workspaceKey = createHash("sha256").update(root).digest("hex").slice(0, 24);
    const name = "agent-threads-" + this.workspaceKey + ".sqlite";
    const indexDir = path.dirname(path.resolve(store.index.dbPath));
    const preferred = path.join(indexDir, name);
    this.filename = store.index.dbPath !== ":memory:" && !onOneDrive(preferred)
      ? preferred
      : path.join(path.dirname(resolveDefaultIndexPath()), name);
  }

  private database(): DatabaseSync {
    if (this.db) return this.db;
    if (onOneDrive(this.filename)) throw new AgentError("Agent threads need a local cache outside OneDrive.", 503, "LOCAL_CACHE_REQUIRED");
    mkdirSync(path.dirname(this.filename), { recursive: true });
    const db = new DatabaseSync(this.filename);
    try {
      db.exec("PRAGMA busy_timeout = 2500");
      db.exec("CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, project TEXT NOT NULL, provider TEXT NOT NULL, native_id TEXT NOT NULL, updated TEXT NOT NULL, record TEXT NOT NULL, UNIQUE (project, provider, native_id))");
      this.db = db;
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  list(project: string): AgentThread[] {
    return (this.database().prepare("SELECT record FROM threads WHERE project = ? ORDER BY updated DESC, rowid DESC")
      .all(project) as { record: string }[]).map(({ record }) => JSON.parse(record) as AgentThread);
  }

  get(project: string, id: string): AgentThread {
    const row = this.database().prepare("SELECT record FROM threads WHERE project = ? AND id = ?")
      .get(project, id) as { record: string } | undefined;
    if (!row) throw new AgentError("Agent thread not found in this project.", 404, "THREAD_NOT_FOUND");
    return JSON.parse(row.record) as AgentThread;
  }

  add(thread: Omit<AgentThread, "thread_id">): AgentThread {
    const value = { ...thread, thread_id: randomUUID() };
    const db = this.database();
    db.prepare("INSERT OR IGNORE INTO threads VALUES (?, ?, ?, ?, ?, ?)").run(
      value.thread_id, value.project_slug, value.provider, value.native_id, value.updated_at, JSON.stringify(value),
    );
    return this.byNative(db, value.project_slug, value.provider, value.native_id);
  }

  private byNative(db: DatabaseSync, project: string, provider: Provider, nativeId: string): AgentThread {
    const row = db.prepare("SELECT record FROM threads WHERE project = ? AND provider = ? AND native_id = ?")
      .get(project, provider, nativeId) as { record: string };
    return JSON.parse(row.record) as AgentThread;
  }

  update(thread: AgentThread): void {
    this.database().prepare("UPDATE threads SET updated = ?, record = ? WHERE id = ?")
      .run(thread.updated_at, JSON.stringify(thread), thread.thread_id);
  }

  close(): void {
    this.db?.close();
    this.db = undefined;
  }
}
