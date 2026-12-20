import { useI18n } from "../i18n/index.js";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CodebookStatsDto, CodeNode, Coding, EvalMethod, MergeCodePreview, ProjectSummaryDto } from "@alt-review/core";
import { api } from "../api.js";
import { MUTED_CODE_COLORS } from "../utils.js";
import { DotsIcon } from "./Icons.js";
import { ResizableRail } from "./ResizableRail.js";

interface LeftCodeTreeProps {
  projectSlug: string | null;
  dataVersion: number;
  folded: boolean;
  onFoldChange: (folded: boolean) => void;
  width: number;
  onWidthChange: (w: number) => void;
  codes: CodeNode[];
  codings: Coding[];
  sources?: ProjectSummaryDto["sources"];
  activeFilterCodeId: string | null;
  onToggleFilterCode: (codeId: string | null) => void;
  onInspectCode?: (codeId: string) => void;
  onOpenCodeMemo?: (code: CodeNode) => void;
  onApplyCodeToFocused: (codeId: string) => void;
  onAddCode: (payload: {
    name: string;
    parent_id?: string | null;
    color?: string;
    definition?: string;
    memo?: string;
    templates?: string[];
    eval_method?: EvalMethod | null;
  }) => Promise<void>;
  onPatchCode: (
    codeId: string,
    payload: {
      name?: string;
      color?: string;
      definition?: string;
      memo?: string;
      templates?: string[];
      eval_method?: EvalMethod | null;
      needs_review?: boolean;
      is_codable?: boolean;
    },
  ) => Promise<void>;
  onMoveCode?: (codeId: string, newParentId: string | null) => Promise<void>;
  onSyncChildrenColor?: (parentCodeId: string, color: string) => Promise<void>;
  onMergeCodes: (fromCodeId: string, toCodeId: string) => Promise<void>;
  onSplitCode: (sourceCodeId: string, newNames: string[], asChildren: boolean) => Promise<void>;
  onOpenImportQdc?: () => void;
  onExportQdc?: () => void;
  onOpenOrganize?: () => void;
}

interface TreeRow {
  node: CodeNode;
  depth: number;
}

