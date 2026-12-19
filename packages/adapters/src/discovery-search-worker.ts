import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { LocalSqliteIndex } from "@alt-review/core";
import { iterateLocalSessions } from "./discover.js";
import {
  discoveryExclusionPredicate, localPathKey, type LocalSessionSearchHit, type LocalSessionSearchOptions,
} from "./discovery-search.js";
import { decodeSource } from "./index.js";

async function search(options: LocalSessionSearchOptions): Promise<LocalSessionSearchHit[]> {
  const query = options.query.trim().toLowerCase();
  const limit = Math.min(1000, options.limit ?? 25);
  const kinds = options.blockKinds && new Set(options.blockKinds);
  const roles = options.roles && new Set(options.roles);
  const excluded = discoveryExclusionPredicate(options.excluded ?? { native: [], paths: [] });
  const cwd = options.cwd ? localPathKey(options.cwd) : null;
  const index = options.indexPath ? new LocalSqliteIndex(options.indexPath) : undefined;
  const hits: LocalSessionSearchHit[] = [];
  try {
    for (const session of iterateLocalSessions({ harness: options.harness, roots: options.roots, cache: index })) {
      if (excluded(session)) continue;
      if (cwd) {
        if (!session.cwd) continue;
        const relative = path.relative(cwd, localPathKey(session.cwd));
        if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) continue;
      }
      let decoded;
      try {
        decoded = await decodeSource(session.import_target, session.harness);
      } catch {
        continue;
      }
      for (const block of decoded.blocks) {
        if (kinds && !kinds.has(block.kind)) continue;
        if (roles && !roles.has(block.role)) continue;
        const position = block.content.toLowerCase().indexOf(query);
        if (position < 0) continue;
        const start = Math.max(0, position - 45);
        hits.push({ ...session, block_kind: block.kind, block_role: block.role, match: {
          block_id: block.block_id, turn_idx: block.turn_idx,
          snippet: block.content.slice(start, Math.max(start + 160, position + query.length)).replace(/\s+/g, " "),
        } });
        break;
      }
      if (hits.length >= limit) break;
    }
    return hits;
  } finally {
    index?.close();
  }
}

parentPort!.postMessage(await search(workerData as LocalSessionSearchOptions));
