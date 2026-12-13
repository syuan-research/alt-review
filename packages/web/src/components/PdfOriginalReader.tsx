import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist";
import type {
  AnchoredQuotationDto,
  CodeNode,
  Coding,
  MultiSpanTarget,
  PdfBox,
  PdfItemRun,
  PdfLayout,
  PdfPageLayout,
  PdfPageLayoutV2,
  PdfRegionTarget,
  QuotationTarget,
  SourceBlockPreviewDto,
  SourceMeta,
  TextSpanTarget,
} from "@tracecraft/core";
import {
  buildTextSpanAnchor,
  reanchorBlockSpan,
  selectionTarget,
  type CanonicalRange,
} from "@tracecraft/core/evidence";
import { api } from "../api.js";
import type { CodeDropMode, CodeLabelDisplayMode, QuotationHighlightMeta } from "./MarkdownText.js";

function hexToSoftBg(hex: string, alpha = 0.2): string {
  const cleaned = hex.replace("#", "").trim();
  if (cleaned.length !== 6) return `rgba(70, 106, 148, ${alpha})`;
  const r = parseInt(cleaned.slice(0, 2), 16);
  const g = parseInt(cleaned.slice(2, 4), 16);
  const b = parseInt(cleaned.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return `rgba(70, 106, 148, ${alpha})`;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function shortCodeLabel(name: string): string {
  const s = name.trim();
  const isAscii = /^[\x20-\x7E]+$/.test(s);
  const max = isAscii ? 10 : 5;
  return s.length > max ? s.slice(0, max) + "…" : s;
}

// Configure offline PDF.js worker bundled into dist/pdfjs/
pdfjsLib.GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.min.mjs";

export interface PdfOutlineNode {
  title: string;
  pageNumber: number | null;
  destTop: number | null;
  destLeft: number | null;
  children: PdfOutlineNode[];
}

export interface PdfJumpRequest {
  seq: number;
  pageNumber?: number;
  quotationId?: string;
  destTop?: number | null;
  destLeft?: number | null;
}

interface PdfOriginalReaderProps {
  projectSlug: string;
  sourceId: string;
  meta: SourceMeta;
  blocks: SourceBlockPreviewDto[];
  quotations: AnchoredQuotationDto[];
  codings: Coding[];
  codeMap: Map<string, CodeNode>;
  quotationMetaMap: Map<string, QuotationHighlightMeta>;
  activeQuotationId: string | null;
  pendingTarget: TextSpanTarget | MultiSpanTarget | PdfRegionTarget | null;
  codeLabelMode: CodeLabelDisplayMode;
  filterCodeId: string | null;
  jumpRequest: PdfJumpRequest | null;
  onFocusPage: (pageNumber: number) => void;
  onOutlineLoaded: (items: PdfOutlineNode[]) => void;
  onSelectTarget: (target: TextSpanTarget | MultiSpanTarget | PdfRegionTarget, rect: DOMRect) => void;
  onClickQuotation: (qid: string, allQids?: string[], anchorRect?: DOMRect) => void;
  onClickQuotationBadge: (qid: string, anchorRect: DOMRect) => void;
  onDropCodeOnQuotation: (
    quotationId: string,
    codeId: string,
    mode: CodeDropMode,
    replaceCodeId?: string,
  ) => void;
  onUpdateRegionTarget: (quotationId: string, target: PdfRegionTarget) => Promise<void>;
  onSwitchToTextView: () => void;
  onUpgradeCanonical?: () => Promise<void>;
  upgradingCanonical?: boolean;
  onToast: (msg: string, isError?: boolean) => void;
}

interface RectBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface TextLayerRegistryEntry {
  textDivs: HTMLElement[];
  textStrings: string[];
  container: HTMLDivElement;
  viewport: pdfjsLib.PageViewport;
}

const MAX_CANVAS_PIXEL_BUDGET = 18_000_000;
const PAGE_GAP = 16;

function isPageV2(page: PdfPageLayout): page is PdfPageLayoutV2 {
  return "mapping_status" in page && Array.isArray((page as PdfPageLayoutV2).view_box);
}

function getPageViewBox(page: PdfPageLayout): [number, number, number, number] {
  if (isPageV2(page) && page.view_box.length >= 4) {
    return [page.view_box[0], page.view_box[1], page.view_box[2], page.view_box[3]];
  }
  return [0, 0, page.width_pt, page.height_pt];
}

function getPageUserUnit(page: PdfPageLayout): number {
  if (isPageV2(page) && typeof page.user_unit === "number" && page.user_unit > 0) {
    return page.user_unit;
  }
  return 1;
}

function isCodeDragEvent(e: React.DragEvent): boolean {
  return e.dataTransfer.types.includes("application/x-tracecraft-code");
}

function readDraggedCodeId(e: React.DragEvent): string {
  const custom = e.dataTransfer.getData("application/x-tracecraft-code");
  if (custom) return custom;
  const plain = e.dataTransfer.getData("text/plain").trim();
  return plain.startsWith("code_") ? plain : "";
}

/** Project unrotated CropBox-relative PDF box (multiplied by user_unit) into viewport CSS rect. */
function pdfBoxToViewportRect(
  box: PdfBox | { x: number; y: number; width: number; height: number },
  page: PdfPageLayout,
  viewport: pdfjsLib.PageViewport,
): RectBox {
  const vb = getPageViewBox(page);
  const uu = getPageUserUnit(page);
  const xPt = "x_pt" in box ? box.x_pt : box.x;
  const yPt = "y_pt" in box ? box.y_pt : box.y;
  const wPt = "width_pt" in box ? box.width_pt : box.width;
  const hPt = "height_pt" in box ? box.height_pt : box.height;
  const x1 = vb[0] + xPt / uu;
  const y1 = vb[1] + yPt / uu;
  const x2 = x1 + wPt / uu;
  const y2 = y1 + hPt / uu;
  const corners = [
    viewport.convertToViewportPoint(x1, y1),
    viewport.convertToViewportPoint(x2, y1),
    viewport.convertToViewportPoint(x1, y2),
    viewport.convertToViewportPoint(x2, y2),
  ];
  const xs = corners.map((c) => c[0]);
  const ys = corners.map((c) => c[1]);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return {
    left,
    top,
    width: Math.max(2, Math.max(...xs) - left),
    height: Math.max(2, Math.max(...ys) - top),
  };
}

/** Convert viewport CSS rect on a page back to unrotated CropBox-relative PDF points (× user_unit). */
function viewportRectToPdfRect(
  rect: RectBox,
  page: PdfPageLayout,
  viewport: pdfjsLib.PageViewport,
): { x: number; y: number; width: number; height: number } {
  const vb = getPageViewBox(page);
  const uu = getPageUserUnit(page);
  const p1 = viewport.convertToPdfPoint(rect.left, rect.top);
  const p2 = viewport.convertToPdfPoint(rect.left + rect.width, rect.top + rect.height);
  const minX = Math.min(p1[0], p2[0]);
  const maxX = Math.max(p1[0], p2[0]);
  const minY = Math.min(p1[1], p2[1]);
  const maxY = Math.max(p1[1], p2[1]);
  const x = Math.max(0, (minX - vb[0]) * uu);
  const y = Math.max(0, (minY - vb[1]) * uu);
  const maxW = Math.max(1, page.width_pt - x);
  const maxH = Math.max(1, page.height_pt - y);
  return {
    x: Math.round(x * 100) / 100,
    y: Math.round(y * 100) / 100,
    width: Math.round(Math.min(maxW, Math.max(2, (maxX - minX) * uu)) * 100) / 100,
    height: Math.round(Math.min(maxH, Math.max(2, (maxY - minY) * uu)) * 100) / 100,
  };
}

/** Merge tiny adjacent rects on the same line to keep highlight overlays crisp. */
function mergeLineRects(rects: RectBox[]): RectBox[] {
  if (rects.length <= 1) return rects;
  const sorted = [...rects].sort((a, b) => a.top - b.top || a.left - b.left);
  const out: RectBox[] = [];
  for (const r of sorted) {
    const prev = out.at(-1);
    if (
      prev &&
      Math.abs(prev.top - r.top) <= Math.max(3, Math.min(prev.height, r.height) * 0.45) &&
      Math.abs(prev.height - r.height) <= Math.max(4, Math.min(prev.height, r.height) * 0.5) &&
      r.left <= prev.left + prev.width + 4
    ) {
      const right = Math.max(prev.left + prev.width, r.left + r.width);
      const bottom = Math.max(prev.top + prev.height, r.top + r.height);
      prev.top = Math.min(prev.top, r.top);
      prev.width = right - prev.left;
      prev.height = bottom - prev.top;
    } else {
      out.push({ ...r });
    }
  }
  return out;
}

/** Locate exact DOM text node + offset inside an element for a given UTF-16 offset. */
function findTextPositionInElement(
  el: HTMLElement,
  targetOffset: number,
): { node: Text; offset: number } | null {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let cur: Node | null;
  let acc = 0;
  let lastText: Text | null = null;
  while ((cur = walker.nextNode())) {
    const t = cur as Text;
    const len = t.data.length;
    lastText = t;
    if (targetOffset <= acc + len) {
      return { node: t, offset: Math.max(0, targetOffset - acc) };
    }
    acc += len;
  }
  if (lastText) {
    return { node: lastText, offset: lastText.data.length };
  }
  return null;
}

/** Compute exact sub-run CSS rects for a canonical range on a mounted TextLayer (falls back to run boxes). */
function computeSegmentRects(
  page: PdfPageLayout,
  startOffset: number,
  endOffset: number,
  viewport: pdfjsLib.PageViewport,
  textLayerEntry: TextLayerRegistryEntry | undefined,
): RectBox[] {
  const overlapping = page.runs.filter(
    (r) => r.end_offset > startOffset && r.start_offset < endOffset,
  );
  if (overlapping.length === 0) return [];

  if (isPageV2(page) && page.mapping_status === "exact" && textLayerEntry) {
    const pageRect = textLayerEntry.container.getBoundingClientRect();
    if (pageRect.width > 0 && pageRect.height > 0) {
      const exactRects: RectBox[] = [];
      let allVerified = true;
      for (const run of overlapping as PdfItemRun[]) {
        const div = textLayerEntry.textDivs[run.item_index];
        const expectedItemStr = textLayerEntry.textStrings[run.item_index];
        if (!div || typeof expectedItemStr !== "string" || div.textContent !== expectedItemStr) {
          allVerified = false;
          break;
        }
        const localLo = Math.max(0, startOffset - run.start_offset);
        const localHi = Math.min(run.end_offset - run.start_offset, endOffset - run.start_offset);
        const itemStart = run.item_start + localLo;
        const itemEnd = run.item_start + localHi;
        const pStart = findTextPositionInElement(div, itemStart);
        const pEnd = findTextPositionInElement(div, itemEnd);
        if (!pStart || !pEnd) {
          allVerified = false;
          break;
        }
        const range = document.createRange();
        range.setStart(pStart.node, pStart.offset);
        range.setEnd(pEnd.node, pEnd.offset);
        const clientRects = Array.from(range.getClientRects());
        for (const cr of clientRects) {
          if (cr.width < 0.5 || cr.height < 0.5) continue;
          exactRects.push({
            left: cr.left - pageRect.left,
            top: cr.top - pageRect.top,
            width: cr.width,
            height: cr.height,
          });
        }
      }
      if (allVerified && exactRects.length > 0) {
        return mergeLineRects(exactRects);
      }
    }
  }

  // Fallback to approximate run bounding boxes projected through viewport
  return mergeLineRects(overlapping.map((run) => pdfBoxToViewportRect(run, page, viewport)));
}

/** Map a DOM Range intersecting a single page's TextLayer into sorted canonical UTF-16 ranges. */
function mapRangeOnPageToCanonical(
  range: Range,
  page: PdfPageLayout,
  block: SourceBlockPreviewDto,
  entry: TextLayerRegistryEntry | undefined,
): CanonicalRange[] {
  if (!entry) return [];
  const { container, textDivs, textStrings } = entry;
  if (!range.intersectsNode(container)) return [];

  if (isPageV2(page) && page.mapping_status === "exact") {
    const runsByItem = new Map<number, PdfItemRun[]>();
    for (const r of page.runs) {
      const arr = runsByItem.get(r.item_index);
      if (arr) arr.push(r);
      else runsByItem.set(r.item_index, [r]);
    }

    const collected: CanonicalRange[] = [];
    for (let itemIdx = 0; itemIdx < textDivs.length; itemIdx++) {
      const div = textDivs[itemIdx];
      if (!div || !div.isConnected || !range.intersectsNode(div)) continue;
      const itemRuns = runsByItem.get(itemIdx);
      if (!itemRuns || itemRuns.length === 0) continue;
      if (div.textContent !== textStrings[itemIdx]) continue;

      // Intersect range with this specific textDiv using text nodes (Hypothesis endpoint convergence)
      const walker = document.createTreeWalker(div, NodeFilter.SHOW_TEXT);
      let node: Node | null;
      let acc = 0;
      let divSelStart: number | null = null;
      let divSelEnd: number | null = null;
      while ((node = walker.nextNode())) {
        const textNode = node as Text;
        const len = textNode.data.length;
        if (len === 0) continue;
        const nodeRange = document.createRange();
        nodeRange.selectNodeContents(textNode);
        const endsBeforeNode = range.compareBoundaryPoints(Range.END_TO_START, nodeRange) <= 0;
        const startsAfterNode = range.compareBoundaryPoints(Range.START_TO_END, nodeRange) >= 0;
        if (!endsBeforeNode && !startsAfterNode) {
          const lo =
            range.startContainer === textNode
              ? range.startOffset
              : range.compareBoundaryPoints(Range.START_TO_START, nodeRange) <= 0
                ? 0
                : len;
          const hi =
            range.endContainer === textNode
              ? range.endOffset
              : range.compareBoundaryPoints(Range.END_TO_END, nodeRange) >= 0
                ? len
                : 0;
          if (hi > lo) {
            if (divSelStart === null) divSelStart = acc + lo;
            divSelEnd = acc + hi;
          }
        }
        acc += len;
      }

      if (divSelStart === null || divSelEnd === null || divSelEnd <= divSelStart) continue;
      for (const run of itemRuns) {
        const lo = Math.max(divSelStart, run.item_start);
        const hi = Math.min(divSelEnd, run.item_end);
        if (hi > lo) {
          collected.push({
            block_id: page.block_id,
            start_offset: run.start_offset + (lo - run.item_start),
            end_offset: run.start_offset + (hi - run.item_start),
          });
        }
      }
    }

    if (collected.length > 0) {
      collected.sort((a, b) => a.start_offset - b.start_offset || a.end_offset - b.end_offset);
      const merged: CanonicalRange[] = [];
      for (const cur of collected) {
        const prev = merged.at(-1);
        if (prev && cur.start_offset <= prev.end_offset) {
          prev.end_offset = Math.max(prev.end_offset, cur.end_offset);
        } else {
          merged.push({ ...cur });
        }
      }
      return merged;
    }
  }

  // Degraded-page fallback: match selected substring inside this page's canonical block
  const pageRange = range.cloneRange();
  const containerRange = document.createRange();
  containerRange.selectNodeContents(container);
  if (pageRange.compareBoundaryPoints(Range.START_TO_START, containerRange) < 0) {
    pageRange.setStart(containerRange.startContainer, containerRange.startOffset);
  }
  if (pageRange.compareBoundaryPoints(Range.END_TO_END, containerRange) > 0) {
    pageRange.setEnd(containerRange.endContainer, containerRange.endOffset);
  }
  const text = pageRange.toString().trim();
  if (!text) return [];
  const hit = reanchorBlockSpan(block, {
    kind: "text_span",
    block_id: block.block_id,
    exact: text,
    prefix: "",
    suffix: "",
  });
  if (hit.matched && hit.end_offset > hit.start_offset) {
    return [{ block_id: block.block_id, start_offset: hit.start_offset, end_offset: hit.end_offset }];
  }
  return [];
}

/** Recursively resolve PDF.js outline items into page numbers + optional XYZ coordinates. */
async function resolveOutlineTree(
  doc: pdfjsLib.PDFDocumentProxy,
  items: Awaited<ReturnType<pdfjsLib.PDFDocumentProxy["getOutline"]>>,
): Promise<PdfOutlineNode[]> {
  if (!items || items.length === 0) return [];
  const out: PdfOutlineNode[] = [];
  for (const item of items) {
    let pageNumber: number | null = null;
    let destTop: number | null = null;
    let destLeft: number | null = null;
    try {
      let destArr: unknown[] | null = null;
      if (typeof item.dest === "string") {
        destArr = (await doc.getDestination(item.dest)) as unknown[] | null;
      } else if (Array.isArray(item.dest)) {
        destArr = item.dest;
      }
      if (destArr && destArr.length > 0) {
        const ref = destArr[0];
        if (typeof ref === "number") {
          pageNumber = ref + 1;
        } else if (ref && typeof ref === "object") {
          const idx = await doc.getPageIndex(ref as Parameters<pdfjsLib.PDFDocumentProxy["getPageIndex"]>[0]);
          pageNumber = idx + 1;
        }
        const fit = destArr[1] as { name?: string } | undefined;
        if (fit?.name === "XYZ") {
          if (typeof destArr[2] === "number") destLeft = destArr[2];
          if (typeof destArr[3] === "number") destTop = destArr[3];
        } else if (fit?.name === "FitH" || fit?.name === "FitBH") {
          if (typeof destArr[2] === "number") destTop = destArr[2];
        } else if (fit?.name === "FitR") {
          if (typeof destArr[2] === "number") destLeft = destArr[2];
          if (typeof destArr[5] === "number") destTop = destArr[5];
        }
      }
    } catch {
      // Ignore unresolvable bookmark destinations
    }
    const children = item.items?.length ? await resolveOutlineTree(doc, item.items) : [];
    out.push({
      title: (item.title || "").trim() || (pageNumber ? `第 ${pageNumber} 页` : "未命名目录项"),
      pageNumber,
      destTop,
      destLeft,
      children,
    });
  }
  return out;
}

/* ==================== SINGLE PDF PAGE VIEW (4-LAYER STACK) ==================== */

interface PdfPageSlotProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy | null;
  pageLayout: PdfPageLayout;
  rawSha256: string;
  isBandV2: boolean;
  scale: number;
  mounted: boolean;
  regionModeActive: boolean;
  pageTextAnnotations: Array<{
    quotation: AnchoredQuotationDto;
    segments: Array<{ start_offset: number; end_offset: number }>;
    isFinalPage: boolean;
  }>;
  pageRegionAnnotations: AnchoredQuotationDto[];
  pendingPageSegments: Array<{ start_offset: number; end_offset: number }>;
  pendingPageRegion: PdfRegionTarget | null;
  activeQuotationId: string | null;
  codeLabelMode: CodeLabelDisplayMode;
  quotationMetaMap: Map<string, QuotationHighlightMeta>;
  filterCodeId: string | null;
  codingByQuotation: Map<string, Coding>;
  onRegisterTextLayer: (pageNumber: number, entry: TextLayerRegistryEntry | null) => void;
  onRegisterPageEl: (pageNumber: number, el: HTMLDivElement | null) => void;
  onClickQuotation: (qid: string, allQids?: string[], anchorRect?: DOMRect) => void;
  onClickQuotationBadge: (qid: string, anchorRect: DOMRect) => void;
  onDropCodeOnQuotation: (
    quotationId: string,
    codeId: string,
    mode: CodeDropMode,
    replaceCodeId?: string,
  ) => void;
  onFinishRegionDraw: (target: PdfRegionTarget, anchorRect: DOMRect) => void;
  onUpdateRegionTarget: (quotationId: string, target: PdfRegionTarget) => Promise<void>;
}

const PdfPageSlot: React.FC<PdfPageSlotProps> = React.memo(
  ({
    pdfDoc,
    pageLayout,
    rawSha256,
    isBandV2,
    scale,
    mounted,
    regionModeActive,
    pageTextAnnotations,
    pageRegionAnnotations,
    pendingPageSegments,
    pendingPageRegion,
    activeQuotationId,
    codeLabelMode,
    quotationMetaMap,
    filterCodeId,
    codingByQuotation,
    onRegisterTextLayer,
    onRegisterPageEl,
    onClickQuotation,
    onClickQuotationBadge,
    onDropCodeOnQuotation,
    onFinishRegionDraw,
    onUpdateRegionTarget,
  }) => {
    const slotRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const textLayerRef = useRef<HTMLDivElement | null>(null);
    const [viewport, setViewport] = useState<pdfjsLib.PageViewport | null>(null);
    const [textLayerEntry, setTextLayerEntry] = useState<TextLayerRegistryEntry | undefined>(undefined);
    const [renderError, setRenderError] = useState<string | null>(null);
    const [drawDraft, setDrawDraft] = useState<RectBox | null>(null);
    const [resizingRegion, setResizingRegion] = useState<{ qid: string; rect: RectBox } | null>(null);
    const [dragHoverKey, setDragHoverKey] = useState<string | null>(null);

    const uu = getPageUserUnit(pageLayout);
    const rotated = pageLayout.rotation % 180 !== 0;
    const cssWidth = Math.round((rotated ? pageLayout.height_pt : pageLayout.width_pt) * scale);
    const cssHeight = Math.round((rotated ? pageLayout.width_pt : pageLayout.height_pt) * scale);

    useEffect(() => {
      onRegisterPageEl(pageLayout.page_number, slotRef.current);
      return () => onRegisterPageEl(pageLayout.page_number, null);
    }, [pageLayout.page_number, onRegisterPageEl]);

    // Render Canvas + TextLayer strictly within lifecycle with cancellation
    useEffect(() => {
      if (!mounted || !pdfDoc) {
        setTextLayerEntry(undefined);
        onRegisterTextLayer(pageLayout.page_number, null);
        return;
      }
      let cancelled = false;
      let renderTask: pdfjsLib.RenderTask | null = null;
      let textLayerInstance: pdfjsLib.TextLayer | null = null;
      let loadedPage: pdfjsLib.PDFPageProxy | null = null;

      setRenderError(null);

      (async () => {
        try {
          const page = await pdfDoc.getPage(pageLayout.page_number);
          if (cancelled) {
            page.cleanup();
            return;
          }
          loadedPage = page;
          const vp = page.getViewport({ scale: scale * uu });
          if (cancelled) return;
          setViewport(vp);

          const canvas = canvasRef.current;
          if (canvas) {
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            canvas.width = Math.max(1, Math.floor(vp.width * dpr));
            canvas.height = Math.max(1, Math.floor(vp.height * dpr));
            canvas.style.width = `${Math.floor(vp.width)}px`;
            canvas.style.height = `${Math.floor(vp.height)}px`;
            const ctx = canvas.getContext("2d");
            if (ctx) {
              ctx.setTransform(1, 0, 0, 1, 0, 0);
              ctx.clearRect(0, 0, canvas.width, canvas.height);
              renderTask = page.render({
                canvas,
                canvasContext: ctx,
                viewport: vp,
                transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
              });
              await renderTask.promise;
            }
          }
          if (cancelled) return;

          const tlContainer = textLayerRef.current;
          if (tlContainer && pageLayout.has_text_layer) {
            tlContainer.replaceChildren();
            tlContainer.style.setProperty("--total-scale-factor", String(vp.scale));
            tlContainer.style.setProperty("--scale-round-x", "1px");
            tlContainer.style.setProperty("--scale-round-y", "1px");
            const textContent = await page.getTextContent({
              includeMarkedContent: isBandV2,
              disableNormalization: false,
            });
            if (cancelled) return;
            textLayerInstance = new pdfjsLib.TextLayer({
              textContentSource: textContent,
              container: tlContainer,
              viewport: vp,
            });
            await textLayerInstance.render();
            if (cancelled) return;
            const entry: TextLayerRegistryEntry = {
              textDivs: textLayerInstance.textDivs,
              textStrings: textLayerInstance.textContentItemsStr,
              container: tlContainer,
              viewport: vp,
            };
            setTextLayerEntry(entry);
            onRegisterTextLayer(pageLayout.page_number, entry);
          } else {
            setTextLayerEntry(undefined);
            onRegisterTextLayer(pageLayout.page_number, null);
          }
        } catch (err) {
          if (cancelled) return;
          const name = err && typeof err === "object" && "name" in err ? String((err as { name: string }).name) : "";
          if (name === "RenderingCancelledException" || name === "AbortException") return;
          setRenderError(err instanceof Error ? err.message : "页面渲染失败");
        }
      })();

      return () => {
        cancelled = true;
        try {
          renderTask?.cancel();
        } catch {
          // ignore cancel error
        }
        try {
          textLayerInstance?.cancel();
        } catch {
          // ignore
        }
        if (textLayerRef.current) {
          textLayerRef.current.replaceChildren();
        }
        if (canvasRef.current) {
          canvasRef.current.width = 0;
          canvasRef.current.height = 0;
        }
        onRegisterTextLayer(pageLayout.page_number, null);
        setTextLayerEntry(undefined);
        loadedPage?.cleanup();
      };
    }, [mounted, pdfDoc, pageLayout.page_number, pageLayout.has_text_layer, scale, uu, isBandV2, onRegisterTextLayer]);

    // Region drawing capture (explicit region tool, Alt+drag, or textless scanned page)
    const allowBoxDraw = regionModeActive || !pageLayout.has_text_layer;

    const handleCapturePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || !viewport || !slotRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      const box = slotRef.current.getBoundingClientRect();
      const startX = Math.max(0, Math.min(box.width, e.clientX - box.left));
      const startY = Math.max(0, Math.min(box.height, e.clientY - box.top));
      let curRect: RectBox = { left: startX, top: startY, width: 0, height: 0 };
      let cancelledByEsc = false;

      const onKey = (ev: KeyboardEvent) => {
        if (ev.key === "Escape") {
          cancelledByEsc = true;
          setDrawDraft(null);
          cleanup();
        }
      };
      const onMove = (ev: PointerEvent) => {
        const x = Math.max(0, Math.min(box.width, ev.clientX - box.left));
        const y = Math.max(0, Math.min(box.height, ev.clientY - box.top));
        curRect = {
          left: Math.min(startX, x),
          top: Math.min(startY, y),
          width: Math.abs(x - startX),
          height: Math.abs(y - startY),
        };
        setDrawDraft(curRect);
      };
      const cleanup = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("keydown", onKey);
      };
      const onUp = () => {
        cleanup();
        setDrawDraft(null);
        if (cancelledByEsc || curRect.width < 8 || curRect.height < 8) return;
        const rect_pt = viewportRectToPdfRect(curRect, pageLayout, viewport);
        const target: PdfRegionTarget = {
          kind: "pdf_region",
          block_id: pageLayout.block_id,
          page_number: pageLayout.page_number,
          rect_pt,
          raw_sha256: rawSha256,
        };
        const anchorRect = new DOMRect(
          box.left + curRect.left,
          box.top + curRect.top,
          curRect.width,
          curRect.height,
        );
        onFinishRegionDraw(target, anchorRect);
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("keydown", onKey);
    };

    const startRegionResize = (
      e: React.PointerEvent<HTMLSpanElement>,
      q: AnchoredQuotationDto,
      initialRect: RectBox,
    ) => {
      if (e.button !== 0 || !viewport || !slotRef.current || q.target.kind !== "pdf_region") return;
      e.preventDefault();
      e.stopPropagation();
      const target = q.target;
      const box = slotRef.current.getBoundingClientRect();
      const startX = e.clientX;
      const startY = e.clientY;
      let latest = initialRect;

      const onMove = (ev: PointerEvent) => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        latest = {
          left: initialRect.left,
          top: initialRect.top,
          width: Math.max(12, Math.min(box.width - initialRect.left, initialRect.width + dx)),
          height: Math.max(12, Math.min(box.height - initialRect.top, initialRect.height + dy)),
        };
        setResizingRegion({ qid: q.quotation_id, rect: latest });
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        setResizingRegion(null);
        if (
          Math.abs(latest.width - initialRect.width) < 3 &&
          Math.abs(latest.height - initialRect.height) < 3
        ) {
          return;
        }
        const rect_pt = viewportRectToPdfRect(latest, pageLayout, viewport);
        void onUpdateRegionTarget(q.quotation_id, { ...target, rect_pt });
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    };

    const activeViewport = viewport;

    return (
      <div
        ref={slotRef}
        className="pdf-page-slot"
        data-pdf-page={pageLayout.page_number}
        data-testid={`pdf-page-${pageLayout.page_number}`}
        style={{
          width: cssWidth,
          height: cssHeight,
          ["--total-scale-factor" as string]: activeViewport ? String(activeViewport.scale) : String(scale * uu),
          ["--scale-round-x" as string]: "1px",
          ["--scale-round-y" as string]: "1px",
        }}
      >
        <span className="pdf-page-badge">p.{pageLayout.page_number}</span>
        {!pageLayout.has_text_layer && (
          <span className="pdf-page-scan-tag" title="本页无可选文字层，可直接框选区域标注">
            扫描页 · 可框选
          </span>
        )}

        {/* Layer 1: DPR Canvas */}
        <canvas ref={canvasRef} className="pdf-page-canvas" />

        {/* Layer 2: PDF.js TextLayer */}
        <div
          ref={textLayerRef}
          className="textLayer pdf-page-textlayer"
          data-testid={`pdf-textlayer-${pageLayout.page_number}`}
        />

        {/* Layer 3: Sibling Highlight & pdf_region Overlay (pointer-events: none wrapper) */}
        <div className="pdf-page-overlay" data-testid={`pdf-overlay-${pageLayout.page_number}`}>
          {activeViewport &&
            pageTextAnnotations.map(({ quotation, segments, isFinalPage }) => {
              const qid = quotation.quotation_id;
              const meta = quotationMetaMap.get(qid);
              const primaryColor = meta?.codes[0]?.color || "#c48a3a";
              const isActive = activeQuotationId === qid;
              const coding = codingByQuotation.get(qid);
              const dimmed = Boolean(
                filterCodeId && (!coding || !coding.code_ids.includes(filterCodeId)),
              );
              const allRects = segments.flatMap((seg) =>
                computeSegmentRects(pageLayout, seg.start_offset, seg.end_offset, activeViewport, textLayerEntry),
              );
              if (allRects.length === 0) return null;
              const lastRect = allRects[allRects.length - 1];
              return (
                <React.Fragment key={`hl-${qid}`}>
                  {allRects.map((r, rIdx) => (
                    <div
                      key={`hl-${qid}-${rIdx}`}
                      className={`pdf-hl-rect${isActive ? " active" : ""}${dimmed ? " dimmed" : ""}${
                        dragHoverKey === `hl:${qid}` ? " drop-code-hover" : ""
                      }`}
                      data-testid={`pdf-hl-${qid}`}
                      style={{
                        left: r.left,
                        top: r.top,
                        width: r.width,
                        height: r.height,
                        background: hexToSoftBg(primaryColor, isActive ? 0.34 : 0.22),
                        borderBottomColor: hexToSoftBg(primaryColor, 0.7),
                      }}
                      title={
                        (meta?.codes.map((c) => c.name).join(" / ") || "仅 Memo") +
                        (meta?.memo ? `\nMemo: ${meta.memo.slice(0, 80)}` : "")
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        onClickQuotation(qid, [qid], e.currentTarget.getBoundingClientRect());
                      }}
                      onDragOver={(e) => {
                        if (!isCodeDragEvent(e)) return;
                        e.preventDefault();
                        e.stopPropagation();
                        e.dataTransfer.dropEffect = e.altKey || e.shiftKey ? "move" : "copy";
                        setDragHoverKey(`hl:${qid}`);
                      }}
                      onDragLeave={() => {
                        if (dragHoverKey === `hl:${qid}`) setDragHoverKey(null);
                      }}
                      onDrop={(e) => {
                        const codeId = readDraggedCodeId(e);
                        if (!codeId) return;
                        e.preventDefault();
                        e.stopPropagation();
                        setDragHoverKey(null);
                        const mode: CodeDropMode = e.shiftKey ? "remove" : e.altKey ? "replace" : "append";
                        onDropCodeOnQuotation(qid, codeId, mode);
                      }}
                    />
                  ))}
                  {isFinalPage && codeLabelMode !== "none" && meta && meta.codes.length > 0 && (
                    <div
                      className="pdf-hl-badges"
                      style={{
                        left: Math.min(cssWidth - 40, lastRect.left + lastRect.width + 3),
                        top: Math.max(0, lastRect.top - 2),
                      }}
                    >
                      {meta.codes.map((c) => (
                        <span
                          key={`pdf-badge-${qid}-${c.id}`}
                          className={`code-inline-badge${
                            dragHoverKey === `badge:${qid}:${c.id}` ? " drop-code-replace" : ""
                          }`}
                          data-code-badge="1"
                          data-code-id={c.id}
                          style={{
                            background: hexToSoftBg(c.color, 0.16),
                            color: c.color,
                            borderColor: hexToSoftBg(c.color, 0.4),
                          }}
                          title={`编码：${c.name}（点击编辑 · 拖入码到此徽章替换）`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onClickQuotationBadge(qid, e.currentTarget.getBoundingClientRect());
                          }}
                          onDragOver={(e) => {
                            if (!isCodeDragEvent(e)) return;
                            e.preventDefault();
                            e.stopPropagation();
                            e.dataTransfer.dropEffect = "move";
                            setDragHoverKey(`badge:${qid}:${c.id}`);
                          }}
                          onDragLeave={() => {
                            if (dragHoverKey === `badge:${qid}:${c.id}`) setDragHoverKey(null);
                          }}
                          onDrop={(e) => {
                            const codeId = readDraggedCodeId(e);
                            if (!codeId) return;
                            e.preventDefault();
                            e.stopPropagation();
                            setDragHoverKey(null);
                            onDropCodeOnQuotation(
                              qid,
                              codeId,
                              e.shiftKey ? "remove" : "replace",
                              e.shiftKey ? undefined : c.id,
                            );
                          }}
                        >
                          {codeLabelMode === "short" ? shortCodeLabel(c.name) : c.name}
                        </span>
                      ))}
                    </div>
                  )}
                </React.Fragment>
              );
            })}

          {/* Pending text selection preview */}
          {activeViewport &&
            pendingPageSegments.flatMap((seg, sIdx) =>
              computeSegmentRects(pageLayout, seg.start_offset, seg.end_offset, activeViewport, textLayerEntry).map(
                (r, rIdx) => (
                  <div
                    key={`pending-seg-${sIdx}-${rIdx}`}
                    className="pdf-hl-rect pending"
                    style={{ left: r.left, top: r.top, width: r.width, height: r.height }}
                  />
                ),
              ),
            )}

          {/* Region Highlights (pdf_region) */}
          {activeViewport &&
            pageRegionAnnotations.map((q) => {
              if (q.target.kind !== "pdf_region") return null;
              const qid = q.quotation_id;
              const meta = quotationMetaMap.get(qid);
              const primaryColor = meta?.codes[0]?.color || "#466a94";
              const isActive = activeQuotationId === qid;
              const coding = codingByQuotation.get(qid);
              const dimmed = Boolean(
                filterCodeId && (!coding || !coding.code_ids.includes(filterCodeId)),
              );
              const baseRect = pdfBoxToViewportRect(q.target.rect_pt, pageLayout, activeViewport);
              const rect = resizingRegion?.qid === qid ? resizingRegion.rect : baseRect;
              const unanchored = q.fields?.migration_needs_reanchor === true;

              return (
                <div
                  key={`reg-${qid}`}
                  className={`pdf-region-box${isActive ? " active" : ""}${dimmed ? " dimmed" : ""}${
                    unanchored ? " unanchored" : ""
                  }${dragHoverKey === `reg:${qid}` ? " drop-code-hover" : ""}`}
                  data-testid={`pdf-region-${qid}`}
                  style={{
                    left: rect.left,
                    top: rect.top,
                    width: rect.width,
                    height: rect.height,
                    borderColor: primaryColor,
                    background: hexToSoftBg(primaryColor, isActive ? 0.18 : 0.1),
                  }}
                  title={
                    (q.target.excerpt || `区域 p.${q.target.page_number}`) +
                    (meta?.memo ? `\nMemo: ${meta.memo.slice(0, 80)}` : "")
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    onClickQuotation(qid, [qid], e.currentTarget.getBoundingClientRect());
                  }}
                  onDragOver={(e) => {
                    if (!isCodeDragEvent(e)) return;
                    e.preventDefault();
                    e.stopPropagation();
                    e.dataTransfer.dropEffect = e.altKey || e.shiftKey ? "move" : "copy";
                    setDragHoverKey(`reg:${qid}`);
                  }}
                  onDragLeave={() => {
                    if (dragHoverKey === `reg:${qid}`) setDragHoverKey(null);
                  }}
                  onDrop={(e) => {
                    const codeId = readDraggedCodeId(e);
                    if (!codeId) return;
                    e.preventDefault();
                    e.stopPropagation();
                    setDragHoverKey(null);
                    const mode: CodeDropMode = e.shiftKey ? "remove" : e.altKey ? "replace" : "append";
                    onDropCodeOnQuotation(qid, codeId, mode);
                  }}
                >
                  <div className="pdf-region-tags">
                    {meta && meta.codes.length > 0 ? (
                      meta.codes.map((c) => (
                        <span
                          key={`reg-b-${qid}-${c.id}`}
                          className="code-inline-badge"
                          style={{
                            background: hexToSoftBg(c.color, 0.9),
                            color: "#fff",
                            borderColor: c.color,
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            onClickQuotationBadge(qid, e.currentTarget.getBoundingClientRect());
                          }}
                        >
                          {codeLabelMode === "full" ? c.name : shortCodeLabel(c.name)}
                        </span>
                      ))
                    ) : (
                      <span
                        className="code-inline-badge"
                        style={{ background: "rgba(70,106,148,0.88)", color: "#fff", borderColor: "#466a94" }}
                        onClick={(e) => {
                          e.stopPropagation();
                          onClickQuotationBadge(qid, e.currentTarget.getBoundingClientRect());
                        }}
                      >
                        区域 Memo
                      </span>
                    )}
                  </div>
                  <span
                    className="pdf-region-resize-handle"
                    title="拖动调整区域大小"
                    onPointerDown={(e) => startRegionResize(e, q, baseRect)}
                  />
                </div>
              );
            })}

          {/* Pending region selection preview */}
          {activeViewport && pendingPageRegion && (() => {
            const r = pdfBoxToViewportRect(pendingPageRegion.rect_pt, pageLayout, activeViewport);
            return (
              <div
                className="pdf-region-box pending"
                style={{ left: r.left, top: r.top, width: r.width, height: r.height }}
              />
            );
          })()}

          {/* Active box draw draft */}
          {drawDraft && (
            <div
              className="pdf-region-draft"
              style={{
                left: drawDraft.left,
                top: drawDraft.top,
                width: drawDraft.width,
                height: drawDraft.height,
              }}
            />
          )}
        </div>

        {/* Layer 4: Region Selection Capture Layer */}
        {allowBoxDraw && activeViewport && (
          <div
            className="pdf-region-capture"
            data-testid={`pdf-region-capture-${pageLayout.page_number}`}
            onPointerDown={handleCapturePointerDown}
          />
        )}

        {!mounted && <div className="pdf-page-placeholder">第 {pageLayout.page_number} 页</div>}
        {renderError && <div className="pdf-page-err">{renderError}</div>}
      </div>
    );
  },
);

