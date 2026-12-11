import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { statSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import type { NormalizedBlock, PdfPageLayout, PdfTextRun } from "@tracecraft/core";
import type { HarnessAdapter } from "./index.js";
import { documentAdapterName, documentBlock } from "./documents.js";

interface PositionedRun {
  text: string;
  box: Omit<PdfTextRun, "start_offset" | "end_offset">;
  left: number;
  right: number;
  baseline: number;
  height: number;
}

function readingOrder(runs: PositionedRun[], pageWidth: number): PositionedRun[][] {
  const rows: PositionedRun[][] = [];
  for (const run of runs.sort((a, b) => a.baseline - b.baseline || a.left - b.left)) {
    const row = rows.at(-1);
    if (row && Math.abs(row[0].baseline - run.baseline) <= Math.max(2, Math.min(row[0].height, run.height) * 0.35)) {
      row.push(run);
    } else {
      rows.push([run]);
    }
  }
  const gutters: number[] = [];
  const minGap = Math.max(12, pageWidth * 0.025);
  for (const row of rows) {
    row.sort((a, b) => a.left - b.left);
    for (let i = 1; i < row.length; i++) {
      if (row[i].left - row[i - 1].right >= minGap) gutters.push((row[i].left + row[i - 1].right) / 2);
    }
  }
  // A staggered second column can have no shared baselines with the first.
  gutters.push(pageWidth / 2);
  let cut: number | undefined;
  let score = 0;
  for (const x of gutters) {
    if (x < pageWidth * 0.25 || x > pageWidth * 0.75) continue;
    let left = 0, right = 0, shared = 0, crossing = 0;
    for (const row of rows) {
      if (row.some((run) => run.left < x && run.right > x)) {
        crossing++;
        continue;
      }
      const l = row.some((run) => run.right <= x);
      const r = row.some((run) => run.left >= x);
      left += Number(l);
      right += Number(r);
      shared += Number(l && r);
    }
    if (left < 2 || right < 2 || (shared < 2 && crossing > 0)) continue;
    // A running header and footer may span both columns of an otherwise two-column page.
    const value = Math.min(left, right) + shared - 2 * Math.max(0, crossing - 2);
    if (value > score) { cut = x; score = value; }
  }
  if (cut === undefined) return rows;

  const ordered: PositionedRun[][] = [];
  let left: PositionedRun[][] = [];
  let right: PositionedRun[][] = [];
  for (const row of rows) {
    if (row.some((run) => run.left < cut && run.right > cut)) {
      ordered.push(...left, ...right, row);
      left = [];
      right = [];
    } else {
      const l = row.filter((run) => run.left < cut);
      const r = row.filter((run) => run.left >= cut);
      if (l.length) left.push(l);
      if (r.length) right.push(r);
    }
  }
  return ordered.concat(left, right);
}

const require = createRequire(import.meta.url);

export const pdf: HarnessAdapter = {
  harness: "pdf",
  archive_original: true,
  detect: (file) => documentAdapterName(file) === "pdf" && statSync(file).isFile(),
  async decode(file, bytes) {
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const raw = bytes ?? await fs.readFile(file);
    const raw_sha256 = createHash("sha256").update(raw).digest("hex");
    // PDF.js validates a trailing slash even when Node reads a Windows filesystem path.
    const assets = path.dirname(require.resolve("pdfjs-dist/package.json")).replaceAll("\\", "/");
    const task = getDocument({
      data: new Uint8Array(raw),
      cMapUrl: assets + "/cmaps/",
      standardFontDataUrl: assets + "/standard_fonts/",
      wasmUrl: assets + "/wasm/",
      useWorkerFetch: false,
      verbosity: 0, // Keep parser diagnostics out of the CLI JSON output.
    });
    try {
      const doc = await task.promise;
      const blocks: NormalizedBlock[] = [];
      const pages: PdfPageLayout[] = [];
      for (let page_number = 1; page_number <= doc.numPages; page_number++) {
        const page = await doc.getPage(page_number);
        const viewport = page.getViewport({ scale: 1 });
        const [x0, y0, x1, y1] = page.view;
        const { userUnit } = page;
        const { items, styles } = await page.getTextContent();
        const positioned: PositionedRun[] = [];
        for (const item of items) {
          if (!("str" in item) || !item.str.trim()) continue;
          const [a, b, , , x, y] = item.transform;
          const norm = Math.hypot(a, b) || 1;
          const dx = a / norm, dy = b / norm;
          const height = item.height || norm;
          const style = styles[item.fontName];
          const top = height * (style?.ascent ?? 0.8);
          const bottom = height * (style?.descent ?? -0.2);
          const corners = [0, item.width].flatMap((along) => [top, bottom].map((up) => [
            x + along * dx - up * dy, y + along * dy + up * dx,
          ]));
          const xs = corners.map(([px]) => px);
          const ys = corners.map(([, py]) => py);
          const viewXs = corners.map(([px, py]) => viewport.convertToViewportPoint(px, py)[0]);
          positioned.push({
            text: item.str,
            box: {
              x_pt: (Math.min(...xs) - x0) * userUnit, y_pt: (Math.min(...ys) - y0) * userUnit,
              width_pt: (Math.max(...xs) - Math.min(...xs)) * userUnit,
              height_pt: (Math.max(...ys) - Math.min(...ys)) * userUnit,
            },
            left: Math.min(...viewXs), right: Math.max(...viewXs),
            baseline: viewport.convertToViewportPoint(x, y)[1], height: height * userUnit,
          });
        }
        const runs: PdfTextRun[] = [];
        let content = "";
        for (const line of readingOrder(positioned, viewport.width)) {
          if (content) content += "\n";
          for (const [index, run] of line.entries()) {
            if (index && !/\s$/.test(content) && !/^\s/.test(run.text) &&
                run.left - line[index - 1].right > Math.min(run.height, line[index - 1].height) * 0.12) {
              content += " ";
            }
            const start_offset = content.length;
            content += run.text;
            runs.push({ ...run.box, start_offset, end_offset: content.length });
          }
        }
        const has_text_layer = runs.length > 0;
        const block_id = "page-" + page_number;
        blocks.push(documentBlock(block_id, page_number, content || "[No extractable text on this page]", {
          page_number, has_text_layer,
        }));
        pages.push({
          page_number, block_id, width_pt: (x1 - x0) * userUnit, height_pt: (y1 - y0) * userUnit,
          rotation: page.rotate, has_text_layer, runs,
        });
        page.cleanup();
      }
      return {
        title: path.parse(file).name, harness: "pdf", content_kind: "document",
        source_identity_kind: "content", blocks,
        fields: {
          page_count: doc.numPages,
          has_text_layer: pages.some((page) => page.has_text_layer),
          scanned_pages: pages.filter((page) => !page.has_text_layer).map((page) => page.page_number),
        },
        pdf_layout: { version: 1, raw_sha256, page_count: doc.numPages, pages },
      };
    } finally {
      await task.destroy();
    }
  },
};
