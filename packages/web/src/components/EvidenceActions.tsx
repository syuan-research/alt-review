import { translate, useI18n } from "../i18n/index.js";
import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type {
  PdfRegionTarget,
  Quotation,
  SourceBlockPreviewDto,
  SourceMeta,
  Coding,
  CodeNode,
} from "@alt-review/core";
import { formatEvidenceCopyPayload, extractPdfRegionText } from "@alt-review/core/pdf-reflow";
import type { PdfResource } from "../utils/usePdfSource.js";
import { copyPng, renderPdfRegionCrop } from "../utils/pdfCrop.js";
import { api } from "../api.js";

type Evidence = Pick<Quotation, "target" | "fields"> & Partial<Pick<Quotation, "quotation_id">>;
type Operation =
  | "raw"
  | "clean"
  | "with_citation"
  | "for_agent"
  | "image"
  | "save"
  | "image_source"
  | "region_text"
  | "reference"
  | "jump";
type State = {
  slug: string | null;
  meta: SourceMeta | null;
  blocks: SourceBlockPreviewDto[];
  pdf: PdfResource;
  codeMap: Map<string, CodeNode>;
  jump: (page: number, id?: string) => void;
  toast: (text: string, error?: boolean) => void;
};
export const EvidenceContext = createContext<State | null>(null);
function checkPage(s: State, t: PdfRegionTarget) {
  const layout = s.pdf.layout;
  const page = layout?.version === 2 ? layout.pages[t.page_number - 1] : undefined;
  if (!page || page.block_id !== t.block_id || t.raw_sha256 !== layout?.raw_sha256)
    throw Error(translate("k0545"));
  return page;
}
function crop(s: State, t: PdfRegionTarget, scale?: number, citation?: string) {
  const page = checkPage(s, t);
  if (!s.pdf.doc) throw Error(s.pdf.error || translate("k0546"));
  return renderPdfRegionCrop(s.pdf.doc, page, t.rect_pt, { scale, citation });
}
export async function takeEvidence(s: State, q: Evidence, op: Operation, coding?: Coding) {
  const t = q.target,
    title = s.meta?.title ?? "";
  try {
    if (op === "reference" && q.quotation_id) {
      await navigator.clipboard.writeText(`[[quote:${q.quotation_id}]]`);
      s.toast(translate("k0547"));
      return;
    }
    if (!s.meta) throw Error(translate("k0548"));
    if (t.kind === "pdf_region") {
      if (op === "jump") {
        s.jump(t.page_number, q.quotation_id);
        return;
      }
      const page = checkPage(s, t);
      if (op === "region_text") {
        const block = s.blocks.find((b) => b.block_id === page.block_id);
        if (!block) throw Error(translate("k0549"));
        const result = extractPdfRegionText(block, page, t.rect_pt);
        if (!result.text)
          throw Error(
            (result.reason === "no_text_layer" ? translate("k0550") : translate("k0551")) + translate("k0552"),
          );
        await navigator.clipboard.writeText(result.text);
        s.toast(translate("k0553"));
        return;
      }
      const png = crop(s, t, undefined, op === "image_source" ? title + " · p." + t.page_number : undefined);
      if (op === "save") {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(await png);
        a.download = title.replace(/\.pdf$/i, "").replace(/[\\/:*?"<>|]/g, "_") + "-p" + t.page_number + ".png";
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 30000);
        return;
      }
      await copyPng(png);
      s.toast(translate("k0554"));
      return;
    }
    if (op !== "raw" && op !== "clean" && op !== "with_citation" && op !== "for_agent") return;
    const ids =
      t.kind === "multi_span" ? t.segments.map((a) => a.block_id) : t.kind === "text_span" ? [t.block_id] : [];
    const blocks = await Promise.all(
      s.blocks.map((b, i) => {
        if (!b.content_truncated || !s.meta || !s.slug) return b;
        const needed =
          t.kind === "whole_source" ||
          (t.kind === "block_range"
            ? i >= s.blocks.findIndex((b) => b.block_id === t.start_block_id) &&
              i <= s.blocks.findIndex((b) => b.block_id === t.end_block_id)
            : ids.includes(b.block_id));
        return needed ? api.getFullBlock(s.slug, s.meta.source_id, b.block_id) : b;
      }),
    );
    const payload = formatEvidenceCopyPayload({
      blocks,
      quotation: q,
      title,
      reflow: s.pdf.reflow,
      codes: coding?.code_ids.map((id) => s.codeMap.get(id)?.name ?? id),
      memo: coding?.memo,
      useClean: op === "for_agent",
      context: op === "for_agent" ? "neighbors" : undefined,
    });
    if (!payload[op]) throw Error(translate("k0555"));
    await navigator.clipboard.writeText(payload[op]);
    s.toast(translate("k0204") + (op === "for_agent" ? translate("k0556") : translate("k0557")));
  } catch (err) {
    s.toast(err instanceof Error ? err.message : translate("k0268"), true);
  }
}

interface Props {
  quote: Evidence;
  coding?: Coding;
  menu?: boolean;
  close?: () => void;
  extraActions?: React.ReactNode;
}
export function EvidenceActions({ quote, coding, menu, close, extraActions }: Props) {
  const { t: __t } = useI18n();
  const state = useContext(EvidenceContext);
  const [popup, setPopup] = useState<DOMRect | null>(null);
  useEffect(() => {
    if (!popup) return;
    const dismiss = () => setPopup(null);
    const outside = (e: MouseEvent) => {
      if (!(e.target as Element)?.closest(".evidence-dropdown")) dismiss();
    };
    document.addEventListener("mousedown", outside);
    window.addEventListener("resize", dismiss);
    return () => {
      document.removeEventListener("mousedown", outside);
      window.removeEventListener("resize", dismiss);
    };
  }, [popup]);
  if (!state) return null;
  const region = quote.target.kind === "pdf_region";
  const action = (op: Operation, label: string) => (
    <button
      type="button"
      className={menu || popup ? "dropdown-item" : "flat-btn"}
      data-testid={"evidence-" + op}
      onClick={(e) => {
        e.stopPropagation();
        setPopup(null);
        close?.();
        void takeEvidence(state, quote, op, coding);
      }}
    >
      {label}
    </button>
  );
  const primary = region ? action("image", __t("k0558")) : action("raw", __t("k0559"));
  const choices = region ? (
    <>
      {menu && action("region_text", __t("k0560"))}
      {action("save", __t("k0561"))}
      {action("image_source", __t("k0562"))}
      {menu && action("jump", __t("k0563"))}
    </>
  ) : (
    <>
      {state.pdf.reflow?.status === "ready" && action("clean", __t("k0564"))}
      {action("with_citation", __t("k0565"))}
      {action("for_agent", __t("k0566"))}
    </>
  );
  const extras = <>{choices}{quote.quotation_id && action("reference", __t("k0567"))}{extraActions}</>;
  if (menu)
    return (
      <>
        {primary}
        {extras}
      </>
    );
  return (
    <>
      {primary}
      <button
        type="button"
        className="copy-more"
        aria-label={__t("k0568")}
        data-testid="copy-options"
        onClick={(e) => {
          e.stopPropagation();
          setPopup(popup ? null : e.currentTarget.getBoundingClientRect());
        }}
      >
        •••
      </button>
      {region && action("region_text", __t("k0569"))}
      {popup &&
        createPortal(
          <div
            className="dropdown-menu evidence-dropdown"
            style={{
              position: "fixed",
              left: Math.max(6, Math.min(window.innerWidth - 205, popup.left - 60)),
              top: popup.bottom + 245 < window.innerHeight ? popup.bottom + 6 : "auto",
              bottom: popup.bottom + 245 < window.innerHeight ? "auto" : window.innerHeight - popup.top + 5,
              zIndex: 160, maxHeight: Math.max(popup.top,window.innerHeight-popup.bottom)-12, overflowY:"auto",
            }}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => e.stopPropagation()}
          >
            {extras}
          </div>,
          document.body,
        )}
    </>
  );
}

