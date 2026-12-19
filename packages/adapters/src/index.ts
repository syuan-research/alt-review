import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  buildTurnOutline as coreBuildTurnOutline,
  StoreError,
  type PdfLayout,
  type SaveImportedSourceInput,
  type WorkspaceStore,
  type NormalizedBlock,
  type OpenFields,
  type QuotationTarget,
  type SaveImportedSourceResult,
  type SourceContentKind,
  type SourceIdentityKind,
  type SourceMeta,
} from "@alt-review/core";
import { altTheory } from "./alt-theory.js";
import { codex } from "./codex.js";
import { agy, genericJsonl } from "./jsonl.js";
import { markdown } from "./markdown.js";
import { docx, plainText } from "./documents.js";
import { pdf } from "./pdf.js";
import { zcode, zcodeInput } from "./zcode.js";

export interface AdapterDecodeResult {
  title: string;
  harness: string;
  content_kind?: SourceContentKind;
  source_identity_kind: SourceIdentityKind;
  native_session_id?: string | null;
  primary_model?: string | null;
  lineage?: SourceMeta["lineage"];
  source_truncated?: boolean;
  /** Non-fatal notes about the source, e.g. a session Alt Theory has not written to yet. */
  warnings?: string[];
  blocks: NormalizedBlock[];
  imported_marks?: Array<{
    origin_mark_id: string;
    /** Turn of the targeted block, so a mark can be located without a second lookup. */
    turn_idx?: number;
    target: QuotationTarget;
    tags: string[];
    memo: string;
    fields?: OpenFields;
  }>;
  fields?: OpenFields;
  pdf_layout?: PdfLayout;
}

export interface HarnessAdapter {
  readonly harness: string;
  detect(inputPath: string): boolean;
  readonly archive_original?: true;
  decode(inputPath: string, bytes?: Buffer): Promise<AdapterDecodeResult>;
}

const adapters = [markdown, plainText, docx, pdf, zcode, altTheory, agy, codex, genericJsonl];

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
  if (path.extname(inputPath).toLowerCase() === ".doc" && fs.statSync(inputPath).isFile()) {
    throw new StoreError("INVALID_INPUT", "Legacy binary .doc files are not directly supported. Save the document as .docx and import it again.");
  }
  const adapter = name === "auto"
    ? adapters.find((candidate) => candidate.detect(inputPath))
    : adapters.find((candidate) => candidate.harness === name);
  if (adapter) return adapter;
  throw new Error(name === "auto" ? `No adapter recognizes: ${inputPath}` : `Unknown adapter: ${hint}`);
}

export async function decodeSource(inputPath: string, hint?: string): Promise<AdapterDecodeResult> {
  const absolute = path.resolve(inputPath);
  return detectAdapter(absolute, hint).decode(absolute);
}

function isSqliteFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".sqlite") || lower.endsWith(".sqlite3") || lower.endsWith(".db")) return true;
  const sig = Buffer.from("SQLite format 3\0");
  const buf = Buffer.alloc(sig.length);
  const fd = fs.openSync(filePath, "r");
  try {
    return fs.readSync(fd, buf) === sig.length && buf.equals(sig);
  } finally {
    fs.closeSync(fd);
  }
}