function flattenCodeTree(codes: CodeNode[]): TreeRow[] {
  const active = codes.filter((c) => !c.merged_into);
  const byParent = new Map<string | null, CodeNode[]>();
  const idSet = new Set(active.map((c) => c.code_id));
  for (const c of active) {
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

export const LeftCodeTree: React.FC<LeftCodeTreeProps> = React.memo(
  ({
    projectSlug,
    dataVersion,
    folded,
    onFoldChange,
    width,
    onWidthChange,
    codes,
    codings,
    sources,
    activeFilterCodeId,
    onToggleFilterCode,
    onInspectCode,
    onOpenCodeMemo,
    onApplyCodeToFocused,
    onAddCode,
    onPatchCode,
    onMoveCode,
    onSyncChildrenColor,
    onMergeCodes,
    onSplitCode,
    onOpenImportQdc,
    onExportQdc,
    onOpenOrganize,
  }) => {
  const { t: __t, locale } = useI18n();
    const [q, setQ] = useState("");
    const [onlyCurrentDoc, setOnlyCurrentDoc] = useState(false);
    const [activeGroup, setActiveGroup] = useState<string | null>(null);
    const [groupStats, setGroupStats] = useState<{ key: string; data: CodebookStatsDto } | null>(null);
    const [showNew, setShowNew] = useState(false);
    const [newAdvancedOpen, setNewAdvancedOpen] = useState(false);
    const [newName, setNewName] = useState("");
    const [newParent, setNewParent] = useState<string>("");
    const [newColor, setNewColor] = useState(MUTED_CODE_COLORS[0]);
    const [newMemo, setNewMemo] = useState("");
    const [newDef, setNewDef] = useState("");

    const [editingId, setEditingId] = useState<string | null>(null);
    const [editName, setEditName] = useState("");
    const [editMemo, setEditMemo] = useState("");
    const [editDef, setEditDef] = useState("");
    const [editDefOpen, setEditDefOpen] = useState(false);
    const [editColor, setEditColor] = useState(MUTED_CODE_COLORS[0]);
    const [editIsCodable, setEditIsCodable] = useState(true);
    const [editMode, setEditMode] = useState<"edit" | "split" | "merge">("edit");
    const [splitNames, setSplitNames] = useState("");
    const [splitAsChildren, setSplitAsChildren] = useState(true);
    const [mergeTargetId, setMergeTargetId] = useState("");
    const [mergePreview, setMergePreview] = useState<MergeCodePreview | null>(null);

    // Project-wide own(total) stats + Codebook cleanup check
    const [stats, setStats] = useState<CodebookStatsDto | null>(null);
    const [healthOpen, setHealthOpen] = useState(false);
    const [treeMenuOpen, setTreeMenuOpen] = useState(false);
    const treeMenuRef = useRef<HTMLDivElement | null>(null);
    const treeMenuBtnRef = useRef<HTMLButtonElement | null>(null);
    const treeMenuPopRef = useRef<HTMLDivElement | null>(null);
    const [treeMenuPos, setTreeMenuPos] = useState<{ top: number; left: number } | null>(null);

    useEffect(() => {
      if (!treeMenuOpen) {
        setTreeMenuPos(null);
        return;
      }
      const updatePos = () => {
        const btn = treeMenuBtnRef.current;
        if (!btn) return;
        const r = btn.getBoundingClientRect();
        const menuWidth = 248;
        const left = Math.max(8, Math.min(r.left, window.innerWidth - menuWidth - 8));
        setTreeMenuPos({ top: r.bottom + 4, left });
      };
      updatePos();
      const onDown = (e: MouseEvent) => {
        const target = e.target as Node;
        if (
          !treeMenuRef.current?.contains(target) &&
          !treeMenuPopRef.current?.contains(target)
        ) {
          setTreeMenuOpen(false);
        }
      };
      const onKey = (e: KeyboardEvent) => {
        if (e.key === "Escape") setTreeMenuOpen(false);
      };
      document.addEventListener("mousedown", onDown);
      document.addEventListener("keydown", onKey);
      window.addEventListener("resize", updatePos);
      return () => {
        document.removeEventListener("mousedown", onDown);
        document.removeEventListener("keydown", onKey);
        window.removeEventListener("resize", updatePos);
      };
    }, [treeMenuOpen]);

    // Drag-to-reparent / Alt-drag-to-merge state
    const [dragCodeId, setDragCodeId] = useState<string | null>(null);
    const [dragOverId, setDragOverId] = useState<string | null>(null);
    const [dragAltMerge, setDragAltMerge] = useState(false);
    const dragRafRef = useRef<number | null>(null);
    const [ctxMenu, setCtxMenu] = useState<{ code: CodeNode; x: number; y: number } | null>(null);

    useEffect(() => {
      if (!ctxMenu) return;
      const close = () => setCtxMenu(null);
      const onKey = (e: KeyboardEvent) => {
        if (e.key === "Escape") setCtxMenu(null);
      };
      document.addEventListener("mousedown", close);
      document.addEventListener("keydown", onKey);
      return () => {
        document.removeEventListener("mousedown", close);
        document.removeEventListener("keydown", onKey);
      };
    }, [ctxMenu]);

    const [hoverTip, setHoverTip] = useState<{ code: CodeNode; x: number; y: number } | null>(null);

    const activeCodes = useMemo(() => codes.filter((c) => !c.merged_into), [codes]);
    const codeMap = useMemo(() => new Map(codes.map((c) => [c.code_id, c])), [codes]);

    const sourceGroups = useMemo(() => {
      const grouped = new Map<string, string[]>();
      const ungrouped: string[] = [];
      for (const s of sources ?? []) {
        const g = s.group?.trim() ?? "";
        if (g) {
          const arr = grouped.get(g) ?? [];
          arr.push(s.source_id);
          grouped.set(g, arr);
        } else {
          ungrouped.push(s.source_id);
        }
      }
      const list = Array.from(grouped.entries())
        .sort(([a], [b]) => a.localeCompare(b, locale === "zh" ? "zh-CN" : "en"))
        .map(([name, sourceIds]) => ({ key: name, label: name, sourceIds }));
      if (list.length > 0 && ungrouped.length > 0) {
        list.push({ key: "__ungrouped__", label: __t("k0792"), sourceIds: ungrouped });
      }
      return list;
    }, [sources, locale]);

    const activeGroupEntry = useMemo(
      () => (activeGroup ? sourceGroups.find((g) => g.key === activeGroup) ?? null : null),
      [activeGroup, sourceGroups],
    );
    const activeGroupIdsKey = activeGroupEntry ? activeGroupEntry.sourceIds.join(",") : "";
    const activeGroupStatsKey = projectSlug && activeGroupEntry ? `${projectSlug}:${activeGroupIdsKey}` : "";
    const matchedGroupStats = groupStats && groupStats.key === activeGroupStatsKey ? groupStats.data : null;

    useEffect(() => {
      setActiveGroup(null);
      setGroupStats(null);
    }, [projectSlug]);

    useEffect(() => {
      if (activeGroup && !activeGroupEntry) {
        setActiveGroup(null);
        setGroupStats(null);
      }
    }, [activeGroup, activeGroupEntry]);

    useEffect(() => {
      if (!projectSlug || !activeGroupEntry || !activeGroupStatsKey) {
        setGroupStats(null);
        return;
      }
      let cancelled = false;
      const reqKey = activeGroupStatsKey;
      api
        .getCodebookStats(projectSlug, { sourceIds: activeGroupEntry.sourceIds })
        .then((res) => {
          if (!cancelled) setGroupStats({ key: reqKey, data: res });
        })
        .catch(() => {
          if (!cancelled) setGroupStats(null);
        });
      return () => {
        cancelled = true;
      };
    }, [projectSlug, dataVersion, codes.length, activeGroupStatsKey]);

    const currentDocCounts = useMemo(() => {
      const counts = new Map<string, number>();
      for (const c of codings) {
        for (const cid of c.code_ids) {
          counts.set(cid, (counts.get(cid) ?? 0) + 1);
        }
      }
      return counts;
    }, [codings]);

    const groupStatsByCode = useMemo(() => {
      const m = new Map<string, { own: number; total: number }>();
      for (const row of matchedGroupStats?.codes ?? []) {
        m.set(row.code_id, { own: row.own_count, total: row.branch_total_count });
      }
      return m;
    }, [matchedGroupStats]);

    const scopedVisibleIds = useMemo(() => {
      if (onlyCurrentDoc) {
        const keep = new Set<string>();
        for (const cid of currentDocCounts.keys()) {
          let cur: string | null | undefined = cid;
          while (cur && !keep.has(cur)) {
            keep.add(cur);
            cur = codeMap.get(cur)?.parent_id;
          }
        }
        return keep;
      }
      if (activeGroupEntry && matchedGroupStats) {
        const keep = new Set<string>();
        for (const row of matchedGroupStats.codes) {
          if (row.own_count > 0 || row.branch_total_count > 0) keep.add(row.code_id);
        }
        return keep;
      }
      return null;
    }, [onlyCurrentDoc, currentDocCounts, activeGroupEntry, matchedGroupStats, codeMap]);

    const rows = useMemo(() => {
      let flat = flattenCodeTree(codes);
      if (scopedVisibleIds) {
        flat = flat.filter(({ node }) => scopedVisibleIds.has(node.code_id));
      }
      if (!q.trim()) return flat;
      const needle = q.trim().toLowerCase();
      return flat.filter(
        ({ node }) =>
          node.name.toLowerCase().includes(needle) ||
          (node.memo ?? "").toLowerCase().includes(needle) ||
          node.definition.toLowerCase().includes(needle),
      );
    }, [codes, q, scopedVisibleIds]);

    useEffect(() => {
      if (!projectSlug) {
        setStats(null);
        return;
      }
      let cancelled = false;
      api
        .getCodebookStats(projectSlug)
        .then((res) => {
          if (!cancelled) setStats(res);
        })
        .catch(() => {});
      return () => {
        cancelled = true;
      };
    }, [projectSlug, dataVersion, codes.length]);

    const statsByCode = useMemo(() => {
      const m = new Map<string, { own: number; total: number }>();
      for (const row of stats?.codes ?? []) {
        m.set(row.code_id, { own: row.own_count, total: row.branch_total_count });
      }
      return m;
    }, [stats]);

    const healthIssueCount = useMemo(() => {
      if (!stats) return 0;
      return (
        stats.health.unused_leaf_code_ids.length +
        stats.health.undefined_code_ids.length +
        stats.health.similar_names.length
      );
    }, [stats]);

    // Fetch deduplicated |A ∪ B| preview whenever user enters merge mode or switches merge target
    useEffect(() => {
      if (!projectSlug || editMode !== "merge" || !editingId || !mergeTargetId || editingId === mergeTargetId) {
        setMergePreview(null);
        return;
      }
      let cancelled = false;
      api
        .previewMergeCode(projectSlug, { from_code_id: editingId, to_code_id: mergeTargetId })
        .then((res) => {
          if (!cancelled) setMergePreview(res);
        })
        .catch(() => {
          if (!cancelled) setMergePreview(null);
        });
      return () => {
        cancelled = true;
      };
    }, [projectSlug, editMode, editingId, mergeTargetId]);

    const openEditor = (code: CodeNode, initialMode: "edit" | "split" | "merge" = "edit", targetMergeId?: string) => {
      if (editingId === code.code_id && initialMode === "edit" && !targetMergeId) {
        setEditingId(null);
        return;
      }
      setEditingId(code.code_id);
      setEditMode(initialMode);
      setEditName(code.name);
      setEditMemo(code.memo ?? "");
      setEditDef(code.definition);
      setEditDefOpen(Boolean(code.definition?.trim() || code.is_codable === false));
      setEditColor(code.color || MUTED_CODE_COLORS[0]);
      setEditIsCodable(code.is_codable !== false);
      setSplitNames("");
      const firstOther = activeCodes.find((c) => c.code_id !== code.code_id && c.is_codable !== false);
      setMergeTargetId(targetMergeId ?? firstOther?.code_id ?? "");
    };

    const submitNewCode = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!newName.trim()) return;
      await onAddCode({
        name: newName.trim(),
        parent_id: newParent || null,
        color: newColor,
        memo: newMemo.trim(),
        definition: newDef.trim(),
      });
      setNewName("");
      setNewMemo("");
      setNewDef("");
      setNewParent("");
      setNewAdvancedOpen(false);
      setShowNew(false);
    };

    const submitEdit = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!editingId) return;
      if (editMode === "edit") {
        await onPatchCode(editingId, {
          name: editName.trim() || undefined,
          memo: editMemo.trim(),
          definition: editDef.trim(),
          color: editColor,
          is_codable: editIsCodable,
        });
        setEditingId(null);
      } else if (editMode === "split") {
        const names = splitNames
          .split(/[\n,，\/]/)
          .map((s) => s.trim())
          .filter(Boolean);
        if (names.length < 1) return;
        await onSplitCode(editingId, names, splitAsChildren);
        setEditingId(null);
      } else if (editMode === "merge") {
        if (!mergeTargetId || mergeTargetId === editingId) return;
        await onMergeCodes(editingId, mergeTargetId);
        setEditingId(null);
      }
    };

    return (
      <ResizableRail
        className="left-col-2"
        side="left"
        folded={folded}
        onFoldChange={onFoldChange}
        width={width}
        onWidthChange={onWidthChange}
        foldLabel={__t("k0793")}
        testId="left-col-2"
      >
        <section className="mod" style={{ flex: 1 }}>
          <div className="mod-head">
            <div className="mod-head-l">
              <span>{__t("k0793")}</span>
              <span className="mod-cnt">{activeCodes.length}</span>
            </div>
            <div className="mod-ops" ref={treeMenuRef} style={{ position: "relative" }}>
              {activeFilterCodeId && (
                <button
                  type="button"
                  className="micro-btn"
                  onClick={() => onToggleFilterCode(null)}
                  title={__t("k0794")}
                >
                  {__t("k0795")}
                </button>
              )}
              <button
                type="button"
                className="micro-btn"
                onClick={() => {
                  setNewParent("");
                  setNewAdvancedOpen(false);
                  setShowNew((v) => !v);
                }}
                data-testid="new-code-btn"
              >
                {__t("k0796")}
              </button>
              <button
                type="button"
                className="icon-menu-btn rail-fold-btn"
                onClick={() => onFoldChange(true)}
                title={__t("k0797")}
                aria-label={__t("k0798")}
              >
                ‹
              </button>
              <button
                ref={treeMenuBtnRef}
                type="button"
                className={`icon-menu-btn${treeMenuOpen ? " active" : ""}`}
                data-testid="code-tree-menu-btn"
                onClick={() => setTreeMenuOpen((v) => !v)}
                title={__t("k0799")}
                aria-label={__t("k0799")}
              >
                <DotsIcon size={13} />
              </button>
              {treeMenuOpen && treeMenuPos && createPortal(
                <div
                  ref={treeMenuPopRef}
                  className="dropdown-menu"
                  style={{ position: "fixed", top: treeMenuPos.top, left: treeMenuPos.left, zIndex: 1200 }}
                >
                  {onOpenOrganize && (
                    <button
                      type="button"
                      className="dropdown-item"
                      data-testid="open-organize-btn"
                      disabled={!projectSlug}
                      onClick={() => {
                        setTreeMenuOpen(false);
                        onOpenOrganize();
                      }}
                    >
                      {__t("k0800")}
                    </button>
                  )}
                  <button
                    type="button"
                    className="dropdown-item"
                    data-testid="code-health-btn"
                    onClick={() => {
                      setTreeMenuOpen(false);
                      setHealthOpen((v) => !v);
                    }}
                  >
                    <span>{__t("k0801")}</span>
                    {healthIssueCount > 0 && <span className="dropdown-badge">{healthIssueCount}</span>}
                  </button>
                  {(onOpenImportQdc || onExportQdc) && <div className="dropdown-sep" />}
                  {onOpenImportQdc && (
                    <button
                      type="button"
                      className="dropdown-item"
                      data-testid="import-qdc-btn"
                      disabled={!projectSlug}
                      onClick={() => {
                        setTreeMenuOpen(false);
                        onOpenImportQdc();
                      }}
                    >
                      {__t("k0802")}
                    </button>
                  )}
                  {onExportQdc && (
                    <button
                      type="button"
                      className="dropdown-item"
                      data-testid="export-qdc-btn"
                      disabled={!projectSlug || activeCodes.length === 0}
                      onClick={() => {
                        setTreeMenuOpen(false);
                        onExportQdc();
                      }}
                    >
                      {__t("k0803")}
                    </button>
                  )}
                </div>,
                document.body,
              )}
            </div>
          </div>

          <div className="mod-body">
            <div className="flat-bar" style={{ display: "flex", gap: 4, alignItems: "center" }}>
              <input
                className="flat-input"
                style={{ flex: 1, minWidth: 0 }}
                placeholder={__t("k0804")}
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
              <button
                type="button"
                className={`filter-chip${onlyCurrentDoc ? " active" : ""}`}
                data-testid="code-tree-current-doc-filter"
                style={{ flexShrink: 0, whiteSpace: "nowrap" }}
                onClick={() => {
                  setOnlyCurrentDoc((v) => {
                    const next = !v;
                    if (next) setActiveGroup(null);
                    return next;
                  });
                }}
                title={__t("k0805")}
              >
                {__t("k0806")}
              </button>
            </div>
            {sourceGroups.length > 0 && (
              <div
                data-testid="code-tree-group-bar"
                style={{ display: "flex", flexWrap: "wrap", gap: 4, padding: "0 8px 6px" }}
              >
                <button
                  type="button"
                  className={`filter-chip${!onlyCurrentDoc && !activeGroup ? " active" : ""}`}
                  data-testid="code-tree-group-all"
                  onClick={() => {
                    setOnlyCurrentDoc(false);
                    setActiveGroup(null);
                  }}
                >
                  {__t("k0807")}
                </button>
                {sourceGroups.map((g) => (
                  <button
                    key={g.key}
                    type="button"
                    className={`filter-chip${activeGroup === g.key ? " active" : ""}`}
                    data-testid={`code-tree-group-${g.key}`}
                    onClick={() => {
                      setOnlyCurrentDoc(false);
                      setActiveGroup((cur) => (cur === g.key ? null : g.key));
                    }}
                    title={__t("k0808", { v0: g.label, v1: g.sourceIds.length })}
                  >
                    {g.label} ({g.sourceIds.length})
                  </button>
                ))}
              </div>
            )}

            {healthOpen && stats && (
              <div className="inline-panel-box" data-testid="code-health-panel" style={{ gap: 6, fontSize: 11.5 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <strong>{__t("k0809")}</strong>
                  <button type="button" className="micro-btn" onClick={() => setHealthOpen(false)}>
                    {__t("k0312")}
                  </button>
                </div>
                {healthIssueCount === 0 ? (
                  <div style={{ color: "var(--c-green)" }}>{__t("k0810")}</div>
                ) : (
                  <>
                    {stats.health.unused_leaf_code_ids.length > 0 && (
                      <div>
                        <div style={{ color: "var(--text-3)", marginBottom: 2 }}>
                          {__t("k0811")}{stats.health.unused_leaf_code_ids.length}){__t("k1308")}
                        </div>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                          {stats.health.unused_leaf_code_ids.map((cid) => (
                            <button
                              key={cid}
                              type="button"
                              className="tpl-chip"
                              onClick={() => {
                                const node = codeMap.get(cid);
                                if (node) openEditor(node);
                              }}
                            >
                              {codeMap.get(cid)?.name ?? cid}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    {stats.health.undefined_code_ids.length > 0 && (
                      <div>
                        <div style={{ color: "var(--text-3)", marginBottom: 2 }}>
                          {__t("k0812")}{stats.health.undefined_code_ids.length}){__t("k1308")}
                        </div>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                          {stats.health.undefined_code_ids.map((cid) => (
                            <button
                              key={cid}
                              type="button"
                              className="tpl-chip"
                              onClick={() => {
                                const node = codeMap.get(cid);
                                if (node) openEditor(node);
                              }}
                            >
                              {codeMap.get(cid)?.name ?? cid}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    {stats.health.similar_names.length > 0 && (
                      <div>
                        <div style={{ color: "var(--c-ochre)", marginBottom: 2 }}>
                          {__t("k0813")}{stats.health.similar_names.length}){__t("k1308")}
                        </div>
                        {stats.health.similar_names.map(([a, b], idx) => (
                          <div key={idx} style={{ color: "var(--text-2)" }}>
                            {codeMap.get(a)?.name ?? a} ↔ {codeMap.get(b)?.name ?? b}
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {dragCodeId && (
              <div
                className="tree-root-drop"
                onDragOver={(e) => {
                  if (onMoveCode && codeMap.get(dragCodeId)?.parent_id != null) e.preventDefault();
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  const id = dragCodeId;
                  setDragCodeId(null);
                  setDragOverId(null);
                  setDragAltMerge(false);
                  if (onMoveCode && codeMap.get(id)?.parent_id != null) {
                    void onMoveCode(id, null);
                  }
                }}
              >
                {codeMap.get(dragCodeId)?.parent_id != null
                  ? __t("k0814")
                  : __t("k0815")}
              </div>
            )}

            {showNew && (
              <form className="inline-panel-box" onSubmit={submitNewCode} data-testid="new-code-form">
                <input
                  className="flat-input"
                  placeholder={__t("k0816")}
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  autoFocus
                />
                <div className="color-swatches">
                  {MUTED_CODE_COLORS.map((col) => (
                    <button
                      key={col}
                      type="button"
                      className={`color-swatch${newColor === col ? " active" : ""}`}
                      style={{ background: col }}
                      onClick={() => setNewColor(col)}
                      aria-label={__t("k0817", { v0: col })}
                    />
                  ))}
                  <label className="color-custom-wrap" title={__t("k0818")}>
                    <input
                      type="color"
                      className="color-custom-input"
                      value={newColor}
                      onChange={(e) => setNewColor(e.target.value)}
                      aria-label={__t("k0819")}
                    />
                    <span>+</span>
                  </label>
                </div>
                <button
                  type="button"
                  className="micro-btn"
                  data-testid="new-code-advanced-toggle"
                  style={{ alignSelf: "flex-start", paddingLeft: 0 }}
                  onClick={() => setNewAdvancedOpen((v) => !v)}
                >
                  {newAdvancedOpen ? __t("k0820") : __t("k0821")}
                </button>
                {newAdvancedOpen && (
                  <>
                    <select
                      className="flat-select"
                      value={newParent}
                      onChange={(e) => setNewParent(e.target.value)}
                    >
                      <option value="">{__t("k0822")}</option>
                      {activeCodes.map((c) => (
                        <option key={c.code_id} value={c.code_id}>
                          {__t("k0823")}{c.name}
                        </option>
                      ))}
                    </select>
                    <textarea
                      className="flat-input"
                      style={{ height: 52, padding: "4px 6px", resize: "vertical" }}
                      placeholder={__t("k0824")}
                      value={newMemo}
                      onChange={(e) => setNewMemo(e.target.value)}
                    />
                    <textarea
                      className="flat-input"
                      style={{ height: 42, padding: "4px 6px", resize: "vertical" }}
                      placeholder={__t("k0825")}
                      value={newDef}
                      onChange={(e) => setNewDef(e.target.value)}
                    />
                  </>
                )}
                <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
                  <button
                    type="button"
                    className="flat-btn"
                    onClick={() => {
                      setShowNew(false);
                      setNewAdvancedOpen(false);
                      setNewParent("");
                    }}
                  >
                    {__t("k0274")}
                  </button>
                  <button type="submit" className="flat-btn primary" disabled={!newName.trim()}>
                    {__t("k0250")}
                  </button>
                </div>
              </form>
            )}

            {rows.length === 0 ? (
              <div style={{ padding: "10px 12px", fontSize: 12, color: "var(--text-3)" }}>
                {onlyCurrentDoc || activeGroup || q.trim()
                  ? __t("k0826")
                  : __t("k0827")}
              </div>
            ) : (
              rows.map(({ node, depth }, rowIdx) => {
                const st = activeGroupEntry && matchedGroupStats
                  ? groupStatsByCode.get(node.code_id)
                  : statsByCode.get(node.code_id);
                const ownCount = onlyCurrentDoc
                  ? (currentDocCounts.get(node.code_id) ?? 0)
                  : (st?.own ?? 0);
                const totalCount = onlyCurrentDoc ? ownCount : (st?.total ?? ownCount);
                const countLabel =
                  totalCount > ownCount
                    ? `${ownCount} (${totalCount})`
                    : ownCount > 0
                      ? String(ownCount)
                      : "";
                const isActive = activeFilterCodeId === node.code_id;
                const isInvalidMoveDrop = (() => {
                  if (!dragCodeId || dragCodeId === node.code_id) return true;
                  const dragged = codeMap.get(dragCodeId);
                  if (dragged?.parent_id === node.code_id) return true;
                  // Disallow dropping an ancestor onto its own descendant
                  let cur: CodeNode | undefined = node;
                  const seen = new Set<string>();
                  while (cur && cur.parent_id && !seen.has(cur.code_id)) {
                    seen.add(cur.code_id);
                    if (cur.parent_id === dragCodeId) return true;
                    cur = codeMap.get(cur.parent_id);
                  }
                  return false;
                })();
                const canAcceptDrop = Boolean(
                  dragCodeId &&
                    dragCodeId !== node.code_id &&
                    (dragAltMerge ? node.is_codable !== false : !isInvalidMoveDrop),
                );
                const isDragTarget = dragOverId === node.code_id && canAcceptDrop;
                const hasChildren = activeCodes.some((c) => c.parent_id === node.code_id);
                const isCategory = node.is_codable === false;
                const isFirstRow = rowIdx === 0;
                const isLastRow = rowIdx === rows.length - 1;
                return (
                  <React.Fragment key={node.code_id}>
                    <div
                      className={`f-row${isActive ? " active" : ""}${isDragTarget ? (dragAltMerge ? " drag-merge-target" : " drag-target") : ""}`}
                      data-testid={`code-row-${node.code_id}`}
                      data-depth={depth}
                      data-has-children={hasChildren ? "true" : "false"}
                      data-first-row={isFirstRow ? "true" : "false"}
                      data-last-row={isLastRow ? "true" : "false"}
                      style={{ paddingLeft: 10 + depth * 14 }}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData("text/plain", node.code_id);
                        if (!isCategory) {
                          e.dataTransfer.setData("application/x-alt-review-code", node.code_id);
                        }
                        e.dataTransfer.effectAllowed = "copyMove";
                        // Defer layout-shifting state update until after Chromium captures the drag snapshot;
                        // synchronous DOM insertion above the dragged row cancels HTML5 drag in Electron/Chrome.
                        const alt = e.altKey;
                        if (dragRafRef.current !== null) cancelAnimationFrame(dragRafRef.current);
                        dragRafRef.current = requestAnimationFrame(() => {
                          dragRafRef.current = null;
                          setDragCodeId(node.code_id);
                          setDragAltMerge(alt);
                        });
                      }}
                      onDragOver={(e) => {
                        if (!dragCodeId || dragCodeId === node.code_id) return;
                        const isAlt = e.altKey;
                        if (isAlt !== dragAltMerge) setDragAltMerge(isAlt);
                        if (isAlt && isCategory) return;
                        if (!isAlt && isInvalidMoveDrop) return;
                        e.preventDefault();
                        setDragOverId(node.code_id);
                      }}
                      onDragLeave={() => {
                        if (dragOverId === node.code_id) setDragOverId(null);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        if (!dragCodeId || dragCodeId === node.code_id) return;
                        const moving = dragCodeId;
                        const isAlt = e.altKey;
                        setDragCodeId(null);
                        setDragOverId(null);
                        setDragAltMerge(false);
                        if (isAlt) {
                          if (isCategory) return;
                          const srcNode = codeMap.get(moving);
                          if (srcNode) openEditor(srcNode, "merge", node.code_id);
                          return;
                        }
                        if (onMoveCode && !isInvalidMoveDrop) {
                          void onMoveCode(moving, node.code_id);
                        }
                      }}
                      onDragEnd={() => {
                        if (dragRafRef.current !== null) {
                          cancelAnimationFrame(dragRafRef.current);
                          dragRafRef.current = null;
                        }
                        setDragCodeId(null);
                        setDragOverId(null);
                        setDragAltMerge(false);
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setHoverTip(null);
                        setCtxMenu({
                          code: node,
                          x: Math.min(window.innerWidth - 196, e.clientX),
                          y: Math.min(window.innerHeight - 260, e.clientY),
                        });
                      }}
                      onClick={() =>
                        onToggleFilterCode(isActive ? null : node.code_id)
                      }
                      onMouseEnter={(e) => {
                        if (node.memo || node.definition || node.templates.length > 0) {
                          const rect = e.currentTarget.getBoundingClientRect();
                          setHoverTip({ code: node, x: rect.right + 8, y: rect.top });
                        }
                      }}
                      onMouseLeave={() => setHoverTip(null)}
                    >
                      {Array.from({ length: depth }).map((_, i) => (
                        <span
                          key={i}
                          className={`tree-guide${i === depth - 1 ? " tree-guide-leaf" : ""}`}
                          style={{ left: 13.5 + i * 14 }}
                        />
                      ))}
                      <span
                        className="code-dot"
                        style={{ background: node.color || "var(--steel)" }}
                      />
                      <span className="lbl">{node.name}</span>
                      {isCategory && (
                        <span
                          data-testid={`code-category-badge-${node.code_id}`}
                          style={{
                            fontSize: 10,
                            color: "var(--text-3)",
                            border: "1px solid var(--hairline-soft)",
                            padding: "0 3px",
                            flexShrink: 0,
                          }}
                          title={__t("k0828")}
                        >
                          {__t("k0829")}
                        </span>
                      )}
                      {node.needs_review && (
                        <span
                          style={{
                            fontSize: 10,
                            color: "var(--c-ochre)",
                            background: "rgba(168,122,40,0.12)",
                            padding: "0 4px",
                            flexShrink: 0,
                          }}
                          title={__t("k0830")}
                        >
                          {__t("k0831")}
                        </span>
                      )}
                      <span className="meta hide-hover" data-testid={`code-count-${node.code_id}`}>
                        {countLabel}
                      </span>
                      <span className="hover-ops code-icon-ops" onClick={(e) => e.stopPropagation()}>
                        {!isCategory && (
                          <button
                            type="button"
                            className="micro-btn code-op-icon"
                            data-testid={`code-apply-btn-${node.code_id}`}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => onApplyCodeToFocused(node.code_id)}
                            title={__t("k0832")}
                            aria-label={__t("k0833")}
                          >
                            +
                          </button>
                        )}
                        {onInspectCode && (
                          <button
                            type="button"
                            className="micro-btn code-op-icon"
                            data-testid={`code-detail-btn-${node.code_id}`}
                            onClick={() => onInspectCode(node.code_id)}
                            title={__t("k0834")}
                            aria-label={__t("k0835")}
                          >
                            ↗
                          </button>
                        )}
                        <button
                          type="button"
                          className="micro-btn code-op-icon"
                          data-testid={`code-edit-btn-${node.code_id}`}
                          onClick={() => openEditor(node)}
                          title={__t("k0836")}
                          aria-label={__t("k0837")}
                        >
                          ✎
                        </button>
                      </span>
                    </div>

                    {editingId === node.code_id && (
                      <form className="inline-panel-box" onSubmit={submitEdit}>
                        <div style={{ display: "flex", gap: 3 }}>
                          {(
                            [
                              ["edit", __t("k0838")],
                              ["split", __t("k0839")],
                              ["merge", __t("k0840")],
                            ] as const
                          ).map(([m, label]) => (
                            <button
                              key={m}
                              type="button"
                              className={`filter-chip${editMode === m ? " active" : ""}`}
                              onClick={() => setEditMode(m)}
                            >
                              {label}
                            </button>
                          ))}
                          {node.needs_review && (
                            <button
                              type="button"
                              className="filter-chip"
                              style={{ marginLeft: "auto", color: "var(--c-green)" }}
                              onClick={async () => {
                                await onPatchCode(node.code_id, { needs_review: false });
                                setEditingId(null);
                              }}
                            >
                              {__t("k0841")}
                            </button>
                          )}
                        </div>

                        {editMode === "edit" && (
                          <>
                            <input
                              className="flat-input"
                              value={editName}
                              onChange={(e) => setEditName(e.target.value)}
                              placeholder={__t("k0842")}
                            />
                            <textarea
                              className="flat-input"
                              data-testid="edit-code-memo"
                              style={{ height: 64, padding: "4px 6px", resize: "vertical" }}
                              value={editMemo}
                              onChange={(e) => setEditMemo(e.target.value)}
                              placeholder={__t("k0843")}
                            />
                            <button
                              type="button"
                              className="micro-btn"
                              data-testid="edit-code-def-toggle"
                              style={{ alignSelf: "flex-start", paddingLeft: 0 }}
                              onClick={() => setEditDefOpen((v) => !v)}
                            >
                              {editDefOpen ? __t("k0844") : __t("k0845")}
                            </button>
                            {editDefOpen && (
                              <>
                                <textarea
                                  className="flat-input"
                                  data-testid="edit-code-definition"
                                  style={{ height: 48, padding: "4px 6px", resize: "vertical" }}
                                  value={editDef}
                                  onChange={(e) => setEditDef(e.target.value)}
                                  placeholder={__t("k0846")}
                                />
                                <label
                                  style={{
                                    display: "flex",
                                    alignItems: "center",
                                    gap: 5,
                                    fontSize: 11,
                                    color: "var(--text-2)",
                                    cursor: "pointer",
                                  }}
                                >
                                  <input
                                    type="checkbox"
                                    data-testid="edit-code-is-codable"
                                    checked={editIsCodable}
                                    onChange={(e) => setEditIsCodable(e.target.checked)}
                                  />
                                  {__t("k0847")}
                                </label>
                              </>
                            )}
                            <div className="color-swatches">
                              {MUTED_CODE_COLORS.map((col) => (
                                <button
                                  key={col}
                                  type="button"
                                  className={`color-swatch${editColor === col ? " active" : ""}`}
                                  style={{ background: col }}
                                  onClick={() => setEditColor(col)}
                                />
                              ))}
                              <label className="color-custom-wrap" title={__t("k0818")}>
                                <input
                                  type="color"
                                  className="color-custom-input"
                                  value={editColor}
                                  onChange={(e) => setEditColor(e.target.value)}
                                />
                                <span>+</span>
                              </label>
                            </div>
                            {hasChildren && onSyncChildrenColor && (
                              <button
                                type="button"
                                className="flat-btn"
                                data-testid={`sync-children-color-${node.code_id}`}
                                onClick={() => void onSyncChildrenColor(node.code_id, editColor)}
                              >
                                {__t("k0848")}
                              </button>
                            )}
                          </>
                        )}

                        {editMode === "split" && (
                          <>
                            <input
                              className="flat-input"
                              value={splitNames}
                              onChange={(e) => setSplitNames(e.target.value)}
                              placeholder={__t("k0849")}
                            />
                            <label style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 11, color: "var(--text-2)" }}>
                              <input
                                type="checkbox"
                                checked={splitAsChildren}
                                onChange={(e) => setSplitAsChildren(e.target.checked)}
                              />
                              {__t("k0850")}
                            </label>
                          </>
                        )}

                        {editMode === "merge" && (
                          <>
                            <select
                              className="flat-select"
                              data-testid="merge-target-select"
                              value={mergeTargetId}
                              onChange={(e) => setMergeTargetId(e.target.value)}
                            >
                              {activeCodes
                                .filter((c) => c.code_id !== node.code_id && c.is_codable !== false)
                                .map((c) => (
                                  <option key={c.code_id} value={c.code_id}>
                                    {__t("k0473")}{c.name}
                                  </option>
                                ))}
                            </select>
                            {mergePreview && (
                              <div
                                data-testid="merge-preview-box"
                                style={{
                                  fontSize: 11,
                                  color: "var(--text-2)",
                                  background: "var(--surface)",
                                  padding: "5px 7px",
                                  border: "1px solid var(--hairline-soft)",
                                  lineHeight: 1.45,
                                }}
                              >
                                <div>
                                  {__t("k0851")} <strong>|A ∪ B| = {mergePreview.union_count}</strong>{__t("k0852")} {mergePreview.from_count} {__t("k0853")} {mergePreview.to_count}{__t("k0854")} {mergePreview.overlap_count}{__t("k1307")}
                                </div>
                                <div>
                                  {__t("k0855")} {mergePreview.moved_children} · Memo {mergePreview.migrated_memos} {__t("k0856")} {mergePreview.migrated_exemplars} {__t("k0857")} {mergePreview.updated_criteria}{__t("k0858")}
                                </div>
                              </div>
                            )}
                          </>
                        )}

                        <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
                          <button type="button" className="flat-btn" onClick={() => setEditingId(null)}>
                            {__t("k0274")}
                          </button>
                          <button type="submit" className="flat-btn primary">
                            {__t("k0859")}
                          </button>
                        </div>
                      </form>
                    )}
                  </React.Fragment>
                );
              })
            )}
          </div>
        </section>

        {hoverTip && !folded && (
          <div
            className="code-tip-pop"
            style={{
              left: Math.min(hoverTip.x, window.innerWidth - 280),
              top: Math.min(hoverTip.y, window.innerHeight - 160),
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600, marginBottom: 4 }}>
              <span className="code-dot" style={{ background: hoverTip.code.color }} />
              <span>{hoverTip.code.name}</span>
            </div>
            {hoverTip.code.memo && (
              <div style={{ color: "var(--text-2)", lineHeight: 1.5, marginBottom: hoverTip.code.definition ? 6 : 0 }}>
                <span style={{ fontSize: 10.5, color: "var(--text-3)", marginRight: 4 }}>Code Memo:</span>
                {hoverTip.code.memo}
              </div>
            )}
            {hoverTip.code.definition && (
              <div style={{ color: "var(--text-2)", lineHeight: 1.5 }}>
                <span style={{ fontSize: 10.5, color: "var(--text-3)", marginRight: 4 }}>Definition:</span>
                {hoverTip.code.definition}
              </div>
            )}
            {hoverTip.code.templates.length > 0 && (
              <div style={{ marginTop: 6, display: "flex", flexWrap: "wrap", gap: 4 }}>
                {hoverTip.code.templates.map((t, i) => (
                  <span key={i} className="tpl-chip">
                    {t}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {ctxMenu && (
          <div
            className="dropdown-menu context-menu-fixed"
            data-testid="code-context-menu"
            style={{ position: "fixed", left: ctxMenu.x, top: ctxMenu.y, right: "auto" }}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="dropdown-item"
              data-testid="ctx-add-child-code"
              onClick={() => {
                setNewParent(ctxMenu.code.code_id);
                setNewColor(ctxMenu.code.color || MUTED_CODE_COLORS[0]);
                setNewAdvancedOpen(true);
                setShowNew(true);
                setCtxMenu(null);
              }}
            >
              {__t("k0860")}
            </button>
            {onOpenCodeMemo && (
              <button
                type="button"
                className="dropdown-item"
                data-testid="ctx-open-code-memo"
                onClick={() => {
                  onOpenCodeMemo(ctxMenu.code);
                  setCtxMenu(null);
                }}
              >
                {__t("k0861")}
              </button>
            )}
            {onInspectCode && (
              <button
                type="button"
                className="dropdown-item"
                onClick={() => {
                  onInspectCode(ctxMenu.code.code_id);
                  setCtxMenu(null);
                }}
              >
                {__t("k0862")}
              </button>
            )}
            <button
              type="button"
              className="dropdown-item"
              onClick={() => {
                openEditor(ctxMenu.code, "edit");
                setCtxMenu(null);
              }}
            >
              {__t("k0863")}
            </button>
            {onSyncChildrenColor && activeCodes.some((c) => c.parent_id === ctxMenu.code.code_id) && (
              <button
                type="button"
                className="dropdown-item"
                data-testid="ctx-sync-children-color"
                onClick={() => {
                  void onSyncChildrenColor(ctxMenu.code.code_id, ctxMenu.code.color || MUTED_CODE_COLORS[0]);
                  setCtxMenu(null);
                }}
              >
                {__t("k0848")}
              </button>
            )}
            <div className="dropdown-sep" />
            <button
              type="button"
              className="dropdown-item"
              onClick={() => {
                openEditor(ctxMenu.code, "merge");
                setCtxMenu(null);
              }}
            >
              {__t("k0864")}
            </button>
            <button
              type="button"
              className="dropdown-item"
              onClick={() => {
                openEditor(ctxMenu.code, "split");
                setCtxMenu(null);
              }}
            >
              {__t("k0865")}
            </button>
            <div className="dropdown-sep" />
            <button
              type="button"
              className="dropdown-item"
              onClick={() => {
                onToggleFilterCode(activeFilterCodeId === ctxMenu.code.code_id ? null : ctxMenu.code.code_id);
                setCtxMenu(null);
              }}
            >
              {activeFilterCodeId === ctxMenu.code.code_id ? __t("k0866") : __t("k0867")}
            </button>
          </div>
        )}
      </ResizableRail>
    );
  },
);

LeftCodeTree.displayName = "LeftCodeTree";