export function RegionImage({
  target,
  large = false,
  onClick,
}: {
  target: PdfRegionTarget;
  large?: boolean;
  onClick?: () => void;
}) {
  const { t: __t } = useI18n();
  const s = useContext(EvidenceContext)!;
  const ref = useRef<HTMLButtonElement>(null);
  const [url, setUrl] = useState(""),
    [failed, setFailed] = useState(false);
  const key = JSON.stringify(target.rect_pt);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setUrl("");
    setFailed(false);
    let alive = true,
      src = "";
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        io.disconnect();
        void (async () => {
          try {
            const blob = await crop(s, target, large ? undefined : Math.min(1.5, 440 / target.rect_pt.width));
            if (alive) {
              src = URL.createObjectURL(blob);
              setUrl(src);
            }
          } catch {
            if (alive) setFailed(true);
          }
        })();
      },
      { rootMargin: "200px" },
    );
    io.observe(el);
    return () => {
      alive = false;
      io.disconnect();
      if (src) URL.revokeObjectURL(src);
    };
  }, [s.pdf.doc, s.pdf.layout, target.raw_sha256, target.page_number, key, large]);
  return (
    <button
      type="button"
      ref={ref}
      className="region-image"
      title={large ? __t("k0570") : __t("k0571")}
      data-testid="region-image"
      onClick={(e) => {
        e.stopPropagation();
        onClick?.();
      }}
    >
      {url ? (
        <img alt={__t("k0572") + target.page_number + __t("k0573")} src={url} />
      ) : failed ? (
        __t("k0574")
      ) : (
        __t("k0575")
      )}
    </button>
  );
}
export function RegionThumbnail({ quote }: { quote: Evidence }) {
  const { t: __t } = useI18n();
  const [open, setOpen] = useState(false);
  const state = useContext(EvidenceContext);
  const t = quote.target;
  if (!state || t.kind !== "pdf_region") return null;
  return (
    <>
      <RegionImage target={t} onClick={() => setOpen(true)} />
      {open &&
        createPortal(
          <div
            className="crop-shade"
            onClick={(e) => {
              e.stopPropagation();
              setOpen(false);
            }}
          >
            <div role="dialog" aria-label={__t("k0576")} className="crop-preview" onClick={(e) => e.stopPropagation()}>
              <RegionImage
                target={t}
                large
                onClick={() => {
                  setOpen(false);
                  state.jump(t.page_number, quote.quotation_id);
                }}
              />
              <div>
                <EvidenceActions quote={quote} menu close={() => setOpen(false)} />
                <button className="flat-btn" onClick={() => setOpen(false)}>
                  {__t("k0312")}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
