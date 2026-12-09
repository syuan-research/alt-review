import { importPathIntoStore } from "@tracecraft/adapters";
import type { SaveImportedSourceInput, WorkspaceStore } from "@tracecraft/core";

type ImportOptions = Parameters<typeof importPathIntoStore>[2]
  & Pick<SaveImportedSourceInput, "update_policy" | "trashed_policy" | "target_source_id">;

/** Pass per-request store policies through the v0.1.2 adapter import API. */
export function importSource(store: WorkspaceStore, file: string, opts: ImportOptions) {
  const { update_policy, trashed_policy, target_source_id } = opts;
  if (update_policy === undefined && trashed_policy === undefined && target_source_id === undefined) {
    return importPathIntoStore(store, file, opts);
  }
  let skipped = false;
  const importStore: WorkspaceStore = Object.create(store, {
    saveImportedSource: {
      value: async (input: SaveImportedSourceInput) => {
        const result = await store.saveImportedSource({ ...input, update_policy, trashed_policy, target_source_id });
        skipped = result.action === "skipped";
        return result;
      },
    },
    importMarksBatch: {
      value: (...args: Parameters<WorkspaceStore["importMarksBatch"]>) => skipped ? 0 : store.importMarksBatch(...args),
    },
  });
  return importPathIntoStore(importStore, file, opts);
}
