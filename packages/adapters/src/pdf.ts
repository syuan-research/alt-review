import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { statSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import type { NormalizedBlock, PdfPageLayoutV2, PdfItemRun, PdfLayoutV2, PdfCanonicalVersion } from "@tracecraft/core";
import type { HarnessAdapter, AdapterDecodeResult } from "./index.js";
import { documentAdapterName, documentBlock } from "./documents.js";

interface PositionedRun {
  text: string;
  box: Omit<PdfItemRun, "start_offset" | "end_offset">;
  left: number;
  right: number;
  baseline: number;
  height: number;
}

function legacyOrder(runs: PositionedRun[], pageWidth: number): PositionedRun[][] {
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

type Row = PositionedRun[];

// Find a persistent empty strip in the body, even when the two baselines never coincide.
// Dense rows with multiple independent cells on both sides form a spanning table band.
function bandOrder(items: PositionedRun[], width: number): Row[] {
  const rows: Row[] = [];
  for (const item of items.sort((a, b) => a.baseline - b.baseline || a.left - b.left)) {
    const last = rows.at(-1);
    if (last && Math.abs(last[0].baseline - item.baseline) <= Math.max(2, Math.min(last[0].height, item.height) * .35))
      last.push(item);
    else rows.push([item]);
  }
  for (const row of rows) row.sort((a, b) => a.left - b.left);
  const table = (row: Row) => {
    if (row.some(r => r.box.structure_path?.some(p => p.startsWith("Table:")))) return true;
    const cells = row.filter((r, i) => !i || r.left - row[i - 1].right > Math.max(6, .7 * r.height));
    return cells.length >= 4 && cells[1].left < width * .5 && cells.at(-2)!.left >= width * .45 &&
      row[0].left < width * .3 && row.at(-1)!.right > width * .7;
  };
  const spanning = new Set(rows.filter(table));
  let cut = width / 2, best = -Infinity;
  for (let step = -24; step <= 24; step++) {
    const x = width * (.5 + step / 200);
    let left = 0, right = 0, crossing = 0;
    for (const row of rows) {
      if (spanning.has(row)) continue;
      if (row.some(r => r.left < x && r.right > x)) { crossing++; continue; }
      if (row[0].left < x) left++;
      if (row.at(-1)!.right > x) right++;
    }
    const score = Math.min(left, right) - crossing * .6 - Math.abs(step) * .04;
    if (Math.min(left, right) >= 2 && score > best) { cut = x; best = score; }
  }
  const ordered: Row[] = [], left: Row[] = [], right: Row[] = [];
  const flush = () => { ordered.push(...left, ...right); left.length = right.length = 0; };
  for (const row of rows) {
    if (best <= 0 || spanning.has(row) || row.some(r => r.left < cut && r.right > cut)) {
      flush();
      ordered.push(row);
    } else {
      const a = row.filter(r => r.left < cut), b = row.filter(r => r.left >= cut);
      if (a.length) left.push(a);
      if (b.length) right.push(b);
    }
  }
  flush();
  // Reorder fully identified groups only. Untagged lines keep their geometric slots.
  const result: Row[] = [];
  let tagged: PositionedRun[] = [];
  const emitTagged = () => {
    tagged.sort((a,b) => a.box.structure_order! - b.box.structure_order! || a.box.item_index - b.box.item_index);
    let line: Row | undefined;
    for (const run of tagged) {
      if (!line || Math.abs(line[0].baseline - run.baseline) > 2 || run.left < line.at(-1)!.left ||
          (run.box.structure_path?.[0] !== line[0].box.structure_path?.[0] && !table([run]))) {
        line = [];
        result.push(line);
      }
      line.push(run);
    }
    tagged = [];
  };
  for (const row of ordered) {
    if (row.every(r => r.box.structure_order !== undefined)) tagged.push(...row);
    else { emitTagged(); result.push(row); }
  }
  emitTagged();
  return result;
}

interface TreeNode { role?: string; children?: TreeNode[]; type?: string; id?: string }
function structureIndex(root: TreeNode | null) {
  const index = new Map<string, Pick<PdfItemRun, "role" | "structure_order" | "structure_path">>();
  const ambiguous = new Set<string>();
  let order = 0;
  function visit(node: TreeNode, path: string[]) {
    if (node.type === "content" && node.id && path.length) {
      if (index.has(node.id)) ambiguous.add(node.id);
      index.set(node.id, { role: path.at(-1)!.split(":")[0], structure_path: path, structure_order: order++ });
    }
    node.children?.forEach((child, i) => visit(child, child.role ? [...path, child.role + ":" + i] : path));
  }
  if (root) visit(root, []);
  for (const id of ambiguous) index.delete(id);
  return index;
}

function complexBlocks(runs: PdfItemRun[]) {
  const groups = new Map<string, { role: string; bbox: PdfItemRun; structure_path: string[] }>();
  for (const run of runs) {
    const path = run.structure_path;
    const i = path?.findIndex(p => /^(Table|Figure|Formula):/.test(p)) ?? -1;
    if (!path || i < 0) continue;
    const structure_path = path.slice(0, i + 1), key = structure_path.join("/");
    const current = groups.get(key);
    if (!current) groups.set(key, { role: path[i].split(":")[0], structure_path, bbox: { ...run } });
    else {
      const b = current.bbox;
      const x = Math.min(run.x_pt, b.x_pt), y = Math.min(run.y_pt, b.y_pt);
      b.width_pt = Math.max(run.x_pt + run.width_pt, b.x_pt + b.width_pt) - x;
      b.height_pt = Math.max(run.y_pt + run.height_pt, b.y_pt + b.height_pt) - y;
      b.x_pt = x; b.y_pt = y;
    }
  }
  return [...groups.values()].map(({ role, structure_path, bbox: { x_pt, y_pt, width_pt, height_pt } }) =>
    ({ role, structure_path, bbox: { x_pt, y_pt, width_pt, height_pt } }));
}

const require = createRequire(import.meta.url);

const textOptions = (version: PdfCanonicalVersion) => ({
  includeMarkedContent: version === "band-v2", disableNormalization: false,
});

export function extractionFingerprint(version: PdfCanonicalVersion) {
  return {
    pdfjs_version: require("pdfjs-dist/package.json").version as string,
    extractor_version: "tracecraft-pdf-2",
    options_sha256: createHash("sha256").update(JSON.stringify(textOptions(version))).digest("hex"),
  };
}

export const pdf: HarnessAdapter = {
  harness: "pdf",
  archive_original: true,
  detect: (file) => documentAdapterName(file) === "pdf" && statSync(file).isFile(),
  decode: decodePdf,
};

export async function decodePdf(file: string, bytes?: Buffer, canonical_version: PdfCanonicalVersion = "band-v2"):
  Promise<AdapterDecodeResult & { pdf_layout: PdfLayoutV2 }> {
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
    const pages: PdfPageLayoutV2[] = [];
    const options = textOptions(canonical_version);
    for (let page_number = 1; page_number <= doc.numPages; page_number++) {
      const page = await doc.getPage(page_number);
      const viewport = page.getViewport({ scale: 1 });
      const [x0, y0, x1, y1] = page.view;
      const { userUnit } = page;
      const { items, styles } = await page.getTextContent(options);
      const structure = structureIndex(options.includeMarkedContent ? await page.getStructTree().catch(() => null) : null);
      const markers: (string | undefined)[] = [];
      let ordinal = 0;
      const positioned: PositionedRun[] = [];
      for (const item of items) {
        if (!("str" in item)) {
          if (item.type === "endMarkedContent") markers.pop();
          else markers.push(item.id);
          continue;
        }
        const item_index = ordinal++;
        if (!item.str.trim()) continue;
        const mcid = markers.findLast(id => Boolean(id));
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
            item_index, item_start: 0, item_end: item.str.length, transform: [...item.transform],
            font_name: item.fontName, font_family: style?.fontFamily, font_size_pt: norm * userUnit,
            dir: item.dir, vertical: !!style?.vertical, hasEOL: item.hasEOL,
            ...(mcid ? { mcid, ...structure.get(mcid) } : {}),
            x_pt: (Math.min(...xs) - x0) * userUnit, y_pt: (Math.min(...ys) - y0) * userUnit,
            width_pt: (Math.max(...xs) - Math.min(...xs)) * userUnit,
            height_pt: (Math.max(...ys) - Math.min(...ys)) * userUnit,
          },
          left: Math.min(...viewXs), right: Math.max(...viewXs),
          baseline: viewport.convertToViewportPoint(x, y)[1], height: height * userUnit,
        });
      }
      const runs: PdfItemRun[] = [];
      const synthetic: PdfPageLayoutV2["synthetic"] = [];
      const order = canonical_version === "legacy-v1" ? legacyOrder : bandOrder;
      let content = "";
      const separator = (kind: "space" | "newline") => {
        synthetic.push({ kind, start_offset: content.length, end_offset: content.length + 1 });
        content += kind === "space" ? " " : "\n";
      };
      for (const line of order(positioned, viewport.width)) {
        if (content) separator("newline");
        for (const [index, run] of line.entries()) {
          if (index && !/\s$/.test(content) && !/^\s/.test(run.text) &&
              run.left - line[index - 1].right > Math.min(run.height, line[index - 1].height) * 0.12) {
            separator("space");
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
      const textItems = items.filter(item => "str" in item);
      const exact = has_text_layer && runs.every(run => {
        const item = textItems[run.item_index];
        return item && "str" in item && item.str.slice(run.item_start, run.item_end) === content.slice(run.start_offset, run.end_offset);
      });
      const complex = complexBlocks(runs);
      pages.push({
        view_box: [...page.view], user_unit: userUnit, synthetic, mapping_status: exact ? "exact" : "degraded",
        block_content_sha256: createHash("sha256").update(blocks.at(-1)!.content).digest("hex"),
        ...(complex.length ? { complex_blocks: complex } : {}),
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
      pdf_layout: { version: 2, layout_version: 2, canonical_version, raw_sha256, page_count: doc.numPages, pages,
        ...extractionFingerprint(canonical_version) },
    };
  } finally {
    await task.destroy();
  }
}
