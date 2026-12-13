import { createHash } from "node:crypto";
import { StoreError, type PdfLayoutV2, type WorkspaceStore } from "@tracecraft/core";
import { decodePdf, extractionFingerprint } from "./pdf.js";

const pending = new WeakMap<WorkspaceStore, Map<string, Promise<PdfLayoutV2>>>();

/** A sidecar rebuild never changes canonical text, even for a partially synced Source. */
export function ensurePdfLayout(store: WorkspaceStore, slug: string, id: string): Promise<PdfLayoutV2> {
  const key = JSON.stringify([slug, id]);
  const requests = pending.get(store) ?? new Map<string, Promise<PdfLayoutV2>>();
  pending.set(store, requests);
  const previous = requests.get(key);
  if (previous) return previous;
  const task = loadLayout(store, slug, id).finally(() => requests.delete(key));
  requests.set(key, task);
  return task;
}

async function loadLayout(store: WorkspaceStore, slug: string, id: string) {
  const meta = store.getSourceMeta(slug, id);
  if (meta.harness !== "pdf") throw new StoreError("NOT_FOUND", "This Source is not a PDF.");
  const version = meta.canonical_version ?? "legacy-v1";
  const blocks = store.getSourceBlocks(slug, id);
  const hashes = new Map(blocks.map(b => [b.block_id, createHash("sha256").update(b.content).digest("hex")]));
  try {
    const cached = store.getSourcePdfLayout(slug, id);
    const fingerprint = extractionFingerprint(version);
    if (cached.version === 2 && cached.layout_version === 2 && cached.canonical_version === version &&
        cached.extractor_version === fingerprint.extractor_version && cached.pdfjs_version === fingerprint.pdfjs_version &&
        cached.options_sha256 === fingerprint.options_sha256 && cached.page_count === cached.pages.length &&
        cached.pages.every((p, i) => p.block_id === blocks[i]?.block_id && p.page_number === i + 1 &&
          hashes.get(p.block_id) === p.block_content_sha256)) return cached;
  } catch (error) {
    if (!(error instanceof StoreError && error.code === "NOT_FOUND")) throw error;
  }
  const { pdf_layout: layout, blocks: extracted } = await decodePdf(await store.verifiedOriginal(slug, id), undefined, version);
  for (const [i, page] of layout.pages.entries()) {
    const hash = hashes.get(page.block_id);
    if (!hash || hash !== page.block_content_sha256 || blocks[i]?.block_id !== page.block_id ||
        blocks[i].content !== extracted[i].content || page.mapping_status !== "exact") {
      page.mapping_status = "degraded";
      page.block_content_sha256 = hash ?? "";
      page.runs = [];
      page.synthetic = [];
      delete page.complex_blocks;
    }
  }
  await store.verifiedOriginal(slug, id);
  return store.publishPdfLayout(meta, blocks, layout);
}

export async function upgradePdfSource(store: WorkspaceStore, slug: string, id: string) {
  const meta = store.getSourceMeta(slug, id);
  if (meta.harness !== "pdf") throw new StoreError("INVALID_INPUT", "Only a PDF can be upgraded.");
  const { blocks, pdf_layout } = await decodePdf(await store.verifiedOriginal(slug, id));
  return store.upgradePdfCanonical(meta, blocks, pdf_layout);
}
