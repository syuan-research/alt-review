/** Coordinates in unrotated, CropBox-relative PDF points, with origin at bottom left.
 * Offsets are UTF-16 indices into the owning block's stored content, end exclusive.
 */
export interface PdfTextRun {
  start_offset: number;
  end_offset: number;
  x_pt: number;
  y_pt: number;
  width_pt: number;
  height_pt: number;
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

export interface PdfLayout {
  version: 1;
  raw_sha256: string;
  page_count: number;
  pages: PdfPageLayout[];
}
