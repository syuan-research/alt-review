import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  SerializedWriteQueue,
  WorkspaceStore,
  type CodebookFile,
  type Coding,
  type NormalizedBlock,
  type OpenFields,
  type Quotation,
  type QuotationTarget,
  type ResolvedStagingItem,
  type SaveImportedSourceResult,
  type SourceIdentityKind,
  type SourceMeta,
  type TurnOutlineEntry,
} from "@tracecraft/core";
import { altTheory } from "./alt-theory.js";
import { codex } from "./codex.js";
import { agy, genericJsonl } from "./jsonl.js";
import { markdown } from "./markdown.js";

export interface AdapterDecodeResult {
  title: string;
  harness: string;
  source_identity_kind: SourceIdentityKind;
  native_session_id?: string | null;
  primary_model?: string | null;
  lineage?: SourceMeta["lineage"];
  source_truncated?: boolean;
  blocks: NormalizedBlock[];
  imported_marks?: Array<{
    origin_mark_id: string;
    target: QuotationTarget;
    tags: string[];
    memo: string;
  }>;
  fields?: OpenFields;
}

export interface HarnessAdapter {
  readonly harness: string;
  detect(inputPath: string): boolean;
  decode(inputPath: string): AdapterDecodeResult;
}

const adapters = [altTheory, agy, markdown, codex, genericJsonl];
const markWrites = new SerializedWriteQueue();

export function detectAdapter(inputPath: string, hint = "auto"): HarnessAdapter {
  if (!fs.existsSync(inputPath)) throw new Error(`Source path not found: ${inputPath}`);
  const name = hint === "jsonl" ? "generic-jsonl" : hint;
  const adapter = name === "auto"
    ? adapters.find((candidate) => candidate.detect(inputPath))
    : adapters.find((candidate) => candidate.harness === name);
  if (adapter) return adapter;
  throw new Error(name === "auto" ? `No adapter recognizes: ${inputPath}` : `Unknown adapter: ${hint}`);
}

export function decodeSource(inputPath: string, hint?: string): AdapterDecodeResult {
  const absolute = path.resolve(inputPath);
  return detectAdapter(absolute, hint).decode(absolute);
}

export async function importPathIntoStore(
  store: WorkspaceStore,
  inputPath: string,
  opts: { project_slug: string; adapter?: string; as_new?: boolean; import_marks?: boolean },
): Promise<SaveImportedSourceResult & { imported_marks_count: number }> {
  const { imported_marks, ...decoded } = decodeSource(inputPath, opts.adapter);
  const reference = decoded.blocks[0]?.raw_ref?.path ?? path.resolve(inputPath);
  const saved = await store.saveImportedSource({
    ...decoded, project_slug: opts.project_slug, as_new: opts.as_new, raw_ref: { path: reference },
  });
  if (!opts.import_marks || !imported_marks?.length) return { ...saved, imported_marks_count: 0 };

  const { source_id, project_slug } = saved.meta;
  const imported_marks_count = await markWrites.enqueue(path.join(store.dataRoot, project_slug, source_id), async () => {
    // The origin stays on the quotation when a user deletes its coding.
    const seen = new Set(store.listQuotations(project_slug, source_id).map((quote) => quote.origin_mark_id));
    const blockIds = new Set(store.getSourceBlocks(project_slug, source_id).map((block) => block.block_id));
    let count = 0;
    for (const mark of imported_marks) {
      if (seen.has(mark.origin_mark_id)) continue;
      const target = mark.target;
      if (target.kind === "text_span" && !blockIds.has(target.block_id)) continue;
      if (target.kind === "block_range" && !(blockIds.has(target.start_block_id) && blockIds.has(target.end_block_id))) continue;
      const digest = createHash("sha256").update(`${source_id}\0${mark.origin_mark_id}`).digest("hex").slice(0, 16);
      const now = new Date().toISOString();
      const quotation: Quotation = {
        quotation_id: `quot_${digest}`, source_id, target, origin_mark_id: mark.origin_mark_id,
        created_at: now, updated_at: now, fields: {},
      };
      const coding: Coding = {
        coding_id: `cod_${digest}`, quotation_id: quotation.quotation_id, source_id,
        code_ids: [], memo: mark.memo, fields: { tags: mark.tags }, created_at: now, updated_at: now,
      };
      await store.restoreCoding(project_slug, { coding, quotation });
      seen.add(mark.origin_mark_id);
      count++;
    }
    return count;
  });
  return { ...saved, imported_marks_count };
}

export function buildTurnOutline(
  blocks: readonly NormalizedBlock[],
  quotations: readonly Quotation[] = [],
  codings: readonly Coding[] = [],
  codebook: CodebookFile = { version: 1, updated_at: "", codes: [] },
  staging: readonly ResolvedStagingItem[] = [],
): TurnOutlineEntry[] {
  return WorkspaceStore.prototype.buildTurnOutline(blocks, quotations, codings, codebook, staging);
}
