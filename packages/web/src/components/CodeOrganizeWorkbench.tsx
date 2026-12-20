import { translate, useI18n } from "../i18n/index.js";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  CodebookStatsDto,
  CodeNode,
  Coding,
  MergeCodePreview,
  Quotation,
  SourceListItemDto,
} from "@alt-review/core";
import { api } from "../api.js";
import { MUTED_CODE_COLORS } from "../utils.js";

export interface OrganizeUndoEntry {
  label: string;
  undo: () => Promise<void>;
}

interface CodeOrganizeWorkbenchProps {
  projectSlug: string;
  codes: CodeNode[];
  sources: SourceListItemDto[];
  dataVersion: number;
  onPushUndo: (entry: OrganizeUndoEntry) => void;
  onDataMutated: () => Promise<void>;
  onJumpToQuotation: (sourceId: string, quotationId: string, blockId?: string) => void;
  onToast: (msg: string, isError?: boolean) => void;
}

type OrganizeMode = "canvas" | "split";

interface CardPos {
  x: number;
  y: number;
}

interface TreeRow {
  node: CodeNode;
  depth: number;
}

interface AnnotatedEvidenceItem {
  quotation: Quotation;
  coding: Coding;
  sourceTitle: string;
  excerpt: string;
  blockId?: string;
}

const CARD_W = 176;
const CARD_H = 30;
const COL_GAP = 22;
const ROW_GAP = 6;
const CHILD_INDENT = 16;

function excerptFromQuotation(q: Quotation): string {
  const t = q.target;
  if (t.kind === "pdf_region") return `PDF p.${t.page_number} · ${t.excerpt || translate("k0307")}`;
  if (t.kind === "text_span") return t.exact;
  if (t.kind === "multi_span") return t.segments.map((s) => s.exact).join(" … ");
  if (t.kind === "block_range") {
    return t.start_block_id === t.end_block_id
      ? translate("k0397", { v0: t.start_block_id })
      : translate("k0398", { v0: t.start_block_id, v1: t.end_block_id });
  }
  return t.kind === "whole_source" ? translate("k0399") : translate("k0400");
}

function firstBlockFromQuotation(q: Quotation): string | undefined {
  const t = q.target;
  if (t.kind === "text_span" || t.kind === "pdf_region") return t.block_id;
  if (t.kind === "multi_span") return t.segments[0]?.block_id;
  if (t.kind === "block_range") return t.start_block_id;
  return undefined;
}

