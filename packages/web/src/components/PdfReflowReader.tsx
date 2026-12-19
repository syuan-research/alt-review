import { useI18n } from "../i18n/index.js";
import { pageFigures } from "../utils/pdfFigures.js";
import React, { useContext, useEffect, useMemo, useRef } from "react";
import {
  displayRanges,
  projectedRanges,
  selectionTarget,
  resolveQuotationEvidence,
  type CanonicalRange,
} from "@alt-review/core/evidence";
import type { ComplexBlock, ReflowText } from "@alt-review/core/pdf-reflow";
import type { PdfRegionTarget, PdfBox } from "@alt-review/core";
import { EvidenceContext, RegionImage, takeEvidence } from "./EvidenceActions.js";
import type { PdfOriginalReaderProps } from "./PdfOriginalReader.js";

function FigureSlot({ pageNumber, nodes, index }: {
  pageNumber: number; nodes: ComplexBlock[]; index?: number;
}) {
  const state = useContext(EvidenceContext)!;
  const doc = state.pdf.doc, page = state.pdf.layout!.pages[pageNumber - 1];
  const anchor = useRef<HTMLDivElement>(null);
  const [boxes, setBoxes] = React.useState<PdfBox[]>();
  useEffect(() => {
    const el = anchor.current;
    setBoxes(undefined);
    if (!el || !doc) return;
    let active = true;
    const io = new IntersectionObserver(entries => {
      if (!entries.some(e=>e.isIntersecting)) return;
      io.disconnect();
      void pageFigures(doc, page).then(result => { if (active) setBoxes(result); });
    }, { rootMargin: "400px" });
    io.observe(el);
    return () => { active = false; io.disconnect(); };
  }, [doc, page]);

  // Associate drawn objects with the closest caption on the same page.
  // Each drawing gets one home even when a page has several figures.
  const owned = (boxes ?? []).filter(box => {
    const x = box.x_pt + box.width_pt / 2;
    const y = box.y_pt + box.height_pt / 2;
    let best = Infinity, owner: number | undefined;
    nodes.forEach((n,i) => {
      const b = n.bbox;
      if (b && x >= b.x_pt && x <= b.x_pt+b.width_pt && y >= b.y_pt && y <= b.y_pt+b.height_pt) {
        best = 0;
        owner = i;
        return;
      }
      const c = n.caption_box;
      if (!c) return;
      const dx = Math.max(0, c.x_pt - x, x - c.x_pt - c.width_pt);
      const dy = Math.min(Math.abs(c.y_pt - box.y_pt), Math.abs(c.y_pt - box.y_pt - box.height_pt));
      const distance = dy + 2 * dx;
      if (distance < best && distance < 150) { best = distance; owner = i; }
    });
    return owner === index;
  });
  const node = index === undefined ? undefined : nodes[index];
  let figure = node;
  if (node && owned.length) {
    const parts = node.bbox ? [...owned,node.bbox] : owned;
    const x = Math.min(...parts.map(b=>b.x_pt)), y = Math.min(...parts.map(b=>b.y_pt));
    figure = { ...node, has_bbox: true, bbox: { x_pt:x, y_pt:y,
      width_pt: Math.max(...parts.map(b=>b.x_pt+b.width_pt))-x,
      height_pt: Math.max(...parts.map(b=>b.y_pt+b.height_pt))-y } };
  }
  return <div ref={anchor} className="figure-slot">
    {figure ? <Complex node={figure} /> : owned.map((bbox,i) =>
      <Complex key={i} node={{kind:"complex_block", role:"Figure", has_bbox:true, bbox, page_number:pageNumber}} />)}
  </div>;
}

function Complex({ node }: { node: ComplexBlock }) {
  const { t: __t } = useI18n();
  const s = useContext(EvidenceContext)!;
  const page = s.pdf.layout!.pages[node.page_number - 1],
    box = node.bbox;
  const go = () => s.jump(node.page_number);
  if (!box)
    return (
      <button className="flat-btn reflow-link" onClick={go}>
        {node.role} {__t("k1001")} {node.page_number} {__t("k1002")}
      </button>
    );
  const target: PdfRegionTarget = {
    kind: "pdf_region",
    block_id: page.block_id,
    page_number: page.page_number,
    raw_sha256: s.pdf.layout!.raw_sha256,
    rect_pt: { x: box.x_pt, y: box.y_pt, width: box.width_pt, height: box.height_pt },
  };
  return (
    <figure style={{"--crop-ratio": box.width_pt / box.height_pt} as React.CSSProperties} className="reflow-figure" aria-label={node.caption_text ?? node.role}>
      <RegionImage target={target} large onClick={go} />
      <button className="flat-btn" onClick={() => void takeEvidence(s, { target, fields: {} }, "image")}>
        {__t("k0558")}
      </button>
      <button className="flat-btn" onClick={() => void takeEvidence(s, { target, fields: {} }, "save")}>
        {__t("k1003")}
      </button>
      <button className="flat-btn" onClick={go}>
        {__t("k1004")}{node.page_number}
      </button>
    </figure>
  );
}

