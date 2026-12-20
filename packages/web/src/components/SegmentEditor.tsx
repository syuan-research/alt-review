import { useI18n } from "../i18n/index.js";
import React, { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CodeNode, Coding, QuotationTarget } from "@alt-review/core";
import { EvidenceActions, EvidenceContext, takeEvidence } from "./EvidenceActions.js";
import "./segment-editor.css";

interface Props {
  rect: DOMRect;
  anchorElement?: HTMLElement;
  target: QuotationTarget;
  quotationId?: string | null;
  coding?: Coding;
  existingCodeIds: string[];
  existingMemo: string;
  codes: CodeNode[];
  onClose: () => void;
  onSave: (codeIds: string[], memo: string) => Promise<void | boolean>;
  onQuickAddCode: (name: string) => Promise<CodeNode>;
  onDelete?: () => Promise<void>;
  onTrim?: () => void;
  focusMemo?: boolean;
  dropRef?: React.MutableRefObject<((id: string) => void) | null>;
}

export function SegmentEditor({rect, anchorElement, target, quotationId, coding, existingCodeIds, existingMemo, codes,
  onClose, onSave, onQuickAddCode, onDelete, onTrim, focusMemo, dropRef}: Props) {
  const { t: __t } = useI18n();
  const evidence = useContext(EvidenceContext);
  const quote = {target, fields:{}, quotation_id: quotationId ?? undefined};
  const [selected, setSelected] = useState(existingCodeIds);
  const [memo, setMemo] = useState(existingMemo);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const active = useMemo(() => codes.filter(c => !c.merged_into && c.is_codable !== false), [codes]);
  const needle = query.trim().toLowerCase();
  const options = active.filter(c => !needle || c.name.toLowerCase().includes(needle) ||
    c.definition.toLowerCase().includes(needle));
  const templates = [...new Set(active.filter(c => selected.includes(c.code_id)).flatMap(c => c.templates ?? []))];

  useLayoutEffect(() => {
    const el = root.current!;
    const position = () => {
      const {width, height} = el.getBoundingClientRect();
      const anchor = anchorElement?.getClientRects().length ? anchorElement.getBoundingClientRect() : rect;
      const above = anchor.top - 8, below = window.innerHeight - anchor.bottom - 8;
      const y = below >= height || below >= above ? anchor.bottom + 8 : above - height;
      el.style.top = Math.max(8, Math.min(window.innerHeight - height - 8, y)) + "px";
      el.style.left = Math.max(8, Math.min(window.innerWidth - width - 8, anchor.left)) + "px";
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(el);
    window.addEventListener("resize", position);
    return () => { observer.disconnect(); window.removeEventListener("resize", position); };
  }, [rect,anchorElement]);

  // Reliable dismiss via click-outside or global Escape (even when opened from SegmentSheet row menu)
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (root.current?.contains(target)) return;
      if (target.closest(".dropdown-menu, .sg-menu, .left-col-2")) return;
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.key !== "Escape") return;
      e.preventDefault();
      onClose();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  const toggle = (id: string) =>
    setSelected(ids => ids.includes(id) ? ids.filter(i => i !== id) : [...ids, id]);
  const save = async (dropId?: string, createOnly = false) => {
    if (busy) return;
    setBusy(true);
    try {
      const ids = new Set(selected);
      if (dropId) ids.add(dropId);
      if (needle && (createOnly || (!options.length && !dropId && !memo.trim()))) {
        const code = active.find(c => c.name === query.trim()) ?? await onQuickAddCode(query.trim());
        ids.add(code.code_id);
        setSelected([...ids]);
        setQuery("");
      }
      if (!createOnly && await onSave([...ids], memo) !== false) onClose();
    } catch (e) {
      evidence?.toast(e instanceof Error ? e.message : __t("k0424"), true);
    } finally { setBusy(false); }
  };
  useLayoutEffect(() => {
    if (!dropRef) return;
    dropRef.current = id => void save(id);
    return () => { dropRef.current = null; };
  });

  return createPortal(
    <div ref={root} className="segment-editor" role="dialog" aria-label={__t("k1072")} data-testid="code-picker-popover"
      onClick={e => e.stopPropagation()}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape") { e.preventDefault(); onClose(); }
      }}
      onDragOver={e => {
        if (e.dataTransfer.types.includes("application/x-alt-review-code")) {
          e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = "copy";
        }
      }}
      onDrop={e => {
        const id = e.dataTransfer.getData("application/x-alt-review-code");
        if (id) { e.preventDefault(); e.stopPropagation(); void save(id); }
      }}>
      <div className="segment-codes">
        <div className="segment-find">
          <input className="flat-input" type="search" placeholder={__t("k1073")} autoFocus={!focusMemo}
            value={query} onChange={e => setQuery(e.target.value)}
            onKeyDown={e => {
              if (e.nativeEvent.isComposing || e.key !== "Enter") return;
              e.preventDefault();
              void save(undefined, !!needle && !e.ctrlKey && !e.metaKey);
            }}/>
          {needle && !active.some(c => c.name === query.trim()) &&
            <button className="flat-btn" disabled={busy} onClick={() => void save(undefined,true)}>{__t("k1017")}</button>}
          <button type="button" className="micro-btn" aria-label={__t("k0274")} title="Esc" onClick={onClose}>×</button>
        </div>
        <div className="segment-options">
          {options.map(c => <button key={c.code_id} type="button" className="segment-tag"
            title={c.definition || c.name} aria-pressed={selected.includes(c.code_id)}
            onClick={() => toggle(c.code_id)}>
            <span className="code-dot" style={{background:c.color}}/>{c.name}
          </button>)}

        </div>
      </div>
      <div className="segment-notes">
        <textarea className="flat-input" data-testid="code-picker-segment-memo" aria-label={__t("k1074")}
          placeholder={__t("k1075")} autoFocus={focusMemo} value={memo} onChange={e => setMemo(e.target.value)}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return;
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c" && !memo && evidence) {
              e.preventDefault();
              void takeEvidence(evidence, quote, target.kind === "pdf_region" ? "image" : "raw");
            }
            if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void save(); }
          }}/>
        {templates.length > 0 && <div className="wc-templates">{templates.map(t =>
          <button key={t} className="tpl-chip" onClick={() => setMemo(m => m ? m + __t("k1309") + t : t)}>+ {t}</button>)}</div>}
        <div className="segment-actions">
          <button className="flat-btn primary" data-testid="code-picker-save" disabled={busy}
            title={__t("k1076")} onClick={() => void save()}>{__t("k0250")}</button>
          <EvidenceActions quote={quote} coding={coding} extraActions={<>
            {onTrim && <button className="dropdown-item" onClick={() => {onClose(); onTrim();}}>{__t("k1077")}</button>}
            {onDelete && <button className="dropdown-item danger" onClick={() => {onClose(); void onDelete();}}>{__t("k1078")}</button>}
          </>}/>
        </div>
      </div>
    </div>, document.body);
}
