import path from "node:path";
import { Worker } from "node:worker_threads";
import type { NormalizedBlock, SourceMeta } from "@alt-review/core";
import type { DiscoveredSession, DiscoveryOptions, LocalHarness } from "./discover.js";

export interface DiscoveryExclusions {
  native: string[];
  paths: string[];
}

export interface LocalSessionSearchOptions {
  query: string;
  /** Hits to return, at most 1000. Default 25. */
  limit?: number;
  harness?: LocalHarness;
  cwd?: string;
  excluded?: DiscoveryExclusions;
  indexPath?: string;
  roots?: DiscoveryOptions["roots"];
  /** Only match these block kinds, e.g. `["message"]` leaves out tool calls, results, thinking and meta. */
  blockKinds?: ReadonlyArray<NormalizedBlock["kind"]>;
  /** Only match blocks with these roles. */
  roles?: ReadonlyArray<NormalizedBlock["role"]>;
}

export interface LocalSessionSearchHit extends DiscoveredSession {
  block_kind: NormalizedBlock["kind"];
  block_role: NormalizedBlock["role"];
  match: { block_id: string; turn_idx: number; snippet: string };
}

export function localPathKey(file: string): string {
  const resolved = path.resolve(file);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function importedDiscoveryKeys(sources: readonly SourceMeta[]): DiscoveryExclusions {
  const native = new Set<string>();
  const paths = new Set<string>();
  for (const source of sources) {
    if (source.native_session_id) native.add(source.harness + ":" + source.native_session_id);
    if (source.harness === "zcode") continue;
    for (const ref of [source.raw_ref?.original_path, source.raw_ref?.path]) {
      if (!ref || !path.isAbsolute(ref)) continue;
      paths.add(localPathKey(ref));
      if (source.harness === "alt-theory" && path.basename(path.dirname(ref)) === "history") {
        paths.add(localPathKey(path.dirname(path.dirname(ref))));
      }
    }
  }
  return { native: [...native], paths: [...paths] };
}

export function discoveryExclusionPredicate(keys: DiscoveryExclusions) {
  const native = new Set(keys.native);
  const paths = new Set(keys.paths);
  return (session: DiscoveredSession) =>
    (session.native_session_id !== null && native.has(session.harness + ":" + session.native_session_id)) ||
    (session.harness !== "zcode" && paths.has(localPathKey(session.import_target)));
}

// The synchronous adapters can read or decompress a large session. Isolate them so cancellation
// can stop that work without waiting for the decode or blocking subsequent requests.
export async function searchLocalSessions(
  options: LocalSessionSearchOptions & { signal?: AbortSignal },
): Promise<LocalSessionSearchHit[]> {
  const { signal, ...workerData } = options;
  signal?.throwIfAborted();
  if (!options.query.trim() || (options.limit ?? 25) <= 0) return [];
  const worker = new Worker(new URL("./discovery-search-worker.js", import.meta.url), { workerData });
  return new Promise((resolve, reject) => {
    const cancel = () => {
      void worker.terminate();
      reject(signal!.reason);
    };
    signal?.addEventListener("abort", cancel, { once: true });
    worker.once("message", (results: LocalSessionSearchHit[]) => {
      signal?.removeEventListener("abort", cancel);
      resolve(results);
    });
    worker.once("error", reject);
    worker.once("exit", (code) => {
      signal?.removeEventListener("abort", cancel);
      reject(new Error("Local session search worker exited before returning results (" + code + ")."));
    });
  });
}
