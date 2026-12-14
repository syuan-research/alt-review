import { OPS, type PDFDocumentProxy } from "pdfjs-dist";
import type { PdfBox, PdfPageLayout } from "@tracecraft/core";

const paints = new Set<number>([
  OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject,
  OPS.paintImageXObjectRepeat, OPS.constructPath, OPS.shadingFill,
]);
const pages = new WeakMap<PDFDocumentProxy, Map<number, Promise<PdfBox[]>>>();

// Record unrotated page operations once, including charts drawn from paths.
// The small canvas is only for locating ink. Final crops use the original PDF.
async function locate(doc: PDFDocumentProxy, layout: PdfPageLayout) {
  const page = await doc.getPage(layout.page_number);
  const viewport = page.getViewport({ rotation: 0, scale: 650 / Math.max(layout.width_pt, layout.height_pt) });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const task = page.render({ canvas, viewport, recordOperations: true });
  try {
    const [ops] = await Promise.all([page.getOperatorList(), task.promise]);
    const geometry = page.recordedBBoxes;
    if (!geometry) return [];
    const w = layout.width_pt, h = layout.height_pt;
    const clusters: { left: number; right: number; top: number; bottom: number }[] = [];
    for (let i = 0; i < ops.fnArray.length; i++) {
      if (!paints.has(ops.fnArray[i]) || geometry.isEmpty(i)) continue;
      const box = {
        left: geometry.minX(i) * w, right: geometry.maxX(i) * w,
        bottom: (1 - geometry.maxY(i)) * h, top: (1 - geometry.minY(i)) * h,
      };
      if (box.right - box.left > w * .95 && box.top - box.bottom > h * .92 && layout.has_text_layer) continue;
      for (let k = clusters.length - 1; k >= 0; k--) {
        const t = clusters[k];
        if (box.left > t.right + 10 || t.left > box.right + 10 ||
            box.bottom > t.top + 10 || t.bottom > box.top + 10) continue;
        box.left = Math.min(box.left, t.left);
        box.right = Math.max(box.right, t.right);
        box.top = Math.max(box.top, t.top);
        box.bottom = Math.min(box.bottom, t.bottom);
        clusters.splice(k, 1);
      }
      clusters.push(box);
    }
    return clusters.filter(b => b.right - b.left > 48 && b.top - b.bottom > 32).map(b => {
      const x = Math.max(0, b.left - 5), y = Math.max(0, b.bottom - 5);
      return { x_pt:x, y_pt:y, width_pt:Math.min(w,b.right+5)-x, height_pt:Math.min(h,b.top+5)-y };
    });
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export function pageFigures(doc: PDFDocumentProxy, page: PdfPageLayout) {
  const cache = pages.get(doc) ?? new Map<number, Promise<PdfBox[]>>();
  pages.set(doc, cache);
  let job = cache.get(page.page_number);
  if (!job) {
    job = locate(doc, page).catch(() => []);
    cache.set(page.page_number, job);
  }
  return job;
}
