import fs from "node:fs";
import path from "node:path";
import {
  buildTurnOutline as coreBuildTurnOutline,
  WorkspaceStore,
  type NormalizedBlock,
  type OpenFields,
  type QuotationTarget,
  type SaveImportedSourceResult,
  type SourceIdentityKind,
  type SourceMeta,
} from "@tracecraft/core";
import { altTheory } from "./alt-theory.js";
import { codex } from "./codex.js";
import { agy, genericJsonl } from "./jsonl.js";
import { markdown } from "./markdown.js";
import { zcode, zcodeInput } from "./zcode.js";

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
    fields?: OpenFields;
  }>;
  fields?: OpenFields;
}

export interface HarnessAdapter {
  readonly harness: string;
  detect(inputPath: string): boolean;
  decode(inputPath: string): AdapterDecodeResult;
}

const adapters = [zcode, altTheory, agy, markdown, codex, genericJsonl];

export function detectAdapter(inputPath: string, hint = "auto"): HarnessAdapter {
  const name = hint === "jsonl" ? "generic-jsonl" : hint;
  if (!fs.existsSync(inputPath)) {
    const { storePath, sessionId } = zcodeInput(inputPath);
    if (sessionId && (name === "auto" || name === "zcode") && fs.existsSync(storePath)) {
      if (name === "zcode" || zcode.detect(inputPath)) return zcode;
      throw new Error(`No adapter recognizes: ${inputPath}`);
    }
    throw new Error(`Source path not found: ${inputPath}`);
  }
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

  const imported_marks_count = await store.importMarksBatch(
    saved.meta.project_slug,
    saved.meta.source_id,
    imported_marks,
  );
  return { ...saved, imported_marks_count };
}

export const buildTurnOutline = coreBuildTurnOutline;
