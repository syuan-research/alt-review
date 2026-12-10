import { importPathIntoStore } from "@tracecraft/adapters";
import type { SaveImportedSourceInput, WorkspaceStore } from "@tracecraft/core";

type ImportOptions = Parameters<typeof importPathIntoStore>[2]
  & Pick<SaveImportedSourceInput, "update_policy" | "trashed_policy" | "target_source_id" | "rewrite_memo_links" | "trash_old_source">;

/** Pass per-request store policies through the v0.1.2 adapter import API. */
export function importSource(store: WorkspaceStore, file: string, opts: ImportOptions) {
  const { update_policy, trashed_policy, target_source_id, rewrite_memo_links, trash_old_source } = opts;
  if (
    update_policy === undefined &&
    trashed_policy === undefined &&
    target_source_id === undefined &&
    rewrite_memo_links === undefined &&
    trash_old_source === undefined
  ) {
    return importPathIntoStore(store, file, opts);
  }
  let skipped = false;
  const importStore: WorkspaceStore = Object.create(store, {
    saveImportedSource: {
      value: async (input: SaveImportedSourceInput) => {
        const result = await store.saveImportedSource({
          ...input,
          update_policy,
          trashed_policy,
          target_source_id,
          rewrite_memo_links,
          trash_old_source,
        });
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