PdfPageSlot.displayName = "PdfPageSlot";

/* ==================== MAIN PDF ORIGINAL READER ==================== */

export const PdfOriginalReader: React.FC<PdfOriginalReaderProps> = ({
  projectSlug,
  sourceId,
  meta,
  blocks,
  quotations,
  codings,
  codeMap: _codeMap,
  quotationMetaMap,
  activeQuotationId,
  pendingTarget,
  codeLabelMode,
  filterCodeId,
  jumpRequest,
  onFocusPage,
  onOutlineLoaded,
  onSelectTarget,
  onClickQuotation,
  onClickQuotationBadge,
  onDropCodeOnQuotation,
  onUpdateRegionTarget,
  onSwitchToTextView,
  onUpgradeCanonical,
  upgradingCanonical = false,
  onToast,
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pageElsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const textLayersRef = useRef<Map<number, TextLayerRegistryEntry>>(new Map());
  const docSeqRef = useRef(0);

  const [layout, setLayout] = useState<PdfLayout | null>(null);
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "unavailable">("loading");
  const [loadError, setLoadError] = useState<string | null>(null);

  const [scale, setScale] = useState<number>(1.15);
  const [fitWidthApplied, setFitWidthApplied] = useState(false);
  const [toolMode, setToolMode] = useState<"text" | "region">("text");
  const [altPressed, setAltPressed] = useState(false);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [visiblePages, setVisiblePages] = useState<Set<number>>(new Set([1, 2]));
  const [pinnedSelectionPages, setPinnedSelectionPages] = useState<Set<number>>(new Set());

  const blockMap = useMemo(() => new Map(blocks.map((b) => [b.block_id, b])), [blocks]);
  const codingByQuotation = useMemo(
    () => new Map(codings.map((c) => [c.quotation_id, c])),
    [codings],
  );

  // Track Alt modifier for instant box-selection without leaving text mode
  useEffect(() => {
    const onDown = (e: KeyboardEvent) => {
      if (e.key === "Alt") setAltPressed(true);
      if (e.key === "Escape" && toolMode === "region") setToolMode("text");
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.key === "Alt") setAltPressed(false);
    };
    const onBlur = () => setAltPressed(false);
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [toolMode]);

  // Load PdfLayout + PDF.js document (with clean destroy on source switch)
  useEffect(() => {
    const seq = ++docSeqRef.current;
    let cancelled = false;
    let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
    let loadedDoc: pdfjsLib.PDFDocumentProxy | null = null;

    setLoadState("loading");
    setLoadError(null);
    setLayout(null);
    setPdfDoc(null);
    setFitWidthApplied(false);
    setCurrentPage(1);
    setVisiblePages(new Set([1, 2]));
    onOutlineLoaded([]);

    (async () => {
      try {
        const lay = await api.getSourcePdfLayout(projectSlug, sourceId);
        if (cancelled || docSeqRef.current !== seq) return;
        setLayout(lay);

        const url = api.sourceOriginalUrl(projectSlug, sourceId);
        loadingTask = pdfjsLib.getDocument({
          url,
          cMapUrl: "/pdfjs/cmaps/",
          cMapPacked: true,
          standardFontDataUrl: "/pdfjs/standard_fonts/",
          wasmUrl: "/pdfjs/wasm/",
          iccUrl: "/pdfjs/iccs/",
          disableRange: false,
          disableStream: false,
          verbosity: 0,
        });
        const doc = await loadingTask.promise;
        if (cancelled || docSeqRef.current !== seq) {
          void loadingTask.destroy();
          return;
        }
        loadedDoc = doc;
        setPdfDoc(doc);
        setLoadState("ready");

        // Lazy outline load (guarded by seq)
        try {
          const rawOutline = await doc.getOutline();
          if (cancelled || docSeqRef.current !== seq) return;
          const resolved = await resolveOutlineTree(doc, rawOutline);
          if (!cancelled && docSeqRef.current === seq) {
            onOutlineLoaded(resolved);
          }
        } catch {
          // Outline optional
        }
      } catch (err) {
        if (cancelled || docSeqRef.current !== seq) return;
        setLoadState("unavailable");
        setLoadError(err instanceof Error ? err.message : "原件 PDF 加载失败");
      }
    })();

    return () => {
      cancelled = true;
      textLayersRef.current.clear();
      if (loadingTask) {
        void loadingTask.destroy();
      } else if (loadedDoc) {
        void loadedDoc.cleanup();
      }
    };
  }, [projectSlug, sourceId, onOutlineLoaded]);

  // Fit-width initial scale once layout + scroll container are measured
  const applyFitWidth = useCallback(() => {
    const el = scrollRef.current;
    const firstPage = layout?.pages[0];
    if (!el || !firstPage) return;
    const avail = Math.max(360, el.clientWidth - 48);
    const pageW = firstPage.rotation % 180 !== 0 ? firstPage.height_pt : firstPage.width_pt;
    if (pageW > 0) {
      const next = Math.max(0.6, Math.min(1.55, Math.round((avail / pageW) * 100) / 100));
      setScale(next);
    }
  }, [layout]);

  useEffect(() => {
    if (layout && !fitWidthApplied) {
      applyFitWidth();
      setFitWidthApplied(true);
    }
  }, [layout, fitWidthApplied, applyFitWidth]);

  // Observe visible pages inside scroll container
  useEffect(() => {
    const root = scrollRef.current;
    if (!root || !layout || layout.pages.length === 0) return;

    const visibleSet = new Set<number>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const num = Number((entry.target as HTMLElement).dataset.pdfPage);
          if (!Number.isFinite(num)) continue;
          if (entry.isIntersecting) visibleSet.add(num);
          else visibleSet.delete(num);
        }
        if (visibleSet.size > 0) {
          const sorted = Array.from(visibleSet).sort((a, b) => a - b);
          setVisiblePages(new Set(sorted));
          setCurrentPage(sorted[0]);
          onFocusPage(sorted[0]);
        }
      },
      { root, rootMargin: "320px 0px 320px 0px", threshold: 0.01 },
    );

    for (const el of pageElsRef.current.values()) {
      io.observe(el);
    }
    return () => io.disconnect();
  }, [layout, scale, onFocusPage]);

  // Pixel-budget mounted page selection
  const mountedPages = useMemo(() => {
    if (!layout) return new Set<number>();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const center = currentPage;
    const priority = new Set<number>([...visiblePages, ...pinnedSelectionPages, center]);
    const candidates = layout.pages
      .map((p) => {
        const rotated = p.rotation % 180 !== 0;
        const w = (rotated ? p.height_pt : p.width_pt) * scale * dpr;
        const h = (rotated ? p.width_pt : p.height_pt) * scale * dpr;
        return {
          page_number: p.page_number,
          pixels: Math.max(1, w * h),
          dist: Math.abs(p.page_number - center),
          mustKeep: priority.has(p.page_number),
        };
      })
      .sort((a, b) => {
        if (a.mustKeep !== b.mustKeep) return a.mustKeep ? -1 : 1;
        return a.dist - b.dist;
      });

    const keep = new Set<number>();
    let budgetUsed = 0;
    for (const c of candidates) {
      if (c.mustKeep && keep.size < 6) {
        keep.add(c.page_number);
        budgetUsed += c.pixels;
      } else if (c.dist <= 2 && budgetUsed + c.pixels <= MAX_CANVAS_PIXEL_BUDGET) {
        keep.add(c.page_number);
        budgetUsed += c.pixels;
      }
    }
    if (keep.size === 0 && layout.pages.length > 0) {
      keep.add(layout.pages[0].page_number);
    }
    return keep;
  }, [layout, visiblePages, pinnedSelectionPages, currentPage, scale]);

  // Group quotations by page block_id
  const { textAnnsByPage, regionAnnsByPage } = useMemo(() => {
    const tMap = new Map<
      string,
      Array<{
        quotation: AnchoredQuotationDto;
        segments: Array<{ start_offset: number; end_offset: number }>;
        isFinalPage: boolean;
      }>
    >();
    const rMap = new Map<string, AnchoredQuotationDto[]>();

    for (const q of quotations) {
      if (q.target.kind === "pdf_region") {
        const arr = rMap.get(q.target.block_id);
        if (arr) arr.push(q);
        else rMap.set(q.target.block_id, [q]);
        continue;
      }
      const located = q.evidence?.located_segments ?? [];
      if (located.length === 0) continue;
      const byBlock = new Map<string, Array<{ start_offset: number; end_offset: number }>>();
      for (const seg of located) {
        const arr = byBlock.get(seg.block_id);
        if (arr) arr.push({ start_offset: seg.start_offset, end_offset: seg.end_offset });
        else byBlock.set(seg.block_id, [{ start_offset: seg.start_offset, end_offset: seg.end_offset }]);
      }
      const lastBlockId = located[located.length - 1].block_id;
      for (const [bid, segs] of byBlock.entries()) {
        const arr = tMap.get(bid);
        const item = { quotation: q, segments: segs, isFinalPage: bid === lastBlockId };
        if (arr) arr.push(item);
        else tMap.set(bid, [item]);
      }
    }
    return { textAnnsByPage: tMap, regionAnnsByPage: rMap };
  }, [quotations]);

  // Pending selection projection per page
  const pendingByPage = useMemo(() => {
    const segsByBlock = new Map<string, Array<{ start_offset: number; end_offset: number }>>();
    const regByBlock = new Map<string, PdfRegionTarget>();
    if (!pendingTarget) return { segsByBlock, regByBlock };
    if (pendingTarget.kind === "pdf_region") {
      regByBlock.set(pendingTarget.block_id, pendingTarget);
      return { segsByBlock, regByBlock };
    }
    const spans =
      pendingTarget.kind === "text_span" ? [pendingTarget] : pendingTarget.segments;
    for (const sp of spans) {
      const blk = blockMap.get(sp.block_id);
      if (!blk) continue;
      const hit = reanchorBlockSpan(blk, sp);
      if (!hit.matched) continue;
      const arr = segsByBlock.get(sp.block_id);
      if (arr) arr.push({ start_offset: hit.start_offset, end_offset: hit.end_offset });
      else segsByBlock.set(sp.block_id, [{ start_offset: hit.start_offset, end_offset: hit.end_offset }]);
    }
    return { segsByBlock, regByBlock };
  }, [pendingTarget, blockMap]);

  // Jump-to-page / quotation with two-axis (vertical + horizontal) centering and generation guard
  const scrollToPage = useCallback(
    (pageNum: number, opts?: { destTop?: number | null; destLeft?: number | null; quotationId?: string }) => {
      const container = scrollRef.current;
      const pageEl = pageElsRef.current.get(pageNum);
      if (!container || !pageEl || !layout) return;
      const pageLayout = layout.pages.find((p) => p.page_number === pageNum);
      setCurrentPage(pageNum);
      setVisiblePages((prev) => new Set([...prev, pageNum]));
      onFocusPage(pageNum);

      // Coarse vertical jump first
      const cRect = container.getBoundingClientRect();
      const pRect = pageEl.getBoundingClientRect();
      let targetTop = container.scrollTop + (pRect.top - cRect.top) - 16;
      let targetLeft = container.scrollLeft;

      // Refine with quotation box or PDF outline XYZ destination
      if (pageLayout) {
        const uu = getPageUserUnit(pageLayout);
        const vb = getPageViewBox(pageLayout);
        const pageWidthPx = pRect.width;
        const pageHeightPx = pRect.height;

        if (opts?.quotationId) {
          const q = quotations.find((item) => item.quotation_id === opts.quotationId);
          if (q?.target.kind === "pdf_region" && q.target.page_number === pageNum) {
            const xNorm = q.target.rect_pt.x / Math.max(1, pageLayout.width_pt);
            const yFromTop =
              1 - (q.target.rect_pt.y + q.target.rect_pt.height) / Math.max(1, pageLayout.height_pt);
            targetTop =
              container.scrollTop + (pRect.top - cRect.top) + yFromTop * pageHeightPx - cRect.height * 0.25;
            targetLeft =
              container.scrollLeft + (pRect.left - cRect.left) + xNorm * pageWidthPx - cRect.width * 0.25;
          } else if (q?.evidence?.located_segments.length) {
            const seg =
              q.evidence.located_segments.find((s) => s.block_id === pageLayout.block_id) ??
              q.evidence.located_segments[0];
            const firstRun = pageLayout.runs.find(
              (r) => r.end_offset > seg.start_offset && r.start_offset < seg.end_offset,
            );
            if (firstRun) {
              const xNorm = firstRun.x_pt / Math.max(1, pageLayout.width_pt);
              const yFromTop =
                1 - (firstRun.y_pt + firstRun.height_pt) / Math.max(1, pageLayout.height_pt);
              targetTop =
                container.scrollTop + (pRect.top - cRect.top) + yFromTop * pageHeightPx - cRect.height * 0.28;
              targetLeft =
                container.scrollLeft + (pRect.left - cRect.left) + xNorm * pageWidthPx - cRect.width * 0.28;
            }
          }
        } else if (typeof opts?.destTop === "number") {
          const yFromTop = 1 - ((opts.destTop - vb[1]) * uu) / Math.max(1, pageLayout.height_pt);
          targetTop =
            container.scrollTop + (pRect.top - cRect.top) + Math.max(0, yFromTop) * pageHeightPx - 20;
          if (typeof opts.destLeft === "number") {
            const xNorm = ((opts.destLeft - vb[0]) * uu) / Math.max(1, pageLayout.width_pt);
            targetLeft =
              container.scrollLeft + (pRect.left - cRect.left) + Math.max(0, xNorm) * pageWidthPx - 24;
          }
        }
      }

      container.scrollTo({
        top: Math.max(0, targetTop),
        left: Math.max(0, targetLeft),
        behavior: "smooth",
      });
    },
    [layout, quotations, onFocusPage],
  );

  // React to incoming jump requests (outline click, memo jump, right rail click)
  useEffect(() => {
    if (!jumpRequest || !layout) return;
    let targetPage = jumpRequest.pageNumber;
    if (!targetPage && jumpRequest.quotationId) {
      const q = quotations.find((item) => item.quotation_id === jumpRequest.quotationId);
      if (q) {
        if (q.target.kind === "pdf_region") {
          targetPage = q.target.page_number;
        } else if (q.target.kind === "block_range") {
          const startBlock = q.target.start_block_id;
          targetPage = layout.pages.find((p) => p.block_id === startBlock)?.page_number;
        } else if (q.evidence?.located_segments.length) {
          const bid = q.evidence.located_segments[0].block_id;
          targetPage = layout.pages.find((p) => p.block_id === bid)?.page_number;
        }
      }
    }
    if (!targetPage) return;
    scrollToPage(targetPage, {
      quotationId: jumpRequest.quotationId,
      destTop: jumpRequest.destTop,
      destLeft: jumpRequest.destLeft,
    });
  }, [jumpRequest, layout, quotations, scrollToPage]);

  const handleRegisterTextLayer = useCallback(
    (pageNum: number, entry: TextLayerRegistryEntry | null) => {
      if (entry) textLayersRef.current.set(pageNum, entry);
      else textLayersRef.current.delete(pageNum);
    },
    [],
  );

  const handleRegisterPageEl = useCallback((pageNum: number, el: HTMLDivElement | null) => {
    if (el) pageElsRef.current.set(pageNum, el);
    else pageElsRef.current.delete(pageNum);
  }, []);

  // Mouseup text selection handler across mounted PDF pages
  const handleMouseUp = useCallback(() => {
    if (toolMode === "region" || altPressed || !layout) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.toString().trim() || sel.rangeCount === 0) {
      setPinnedSelectionPages(new Set());
      return;
    }
    const range = sel.getRangeAt(0);
    if (!scrollRef.current?.contains(range.commonAncestorContainer)) return;

    const allRanges: CanonicalRange[] = [];
    const seams: Array<CanonicalRange & { bridgeable: boolean }> = [];
    const touchedPages = new Set<number>();

    for (const page of layout.pages) {
      const entry = textLayersRef.current.get(page.page_number);
      const blk = blockMap.get(page.block_id);
      if (!entry || !blk) continue;
      if (!range.intersectsNode(entry.container)) continue;
      touchedPages.add(page.page_number);
      const pageRanges = mapRangeOnPageToCanonical(range, page, blk, entry);
      if (pageRanges.length > 0) {
        allRanges.push(...pageRanges);
        if (isPageV2(page)) {
          for (const syn of page.synthetic) {
            seams.push({
              block_id: page.block_id,
              start_offset: syn.start_offset,
              end_offset: syn.end_offset,
              bridgeable: true,
            });
          }
        }
      }
    }

    setPinnedSelectionPages(touchedPages);
    if (allRanges.length === 0) return;

    try {
      const target = selectionTarget(blocks, allRanges, seams);
      const rect = range.getBoundingClientRect();
      onSelectTarget(target, rect);
    } catch {
      // Fallback: build directly if selectionTarget rejects ambiguous repeated substring
      const first = allRanges[0];
      const blk = blockMap.get(first.block_id);
      if (!blk) return;
      if (allRanges.length === 1) {
        onSelectTarget(
          buildTextSpanAnchor(blk.content, first.start_offset, first.end_offset, first.block_id),
          range.getBoundingClientRect(),
        );
      } else {
        const segments = allRanges
          .map((r) => {
            const b = blockMap.get(r.block_id);
            return b ? buildTextSpanAnchor(b.content, r.start_offset, r.end_offset, r.block_id) : null;
          })
          .filter((s): s is TextSpanTarget => Boolean(s));
        if (segments.length > 0) {
          onSelectTarget(
            segments.length === 1 ? segments[0] : { kind: "multi_span", segments },
            range.getBoundingClientRect(),
          );
        }
      }
    }
  }, [toolMode, altPressed, layout, blockMap, blocks, onSelectTarget]);

  const isBandV2 = layout?.version === 2 && layout.canonical_version === "band-v2";
  const isLegacyPdf = meta.canonical_version !== "band-v2";
  const pageCount = layout?.page_count ?? blocks.length;

  return (
    <div className="pdf-reader-shell" data-testid="pdf-original-reader">
      {/* Compact Retro PDF Toolbar */}
      <div className="pdf-toolbar" data-testid="pdf-toolbar">
        <div className="pdf-tb-grp">
          <button
            type="button"
            className="flat-btn"
            disabled={currentPage <= 1}
            onClick={() => scrollToPage(Math.max(1, currentPage - 1))}
            title="上一页"
          >
            ‹
          </button>
          <span className="pdf-tb-page" data-testid="pdf-page-indicator">
            p.{currentPage} / {pageCount}
          </span>
          <button
            type="button"
            className="flat-btn"
            disabled={currentPage >= pageCount}
            onClick={() => scrollToPage(Math.min(pageCount, currentPage + 1))}
            title="下一页"
          >
            ›
          </button>
        </div>

        <div className="pdf-tb-grp">
          <button
            type="button"
            className="flat-btn"
            onClick={() => setScale((s) => Math.max(0.55, Math.round((s - 0.15) * 100) / 100))}
            title="缩小"
          >
            −
          </button>
          <button
            type="button"
            className="flat-btn"
            onClick={applyFitWidth}
            title="适合窗口宽度"
          >
            {Math.round(scale * 100)}%
          </button>
          <button
            type="button"
            className="flat-btn"
            onClick={() => setScale((s) => Math.min(2.6, Math.round((s + 0.15) * 100) / 100))}
            title="放大"
          >
            +
          </button>
        </div>

        <div className="pdf-tb-grp">
          <button
            type="button"
            className={`flat-btn${toolMode === "text" && !altPressed ? " primary" : ""}`}
            data-testid="pdf-tool-text"
            onClick={() => setToolMode("text")}
            title="划选原文文字标注（随时按住 Alt 拖动也可直接框选区域）"
          >
            划文字
          </button>
          <button
            type="button"
            className={`flat-btn${toolMode === "region" || altPressed ? " primary" : ""}`}
            data-testid="pdf-tool-region"
            onClick={() => setToolMode((m) => (m === "region" ? "text" : "region"))}
            title="在原页上框选图/表/公式/扫描页区域（快捷键：按住 Alt 拖拽，Esc 退出）"
          >
            框选区域
          </button>
        </div>

        <div className="pdf-tb-grp pdf-tb-right">
          {isLegacyPdf && onUpgradeCanonical && (
            <button
              type="button"
              className="flat-btn"
              data-testid="pdf-upgrade-canonical-btn"
              disabled={upgradingCanonical}
              onClick={() => void onUpgradeCanonical()}
              title="使用 band-v2 双栏读序从归档原件升级正文并自动迁移已有标注（自动保存回滚快照）"
            >
              {upgradingCanonical ? "升级中…" : "升级双栏读序"}
            </button>
          )}
          <button
            type="button"
            className="flat-btn"
            data-testid="pdf-switch-text-btn"
            onClick={onSwitchToTextView}
            title="切换到文本流视图"
          >
            切到文本流
          </button>
        </div>
      </div>

      {/* Main Scroll Viewport */}
      {loadState === "unavailable" ? (
        <div className="pdf-unavailable-box" data-testid="pdf-unavailable-box">
          <div className="pdf-unavail-title">无法加载 PDF 原页视图</div>
          <div className="pdf-unavail-msg">{loadError || "归档原件缺失或版本校验未通过"}</div>
          <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
            <button type="button" className="flat-btn primary" onClick={onSwitchToTextView}>
              切到文本流视图继续查看标注
            </button>
          </div>
        </div>
      ) : (
        <div
          ref={scrollRef}
          className={`pdf-scroll-stage${toolMode === "region" || altPressed ? " region-mode" : ""}`}
          data-testid="pdf-scroll-stage"
          onMouseUp={handleMouseUp}
          onClick={() => {
            // Clicking empty canvas clears transient selection banner handled by App
          }}
        >
          {loadState === "loading" && !layout && (
            <div className="pdf-loading-hint">正在加载 PDF 原页与布局索引…</div>
          )}
          {layout && (
            <div className="pdf-pages-column" style={{ gap: PAGE_GAP }}>
              {layout.pages.map((page) => (
                <PdfPageSlot
                  key={`${sourceId}-p-${page.page_number}`}
                  pdfDoc={pdfDoc}
                  pageLayout={page}
                  rawSha256={layout.raw_sha256}
                  isBandV2={isBandV2}
                  scale={scale}
                  mounted={mountedPages.has(page.page_number)}
                  regionModeActive={toolMode === "region" || altPressed}
                  pageTextAnnotations={textAnnsByPage.get(page.block_id) ?? []}
                  pageRegionAnnotations={regionAnnsByPage.get(page.block_id) ?? []}
                  pendingPageSegments={pendingByPage.segsByBlock.get(page.block_id) ?? []}
                  pendingPageRegion={pendingByPage.regByBlock.get(page.block_id) ?? null}
                  activeQuotationId={activeQuotationId}
                  codeLabelMode={codeLabelMode}
                  quotationMetaMap={quotationMetaMap}
                  filterCodeId={filterCodeId}
                  codingByQuotation={codingByQuotation}
                  onRegisterTextLayer={handleRegisterTextLayer}
                  onRegisterPageEl={handleRegisterPageEl}
                  onClickQuotation={onClickQuotation}
                  onClickQuotationBadge={onClickQuotationBadge}
                  onDropCodeOnQuotation={onDropCodeOnQuotation}
                  onFinishRegionDraw={(target, rect) => {
                    onSelectTarget(target, rect);
                    if (toolMode === "region") {
                      onToast(`已框选第 ${target.page_number} 页区域，可直接输入 Memo 或添加编码`);
                    }
                  }}
                  onUpdateRegionTarget={onUpdateRegionTarget}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
