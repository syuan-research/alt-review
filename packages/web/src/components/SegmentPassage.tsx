import { translate, useI18n } from "../i18n/index.js";
import React, { useEffect, useState } from "react";
import type { Quotation, QuotationTarget, WorkbenchSourceDetailDto } from "@alt-review/core";
import { selectionTarget } from "@alt-review/core/evidence";
import { api } from "../api.js";
import { RegionThumbnail } from "./EvidenceActions.js";
import { SourceEvidence } from "./SourceEvidence.js";

type RangePart = { block_id:string; start_offset:number; end_offset:number };

export function excerpt(q: Quotation, rangeText?: string) {
  const t = q.target;
  switch (t.kind) {
    case "whole_source": return translate("k1079");
    case "block_range": return rangeText ?? translate("k1080");
    case "text_span": return t.exact;
    case "multi_span": return t.segments.map(s => s.exact).join(" … ");
    case "pdf_region": return t.excerpt || translate("k1081");
  }
}

function spans(detail: WorkbenchSourceDetailDto, q:Quotation): RangePart[] {
  const t = q.target;
  const {blocks} = detail;
  if (t.kind === "block_range" || t.kind === "whole_source") {
    const start = t.kind === "whole_source" ? 0 : blocks.findIndex(b => b.block_id === t.start_block_id);
    const end = t.kind === "whole_source" ? blocks.length-1 : blocks.findIndex(b => b.block_id === t.end_block_id);
    return start < 0 || end < start ? [] : blocks.slice(start,end+1).map(b => ({
      block_id:b.block_id, start_offset:0, end_offset:b.content.length
    }));
  }
  return detail.quotations.find(i => i.quotation_id === q.quotation_id)?.evidence?.located_segments ?? [];
}

// Offsets come from the rendered span, never indexOf(selectedText) in a repeated paragraph.
export function SegmentPassage({slug, quote, context, rangeText, onSelect, onError}: {
  slug:string; quote:Quotation; context:boolean; rangeText?:string;
  onSelect:(target:QuotationTarget,rect:DOMRect) => void; onError:(message:string)=>void;
}) {
  const { t: __t } = useI18n();
  const justSelected = React.useRef(false);
  const [loaded, setLoaded] = useState<WorkbenchSourceDetailDto>();
  const detail = loaded?.meta.source_id === quote.source_id ? loaded : undefined;
  const t = quote.target;
  useEffect(() => {
    if (!context || t.kind === "pdf_region") return;
    let cancelled = false;
    api.getSourceDetail(slug,quote.source_id).then(d => {if (!cancelled) setLoaded(d);})
      .catch(e => {if (!cancelled) onError(e.message);});
    return () => {cancelled=true;};
  }, [slug, quote.source_id, context, t.kind]);
  if (t.kind === "pdf_region") return context
    ? <SourceEvidence sourceId={quote.source_id}><RegionThumbnail quote={quote}/>{t.excerpt}</SourceEvidence>
    : <>{excerpt(quote)}</>;
  const resolved = detail && spans(detail,quote);
  const select = async (event:React.MouseEvent<HTMLDivElement>) => {
    const s = window.getSelection();
    if (!s || s.isCollapsed || !s.toString().trim()) return;
    const range = s.getRangeAt(0);
    const host = event.currentTarget;
    if (!host.contains(range.startContainer) || !host.contains(range.endContainer)) return;
    const rect = range.getBoundingClientRect();
    justSelected.current = true;
    const offsets = Array.from(host.querySelectorAll<HTMLElement>("[data-part]")).flatMap(el => {
      if (!range.intersectsNode(el)) return [];
      const offset = (node:Node, n:number, fallback:number) => {
        if (!el.contains(node)) return fallback;
        const r = document.createRange();
        r.selectNodeContents(el);
        r.setEnd(node,n);
        return r.toString().length;
      };
      const text = el.textContent ?? "";
      const start = offset(range.startContainer,range.startOffset,0);
      const end = offset(range.endContainer,range.endOffset,text.length);
      return end > start ? [{index:Number(el.dataset.part),start,end,text}] : [];
    });
    if (!offsets.length) return;
    s.removeAllRanges();
    try {
      const d = detail ?? await api.getSourceDetail(slug,quote.source_id);
      const parts = spans(d,quote);
      if (!context && t.kind === "multi_span" && parts.length !== t.segments.length)
        throw Error(__t("k1082"));
      const ranges = offsets.map(({index,start,end,text}) => {
        const part = parts[index];
        const block = part && d.blocks.find(b => b.block_id === part.block_id);
        if (!block || block.content_truncated || block.content.slice(part.start_offset,part.end_offset) !== text)
          throw Error(__t("k1083"));
        return {block_id:part.block_id,start_offset:part.start_offset+start,end_offset:part.start_offset+end};
      });
      onSelect(selectionTarget(d.blocks,ranges),rect);
    } catch (e) { onError(e instanceof Error ? e.message : __t("k1084")); }
  };
  const stopSelectionClick = (e:React.MouseEvent) => {
    if (justSelected.current) {e.stopPropagation();justSelected.current=false;}
  };
  if (!context) {
    const pieces = t.kind === "multi_span" ? t.segments.map(s=>s.exact) :
      t.kind === "block_range" ? null : [excerpt(quote,rangeText)];
    return <div className="sg-text" onMouseUp={select} onClick={stopSelectionClick}>
      {pieces ? pieces.map((piece,i) => <React.Fragment key={i}>{i > 0 && " … "}
        <span data-part={i}>{piece}</span></React.Fragment>) : <span data-part="0">{rangeText}</span>}
    </div>;
  }
  if (!detail || !resolved) return <div className="sg-muted">{__t("k1085")}</div>;
  const anchored = detail.quotations.find(q => q.quotation_id === quote.quotation_id);
  const byId = new Map(detail.blocks.map((b,i) => [b.block_id,i]));
  return <div className="sg-text sg-context" onMouseUp={select} onClick={stopSelectionClick}>
    {anchored?.evidence && !anchored.evidence.matched && <div className="sg-warning">{__t("k1086")}</div>}
    {!resolved.length && excerpt(quote,rangeText)}
    {resolved.slice(0,t.kind === "whole_source" ? 4 : undefined).map((part,i) => {
      const index = byId.get(part.block_id);
      if (index === undefined) return null;
      const b = detail.blocks[index];
      const prefix = b.content.slice(0,part.start_offset);
      const before = prefix.trim() ? prefix : detail.blocks[index-1]?.content ?? "";
      const suffix = b.content.slice(part.end_offset);
      const after = suffix.trim() ? suffix : detail.blocks[index+1]?.content ?? "";
      return <div key={i} className="sg-fragment">
        {i===0 && before && <span className="sg-muted" style={{display:prefix.trim()?"inline":"block"}}>{before.trimEnd().split(/\n+/).at(-1)?.slice(-105) + (prefix.endsWith(" ")?" ":"")}</span>}
        <mark data-part={i}>{b.content.slice(part.start_offset,part.end_offset)}</mark>
        {i===resolved.length-1 && after && <span className="sg-muted" style={{display:suffix.trim()?"inline":"block"}}>{(suffix.startsWith(" ")?" ":"") + after.trimStart().split(/\n+/)[0]?.slice(0,105)}</span>}
      </div>;
    })}
  </div>;
}