function flattenActiveTree(activeCodes: CodeNode[]): TreeRow[] {
  const byParent = new Map<string | null, CodeNode[]>();
  const idSet = new Set(activeCodes.map((c) => c.code_id));
  for (const c of activeCodes) {
    const pid = c.parent_id && idSet.has(c.parent_id) ? c.parent_id : null;
    const arr = byParent.get(pid);
    if (arr) arr.push(c);
    else byParent.set(pid, [c]);
  }
  const out: TreeRow[] = [];
  const visited = new Set<string>();
  const walk = (pid: string | null, depth: number) => {
    for (const node of byParent.get(pid) ?? []) {
      if (visited.has(node.code_id)) continue;
      visited.add(node.code_id);
      out.push({ node, depth });
      walk(node.code_id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

function computeAutoLayout(activeCodes: CodeNode[]): Record<string, CardPos> {
  const idSet = new Set(activeCodes.map((c) => c.code_id));
  const byParent = new Map<string | null, CodeNode[]>();
  for (const c of activeCodes) {
    const pid = c.parent_id && idSet.has(c.parent_id) ? c.parent_id : null;
    const arr = byParent.get(pid);
    if (arr) arr.push(c);
    else byParent.set(pid, [c]);
  }
  const roots = byParent.get(null) ?? [];
  const positions: Record<string, CardPos> = {};
  const maxCols = Math.max(1, Math.min(5, Math.ceil(Math.sqrt(Math.max(roots.length, 1)))));

  const visited = new Set<string>();
  const collectBranch = (node: CodeNode, depth: number, out: TreeRow[]) => {
    if (visited.has(node.code_id)) return;
    visited.add(node.code_id);
    out.push({ node, depth });
    for (const ch of byParent.get(node.code_id) ?? []) {
      collectBranch(ch, depth + 1, out);
    }
  };

  // Place each root branch in a compact MAXQDA-density grid of columns
  const colY = new Array<number>(maxCols).fill(18);
  roots.forEach((root, idx) => {
    const branch: TreeRow[] = [];
    collectBranch(root, 0, branch);
    let col = idx < maxCols ? idx : 0;
    if (idx >= maxCols) {
      for (let i = 1; i < maxCols; i++) {
        if (colY[i] < colY[col]) col = i;
      }
    }
    const baseX = 18 + col * (CARD_W + COL_GAP + 18);
    let y = colY[col];
    for (const row of branch) {
      positions[row.node.code_id] = {
        x: baseX + Math.min(row.depth, 3) * CHILD_INDENT,
        y,
      };
      y += CARD_H + ROW_GAP;
    }
    colY[col] = y + 14;
  });

  // Any orphan cycles fallback
  let extraY = Math.max(...colY, 28);
  for (const c of activeCodes) {
    if (!positions[c.code_id]) {
      positions[c.code_id] = { x: 28, y: extraY };
      extraY += CARD_H + ROW_GAP;
    }
  }
  return positions;
}

function loadSavedPositions(slug: string): Record<string, CardPos> {
  try {
    const raw = window.localStorage.getItem(`tc.organizeLayout.v3.${slug}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, CardPos> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (
        v &&
        typeof v === "object" &&
        typeof (v as CardPos).x === "number" &&
        typeof (v as CardPos).y === "number" &&
        Number.isFinite((v as CardPos).x) &&
        Number.isFinite((v as CardPos).y)
      ) {
        out[k] = { x: Math.max(8, (v as CardPos).x), y: Math.max(8, (v as CardPos).y) };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function savePositions(slug: string, pos: Record<string, CardPos>): void {
  try {
    window.localStorage.setItem(`tc.organizeLayout.v3.${slug}`, JSON.stringify(pos));
  } catch {
    // ignore storage quota errors
  }
}

/* ==================== INLINE EDITABLE CODE INSPECTOR / COLUMN ==================== */

interface CodeColumnCardProps {
  code: CodeNode;
  allActiveCodes: CodeNode[];
  ownCount: number;
  branchCount: number;
  hasChildren: boolean;
  evidence: AnnotatedEvidenceItem[];
  branchEvidence: AnnotatedEvidenceItem[];
  compact?: boolean;
  onSavePatch: (
    codeId: string,
    patch: { name?: string; color?: string; memo?: string; definition?: string; is_codable?: boolean },
  ) => Promise<void>;
  onReparent?: (codeId: string, newParentId: string | null) => Promise<void>;
  isDescendant: (candidateId: string, ancestorId: string) => boolean;
  onJumpToQuotation: (sourceId: string, quotationId: string, blockId?: string) => void;
  onRemoveFromCompare?: () => void;
  otherCompareCodes?: CodeNode[];
  onRequestQuickMerge?: (fromId: string, toId: string) => void;
}

const CodeColumnCard: React.FC<CodeColumnCardProps> = ({
  code,
  allActiveCodes,
  ownCount,
  branchCount,
  hasChildren,
  evidence,
  branchEvidence,
  compact = false,
  onSavePatch,
  onReparent,
  isDescendant,
  onJumpToQuotation,
  onRemoveFromCompare,
  otherCompareCodes,
  onRequestQuickMerge,
}) => {
  const { t: __t } = useI18n();
  const [nameDraft, setNameDraft] = useState(code.name);
  const [memoDraft, setMemoDraft] = useState(code.memo ?? "");
  const [defDraft, setDefDraft] = useState(code.definition ?? "");
  const [includeChildren, setIncludeChildren] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showColorRow, setShowColorRow] = useState(false);

  useEffect(() => {
    setNameDraft(code.name);
    setMemoDraft(code.memo ?? "");
    setDefDraft(code.definition ?? "");
  }, [code.code_id, code.name, code.memo, code.definition]);

  const memoDirty = memoDraft !== (code.memo ?? "");
  const defDirty = defDraft !== (code.definition ?? "");
  const nameDirty = nameDraft.trim() !== "" && nameDraft.trim() !== code.name;

  const commitPatch = async (patch: {
    name?: string;
    color?: string;
    memo?: string;
    definition?: string;
    is_codable?: boolean;
  }) => {
    setSaving(true);
    try {
      await onSavePatch(code.code_id, patch);
    } finally {
      setSaving(false);
    }
  };

  const shownEvidence = includeChildren && hasChildren ? branchEvidence : evidence;

  const parentCandidates = useMemo(
    () =>
      allActiveCodes.filter(
        (c) => c.code_id !== code.code_id && !isDescendant(c.code_id, code.code_id),
      ),
    [allActiveCodes, code.code_id, isDescendant],
  );

  return (
    <div className={`org-detail-col${compact ? " compact" : ""}`} data-testid={`org-detail-${code.code_id}`}>
      <div className="org-detail-stripe" style={{ background: code.color }} />
      <div className="org-detail-head">
        <div className="org-detail-title-row">
          <button
            type="button"
            className="org-color-dot-btn"
            style={{ background: code.color }}
            title={__t("k0401")}
            onClick={() => setShowColorRow((v) => !v)}
          />
          <input
            type="text"
            className="org-name-input"
            value={nameDraft}
            onChange={(e) => setNameDraft(e.target.value)}
            onBlur={() => {
              if (nameDirty) void commitPatch({ name: nameDraft.trim() });
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && nameDirty) {
                e.currentTarget.blur();
              }
            }}
            aria-label={__t("k0402")}
          />
          <span className="org-cnt-pill" title={__t("k0403")}>
            {hasChildren ? `${ownCount} (${branchCount})` : ownCount}
          </span>
          {onRemoveFromCompare && (
            <button
              type="button"
              className="micro-btn"
              onClick={onRemoveFromCompare}
              title={__t("k0404")}
            >
              ×
            </button>
          )}
        </div>

        {showColorRow && (
          <div className="org-swatch-row">
            {MUTED_CODE_COLORS.map((hex) => (
              <button
                key={hex}
                type="button"
                className={`swatch${code.color === hex ? " picked" : ""}`}
                style={{ background: hex }}
                onClick={() => {
                  setShowColorRow(false);
                  void commitPatch({ color: hex });
                }}
                aria-label={__t("k0405", { v0: hex })}
              />
            ))}
          </div>
        )}

        <div className="org-meta-controls">
          {onReparent && (
            <label className="org-parent-label">
              <span>{__t("k0406")}</span>
              <select
                className="org-parent-select"
                value={code.parent_id ?? ""}
                onChange={(e) => void onReparent(code.code_id, e.target.value || null)}
              >
                <option value="">{__t("k0407")}</option>
                {parentCandidates.map((p) => (
                  <option key={p.code_id} value={p.code_id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {otherCompareCodes && otherCompareCodes.length > 0 && onRequestQuickMerge && (
            <div className="org-quick-merge-row">
              {otherCompareCodes.map((other) => (
                <button
                  key={other.code_id}
                  type="button"
                  className="micro-btn"
                  title={__t("k0408", { v0: code.name, v1: other.name })}
                  onClick={() => onRequestQuickMerge(code.code_id, other.code_id)}
                >
                  {__t("k0409")}{other.name.slice(0, 8)}{__t("k1304")}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Primary Code Memo */}
      <div className="org-memo-box">
        <div className="org-sec-head">
          <span>{__t("k0410")}</span>
          {memoDirty && (
            <button
              type="button"
              className="flat-btn primary"
              style={{ height: 22, padding: "0 8px", fontSize: "var(--fs-2xs)" }}
              disabled={saving}
              onClick={() => void commitPatch({ memo: memoDraft })}
            >
              {__t("k0250")}
            </button>
          )}
        </div>
        <textarea
          className="org-memo-textarea"
          rows={compact ? 3 : 4}
          placeholder={__t("k0411")}
          value={memoDraft}
          onChange={(e) => setMemoDraft(e.target.value)}
          onBlur={() => {
            if (memoDirty) void commitPatch({ memo: memoDraft });
          }}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && memoDirty) {
              e.preventDefault();
              void commitPatch({ memo: memoDraft });
            }
          }}
        />
      </div>

      {/* Collapsed Definition & Advanced */}
      <details className="org-adv-details">
        <summary>
          <span>{__t("k0412")}</span>
          {code.definition?.trim() ? <span className="org-has-def-dot">{__t("k0413")}</span> : null}
          {code.is_codable === false ? <span className="org-has-def-dot">{__t("k0414")}</span> : null}
        </summary>
        <div className="org-adv-body">
          <textarea
            className="org-memo-textarea"
            rows={2}
            placeholder={__t("k0415")}
            value={defDraft}
            onChange={(e) => setDefDraft(e.target.value)}
            onBlur={() => {
              if (defDirty) void commitPatch({ definition: defDraft });
            }}
          />
          <label className="org-codable-chk">
            <input
              type="checkbox"
              checked={code.is_codable !== false}
              onChange={(e) => void commitPatch({ is_codable: e.target.checked })}
            />
            <span>{__t("k0416")}</span>
          </label>
        </div>
      </details>

      {/* Evidence Excerpts List */}
      <div className="org-evidence-sec">
        <div className="org-sec-head">
          <span>{__t("k0417")}{shownEvidence.length})</span>
          {hasChildren && (
            <label className="org-include-ch">
              <input
                type="checkbox"
                checked={includeChildren}
                onChange={(e) => setIncludeChildren(e.target.checked)}
              />
              <span>{__t("k0418")}</span>
            </label>
          )}
        </div>
        <div className="org-evidence-list">
          {shownEvidence.length === 0 ? (
            <div className="org-evidence-empty">{__t("k0419")}</div>
          ) : (
            shownEvidence.map((item) => (
              <button
                key={`${item.coding.coding_id}:${item.quotation.quotation_id}`}
                type="button"
                className="org-evidence-item"
                onClick={() =>
                  onJumpToQuotation(item.quotation.source_id, item.quotation.quotation_id, item.blockId)
                }
                title={__t("k0420")}
              >
                <div className="org-ev-src">{item.sourceTitle}</div>
                <div className="org-ev-excerpt">{item.excerpt}</div>
                {item.coding.memo?.trim() && (
                  <div className="org-ev-memo">Memo{__t("k1308")}{item.coding.memo}</div>
                )}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};

/* ==================== MAIN DUAL-MODE WORKBENCH ==================== */

export const CodeOrganizeWorkbench: React.FC<CodeOrganizeWorkbenchProps> = ({
  projectSlug,
  codes,
  sources,
  dataVersion,
  onPushUndo,
  onDataMutated,
  onJumpToQuotation,
  onToast,
}) => {
  const { t: __t } = useI18n();
  const [mode, setMode] = useState<OrganizeMode>(() => {
    try {
      const saved = window.localStorage.getItem("tc.organizeMode");
      if (saved === "canvas" || saved === "split") return saved;
    } catch {
      // ignore
    }
    return "canvas";
  });
  useEffect(() => {
    try {
      window.localStorage.setItem("tc.organizeMode", mode);
    } catch {
      // ignore
    }
  }, [mode]);

  const [query, setQuery] = useState("");
  const [stats, setStats] = useState<CodebookStatsDto | null>(null);
  const [quotations, setQuotations] = useState<Quotation[]>([]);
  const [codings, setCodings] = useState<Coding[]>([]);
  const [loadingData, setLoadingData] = useState(false);

  // Selection state (shared across both modes!)
  const [selectedOrder, setSelectedOrder] = useState<string[]>([]);
  const selectedIds = useMemo(() => new Set(selectedOrder), [selectedOrder]);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const lastTreeClickIdxRef = useRef<number | null>(null);

  // Inline creation / batch popovers (ZERO window.prompt)
  const [showNewCode, setShowNewCode] = useState(false);
  const [newCodeName, setNewCodeName] = useState("");
  const [newCodeColor, setNewCodeColor] = useState(MUTED_CODE_COLORS[0]);

  const [showGroupParent, setShowGroupParent] = useState(false);
  const [groupParentName, setGroupParentName] = useState("");
  const [groupParentColor, setGroupParentColor] = useState(MUTED_CODE_COLORS[2]);

  const [showBatchColor, setShowBatchColor] = useState(false);

  // Merge confirmation state (used by batch merge, canvas overlap drop, tree drop, and compare quick merge)
  const [pendingMerge, setPendingMerge] = useState<{
    fromIds: string[];
    toId: string;
    preview: MergeCodePreview | null;
    loading: boolean;
  } | null>(null);

  // Canvas-specific state
  const [zoom, setZoom] = useState<number>(1);
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [positions, setPositions] = useState<Record<string, CardPos>>({});
  const canvasScrollRef = useRef<HTMLDivElement | null>(null);
  const canvasBoardRef = useRef<HTMLDivElement | null>(null);
  const [dragHoverCardId, setDragHoverCardId] = useState<string | null>(null);
  const [dragAltPressed, setDragAltPressed] = useState(false);
  const [hoveredCardId, setHoveredCardId] = useState<string | null>(null);
  const [draggingIds, setDraggingIds] = useState<Set<string>>(new Set());
  const [marquee, setMarquee] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const [dropChoice, setDropChoice] = useState<{
    draggedId: string;
    targetId: string;
    x: number;
    y: number;
    mergePreview: MergeCodePreview | null;
  } | null>(null);

  // Split-tree drag state (deferred rAF so Chromium doesn't cancel drag)
  const [treeDragId, setTreeDragId] = useState<string | null>(null);
  const [treeDropTarget, setTreeDropTarget] = useState<{
    codeId: string;
    action: "reparent" | "merge";
  } | null>(null);
  const treeDragRafRef = useRef<number | null>(null);

  const activeCodes = useMemo(() => codes.filter((c) => !c.merged_into), [codes]);
  const codeMap = useMemo(() => new Map(codes.map((c) => [c.code_id, c])), [codes]);
  const sourceMap = useMemo(() => new Map(sources.map((s) => [s.source_id, s])), [sources]);
  const treeRows = useMemo(() => flattenActiveTree(activeCodes), [activeCodes]);

  const childrenMap = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const c of activeCodes) {
      if (c.parent_id) {
        const arr = m.get(c.parent_id);
        if (arr) arr.push(c.code_id);
        else m.set(c.parent_id, [c.code_id]);
      }
    }
    return m;
  }, [activeCodes]);

  const isDescendant = useCallback(
    (candidateId: string, ancestorId: string): boolean => {
      let cur = codeMap.get(candidateId)?.parent_id ?? null;
      const seen = new Set<string>();
      while (cur) {
        if (cur === ancestorId) return true;
        if (seen.has(cur)) return false;
        seen.add(cur);
        cur = codeMap.get(cur)?.parent_id ?? null;
      }
      return false;
    },
    [codeMap],
  );

  // Fetch project-wide stats + annotations
  useEffect(() => {
    let cancelled = false;
    setLoadingData(true);
    Promise.all([api.getCodebookStats(projectSlug), api.getProjectAnnotations(projectSlug)])
      .then(([st, anns]) => {
        if (cancelled) return;
        setStats(st);
        setQuotations(anns.quotations);
        setCodings(anns.codings);
      })
      .catch((err) => {
        if (!cancelled) onToast(err instanceof Error ? err.message : __t("k0421"), true);
      })
      .finally(() => {
        if (!cancelled) setLoadingData(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectSlug, dataVersion, onToast]);

  // Clean up stale selections when codes change
  useEffect(() => {
    const activeSet = new Set(activeCodes.map((c) => c.code_id));
    setSelectedOrder((prev) => {
      const next = prev.filter((id) => activeSet.has(id));
      return next.length === prev.length ? prev : next;
    });
    setFocusedId((prev) => (prev && activeSet.has(prev) ? prev : activeCodes[0]?.code_id ?? null));
  }, [activeCodes]);

  // Load & reconcile canvas positions
  useEffect(() => {
    const saved = loadSavedPositions(projectSlug);
    const auto = computeAutoLayout(activeCodes);
    const merged: Record<string, CardPos> = {};
    let addedAny = false;
    for (const c of activeCodes) {
      if (saved[c.code_id]) {
        merged[c.code_id] = saved[c.code_id];
      } else {
        merged[c.code_id] = auto[c.code_id] ?? { x: 28, y: 28 };
        addedAny = true;
      }
    }
    setPositions(merged);
    if (addedAny && activeCodes.length > 0) {
      savePositions(projectSlug, merged);
    }
  }, [projectSlug, activeCodes]);

  // Fetch live merge preview whenever pendingMerge changes
  useEffect(() => {
    if (!pendingMerge || pendingMerge.fromIds.length === 0) return;
    let cancelled = false;
    const primaryFrom = pendingMerge.fromIds[0];
    api
      .previewMergeCode(projectSlug, { from_code_id: primaryFrom, to_code_id: pendingMerge.toId })
      .then((preview) => {
        if (!cancelled) {
          setPendingMerge((cur) =>
            cur && cur.toId === pendingMerge.toId && cur.fromIds[0] === primaryFrom
              ? { ...cur, preview, loading: false }
              : cur,
          );
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPendingMerge((cur) => (cur ? { ...cur, loading: false } : cur));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [projectSlug, pendingMerge?.toId, pendingMerge?.fromIds.join(",")]);

  // Fetch merge preview for canvas dropChoice
  useEffect(() => {
    if (!dropChoice) return;
    let cancelled = false;
    api
      .previewMergeCode(projectSlug, {
        from_code_id: dropChoice.draggedId,
        to_code_id: dropChoice.targetId,
      })
      .then((preview) => {
        if (!cancelled) {
          setDropChoice((cur) =>
            cur && cur.draggedId === dropChoice.draggedId && cur.targetId === dropChoice.targetId
              ? { ...cur, mergePreview: preview }
              : cur,
          );
        }
      })
      .catch(() => {
        // ignore preview failure
      });
    return () => {
      cancelled = true;
    };
  }, [projectSlug, dropChoice?.draggedId, dropChoice?.targetId]);

  // Derived stats & evidence maps
  const statsMap = useMemo(() => {
    const m = new Map<string, { own: number; total: number }>();
    for (const s of stats?.codes ?? []) {
      m.set(s.code_id, { own: s.own_count, total: s.branch_total_count });
    }
    return m;
  }, [stats]);

  const quotationMap = useMemo(() => new Map(quotations.map((q) => [q.quotation_id, q])), [quotations]);

  const evidenceByCode = useMemo(() => {
    const m = new Map<string, AnnotatedEvidenceItem[]>();
    for (const coding of codings) {
      const q = quotationMap.get(coding.quotation_id);
      if (!q) continue;
      const src = sourceMap.get(q.source_id);
      const item: AnnotatedEvidenceItem = {
        quotation: q,
        coding,
        sourceTitle: src?.title ?? q.source_id,
        excerpt: excerptFromQuotation(q),
        blockId: firstBlockFromQuotation(q),
      };
      for (const cid of coding.code_ids) {
        const arr = m.get(cid);
        if (arr) arr.push(item);
        else m.set(cid, [item]);
      }
    }
    return m;
  }, [codings, quotationMap, sourceMap]);

  const getBranchEvidence = useCallback(
    (rootId: string): AnnotatedEvidenceItem[] => {
      const ids = new Set<string>();
      const walk = (id: string) => {
        if (ids.has(id)) return;
        ids.add(id);
        for (const ch of childrenMap.get(id) ?? []) walk(ch);
      };
      walk(rootId);
      const seenCoding = new Set<string>();
      const out: AnnotatedEvidenceItem[] = [];
      for (const cid of ids) {
        for (const item of evidenceByCode.get(cid) ?? []) {
          if (seenCoding.has(item.coding.coding_id)) continue;
          seenCoding.add(item.coding.coding_id);
          out.push(item);
        }
      }
      return out;
    },
    [childrenMap, evidenceByCode],
  );

  // Filter rows by search query
  const matchingIds = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return null;
    const set = new Set<string>();
    for (const c of activeCodes) {
      if (
        c.name.toLowerCase().includes(trimmed) ||
        (c.memo ?? "").toLowerCase().includes(trimmed) ||
        (c.definition ?? "").toLowerCase().includes(trimmed)
      ) {
        set.add(c.code_id);
      }
    }
    return set;
  }, [activeCodes, query]);

  const visibleTreeRows = useMemo(() => {
    if (!matchingIds) return treeRows;
    return treeRows.filter((r) => matchingIds.has(r.node.code_id));
  }, [treeRows, matchingIds]);

  /* ==================== MUTATIONS (ALL UNDOABLE) ==================== */

  const handleSavePatch = useCallback(
    async (
      codeId: string,
      patch: { name?: string; color?: string; memo?: string; definition?: string; is_codable?: boolean },
    ) => {
      const prev = codeMap.get(codeId);
      try {
        await api.patchCode(projectSlug, codeId, patch);
        if (prev) {
          onPushUndo({
            label: __t("k0422", { v0: prev.name }),
            undo: async () => {
              await api.patchCode(projectSlug, codeId, {
                name: prev.name,
                color: prev.color,
                memo: prev.memo ?? "",
                definition: prev.definition,
                is_codable: prev.is_codable !== false,
              });
              await onDataMutated();
            },
          });
        }
        await onDataMutated();
        onToast(__t("k0423"));
      } catch (err) {
        onToast(err instanceof Error ? err.message : __t("k0424"), true);
      }
    },
    [projectSlug, codeMap, onPushUndo, onDataMutated, onToast],
  );

  const handleReparentSingle = useCallback(
    async (codeId: string, newParentId: string | null) => {
      const node = codeMap.get(codeId);
      if (!node || node.parent_id === newParentId) return;
      if (newParentId && (newParentId === codeId || isDescendant(newParentId, codeId))) {
        onToast(__t("k0425"), true);
        return;
      }
      const prevParent = node.parent_id;
      try {
        await api.moveCode(projectSlug, codeId, newParentId);
        onPushUndo({
          label: __t("k0426", { v0: node.name }),
          undo: async () => {
            await api.moveCode(projectSlug, codeId, prevParent);
            await onDataMutated();
          },
        });
        await onDataMutated();
        const targetName = newParentId ? codeMap.get(newParentId)?.name ?? newParentId : __t("k0427");
        onToast(__t("k0428", { v0: node.name, v1: targetName }));
      } catch (err) {
        onToast(err instanceof Error ? err.message : __t("k0429"), true);
      }
    },
    [projectSlug, codeMap, isDescendant, onPushUndo, onDataMutated, onToast],
  );

  const handleCreateNewCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newCodeName.trim();
    if (!name) return;
    try {
      const created = await api.addCode(projectSlug, { name, color: newCodeColor });
      setNewCodeName("");
      setShowNewCode(false);
      setFocusedId(created.code_id);
      setSelectedOrder([created.code_id]);
      await onDataMutated();
      onToast(__t("k0430", { v0: created.name }));
    } catch (err) {
      onToast(err instanceof Error ? err.message : __t("k0030"), true);
    }
  };

  const handleGroupUnderNewParent = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = groupParentName.trim();
    if (!name || selectedOrder.length === 0) return;
    // Preserve internal parent-child links among selected nodes: only reparent top-most selected nodes
    const toMove = selectedOrder.filter((id) => {
      const pid = codeMap.get(id)?.parent_id;
      return !pid || !selectedIds.has(pid);
    });
    const prevParents = toMove.map((id) => ({
      codeId: id,
      prevParentId: codeMap.get(id)?.parent_id ?? null,
    }));
    try {
      const parent = await api.addCode(projectSlug, { name, color: groupParentColor });
      for (const id of toMove) {
        await api.moveCode(projectSlug, id, parent.code_id);
      }
      // Position new parent cleanly above the moved children on canvas
      setPositions((prev) => {
        const xs = toMove.map((id) => prev[id]?.x ?? 40);
        const ys = toMove.map((id) => prev[id]?.y ?? 80);
        const minX = Math.max(16, Math.min(...xs) - 16);
        const minY = Math.max(16, Math.min(...ys) - (CARD_H + 24));
        const next = { ...prev, [parent.code_id]: { x: minX, y: minY } };
        savePositions(projectSlug, next);
        return next;
      });
      onPushUndo({
        label: __t("k0431", { v0: parent.name }),
        undo: async () => {
          for (const item of prevParents) {
            await api.moveCode(projectSlug, item.codeId, item.prevParentId);
          }
          await onDataMutated();
        },
      });
      setGroupParentName("");
      setShowGroupParent(false);
      setFocusedId(parent.code_id);
      setSelectedOrder([parent.code_id]);
      await onDataMutated();
      onToast(__t("k0432", { v0: toMove.length, v1: parent.name }));
    } catch (err) {
      onToast(err instanceof Error ? err.message : __t("k0433"), true);
    }
  };

  const handleBatchMoveToRoot = async () => {
    const toMove = selectedOrder.filter((id) => Boolean(codeMap.get(id)?.parent_id));
    if (toMove.length === 0) {
      onToast(__t("k0434"));
      return;
    }
    const prevParents = toMove.map((id) => ({
      codeId: id,
      prevParentId: codeMap.get(id)?.parent_id ?? null,
    }));
    try {
      for (const id of toMove) {
        await api.moveCode(projectSlug, id, null);
      }
      onPushUndo({
        label: __t("k0435", { v0: toMove.length }),
        undo: async () => {
          for (const item of prevParents) {
            await api.moveCode(projectSlug, item.codeId, item.prevParentId);
          }
          await onDataMutated();
        },
      });
      await onDataMutated();
      onToast(__t("k0436", { v0: toMove.length }));
    } catch (err) {
      onToast(err instanceof Error ? err.message : __t("k0437"), true);
    }
  };

  const handleBatchColor = async (hex: string) => {
    const targets = selectedOrder.filter((id) => codeMap.get(id)?.color !== hex);
    if (targets.length === 0) {
      setShowBatchColor(false);
      return;
    }
    const prevColors = targets.map((id) => ({
      codeId: id,
      prevColor: codeMap.get(id)?.color ?? MUTED_CODE_COLORS[0],
    }));
    try {
      for (const id of targets) {
        await api.patchCode(projectSlug, id, { color: hex });
      }
      onPushUndo({
        label: __t("k0438", { v0: targets.length }),
        undo: async () => {
          for (const item of prevColors) {
            await api.patchCode(projectSlug, item.codeId, { color: item.prevColor });
          }
          await onDataMutated();
        },
      });
      setShowBatchColor(false);
      await onDataMutated();
      onToast(__t("k0439", { v0: targets.length }));
    } catch (err) {
      onToast(err instanceof Error ? err.message : __t("k0440"), true);
    }
  };

  const openMergeConfirm = useCallback((fromIds: string[], toId: string) => {
    const cleanFrom = fromIds.filter((id) => id !== toId);
    if (cleanFrom.length === 0) return;
    setPendingMerge({ fromIds: cleanFrom, toId, preview: null, loading: true });
  }, []);

  const executePendingMerge = async () => {
    if (!pendingMerge) return;
    const { fromIds, toId } = pendingMerge;
    const opIds: string[] = [];
    let totalMigrated = 0;
    try {
      for (const fromId of fromIds) {
        const res = await api.mergeCodes(projectSlug, { from_code_id: fromId, to_code_id: toId });
        opIds.push(res.op_id);
        totalMigrated += res.migrated_codings;
      }
      const targetName = codeMap.get(toId)?.name ?? toId;
      onPushUndo({
        label: __t("k0441", { v0: targetName }),
        undo: async () => {
          for (let i = opIds.length - 1; i >= 0; i--) {
            await api.undoCodebookOp(projectSlug, opIds[i]);
          }
          await onDataMutated();
        },
      });
      setPendingMerge(null);
      setDropChoice(null);
      setFocusedId(toId);
      setSelectedOrder([toId]);
      await onDataMutated();
      onToast(__t("k0442", { v0: fromIds.length, v1: targetName, v2: totalMigrated }));
    } catch (err) {
      onToast(err instanceof Error ? err.message : __t("k0443"), true);
    }
  };

  /* ==================== CANVAS POINTER DRAG & MARQUEE ==================== */

  const handleAutoLayout = () => {
    const next = computeAutoLayout(activeCodes);
    setPositions(next);
    savePositions(projectSlug, next);
    setDropChoice(null);
    onToast(__t("k0444"));
  };

  const handleCardPointerDown = (e: React.PointerEvent<HTMLDivElement>, codeId: string) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    setDropChoice(null);

    const toggleMulti = e.shiftKey || e.ctrlKey || e.metaKey;
    let nextSelected: string[];
    if (toggleMulti) {
      if (selectedIds.has(codeId)) {
        nextSelected = selectedOrder.filter((id) => id !== codeId);
      } else {
        nextSelected = [...selectedOrder, codeId];
      }
      setSelectedOrder(nextSelected);
      setFocusedId(codeId);
    } else if (selectedIds.has(codeId)) {
      nextSelected = selectedOrder;
      setFocusedId(codeId);
    } else {
      nextSelected = [codeId];
      setSelectedOrder(nextSelected);
      setFocusedId(codeId);
    }

    const movingIds = selectedIds.has(codeId) && !toggleMulti ? selectedOrder : [codeId];
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const originPos: Record<string, CardPos> = {};
    for (const id of movingIds) {
      originPos[id] = positions[id] ?? { x: 28, y: 28 };
    }
    let moved = false;
    let latestPositions = positions;
    let lastOverlapTarget: string | null = null;

    const findOverlapTarget = (
      dragId: string,
      x: number,
      y: number,
      pointerClientX: number,
      pointerClientY: number,
    ): string | null => {
      const cx = x + CARD_W / 2;
      const cy = y + CARD_H / 2;
      const boardRect = canvasBoardRef.current?.getBoundingClientRect();
      const px = boardRect ? (pointerClientX - boardRect.left) / zoom : cx;
      const py = boardRect ? (pointerClientY - boardRect.top) / zoom : cy;
      for (const c of activeCodes) {
        if (c.code_id === dragId) continue;
        const p = latestPositions[c.code_id];
        if (!p) continue;
        const hitCenter =
          cx >= p.x - 10 && cx <= p.x + CARD_W + 10 && cy >= p.y - 10 && cy <= p.y + CARD_H + 10;
        const hitPointer =
          px >= p.x - 8 && px <= p.x + CARD_W + 8 && py >= p.y - 8 && py <= p.y + CARD_H + 8;
        if (hitCenter || hitPointer) {
          return c.code_id;
        }
      }
      return null;
    };

    let lastAltPressed = e.altKey;

    const onKeyToggle = (ev: KeyboardEvent) => {
      if (ev.key === "Alt") {
        lastAltPressed = ev.altKey;
        setDragAltPressed(ev.altKey);
      }
    };

    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startClientX) / zoom;
      const dy = (ev.clientY - startClientY) / zoom;
      if (!moved && Math.hypot(dx, dy) < 5) return;
      if (!moved) {
        moved = true;
        setDraggingIds(new Set(movingIds));
        setHoveredCardId(null);
      }
      lastAltPressed = ev.altKey;
      setDragAltPressed(ev.altKey);
      const next: Record<string, CardPos> = { ...latestPositions };
      for (const id of movingIds) {
        const orig = originPos[id];
        next[id] = {
          x: Math.max(8, Math.round(orig.x + dx)),
          y: Math.max(8, Math.round(orig.y + dy)),
        };
      }
      latestPositions = next;
      setPositions(next);
      if (movingIds.length === 1) {
        const p = next[codeId];
        const hit = findOverlapTarget(codeId, p.x, p.y, ev.clientX, ev.clientY);
        lastOverlapTarget = hit;
        setDragHoverCardId(hit);
      }
    };

    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("keydown", onKeyToggle);
      window.removeEventListener("keyup", onKeyToggle);
      const isMergeIntent = ev.altKey || lastAltPressed;
      setDraggingIds(new Set());
      setDragHoverCardId(null);
      setDragAltPressed(false);
      if (!moved) return;

      if (movingIds.length === 1 && lastOverlapTarget) {
        if (isMergeIntent) {
          const reverted = { ...latestPositions, [codeId]: originPos[codeId] };
          setPositions(reverted);
          openMergeConfirm([codeId], lastOverlapTarget);
        } else {
          const cycleBlocked = isDescendant(lastOverlapTarget, codeId);
          if (cycleBlocked) {
            const reverted = { ...latestPositions, [codeId]: originPos[codeId] };
            setPositions(reverted);
          } else {
            const targetPos = latestPositions[lastOverlapTarget] ?? { x: 24, y: 24 };
            const snapped = {
              ...latestPositions,
              [codeId]: {
                x: Math.max(8, targetPos.x + CHILD_INDENT),
                y: Math.max(8, targetPos.y + CARD_H + ROW_GAP),
              },
            };
            setPositions(snapped);
            savePositions(projectSlug, snapped);
          }
          void handleReparentSingle(codeId, lastOverlapTarget);
        }
      } else {
        savePositions(projectSlug, latestPositions);
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("keydown", onKeyToggle);
    window.addEventListener("keyup", onKeyToggle);
  };

  const handleCanvasBgPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest(".org-card, .org-drop-popover")) return;
    setDropChoice(null);
    const board = canvasBoardRef.current;
    if (!board) return;
    const rect = board.getBoundingClientRect();
    const x1 = (e.clientX - rect.left) / zoom;
    const y1 = (e.clientY - rect.top) / zoom;
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    const baseSelection = additive ? selectedOrder : [];
    let dragged = false;

    const onMove = (ev: PointerEvent) => {
      const x2 = (ev.clientX - rect.left) / zoom;
      const y2 = (ev.clientY - rect.top) / zoom;
      if (!dragged && Math.hypot(x2 - x1, y2 - y1) < 6) return;
      dragged = true;
      setMarquee({ x1, y1, x2, y2 });
      const minX = Math.min(x1, x2);
      const maxX = Math.max(x1, x2);
      const minY = Math.min(y1, y2);
      const maxY = Math.max(y1, y2);
      const hitIds: string[] = [...baseSelection];
      const hitSet = new Set(hitIds);
      for (const c of activeCodes) {
        const p = positions[c.code_id];
        if (!p) continue;
        const intersects =
          p.x < maxX && p.x + CARD_W > minX && p.y < maxY && p.y + CARD_H > minY;
        if (intersects && !hitSet.has(c.code_id)) {
          hitIds.push(c.code_id);
          hitSet.add(c.code_id);
        }
      }
      setSelectedOrder(hitIds);
      if (hitIds.length > 0) setFocusedId(hitIds[hitIds.length - 1]);
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setMarquee(null);
      if (!dragged && !additive) {
        setSelectedOrder([]);
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  /* ==================== TREE MULTI-SELECT ==================== */

  const handleToggleTreeRow = (codeId: string, rowIdx: number, shiftKey: boolean) => {
    if (shiftKey && lastTreeClickIdxRef.current !== null) {
      const a = Math.min(lastTreeClickIdxRef.current, rowIdx);
      const b = Math.max(lastTreeClickIdxRef.current, rowIdx);
      const rangeIds = visibleTreeRows.slice(a, b + 1).map((r) => r.node.code_id);
      setSelectedOrder((prev) => {
        const next = [...prev];
        const set = new Set(next);
        for (const id of rangeIds) {
          if (!set.has(id)) {
            next.push(id);
            set.add(id);
          }
        }
        return next;
      });
      setFocusedId(codeId);
      return;
    }
    lastTreeClickIdxRef.current = rowIdx;
    setSelectedOrder((prev) =>
      prev.includes(codeId) ? prev.filter((id) => id !== codeId) : [...prev, codeId],
    );
    setFocusedId(codeId);
  };

  /* ==================== COMPUTED BOARD SIZE & COMPARE COLS ==================== */

  const boardSize = useMemo(() => {
    let maxX = 1100;
    let maxY = 720;
    for (const c of activeCodes) {
      const p = positions[c.code_id];
      if (!p) continue;
      maxX = Math.max(maxX, p.x + CARD_W + 180);
      maxY = Math.max(maxY, p.y + CARD_H + 180);
    }
    return { w: maxX, h: maxY };
  }, [activeCodes, positions]);

  // In Split mode, compare up to 3 selected codes side by side
  const [pinnedCompareIds, setPinnedCompareIds] = useState<string[]>([]);
  const compareIds = useMemo(() => {
    if (selectedOrder.length <= 3) return selectedOrder;
    const validPinned = pinnedCompareIds.filter((id) => selectedIds.has(id));
    if (validPinned.length > 0) return validPinned.slice(0, 3);
    return selectedOrder.slice(0, 3);
  }, [selectedOrder, selectedIds, pinnedCompareIds]);

  const focusedNode = (focusedId ? codeMap.get(focusedId) : null) ?? activeCodes[0] ?? null;

  return (
    <div className="org-workbench" data-testid="code-organize-workbench">
      {/* Header Toolbar */}
      <header className="org-header">
        <div className="org-header-l">
          <span className="org-title">{__t("k0445")}</span>
          <span className="org-count-badge">{activeCodes.length} {__t("k0446")}</span>
          <button
            type="button"
            className="flat-btn primary"
            data-testid="org-new-code-btn"
            onClick={() => setShowNewCode((v) => !v)}
          >
            {__t("k0455")}
          </button>
          <input
            type="search"
            className="org-search"
            placeholder={__t("k0450")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            data-testid="org-search-input"
          />
          {mode === "canvas" && (
            <>
              <button
                type="button"
                className="flat-btn"
                data-testid="org-auto-layout-btn"
                onClick={handleAutoLayout}
                title={__t("k0451")}
              >
                {__t("k0452")}
              </button>
              <button
                type="button"
                className={`flat-btn${drawerOpen ? " primary" : ""}`}
                onClick={() => setDrawerOpen((v) => !v)}
                title={__t("k0410")}
              >
                {__t("k0410")}
              </button>
            </>
          )}
        </div>

        <div className="org-header-r">
          {mode === "canvas" && (
            <div className="org-zoom-grp">
              <button
                type="button"
                className="flat-btn"
                onClick={() => setZoom((z) => Math.max(0.35, Math.round((z - 0.1) * 100) / 100))}
                title={__t("k0453")}
              >
                −
              </button>
              <button
                type="button"
                className="flat-btn org-zoom-val"
                title="Fit / Reset 100%"
                onClick={() => {
                  const scroller = canvasScrollRef.current;
                  if (zoom !== 1 || !scroller) {
                    setZoom(1);
                    return;
                  }
                  const fitW = (scroller.clientWidth - 24) / Math.max(boardSize.w, 1);
                  const fitH = (scroller.clientHeight - 24) / Math.max(boardSize.h, 1);
                  setZoom(Math.max(0.35, Math.min(1, Math.round(Math.min(fitW, fitH) * 100) / 100)));
                }}
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                className="flat-btn"
                onClick={() => setZoom((z) => Math.min(1.6, Math.round((z + 0.1) * 100) / 100))}
                title={__t("k0454")}
              >
                +
              </button>
            </div>
          )}
          <div className="org-mode-switch" role="tablist" aria-label={__t("k0447")}>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "canvas"}
              className={`org-mode-btn${mode === "canvas" ? " active" : ""}`}
              data-testid="organize-mode-canvas"
              onClick={() => setMode("canvas")}
            >
              {__t("k0448")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "split"}
              className={`org-mode-btn${mode === "split" ? " active" : ""}`}
              data-testid="organize-mode-split"
              onClick={() => setMode("split")}
            >
              {__t("k0449")}
            </button>
          </div>
          {mode === "canvas" && (
            <button
              type="button"
              className="flat-btn"
              title={__t("k1349")}
              aria-label={__t("k0459")}
              style={{ minWidth: 24, padding: "0 6px", color: "var(--text-3)" }}
            >
              ?
            </button>
          )}
        </div>
      </header>

      {/* Inline New Code Bar */}
      {showNewCode && (
        <form className="org-inline-bar" onSubmit={(e) => void handleCreateNewCode(e)}>
          <span className="org-bar-label">{__t("k0456")}</span>
          <input
            type="text"
            className="org-bar-input"
            placeholder={__t("k0457")}
            value={newCodeName}
            onChange={(e) => setNewCodeName(e.target.value)}
            autoFocus
            data-testid="org-new-code-input"
          />
          <div className="org-swatch-inline">
            {MUTED_CODE_COLORS.slice(0, 10).map((hex) => (
              <button
                key={hex}
                type="button"
                className={`swatch${newCodeColor === hex ? " picked" : ""}`}
                style={{ background: hex }}
                onClick={() => setNewCodeColor(hex)}
              />
            ))}
          </div>
          <button type="submit" className="flat-btn primary" disabled={!newCodeName.trim()}>
            {__t("k0458")}
          </button>
          <button type="button" className="flat-btn" onClick={() => setShowNewCode(false)}>
            {__t("k0274")}
          </button>
        </form>
      )}

      {/* Batch Action Bar: appears ONLY when multiple/selected codes are active (zero wasted top chrome when idle) */}
      {selectedOrder.length > 0 && (
      <div className="org-batch-bar active" data-testid="org-batch-bar">
            <span className="org-batch-count">{__t("k0461")} {selectedOrder.length} {__t("k0446")}</span>
            <button
              type="button"
              className="flat-btn primary"
              data-testid="org-group-parent-btn"
              onClick={() => {
                setShowGroupParent((v) => !v);
                setShowBatchColor(false);
                setPendingMerge(null);
              }}
            >
              {__t("k0462")}
            </button>
            <button
              type="button"
              className="flat-btn"
              data-testid="org-move-root-btn"
              onClick={() => void handleBatchMoveToRoot()}
            >
              {__t("k0463")}
            </button>
            <button
              type="button"
              className="flat-btn"
              data-testid="org-batch-color-btn"
              onClick={() => {
                setShowBatchColor((v) => !v);
                setShowGroupParent(false);
              }}
            >
              {__t("k0464")}
            </button>
            <button
              type="button"
              className="flat-btn"
              data-testid="org-batch-merge-btn"
              disabled={selectedOrder.length < 2}
              onClick={() => {
                if (selectedOrder.length < 2) return;
                setShowGroupParent(false);
                setShowBatchColor(false);
                const toId = selectedOrder[0];
                openMergeConfirm(selectedOrder.slice(1), toId);
              }}
            >
              {__t("k0465")}
            </button>
            <button
              type="button"
              className="flat-btn"
              onClick={() => {
                setSelectedOrder([]);
                setShowGroupParent(false);
                setShowBatchColor(false);
                setPendingMerge(null);
              }}
            >
              {__t("k0466")}
            </button>
      </div>
      )}

      {/* Inline Group-Under-New-Parent Sub-bar */}
      {showGroupParent && selectedOrder.length > 0 && (
        <form
          className="org-inline-bar"
          data-testid="org-group-parent-form"
          onSubmit={(e) => void handleGroupUnderNewParent(e)}
        >
          <span className="org-bar-label">
            {__t("k0467")} {selectedOrder.length} {__t("k0468")}
          </span>
          <input
            type="text"
            className="org-bar-input"
            data-testid="org-group-parent-input"
            placeholder={__t("k0469")}
            value={groupParentName}
            onChange={(e) => setGroupParentName(e.target.value)}
            autoFocus
          />
          <div className="org-swatch-inline">
            {MUTED_CODE_COLORS.slice(0, 10).map((hex) => (
              <button
                key={hex}
                type="button"
                className={`swatch${groupParentColor === hex ? " picked" : ""}`}
                style={{ background: hex }}
                onClick={() => setGroupParentColor(hex)}
              />
            ))}
          </div>
          <button
            type="submit"
            className="flat-btn primary"
            data-testid="org-group-parent-submit"
            disabled={!groupParentName.trim()}
          >
            {__t("k0470")}
          </button>
          <button type="button" className="flat-btn" onClick={() => setShowGroupParent(false)}>
            {__t("k0274")}
          </button>
        </form>
      )}

      {/* Inline Batch Color Sub-bar */}
      {showBatchColor && selectedOrder.length > 0 && (
        <div className="org-inline-bar">
          <span className="org-bar-label">{__t("k0471")} {selectedOrder.length} {__t("k0472")}</span>
          <div className="org-swatch-inline">
            {MUTED_CODE_COLORS.map((hex) => (
              <button
                key={hex}
                type="button"
                className="swatch"
                style={{ background: hex }}
                onClick={() => void handleBatchColor(hex)}
              />
            ))}
          </div>
          <button type="button" className="flat-btn" onClick={() => setShowBatchColor(false)}>
            {__t("k0274")}
          </button>
        </div>
      )}

      {/* Inline Merge Confirm Sub-bar */}
      {pendingMerge && (
        <div className="org-inline-bar org-merge-bar" data-testid="org-merge-confirm-bar">
          <span className="org-bar-label">
            {__t("k0467")} {pendingMerge.fromIds.map((id) => __t("k1305", { v0: codeMap.get(id)?.name ?? id })).join(__t("k1310"))} {__t("k0473")}
          </span>
          {selectedOrder.length >= 2 &&
          pendingMerge.fromIds.every((id) => selectedIds.has(id)) &&
          selectedIds.has(pendingMerge.toId) ? (
            <select
              className="org-parent-select"
              value={pendingMerge.toId}
              onChange={(e) => {
                const nextTo = e.target.value;
                openMergeConfirm(
                  selectedOrder.filter((id) => id !== nextTo),
                  nextTo,
                );
              }}
            >
              {selectedOrder.map((id) => (
                <option key={id} value={id}>
                  {codeMap.get(id)?.name ?? id}
                </option>
              ))}
            </select>
          ) : (
            <strong>{__t("k1305", { v0: codeMap.get(pendingMerge.toId)?.name ?? pendingMerge.toId })}</strong>
          )}
          <span className="org-merge-preview-txt">
            {pendingMerge.loading
              ? __t("k0474")
              : pendingMerge.preview
                ? pendingMerge.fromIds.length === 1
                  ? __t("k0475", { v0: pendingMerge.preview.union_count, v1: pendingMerge.preview.overlap_count, v2: pendingMerge.preview.moved_children })
                  : __t("k0476", { v0: pendingMerge.fromIds.length })
                : __t("k0477")}
          </span>
          <button
            type="button"
            className="flat-btn primary"
            data-testid="org-merge-confirm-btn"
            onClick={() => void executePendingMerge()}
          >
            {__t("k0478")}
          </button>
          <button type="button" className="flat-btn" onClick={() => setPendingMerge(null)}>
            {__t("k0274")}
          </button>
        </div>
      )}

      {/* MAIN BODY */}
      {activeCodes.length === 0 ? (
        <div className="org-empty-state">
          <div>{__t("k0479")}</div>
        </div>
      ) : mode === "canvas" ? (
        /* ==================== MODE 1: FREE 2D CANVAS + RIGHT DRAWER ==================== */
        <div className="org-canvas-layout" data-testid="org-canvas-view">
          <div
            className="org-canvas-scroll"
            ref={canvasScrollRef}
            onPointerDown={handleCanvasBgPointerDown}
            onWheel={(e) => {
              if (!e.ctrlKey && !e.metaKey) return;
              e.preventDefault();
              const delta = e.deltaY > 0 ? -0.08 : 0.08;
              setZoom((z) => Math.max(0.35, Math.min(1.6, Math.round((z + delta) * 100) / 100)));
            }}
          >
            <div
              className="org-canvas-board"
              ref={canvasBoardRef}
              style={{
                width: boardSize.w * zoom,
                height: boardSize.h * zoom,
              }}
            >
              <div
                className="org-canvas-zoom-layer"
                style={{
                  width: boardSize.w,
                  height: boardSize.h,
                  transform: `scale(${zoom})`,
                  transformOrigin: "0 0",
                }}
              >
                {/* SVG Parent -> Child Connectors (Smooth Directional Bézier) */}
                <svg className="org-canvas-svg" width={boardSize.w} height={boardSize.h}>
                  {activeCodes.map((c) => {
                    if (!c.parent_id) return null;
                    const pPos = positions[c.parent_id];
                    const cPos = positions[c.code_id];
                    if (!pPos || !cPos) return null;
                    const pcx = pPos.x + CARD_W / 2;
                    const pcy = pPos.y + CARD_H / 2;
                    const ccx = cPos.x + CARD_W / 2;
                    const ccy = cPos.y + CARD_H / 2;
                    const dx = ccx - pcx;
                    const dy = ccy - pcy;
                    let x1: number, y1: number, x2: number, y2: number;
                    let cx1: number, cy1: number, cx2: number, cy2: number;

                    // Indented column child below parent (auto-layout tree case)
                    if (dy >= CARD_H * 0.5 && cPos.x >= pPos.x + 6 && cPos.x <= pPos.x + CARD_W * 0.85) {
                      x1 = pPos.x + 12;
                      y1 = pPos.y + CARD_H;
                      x2 = cPos.x;
                      y2 = cPos.y + CARD_H / 2;
                      const bend = Math.max(12, Math.min(36, Math.abs(y2 - y1) * 0.45));
                      cx1 = x1;
                      cy1 = y1 + bend;
                      cx2 = x2 - 14;
                      cy2 = y2;
                    } else if (Math.abs(dx) >= Math.abs(dy) * 1.1) {
                      // Horizontal connection from nearest side
                      const goingRight = dx >= 0;
                      x1 = goingRight ? pPos.x + CARD_W : pPos.x;
                      y1 = pcy;
                      x2 = goingRight ? cPos.x : cPos.x + CARD_W;
                      y2 = ccy;
                      const pull = Math.max(24, Math.min(72, Math.abs(x2 - x1) * 0.45));
                      cx1 = goingRight ? x1 + pull : x1 - pull;
                      cy1 = y1;
                      cx2 = goingRight ? x2 - pull : x2 + pull;
                      cy2 = y2;
                    } else {
                      // Vertical connection from nearest top/bottom edge
                      const goingDown = dy >= 0;
                      x1 = pcx;
                      y1 = goingDown ? pPos.y + CARD_H : pPos.y;
                      x2 = ccx;
                      y2 = goingDown ? cPos.y : cPos.y + CARD_H;
                      const pull = Math.max(20, Math.min(64, Math.abs(y2 - y1) * 0.45));
                      cx1 = x1;
                      cy1 = goingDown ? y1 + pull : y1 - pull;
                      cx2 = x2;
                      cy2 = goingDown ? y2 - pull : y2 + pull;
                    }

                    const active = selectedIds.has(c.code_id) || selectedIds.has(c.parent_id);
                    const strokeColor = active ? "var(--steel)" : "var(--hairline-strong)";
                    const d = `M ${x1} ${y1} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${x2} ${y2}`;
                    return (
                      <g key={`edge-${c.parent_id}-${c.code_id}`}>
                        <path
                          d={d}
                          fill="none"
                          stroke={strokeColor}
                          strokeWidth={active ? 1.5 : 1}
                          strokeOpacity={active ? 0.9 : 0.6}
                          strokeLinecap="round"
                        />
                        <circle
                          cx={x2}
                          cy={y2}
                          r={active ? 2.5 : 2}
                          fill={strokeColor}
                          fillOpacity={active ? 0.95 : 0.65}
                        />
                      </g>
                    );
                  })}
                </svg>

                {/* Draggable Single-Row Code Tiles */}
                {activeCodes.map((c) => {
                  const p = positions[c.code_id] ?? { x: 28, y: 28 };
                  const st = statsMap.get(c.code_id);
                  const own = st?.own ?? 0;
                  const total = st?.total ?? own;
                  const hasCh = (childrenMap.get(c.code_id)?.length ?? 0) > 0;
                  const parentName = c.parent_id ? codeMap.get(c.parent_id)?.name : null;
                  const isSel = selectedIds.has(c.code_id);
                  const isFocused = focusedNode?.code_id === c.code_id;
                  const isDimmed = matchingIds !== null && !matchingIds.has(c.code_id);
                  const isHoverDrop = dragHoverCardId === c.code_id;
                  const isDragging = draggingIds.has(c.code_id);
                  const isHovered = hoveredCardId === c.code_id && draggingIds.size === 0 && !marquee;
                  const fullDetail = [c.memo?.trim(), c.definition?.trim()].filter(Boolean).join("\n");

                  return (
                    <div
                      key={c.code_id}
                      className={`org-card${isSel ? " selected" : ""}${isFocused ? " focused" : ""}${
                        isDimmed ? " dimmed" : ""
                      }${isHoverDrop ? (dragAltPressed ? " drop-target merge-intent" : " drop-target") : ""}${
                        isDragging ? " dragging" : ""
                      }`}
                      data-testid={`org-card-${c.code_id}`}
                      style={{
                        left: p.x,
                        top: p.y,
                        width: CARD_W,
                        height: CARD_H,
                        zIndex: isHoverDrop ? 30 : isHovered ? 25 : undefined,
                      }}
                      onPointerDown={(e) => handleCardPointerDown(e, c.code_id)}
                      onMouseEnter={() => setHoveredCardId(c.code_id)}
                      onMouseLeave={() => setHoveredCardId((cur) => (cur === c.code_id ? null : cur))}
                      onDoubleClick={() => {
                        setFocusedId(c.code_id);
                        setDrawerOpen(true);
                      }}
                    >
                      {isHoverDrop && (
                        <div className={`org-drop-intent${dragAltPressed ? " merge" : ""}`}>
                          {dragAltPressed ? __t("k1351") : __t("k1350")}
                        </div>
                      )}
                      <div className="org-card-top">
                        <span className="code-dot" style={{ background: c.color }} />
                        <span className="org-card-name">{c.name}</span>
                        <span className="org-card-cnt">
                          {hasCh ? `${own}(${total})` : own}
                        </span>
                      </div>
                      {isHovered && (
                        <div className="org-card-tooltip" role="tooltip">
                          <div className="org-tt-head">
                            <span className="code-dot" style={{ background: c.color }} />
                            <span className="org-tt-name">{c.name}</span>
                            {parentName && <span className="org-tt-parent">↳ {parentName}</span>}
                          </div>
                          {fullDetail ? (
                            <div className="org-tt-body">{fullDetail}</div>
                          ) : (
                            <div className="org-tt-empty">{__t("k1352")}</div>
                          )}
                          <div className="org-tt-foot">{__t("k1353")}</div>
                        </div>
                      )}
                    </div>
                  );
                })}

                {/* Marquee Selection Box */}
                {marquee && (
                  <div
                    className="org-marquee"
                    style={{
                      left: Math.min(marquee.x1, marquee.x2),
                      top: Math.min(marquee.y1, marquee.y2),
                      width: Math.abs(marquee.x2 - marquee.x1),
                      height: Math.abs(marquee.y2 - marquee.y1),
                    }}
                  />
                )}

                {/* Overlap Drop Action Popover */}
                {dropChoice && (() => {
                  const dragged = codeMap.get(dropChoice.draggedId);
                  const target = codeMap.get(dropChoice.targetId);
                  if (!dragged || !target) return null;
                  const cycleBlocked = isDescendant(target.code_id, dragged.code_id);
                  return (
                    <div
                      className="org-drop-popover"
                      data-testid="canvas-drop-popover"
                      style={{ left: dropChoice.x, top: dropChoice.y }}
                      onPointerDown={(e) => e.stopPropagation()}
                    >
                      <div className="org-drop-pop-head">
                        {__t("k0481")}{dragged.name}{__t("k0482")}{target.name}{__t("k0483")}
                      </div>
                      <button
                        type="button"
                        className="org-drop-pop-btn"
                        data-testid="canvas-drop-reparent"
                        disabled={cycleBlocked}
                        onClick={() => {
                          setDropChoice(null);
                          void handleReparentSingle(dragged.code_id, target.code_id);
                        }}
                      >
                        {__t("k0484")}{target.name}{__t("k0485")}
                        {cycleBlocked ? __t("k0486") : ""}
                      </button>
                      <button
                        type="button"
                        className="org-drop-pop-btn"
                        data-testid="canvas-drop-merge"
                        onClick={() => {
                          setDropChoice(null);
                          openMergeConfirm([dragged.code_id], target.code_id);
                        }}
                      >
                        <span>{__t("k0409")}{target.name}{__t("k1304")}</span>
                        {dropChoice.mergePreview && (
                          <span className="org-drop-pop-sub">
                            {__t("k0487")} {dropChoice.mergePreview.union_count} {__t("k0488")} {dropChoice.mergePreview.overlap_count}{__t("k1307")}
                          </span>
                        )}
                      </button>
                      <button
                        type="button"
                        className="org-drop-pop-btn muted"
                        data-testid="canvas-drop-beside"
                        onClick={() => {
                          const tPos = positions[target.code_id] ?? { x: 40, y: 40 };
                          const next = {
                            ...positions,
                            [dragged.code_id]: { x: tPos.x + CARD_W + 20, y: tPos.y },
                          };
                          setPositions(next);
                          savePositions(projectSlug, next);
                          setDropChoice(null);
                        }}
                      >
                        {__t("k0489")}
                      </button>
                    </div>
                  );
                })()}
              </div>
            </div>
          </div>

          {/* Collapsible Right Evidence & Code Memo Drawer (closed by default for full-width spatial organizing) */}
          {drawerOpen && (
            <aside className="org-canvas-drawer" data-testid="org-canvas-drawer">
              {focusedNode ? (
                <CodeColumnCard
                  code={focusedNode}
                  allActiveCodes={activeCodes}
                  ownCount={statsMap.get(focusedNode.code_id)?.own ?? 0}
                  branchCount={statsMap.get(focusedNode.code_id)?.total ?? 0}
                  hasChildren={(childrenMap.get(focusedNode.code_id)?.length ?? 0) > 0}
                  evidence={evidenceByCode.get(focusedNode.code_id) ?? []}
                  branchEvidence={getBranchEvidence(focusedNode.code_id)}
                  onSavePatch={handleSavePatch}
                  onReparent={handleReparentSingle}
                  isDescendant={isDescendant}
                  onJumpToQuotation={onJumpToQuotation}
                  onRemoveFromCompare={() => setDrawerOpen(false)}
                />
              ) : (
                <div className="org-empty-state">{__t("k0490")}</div>
              )}
            </aside>
          )}
        </div>
      ) : (
        /* ==================== MODE 2: WIDE MULTI-SELECT TREE + SIDE-BY-SIDE COMPARE ==================== */
        <div className="org-split-layout" data-testid="org-split-view">
          <div className="org-tree-pane">
            <div className="org-tree-pane-head">
              <span>{__t("k0491")}</span>
              <div style={{ display: "flex", gap: 6 }}>
                <button
                  type="button"
                  className="micro-btn"
                  onClick={() => setSelectedOrder(visibleTreeRows.map((r) => r.node.code_id))}
                >
                  {__t("k0492")}
                </button>
                <button
                  type="button"
                  className="micro-btn"
                  onClick={() => setSelectedOrder([])}
                >
                  {__t("k0493")}
                </button>
              </div>
            </div>

            {treeDragId && codeMap.get(treeDragId)?.parent_id && (
              <div
                className="org-tree-root-drop"
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  const id = e.dataTransfer.getData("application/x-alt-review-org-code") || treeDragId;
                  setTreeDragId(null);
                  setTreeDropTarget(null);
                  if (id) void handleReparentSingle(id, null);
                }}
              >
                {__t("k0494")}
              </div>
            )}

            <div className="org-tree-list">
              {visibleTreeRows.map((row, idx) => {
                const { node, depth } = row;
                const isSel = selectedIds.has(node.code_id);
                const st = statsMap.get(node.code_id);
                const own = st?.own ?? 0;
                const total = st?.total ?? own;
                const hasCh = (childrenMap.get(node.code_id)?.length ?? 0) > 0;
                const memoPreview = node.memo?.trim() || node.definition?.trim() || "";
                const canDropHere = Boolean(treeDragId && treeDragId !== node.code_id);
                const isReparentOver =
                  treeDropTarget?.codeId === node.code_id && treeDropTarget.action === "reparent";
                const isMergeOver =
                  treeDropTarget?.codeId === node.code_id && treeDropTarget.action === "merge";

                return (
                  <div
                    key={node.code_id}
                    className={`org-tree-row${isSel ? " selected" : ""}${
                      isReparentOver ? " drop-reparent" : ""
                    }`}
                    data-testid={`org-tree-row-${node.code_id}`}
                    style={{ paddingLeft: 10 + depth * 18 }}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData("application/x-alt-review-org-code", node.code_id);
                      e.dataTransfer.effectAllowed = "move";
                      if (treeDragRafRef.current !== null) cancelAnimationFrame(treeDragRafRef.current);
                      treeDragRafRef.current = requestAnimationFrame(() => {
                        treeDragRafRef.current = null;
                        setTreeDragId(node.code_id);
                      });
                    }}
                    onDragEnd={() => {
                      if (treeDragRafRef.current !== null) {
                        cancelAnimationFrame(treeDragRafRef.current);
                        treeDragRafRef.current = null;
                      }
                      setTreeDragId(null);
                      setTreeDropTarget(null);
                    }}
                    onDragOver={(e) => {
                      if (!canDropHere) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      if (treeDropTarget?.codeId !== node.code_id || treeDropTarget.action !== "reparent") {
                        setTreeDropTarget({ codeId: node.code_id, action: "reparent" });
                      }
                    }}
                    onDragLeave={() => {
                      if (treeDropTarget?.codeId === node.code_id && treeDropTarget.action === "reparent") {
                        setTreeDropTarget(null);
                      }
                    }}
                    onDrop={(e) => {
                      if (!canDropHere) return;
                      e.preventDefault();
                      const draggedId =
                        e.dataTransfer.getData("application/x-alt-review-org-code") || treeDragId;
                      setTreeDragId(null);
                      setTreeDropTarget(null);
                      if (draggedId && draggedId !== node.code_id) {
                        void handleReparentSingle(draggedId, node.code_id);
                      }
                    }}
                    onClick={(e) => {
                      if ((e.target as HTMLElement).closest("input, button")) return;
                      handleToggleTreeRow(node.code_id, idx, e.shiftKey);
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={isSel}
                      data-testid={`org-tree-chk-${node.code_id}`}
                      onChange={() => handleToggleTreeRow(node.code_id, idx, false)}
                      onClick={(e) => {
                        if (e.shiftKey) {
                          e.preventDefault();
                          handleToggleTreeRow(node.code_id, idx, true);
                        }
                      }}
                    />
                    <span className="code-dot" style={{ background: node.color }} />
                    <div className="org-tree-row-main">
                      <div className="org-tree-row-top">
                        <span className="org-tree-row-name">{node.name}</span>
                        {node.is_codable === false && <span className="org-mini-tag">{__t("k0414")}</span>}
                        <span className="org-tree-row-cnt">
                          {hasCh ? `${own} (${total})` : own}
                        </span>
                      </div>
                      {memoPreview && <div className="org-tree-row-memo">{memoPreview}</div>}
                    </div>
                    {canDropHere && (
                      <div
                        className={`org-tree-merge-zone${isMergeOver ? " over" : ""}`}
                        data-testid={`org-tree-merge-drop-${node.code_id}`}
                        onDragOver={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          e.dataTransfer.dropEffect = "move";
                          setTreeDropTarget({ codeId: node.code_id, action: "merge" });
                        }}
                        onDragLeave={(e) => {
                          e.stopPropagation();
                          if (treeDropTarget?.codeId === node.code_id && treeDropTarget.action === "merge") {
                            setTreeDropTarget(null);
                          }
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          const draggedId =
                            e.dataTransfer.getData("application/x-alt-review-org-code") || treeDragId;
                          setTreeDragId(null);
                          setTreeDropTarget(null);
                          if (draggedId && draggedId !== node.code_id) {
                            openMergeConfirm([draggedId], node.code_id);
                          }
                        }}
                      >
                        {__t("k0495")}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right Side-by-Side Comparison Pane */}
          <div className="org-compare-pane" data-testid="org-compare-pane">
            {selectedOrder.length === 0 ? (
              <div className="org-empty-state">
                <div>{__t("k0496")}</div>
                <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)", marginTop: 6 }}>
                  {loadingData ? __t("k0497") : __t("k0498", { v0: codings.length })}
                </div>
              </div>
            ) : (
              <>
                {selectedOrder.length > 3 && (
                  <div className="org-compare-pills">
                    <span className="org-bar-label">{__t("k0461")} {selectedOrder.length} {__t("k0499")}</span>
                    {selectedOrder.map((id) => {
                      const c = codeMap.get(id);
                      if (!c) return null;
                      const shown = compareIds.includes(id);
                      return (
                        <button
                          key={id}
                          type="button"
                          className={`flat-btn${shown ? " primary" : ""}`}
                          style={{ height: 22, padding: "0 7px", fontSize: "var(--fs-2xs)" }}
                          onClick={() => {
                            if (shown) {
                              setPinnedCompareIds(compareIds.filter((x) => x !== id));
                            } else {
                              setPinnedCompareIds([...compareIds.slice(-2), id]);
                            }
                          }}
                        >
                          {c.name}
                        </button>
                      );
                    })}
                  </div>
                )}
                <div
                  className="org-compare-grid"
                  style={{
                    gridTemplateColumns: `repeat(${Math.max(1, compareIds.length)}, minmax(0, 1fr))`,
                  }}
                >
                  {compareIds.map((cid) => {
                    const node = codeMap.get(cid);
                    if (!node) return null;
                    const others = compareIds
                      .filter((x) => x !== cid)
                      .map((x) => codeMap.get(x))
                      .filter((x): x is CodeNode => Boolean(x));
                    return (
                      <CodeColumnCard
                        key={cid}
                        code={node}
                        allActiveCodes={activeCodes}
                        ownCount={statsMap.get(cid)?.own ?? 0}
                        branchCount={statsMap.get(cid)?.total ?? 0}
                        hasChildren={(childrenMap.get(cid)?.length ?? 0) > 0}
                        evidence={evidenceByCode.get(cid) ?? []}
                        branchEvidence={getBranchEvidence(cid)}
                        compact={compareIds.length >= 2}
                        onSavePatch={handleSavePatch}
                        onReparent={handleReparentSingle}
                        isDescendant={isDescendant}
                        onJumpToQuotation={onJumpToQuotation}
                        onRemoveFromCompare={() =>
                          setSelectedOrder((prev) => prev.filter((x) => x !== cid))
                        }
                        otherCompareCodes={others}
                        onRequestQuickMerge={(fromId, toId) => openMergeConfirm([fromId], toId)}
                      />
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