type Props = Pick<
  PdfOriginalReaderProps,
  | "blocks"
  | "quotations"
  | "pendingTarget"
  | "activeQuotationId"
  | "quotationMetaMap"
  | "onDropCodeOnPending"
  | "onDropCodeOnQuotation"
  | "onClickQuotation"
  | "onClearSelection"
  | "onSelectTarget"
  | "onFocusPage"
  | "jumpRequest"
  | "onToast"
>;
type Hit = CanonicalRange & { qid: string };

export function PdfReflowReader(props: Props) {
  const { t: __t } = useI18n();
  const state = useContext(EvidenceContext)!;
  const { blocks, quotations, pendingTarget, jumpRequest } = props;
  const { reflow: doc, layout } = state.pdf;
  const root = useRef<HTMLDivElement>(null);
  const focusedPage = useRef(0);
  const { hits, links } = useMemo(() => {
    const hits = new Map<string, Hit[]>(),
      links = new Map<number, Set<string>>();
    const link = (p: number, qid: string) => {
      const ids = links.get(p) ?? new Set();
      ids.add(qid);
      links.set(p, ids);
    };
    function add(r: CanonicalRange, qid: string) {
      const group = hits.get(r.block_id) ?? [];
      group.push({ ...r, qid });
      hits.set(r.block_id, group);
    }
    const byId = new Map(blocks.map((b) => [b.block_id, b]));
    for (const q of quotations) {
      if (q.target.kind === "pdf_region") {
        link(q.target.page_number, q.quotation_id);
        continue;
      }
      for (const r of q.evidence?.located_segments ?? []) {
        add(r, q.quotation_id);
        const omitted = doc?.omitted_regions.find(
          (o) => o.block_id === r.block_id && o.start_offset < r.end_offset && o.end_offset > r.start_offset,
        );
        if (omitted) link(omitted.page_number, q.quotation_id);
      }
    }
    if (pendingTarget)
      for (const r of resolveQuotationEvidence({ target: pendingTarget, fields:{} }, byId).evidence.located_segments)
        add(r, "pending");
    return { hits, links };
  }, [blocks, quotations, pendingTarget, doc]);

  useEffect(() => {
    const el = root.current;
    if (!el || !doc || !jumpRequest) return;
    const { quotationId, pageNumber, nodeIndex } = jumpRequest;
    const mark = quotationId ? el.querySelector('[data-qid="' + CSS.escape(quotationId) + '"]') : null;
    const dest =
      mark ??
      (nodeIndex != null ? el.querySelector('[data-node="' + nodeIndex + '"]') : null) ??
      el.querySelector('[data-page="' + (pageNumber ?? 1) + '"]');
    dest?.scrollIntoView({ block: mark ? "center" : "start" });
  }, [doc, jumpRequest]);
  function select() {
    const sel = window.getSelection(),
      el = root.current;
    if (!sel?.rangeCount || sel.isCollapsed || !el || !doc) return;
    const range = sel.getRangeAt(0);
    if (!el.contains(range.commonAncestorContainer)) return;
    const ranges: CanonicalRange[] = [],
      seams: ReflowText["seams"] = [];
    for (const parent of el.querySelectorAll<HTMLElement>("[data-node]")) {
      if (!range.intersectsNode(parent)) continue;
      const n = doc.nodes[Number(parent.dataset.node)];
      if (n.kind === "complex_block") continue;
      for (const part of parent.querySelectorAll<HTMLElement>("[data-start]")) {
        const text = part.firstChild;
        if (!text || !range.intersectsNode(text)) continue;
        const base = Number(part.dataset.start);
        const a = base + (text === range.startContainer ? range.startOffset : 0);
        const b = base + (text === range.endContainer ? range.endOffset : text.textContent!.length);
        ranges.push(...projectedRanges(n.slices, a, b));
      }
      seams.push(...n.seams);
    }
    if (!ranges.length) return;
    try {
      const target = selectionTarget(blocks, ranges, seams),
        rect = range.getBoundingClientRect();
      sel.removeAllRanges();
      props.onSelectTarget(target, rect);
    } catch {
      props.onToast(__t("k1005"), true);
    }
  }

  if (!doc || !layout || doc.status !== "ready" || state.pdf.error)
    return (
      <div className="pdf-unavailable-box">
        {state.pdf.error ??
          (doc?.status === "legacy-v1"
            ? __t("k1006")
            : doc
              ? __t("k1007")
              : __t("k1008"))}
        <button className="flat-btn" onClick={() => state.jump(1)}>
          {__t("k1009")}
        </button>
      </div>
    );

  function renderText(n: ReflowText, index: number) {
    const marks = n.page_numbers
      .flatMap((p) => hits.get(layout!.pages[p - 1].block_id) ?? [])
      .flatMap((r) => displayRanges(n.slices, r).map((s) => ({ ...s, qid: r.qid })));
    const boundaries = new Set([0, n.display_text.length, ...marks.flatMap((m) => [m.start, m.end])]);
    const pages = new Map<number, number>();
    for (const p of n.page_numbers) {
      const slice = n.slices.find((s) => s.block_id === layout!.pages[p - 1].block_id)!;
      boundaries.add(slice.display_start);
      pages.set(slice.display_start, p);
    }
    const stops = [...boundaries].sort((a, b) => a - b);
    const Tag = n.kind === "heading" ? (["h1", "h2", "h3", "h4", "h5", "h6"] as const)[(n.level ?? 2) - 1] : "p";
    return (
      <Tag data-node={index} key={index} className={"flow-" + n.kind}>
        {stops.slice(0, -1).map((a, i) => {
          const text = n.display_text.slice(a, stops[i + 1]);
          const ids = [...new Set(marks.filter((m) => m.start <= a && m.end > a).map((m) => m.qid))];
          const pending = ids.includes("pending"),
            id = pending ? "pending" : ids[0];
          const page = pages.get(a);
          const style = props.quotationMetaMap.get(id)?.codes[0]?.color;
          return (
            <React.Fragment key={a}>
              {page && page !== n.page_numbers[0] && <span data-page={page} />}
              {!id ? (
                <span data-start={a}>{text}</span>
              ) : (
                <mark
                  data-start={a}
                  data-qid={id}
                  className={
                    pending
                      ? "pending-highlight"
                      : "span-hl" + (ids.includes(props.activeQuotationId ?? "") ? " active" : "")
                  }
                  style={style ? { borderBottom: "2px solid " + style, background: style + "30" } : undefined}
                  onClick={(e) => {
                    if (!pending && !window.getSelection()?.toString()) {
                      e.stopPropagation();
                      props.onClickQuotation(id, ids, e.currentTarget.getBoundingClientRect());
                    }
                  }}
                  onDragOver={(e) => {
                    if (e.dataTransfer.types.includes("application/x-alt-review-code")) {
                      e.preventDefault();
                      e.stopPropagation();
                      e.dataTransfer.dropEffect = "copy";
                      e.currentTarget.classList.add("drop-code-hover");
                    }
                  }}
                  onDragLeave={(e) => e.currentTarget.classList.remove("drop-code-hover")}
                  onDrop={(e) => {
                    const cid = e.dataTransfer.getData("application/x-alt-review-code");
                    if (!cid) return;
                    e.preventDefault();
                    e.stopPropagation();
                    e.currentTarget.classList.remove("drop-code-hover");
                    if (pending) props.onDropCodeOnPending(cid);
                    else
                      props.onDropCodeOnQuotation(
                        id,
                        cid,
                        e.shiftKey ? "remove" : e.altKey ? "replace" : "append",
                      );
                  }}
                >
                  {text}
                </mark>
              )}
            </React.Fragment>
          );
        })}
      </Tag>
    );
  }
  const figures = new Map<number, ComplexBlock[]>();
  for (const n of doc.nodes) {
    if (n.kind !== "complex_block") continue;
    const group = figures.get(n.page_number) ?? [];
    group.push(n);
    figures.set(n.page_number, group);
  }
  const seen = new Set<number>();
  return (
    <div
      ref={root}
      className="stage-scroll reflow-reader"
      data-testid="pdf-reflow-reader"
      onScroll={(e) => {
        const container = e.currentTarget,
          top = container.getBoundingClientRect().top + 100;
        const current = Array.from(container.querySelectorAll<HTMLElement>("[data-page]"))
          .filter((a) => a.getBoundingClientRect().top <= top)
          .at(-1);
        const page = Number(current?.dataset.page ?? 1);
        if (focusedPage.current !== page) {
          focusedPage.current = page;
          props.onFocusPage(page);
        }
      }}
      onMouseDown={(e) => {
        if (e.button === 0 && !(e.target as Element).closest("button")) props.onClearSelection();
      }}
      onMouseUp={select}
    >
      <article>
        {doc.nodes.map((node, i) => {
          const numbers = node.kind === "complex_block" ? [node.page_number] : node.page_numbers;
          const starts = numbers.filter((p) => !seen.has(p));
          starts.forEach((p) => seen.add(p));
          return (
            <React.Fragment key={i}>
              {starts.map((p) => (
                <div key={p} className="reflow-boundary" data-page={p === numbers[0] ? p : undefined}>
                  {p === numbers[0] && <button onClick={() => state.jump(p)}>p.{p} ↗</button>}
                  {Array.from(links.get(p) ?? []).map((qid) => (
                    <button key={qid} data-qid={qid} onClick={() => state.jump(p, qid)}>
                      p.{p} ·{" "}
                      {quotations.find((q) => q.quotation_id === qid)?.target.kind === "pdf_region"
                        ? __t("k0307")
                        : __t("k1010")}{" "}
                      ↗
                    </button>
                  ))}
                </div>
              ))}
              {starts.map(p => <FigureSlot key={"page"+p} pageNumber={p} nodes={figures.get(p) ?? []} />)}
              {node.kind === "complex_block"
                ? <FigureSlot pageNumber={node.page_number} nodes={figures.get(node.page_number)!}
                    index={figures.get(node.page_number)!.indexOf(node)} />
                : renderText(node, i)}
            </React.Fragment>
          );
        })}
      </article>
    </div>
  );
}