function archiveRawCopy(
  store: WorkspaceStore,
  sourceFile: string,
  harness: string,
  configuredDir?: string,
  original?: Buffer,
): { archived_path?: string; sha256?: string; skipped_reason?: string } {
  if (!original) {
    const stat = fs.statSync(sourceFile, { throwIfNoEntry: false });
    if (!stat || !stat.isFile()) return { skipped_reason: "not_a_file" };
    if (isSqliteFile(sourceFile)) return { skipped_reason: "multi_session_sqlite_skipped" };
  }

  const bytes = original ?? fs.readFileSync(sourceFile);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const libRoot = path.resolve(
    configuredDir || process.env.ALT_REVIEW_RAW_LIBRARY_DIR || path.join(store.dataRoot, "raw-library"),
  );
  const safeHarness = harness.replace(/[^a-zA-Z0-9_-]+/g, "-") || "other";
  const safeBase = path.basename(sourceFile).replace(/[^a-zA-Z0-9._-]+/g, "_").slice(-80) || "raw";
  const destDir = path.join(libRoot, safeHarness);
  fs.mkdirSync(destDir, { recursive: true });
  const destPath = path.join(destDir, `${sha256.slice(0, 16)}-${safeBase}`);
  if (!fs.existsSync(destPath)) {
    const tmp = `${destPath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, bytes);
    fs.renameSync(tmp, destPath);
  }
  const rel = path.relative(store.dataRoot, destPath);
  const insideDataRoot = rel && !rel.startsWith("..") && !path.isAbsolute(rel);
  return {
    archived_path: insideDataRoot ? rel.split(path.sep).join("/") : destPath,
    sha256,
  };
}

export async function importPathIntoStore(
  store: WorkspaceStore,
  inputPath: string,
  opts: {
    project_slug: string;
    adapter?: string;
    as_new?: boolean;
    import_marks?: boolean;
    archive_raw?: boolean;
    raw_library_dir?: string;
    /** The import input was staged by HTTP upload and does not have a live upstream path. */
    uploaded?: boolean;
  } & Pick<SaveImportedSourceInput, "on_duplicate" | "target_source_id" | "update_policy" |
    "trashed_policy" | "rewrite_memo_links" | "trash_old_source">,
): Promise<
  SaveImportedSourceResult & {
    imported_marks_count: number;
    raw_archive?: { archived_path?: string; sha256?: string; skipped_reason?: string };
  }
> {
  const absolute = path.resolve(inputPath);
  const adapter = detectAdapter(absolute, opts.adapter);
  const original = adapter.archive_original ? await fs.promises.readFile(absolute) : undefined;
  const { imported_marks, warnings: _warnings, ...decoded } = await adapter.decode(absolute, original);
  // A Codex fork can start with blocks inherited from another rollout.
  const reference = decoded.harness === "codex" ? path.resolve(inputPath)
    : decoded.blocks[0]?.raw_ref?.path ?? path.resolve(inputPath);
  const projectFields = store.getProject(opts.project_slug).fields ?? {};
  const shouldArchive = adapter.archive_original || (opts.archive_raw ?? projectFields.archive_raw === true);
  const rawLibraryDir =
    opts.raw_library_dir ??
    (typeof projectFields.raw_library_dir === "string" && projectFields.raw_library_dir.trim()
      ? projectFields.raw_library_dir.trim()
      : undefined);

  let raw_archive: { archived_path?: string; sha256?: string; skipped_reason?: string } | undefined;
  let raw_ref: SourceMeta["raw_ref"] = { path: reference };
  if (shouldArchive) {
    raw_archive = archiveRawCopy(store, reference, decoded.harness, rawLibraryDir, original);
    if (raw_archive.archived_path) {
      raw_ref = {
        path: raw_archive.archived_path,
        ...(opts.uploaded && original ? {} : { original_path: reference }),
        archived_path: raw_archive.archived_path,
        sha256: raw_archive.sha256,
      };
    }
  }

  const saved = await store.saveImportedSource({
    ...decoded,
    project_slug: opts.project_slug,
    as_new: opts.as_new,
    raw_ref,
    raw_document_version: original ? raw_ref.sha256 : undefined,
    on_duplicate: opts.on_duplicate,
    target_source_id: opts.target_source_id,
    update_policy: opts.update_policy,
    trashed_policy: opts.trashed_policy,
    rewrite_memo_links: opts.rewrite_memo_links,
    trash_old_source: opts.trash_old_source,
  });
  if (saved.action === "skipped" || !opts.import_marks || !imported_marks?.length) {
    return { ...saved, imported_marks_count: 0, ...(raw_archive ? { raw_archive } : {}) };
  }

  const imported_marks_count = await store.importMarksBatch(
    saved.meta.project_slug,
    saved.meta.source_id,
    imported_marks,
  );
  return { ...saved, imported_marks_count, ...(raw_archive ? { raw_archive } : {}) };
}

export const buildTurnOutline = coreBuildTurnOutline;
export {
  discoverLocalSessions,
  previewImportTarget,
  scanFolderForImportables,
  type DiscoveredHarnessSummary,
  type DiscoveredSession,
  type DiscoveryOptions,
  type DiscoveryResult,
  type ImportPreviewDto,
  type LocalHarness,
  type PreviewTurnDto,
} from "./discover.js";
export {
  discoveryExclusionPredicate, importedDiscoveryKeys, searchLocalSessions,
  type LocalSessionSearchHit, type LocalSessionSearchOptions,
} from "./discovery-search.js";
export { checkSourceUpdates, type SourceUpdateCheck } from "./source-updates.js";
export { decodeMarkdownText } from "./markdown.js";

export { ensurePdfLayout, upgradePdfSource } from "./pdf-source.js";
export { decodePdf } from "./pdf.js";
