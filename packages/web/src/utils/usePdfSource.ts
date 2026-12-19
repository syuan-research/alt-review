import { useI18n } from "../i18n/index.js";
import { useEffect, useMemo, useState } from "react";
import * as pdfjs from "pdfjs-dist";
import type { PdfLayout, NormalizedBlock, SourceMeta } from "@alt-review/core";
import { buildPdfReflowDocument } from "@alt-review/core/pdf-reflow";
import { api } from "../api.js";
import { resolveOutlineTree, type PdfOutlineNode } from "../components/PdfOriginalReader.js";

type Resource = {
  key: string;
  layout?: PdfLayout;
  doc?: pdfjs.PDFDocumentProxy;
  error?: string;
  bookmarks?: PdfOutlineNode[];
};

// The source owns the PDF.js document. Swapping readers must not invalidate rail crops or bookmarks.
export function usePdfSource(slug: string | null, meta: SourceMeta | null, blocks: NormalizedBlock[]) {
  const { t: __t } = useI18n();
  const id = meta?.harness === "pdf" ? meta.source_id : undefined;
  const sha = meta?.raw_ref?.sha256;
  const key = JSON.stringify([slug, id, sha]);
  const [state, set] = useState<Resource>();
  const resource = state?.key === key ? state : undefined;
  useEffect(() => {
    if (!slug || !id) {
      set(undefined);
      return;
    }
    let disposed = false,
      task: pdfjs.PDFDocumentLoadingTask | undefined;
    (async () => {
      const layout = await api.getSourcePdfLayout(slug, id);
      if (disposed) return;
      if (!sha || layout.raw_sha256 !== sha) throw Error(__t("k1302"));
      set({ key, layout });
      task = pdfjs.getDocument({
        url: api.sourceOriginalUrl(slug, id),
        cMapUrl: "/pdfjs/cmaps/",
        cMapPacked: true,
        standardFontDataUrl: "/pdfjs/standard_fonts/",
        wasmUrl: "/pdfjs/wasm/",
        iccUrl: "/pdfjs/iccs/",
        verbosity: 0,
      });
      const doc = await task.promise;
      if (disposed) return;
      set({ key, layout, doc });
      try {
        const bookmarks = await resolveOutlineTree(doc, await doc.getOutline());
        if (!disposed) set({ key, layout, doc, bookmarks: bookmarks.filter(item=>item.pageNumber || item.children.length) });
      } catch {
        /* A missing outline falls back to derived headings. */
      }
    })().catch(() => {
      if (!disposed)
        set((s) => ({
          ...(s?.key === key ? s : { key }),
          error: __t("k1303"),
        }));
    });
    return () => {
      disposed = true;
      void task?.destroy();
    };
  }, [key, slug, id, sha]);
  const layout = resource?.layout;
  const reflow = useMemo(() => layout && buildPdfReflowDocument(blocks, layout), [layout, blocks]);
  const headings = useMemo(
    () =>
      reflow?.nodes.flatMap((n, index) =>
        n.kind === "heading"
          ? [
              {
                title: n.display_text,
                pageNumber: n.page_numbers[0],
                destTop: null,
                destLeft: null,
                children: [],
                nodeIndex: index,
              },
            ]
          : [],
      ) ?? [],
    [reflow],
  );
  return {
    layout,
    doc: resource?.doc,
    error: resource?.error,
    reflow,
    outline: resource?.bookmarks?.length ? resource.bookmarks : headings,
  };
}
export type PdfResource = ReturnType<typeof usePdfSource>;
