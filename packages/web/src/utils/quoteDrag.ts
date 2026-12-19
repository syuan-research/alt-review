export function dragQuote(data: DataTransfer, id: string, sourceId?: string, turn?: number) {
  data.setData("text/plain", `[[quote:${id}]]`);
  if (sourceId) {
    data.setData("application/x-alt-review-quotation", JSON.stringify({
      source_id: sourceId, quotation_id: id, turn_idx: turn,
    }));
  }
  data.effectAllowed = "copy";
}
