import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const RETRYABLE_WIN_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

export interface AtomicWriteOptions {
  maxRetries?: number;
  baseDelayMs?: number;
}

function sleepSync(ms: number): void {
  const buf = new SharedArrayBuffer(4);
  const arr = new Int32Array(buf);
  Atomics.wait(arr, 0, 0, ms);
}

/**
 * Windows + OneDrive safe atomic write: writes to a sibling temporary file,
 * then renames into place with exponential backoff on EPERM/EBUSY/EACCES
 * caused by transient OneDrive FileCoAuth sync locks.
 */
export function atomicWriteTextSync(
  filePath: string,
  content: string,
  opts: AtomicWriteOptions = {},
): void {
  const maxRetries = opts.maxRetries ?? 6;
  const baseDelayMs = opts.baseDelayMs ?? 20;
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });

  const tmpName = `.${path.basename(filePath)}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`;
  const tmpPath = path.join(dir, tmpName);

  try {
    fs.writeFileSync(tmpPath, content, "utf8");

    let lastErr: unknown;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        fs.renameSync(tmpPath, filePath);
        return;
      } catch (err: unknown) {
        lastErr = err;
        const code = (err as NodeJS.ErrnoException)?.code;
        if (!code || !RETRYABLE_WIN_CODES.has(code) || attempt === maxRetries) {
          throw err;
        }
        const delay = Math.min(200, baseDelayMs * Math.pow(2, attempt));
        sleepSync(delay);
      }
    }
    throw lastErr;
  } finally {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // best-effort cleanup
      }
    }
  }
}

/**
 * Strict append-only JSONL write with Windows lock retries (for staging.jsonl,
 * calibration.jsonl, criteria-grades.jsonl).
 */
export function appendJsonlLineSync(
  filePath: string,
  record: unknown,
  opts: AtomicWriteOptions = {},
): void {
  const maxRetries = opts.maxRetries ?? 6;
  const baseDelayMs = opts.baseDelayMs ?? 20;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const line = `${JSON.stringify(record)}\n`;

  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      fs.appendFileSync(filePath, line, "utf8");
      return;
    } catch (err: unknown) {
      lastErr = err;
      const code = (err as NodeJS.ErrnoException)?.code;
      if (!code || !RETRYABLE_WIN_CODES.has(code) || attempt === maxRetries) {
        throw err;
      }
      const delay = Math.min(200, baseDelayMs * Math.pow(2, attempt));
      sleepSync(delay);
    }
  }
  throw lastErr;
}

export interface JsonlReadResult<T> {
  items: T[];
  warnings: string[];
}

/**
 * Tolerates blank lines and a partially written trailing line (e.g., mid-sync
 * or interrupted process) while emitting explicit warnings instead of crashing.
 */
export function readJsonlSync<T>(filePath: string): JsonlReadResult<T> {
  if (!fs.existsSync(filePath)) {
    return { items: [], warnings: [] };
  }
  const raw = fs.readFileSync(filePath, "utf8");
  const lines = raw.split(/\r?\n/);
  const items: T[] = [];
  const warnings: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    try {
      items.push(JSON.parse(trimmed) as T);
    } catch (err) {
      const isLastNonEmpty = lines.slice(i + 1).every((l) => !l.trim());
      warnings.push(
        `${path.basename(filePath)}:${i + 1}: ${isLastNonEmpty ? "truncated trailing line ignored" : "invalid JSONL line skipped"} (${err instanceof Error ? err.message : String(err)})`,
      );
    }
  }
  return { items, warnings };
}

export function writeJsonlAtomicSync<T>(
  filePath: string,
  items: readonly T[],
  opts?: AtomicWriteOptions,
): void {
  atomicWriteTextSync(filePath, jsonlText(items), opts);
}

export function jsonlText(items: readonly unknown[]): string {
  return items.map((item) => JSON.stringify(item)).join("\n") + (items.length ? "\n" : "");
}

/** Used inside the project queue for operations that must roll back together on a write error. */
export function writeFileBatchSync<T>(
  files: ReadonlyMap<string, string | null>,
  finish: () => T,
): T {
  const undo: Array<[string, string | null]> = [];
  const replace = (file: string, content: string | null) => {
    if (content !== null) atomicWriteTextSync(file, content);
    else if (fs.existsSync(file)) fs.unlinkSync(file);
  };
  try {
    for (const [file, content] of files) {
      const before = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
      if (before === content) continue;
      replace(file, content);
      undo.push([file, before]);
    }
    return finish();
  } catch (error) {
    const failures: unknown[] = [];
    for (const [file, content] of undo.reverse()) {
      try {
        replace(file, content);
      } catch (rollbackError) {
        failures.push(rollbackError);
      }
    }
    if (failures.length) throw new AggregateError([error, ...failures], "File batch rollback failed.");
    throw error;
  }
}

/**
 * Per-key in-process async queue so concurrent HTTP/CLI mutations on the same
 * project file never interleave read-modify-write cycles.
 */
export class SerializedWriteQueue {
  private tails = new Map<string, Promise<unknown>>();

  enqueue<T>(key: string, fn: () => Promise<T> | T): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    const next = prev.then(
      () => fn(),
      () => fn(),
    );
    const tail = next.then(
      () => {
        if (this.tails.get(key) === tail) {
          this.tails.delete(key);
        }
      },
      () => {
        if (this.tails.get(key) === tail) {
          this.tails.delete(key);
        }
      },
    );
    this.tails.set(key, tail);
    return next;
  }
}

/** Merge open fields where explicit `null` deletes a key cleanly. */
export function mergeOpenFields(
  current: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const next = { ...current };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete next[k];
    else next[k] = v;
  }
  return next;
}

/**
 * Detect Windows/OneDrive conflict copies (e.g., `codings-DESKTOP-ABC123.jsonl`)
 * so `reindex` and startup can surface a clear warning to the user.
 */
export function detectOneDriveConflictFiles(rootDir: string): string[] {
  if (!fs.existsSync(rootDir)) return [];
  const conflicts: string[] = [];
  const conflictRe = /-(DESKTOP|LAPTOP|WIN|MACBOOK|COPY)[-_A-Z0-9]*\.(jsonl|yaml|yml|json)$/i;

  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (conflictRe.test(entry.name)) {
        conflicts.push(full);
      }
    }
  };
  walk(rootDir);
  return conflicts;
}
