/** Unrotated points, bottom left of effective view_box. All text ranges are half-open UTF-16. */
export interface PdfBox {
  x_pt: number;
  y_pt: number;
  width_pt: number;
  height_pt: number;
}
interface OffsetRange { start_offset: number; end_offset: number }
export interface PdfTextRun extends PdfBox, OffsetRange {}
export interface PdfItemRun extends PdfTextRun {
  /** TextItem ordinal including empty items, excluding marked-content tokens. */
  item_index: number;
  item_start: number;
  item_end: number;
  /** Original PDF.js TextItem matrix in raw PDF user space (e,f are baseline origin). */
  transform: number[];
  font_name: string;
  font_family?: string;
  font_size_pt: number;
  dir: string;
  vertical: boolean;
  hasEOL: boolean;
  mcid?: string;
  role?: string;
  structure_order?: number;
  structure_path?: string[];
}

export interface PdfPageLayout {
  page_number: number;
  block_id: string;
  width_pt: number;
  height_pt: number;
  rotation: number;
  has_text_layer: boolean;
  runs: PdfTextRun[];
}
export interface PdfPageLayoutV2 extends PdfPageLayout {
  view_box: number[];
  user_unit: number;
  block_content_sha256: string;
  mapping_status: "exact" | "degraded";
  runs: PdfItemRun[];
  synthetic: (OffsetRange & { kind: "space" | "newline" })[];
  complex_blocks?: { role: string; bbox: PdfBox; structure_path: string[] }[];
}
export type PdfCanonicalVersion = "legacy-v1" | "band-v2";
interface PdfLayoutBase { raw_sha256: string; page_count: number }
export interface PdfLayoutV2 extends PdfLayoutBase {
  version: 2;
  layout_version: 2;
  canonical_version: PdfCanonicalVersion;
  extractor_version: string;
  pdfjs_version: string;
  options_sha256: string;
  pages: PdfPageLayoutV2[];
}
export type PdfLayout = (PdfLayoutBase & { version: 1; pages: PdfPageLayout[] }) | PdfLayoutV2;
