import { translate } from "../i18n/index.js";
import type { PDFDocumentProxy, PageViewport } from "pdfjs-dist";
import type { PdfBox, PdfPageLayout, PdfRegionTarget } from "@alt-review/core";

type Rect = PdfRegionTarget["rect_pt"];
export const PAGE_PIXELS = 14_000_000;
const CROP_PIXELS = 18_000_000 - PAGE_PIXELS;
type Entry = { pixels: number; png: Promise<Blob> };
const caches = new WeakMap<PDFDocumentProxy, Map<string, Entry>>();

export function pdfBoxToViewportRect(box: PdfBox | Rect, page: PdfPageLayout, viewport: PageViewport) {
  const { x, y, width, height } =
    "x_pt" in box ? { x: box.x_pt, y: box.y_pt, width: box.width_pt, height: box.height_pt } : box;
  const vb = "view_box" in page ? page.view_box as number[] : viewport.viewBox;
  const u = "user_unit" in page ? Number(page.user_unit) : viewport.userUnit;
  const corners = [
    ...viewport.convertToViewportPoint(vb[0]+x/u,vb[1]+y/u),
    ...viewport.convertToViewportPoint(vb[0]+(x+width)/u,vb[1]+(y+height)/u),
  ];
  return {
    left: Math.min(corners[0], corners[2]),
    top: Math.min(corners[1], corners[3]),
    width: Math.max(1, Math.abs(corners[2] - corners[0])),
    height: Math.max(1, Math.abs(corners[3] - corners[1])),
  };
}

function png(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(Error(translate("k1300")))), "image/png"),
  );
}

// Render only the requested rectangle. Never read the mounted page canvas or its overlays.
export async function renderPdfRegionCrop(
  doc: PDFDocumentProxy,
  page: PdfPageLayout,
  rect: Rect,
  opts: { scale?: number; citation?: string } = {},
) {
  const pdfPage = await doc.getPage(page.page_number);
  const scale = Math.min(
    opts.scale ?? Math.max(2, window.devicePixelRatio),
    Math.sqrt((CROP_PIXELS * 0.94) / (rect.width * rect.height)),
    8192 / Math.max(rect.width, rect.height),
  );
  const viewport = pdfPage.getViewport({ scale, rotation: page.rotation });
  const { left, top, width, height } = pdfBoxToViewportRect(rect, page, viewport);
  const w = Math.ceil(width),
    h = Math.ceil(height);
  const cache = caches.get(doc) ?? new Map<string, Entry>();
  caches.set(doc, cache);
  const key = JSON.stringify([page.page_number, rect, scale, opts.citation]);
  const existing = cache.get(key);
  if (existing) {
    cache.delete(key);
    cache.set(key, existing);
    return existing.png;
  }
  const render = async () => {
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    try {
      await pdfPage.render({ canvas, viewport, transform: [1, 0, 0, 1, -left, -top] }).promise;
      if (!opts.citation) return await png(canvas);
      const out = document.createElement("canvas");
      out.width = Math.max(w, 540);
      out.height = h + 40;
      const ctx = out.getContext("2d")!;
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, out.width, out.height);
      ctx.drawImage(canvas, 0, 0);
      ctx.font = "18px sans-serif";
      ctx.fillStyle = "#222";
      ctx.fillText(opts.citation, 10, h + 26, out.width - 20);
      return await png(out);
    } finally {
      canvas.width = canvas.height = 0;
    }
  };
  let total = w * h;
  for (const item of cache.values()) total += item.pixels;
  for (const [id, item] of cache) {
    if (total <= CROP_PIXELS) break;
    cache.delete(id);
    total -= item.pixels;
  }
  const entry = { pixels: w * h, png: render() };
  cache.set(key, entry);
  try {
    return await entry.png;
  } catch (err) {
    if (cache.get(key) === entry) cache.delete(key);
    throw err;
  }
}

export async function copyPng(blob: Promise<Blob>) {
  const native = window.altReviewDesktop?.writeClipboardImage;
  if (native) {
    const data = await blob;
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1]);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(data);
    });
    if (!(await native(base64))) throw Error(translate("k1301"));
  } else {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
  }
}
