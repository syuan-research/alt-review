import { isDeepStrictEqual } from "node:util";
import { StoreError } from "./errors.js";
import type { CodeNode, CodeExemplar, Coding, Criterion } from "./types.js";

export interface ChangedRow<T> {
  before: T;
  after: T | null;
  index: number;
}

export interface MergeOperation {
  op_id: string;
  from_code_id: string;
  to_code_id: string;
  created_at: string;
  undone_at?: string;
  codes: ChangedRow<CodeNode>[];
  codings: ChangedRow<Coding>[];
  criteria: ChangedRow<Criterion>[];
  exemplars: ChangedRow<CodeExemplar>[];
  memos: Array<{ memo_id: string; before: string; after: string }>;
}

export function changedRows<T>(before: readonly T[], after: readonly T[], key: keyof T): ChangedRow<T>[] {
  const next = new Map(after.map((row) => [row[key], row]));
  return before.flatMap((row, index) => {
    const updated = next.get(row[key]) ?? null;
    return isDeepStrictEqual(row, updated) ? [] : [{ before: row, after: updated, index }];
  });
}

export function undoRows<T>(current: readonly T[], changes: readonly ChangedRow<T>[], key: keyof T): T[] {
  const byId = new Map(current.map((row) => [row[key], row]));
  const changesById = new Map(changes.map((change) => [change.before[key], change]));
  for (const { before, after } of changes) {
    if (!isDeepStrictEqual(byId.get(before[key]) ?? null, after)) {
      throw new StoreError("CONFLICT", "A record affected by this merge has changed: " + String(before[key]));
    }
  }
  const restored = current.map((row) => changesById.get(row[key])?.before ?? row);
  for (const change of changes) {
    if (change.after === null) restored.splice(change.index, 0, change.before);
  }
  return restored;
}

function normalizedName(name: string): string {
  return name.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

export function similarCodeNames(codes: readonly CodeNode[]): Array<[string, string]> {
  const normalized = codes.map((code) => normalizedName(code.name));
  const result: Array<[string, string]> = [];
  for (let i = 0; i < codes.length; i++) {
    for (let j = i + 1; j < codes.length; j++) {
      let [shorter, longer] = [normalized[i], normalized[j]];
      if (shorter.length > longer.length) [shorter, longer] = [longer, shorter];
      if (!shorter.length || longer.length - shorter.length > 1) continue;
      let offset = 0;
      while (offset < shorter.length && shorter[offset] === longer[offset]) offset++;
      if (shorter === longer || (shorter.length >= 4 &&
        shorter.slice(offset + Number(shorter.length === longer.length)) === longer.slice(offset + 1))) {
        result.push([codes[i].code_id, codes[j].code_id]);
      }
    }
  }
  return result;
}
