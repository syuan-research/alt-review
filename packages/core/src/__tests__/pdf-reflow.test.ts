import { it, expect } from "vitest";
import type { NormalizedBlock, PdfLayoutV2 } from "../index.js";
import { buildPdfReflowDocument, extractPdfRegionText, formatEvidenceCopyPayload } from "../pdf-reflow.js";
import { projectedRanges, displayRanges, selectionTarget } from "../anchoring.js";

function sample() {
  const pages = [
    ["Journal 1", "Introduction", "Informa-", "tion flows", "well-", "known results", "copyright"],
    ["Journal 2", "continue here.", "New paragraph."],
  ];
  const blocks = pages.map((lines, i) => ({
    block_id: "page-" + (i + 1),
    turn_idx: i + 1,
    kind: "message",
    role: "user",
    content: lines.join("\n"),
    fields: { page_number: i + 1 },
  })) as NormalizedBlock[];
  const layout = {
    version: 2,
    canonical_version: "band-v2",
    pages: pages.map((lines, i) => ({
      page_number: i + 1,
      block_id: blocks[i].block_id,
      width_pt: 600,
      height_pt: 800,
      has_text_layer: true,
      mapping_status: "exact",
      runs: lines.map((s, j) => {
        const start_offset = blocks[i].content.indexOf(s);
        return {
          start_offset,
          end_offset: start_offset + s.length,
          transform: [10, 0, 0, 10, 0, 0],
          vertical: s === "copyright",
          x_pt: j >= 4 ? 320 : 40,
          y_pt: j === 0 ? 770 : j >= 4 ? 680 - (j - 4) * 12 : 680 - (j - 1) * 12,
          width_pt: 120,
          height_pt: 10,
          font_size_pt: s === "Introduction" ? 16 : 10,
        };
      }),
    })),
  } as PdfLayoutV2;
  return { blocks, layout };
}
it("maps a dehyphenated selection back to verbatim lines and follows the second column across pages", () => {
  const { blocks, layout } = sample();
  const doc = buildPdfReflowDocument(blocks, layout);
  expect(doc.omitted_regions).toHaveLength(3);
  expect(doc.nodes[0].kind).toBe("heading");
  const n = doc.nodes[1];
  if (n.kind === "complex_block") throw Error();
  expect(n.display_text).toContain("Information flows well-known results continue here.");
  expect(n.page_numbers).toEqual([1, 2]);
  const ranges = projectedRanges(n.slices, 0, 11);
  expect(ranges.flatMap((r) => displayRanges(n.slices, r))).toEqual([
    { start: 0, end: 7 },
    { start: 7, end: 11 },
  ]);
  const target = selectionTarget(blocks, ranges, n.seams);
  expect(target).toMatchObject({ kind: "text_span", exact: "Informa-\ntion" });
  const payload = formatEvidenceCopyPayload({
    title: "Paper",
    blocks,
    reflow: doc,
    quotation: { target, fields: { migration_unmatched_segments: ["lost"] } },
  });
  expect(payload.clean).toBe("Information\n[部分证据待核对，缺 1 段]");
  expect(payload.with_citation).toContain("Paper · p.1");
  expect(buildPdfReflowDocument(blocks, { ...layout, canonical_version: "legacy-v1" }).status).toBe("legacy-v1");
});
it("takes only visible runs inside the rectangle, including after resize", () => {
  const { blocks, layout } = sample(),
    page = layout.pages[0];
  const rect = { x: 310, y: 665, width: 140, height: 28 };
  expect(extractPdfRegionText(blocks[0], page, rect).text).toBe("well-\nknown results");
  expect(extractPdfRegionText(blocks[0], page, { ...rect, width: 10 }).reason).toBe("empty_region");
  expect(extractPdfRegionText(blocks[0], { ...page, has_text_layer: false }, rect).reason).toBe("no_text_layer");
});
