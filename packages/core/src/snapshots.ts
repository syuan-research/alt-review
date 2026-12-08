import type { SnapshotDiffDto } from "./dto.js";
import type { CodeNode, Coding, SourceMeta } from "./types.js";

function sameStringSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  if (setA.size !== b.length) return false;
  for (const x of b) {
    if (!setA.has(x)) return false;
  }
  return true;
}

/**
 * Pure semantic diff between two QDA states (snapshots or live workspace).
 * Compares codebook entries and per-source codings without exposing noisy raw JSONL line diffs.
 */
export function computeSnapshotDiff(args: {
  project_slug: string;
  from_snapshot_id: string;
  to_snapshot_id: string;
  from_codes: readonly CodeNode[];
  to_codes: readonly CodeNode[];
  from_codings: readonly Coding[];
  to_codings: readonly Coding[];
  source_metas: readonly SourceMeta[];
}): SnapshotDiffDto {
  const fromCodeMap = new Map(args.from_codes.map((c) => [c.code_id, c]));
  const toCodeMap = new Map(args.to_codes.map((c) => [c.code_id, c]));

  const addedCodes: SnapshotDiffDto["codes"]["added"] = [];
  const removedCodes: SnapshotDiffDto["codes"]["removed"] = [];
  const modifiedCodes: SnapshotDiffDto["codes"]["modified"] = [];

  for (const [id, toCode] of toCodeMap) {
    const fromCode = fromCodeMap.get(id);
    if (!fromCode) {
      addedCodes.push({ code_id: id, name: toCode.name });
      continue;
    }
    const changes: string[] = [];
    if (fromCode.name !== toCode.name) changes.push("name");
    if (fromCode.parent_id !== toCode.parent_id) changes.push("parent");
    if (fromCode.definition !== toCode.definition) changes.push("definition");
    if (fromCode.eval_method !== toCode.eval_method) changes.push("eval_method");
    if ((fromCode.merged_into ?? null) !== (toCode.merged_into ?? null)) changes.push("merged_into");
    if (changes.length > 0) {
      modifiedCodes.push({
        code_id: id,
        from_name: fromCode.name,
        to_name: toCode.name,
        changes,
      });
    }
  }
  for (const [id, fromCode] of fromCodeMap) {
    if (!toCodeMap.has(id)) {
      removedCodes.push({ code_id: id, name: fromCode.name });
    }
  }

  // Compare codings keyed by quotation_id (stable within a project's shared sources/)
  const fromByQuot = new Map(args.from_codings.map((c) => [c.quotation_id, c]));
  const toByQuot = new Map(args.to_codings.map((c) => [c.quotation_id, c]));
  const titleBySource = new Map(args.source_metas.map((m) => [m.source_id, m.title]));
  const perSource = new Map<string, { added: number; removed: number; modified: number }>();

  const bump = (sourceId: string, field: "added" | "removed" | "modified") => {
    let entry = perSource.get(sourceId);
    if (!entry) {
      entry = { added: 0, removed: 0, modified: 0 };
      perSource.set(sourceId, entry);
    }
    entry[field]++;
  };

  let totalAdded = 0;
  let totalRemoved = 0;
  let totalModified = 0;

  for (const [qid, toCod] of toByQuot) {
    const fromCod = fromByQuot.get(qid);
    if (!fromCod) {
      totalAdded++;
      bump(toCod.source_id, "added");
    } else if (
      !sameStringSet(fromCod.code_ids, toCod.code_ids) ||
      fromCod.memo !== toCod.memo ||
      JSON.stringify(fromCod.fields) !== JSON.stringify(toCod.fields)
    ) {
      totalModified++;
      bump(toCod.source_id, "modified");
    }
  }

  for (const [qid, fromCod] of fromByQuot) {
    if (!toByQuot.has(qid)) {
      totalRemoved++;
      bump(fromCod.source_id, "removed");
    }
  }

  const by_source = Array.from(perSource.entries())
    .map(([source_id, counts]) => ({
      source_id,
      source_title: titleBySource.get(source_id) ?? source_id,
      ...counts,
    }))
    .sort((a, b) => a.source_id.localeCompare(b.source_id));

  return {
    project_slug: args.project_slug,
    from_snapshot_id: args.from_snapshot_id,
    to_snapshot_id: args.to_snapshot_id,
    codes: {
      added: addedCodes,
      removed: removedCodes,
      modified: modifiedCodes,
    },
    codings: {
      added: totalAdded,
      removed: totalRemoved,
      modified: totalModified,
      by_source,
    },
  };
}
