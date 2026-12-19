import { useI18n } from "../i18n/index.js";
import React, { useEffect, useRef, useState } from "react";
import type { ProjectConfig, SourceListItemDto, TurnOutlineEntry } from "@alt-review/core";
import { ChevronIcon } from "./Icons.js";
import type { PdfOutlineNode } from "./PdfOriginalReader.js";
import { ResizableRail } from "./ResizableRail.js";
import { roleLabel } from "../utils.js";



interface LeftSourceNavProps {
  folded: boolean;
  onFoldChange: (folded: boolean) => void;
  width: number;
  onWidthChange: (w: number) => void;
  projects: ProjectConfig[];
  activeSlug: string | null;
  onSelectProject: (slug: string) => void;
  onCreateProject: (name: string) => Promise<void>;
  onOpenImport: () => void;
  onCheckUpdates?: () => Promise<void>;
  checkingUpdates?: boolean;
  changedSourceIds?: ReadonlySet<string>;
  onSyncChangedSource?: (source: SourceListItemDto) => void;
  onOpenWorkingDoc?: () => void;
  onOpenExportHtml?: () => void;
  onOpenExportQdpx?: () => void;
  onOpenTrash?: () => void;
  onOpenSourceFile: (sourceId: string) => Promise<void>;
  onTrashSource?: (source: SourceListItemDto) => Promise<void>;
  onAssignSourceGroup?: (sourceId: string, group: string | null) => Promise<void>;
  sources: SourceListItemDto[];
  activeSourceId: string | null;
  onSelectSource: (sourceId: string) => void;
  turnOutline: TurnOutlineEntry[];
  focusedTurn: number;
  isDocument?: boolean;
  isPdf?: boolean;
  pdfOutline?: PdfOutlineNode[];
  onJumpPdfOutline?: (node: PdfOutlineNode) => void;
  onJumpTurn: (turnIdx: number) => void;
  aiEnabled: boolean;
}

export const LeftSourceNav: React.FC<LeftSourceNavProps> = React.memo(
  ({
    folded,
    onFoldChange,
    width,
    onWidthChange,
    projects,
    activeSlug,
    onSelectProject,
    onCreateProject,
    onOpenImport,
    onCheckUpdates,
    checkingUpdates = false,
    changedSourceIds,
    onSyncChangedSource,
    onOpenWorkingDoc,
    onOpenExportHtml,
    onOpenExportQdpx,
    onOpenTrash,
    onOpenSourceFile,
    onTrashSource,
    onAssignSourceGroup,
    sources,
    activeSourceId,
    onSelectSource,
    turnOutline,
    focusedTurn,
    isDocument = false,
    isPdf = false,
    pdfOutline = [],
    onJumpPdfOutline,
    onJumpTurn,
    aiEnabled,
  }) => {
  const { t: __t, locale, setLocale } = useI18n();
    const [pdfOutlineTab, setPdfOutlineTab] = useState<"toc" | "pages">("toc");
    const [sourcesOpen, setSourcesOpen] = useState(true);
    const [outlineOpen, setOutlineOpen] = useState(true);

    const [searchText, setSearchText] = useState("");
    const [filterOpen, setFilterOpen] = useState(false);
    const filterGrabStartRef = useRef<{ y: number; dragged: boolean } | null>(null);

    // Inline forms (ZERO window.prompt)
    const [showNewProj, setShowNewProj] = useState(false);
    const [newProjName, setNewProjName] = useState("");
    const [busy, setBusy] = useState(false);
    const [menuOpen, setMenuOpen] = useState(false);
    const menuRef = useRef<HTMLDivElement | null>(null);

    // Lightweight source grouping (fields.group)
    const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
    const [dragOverGroup, setDragOverGroup] = useState<string | null>(null);
    const [srcCtxMenu, setSrcCtxMenu] = useState<{
      source: SourceListItemDto;
      x: number;
      y: number;
    } | null>(null);
    const srcCtxRef = useRef<HTMLDivElement | null>(null);
    const [newGroupTarget, setNewGroupTarget] = useState<SourceListItemDto | null>(null);
    const [newGroupName, setNewGroupName] = useState("");

    useEffect(() => {
      if (!srcCtxMenu) return;
      const onDown = (e: MouseEvent) => {
        if (!srcCtxRef.current?.contains(e.target as Node)) setSrcCtxMenu(null);
      };
      const onKey = (e: KeyboardEvent) => {
        if (e.key === "Escape") setSrcCtxMenu(null);
      };
      const onScroll = () => setSrcCtxMenu(null);
      document.addEventListener("mousedown", onDown);
      document.addEventListener("keydown", onKey);
      window.addEventListener("scroll", onScroll, true);
      return () => {
        document.removeEventListener("mousedown", onDown);
        document.removeEventListener("keydown", onKey);
        window.removeEventListener("scroll", onScroll, true);
      };
    }, [srcCtxMenu]);

    useEffect(() => {
      if (!menuOpen) return;
      const onDown = (e: MouseEvent) => {
        if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
      };
      const onKey = (e: KeyboardEvent) => {
        if (e.key === "Escape") setMenuOpen(false);
      };
      document.addEventListener("mousedown", onDown);
      document.addEventListener("keydown", onKey);
      return () => {
        document.removeEventListener("mousedown", onDown);
        document.removeEventListener("keydown", onKey);
      };
    }, [menuOpen]);

    const filteredSources = sources.filter((s) => {

      if (searchText.trim()) {
        const q = searchText.trim().toLowerCase();
        return (
          s.title.toLowerCase().includes(q) ||
          s.harness.toLowerCase().includes(q) ||
          (s.primary_model ?? "").toLowerCase().includes(q)
        );
      }
      return true;
    });

    const existingGroups = React.useMemo(() => {
      const set = new Set<string>();
      for (const s of sources) {
        const g = s.group?.trim();
        if (g) set.add(g);
      }
      return Array.from(set).sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
    }, [sources]);

    const groupedFilteredSources = React.useMemo(() => {
      if (existingGroups.length === 0) return null;
      const buckets = new Map<string, SourceListItemDto[]>();
      for (const g of existingGroups) buckets.set(g, []);
      const ungrouped: SourceListItemDto[] = [];
      for (const s of filteredSources) {
        const g = s.group?.trim();
        if (g) {
          const arr = buckets.get(g) ?? [];
          arr.push(s);
          buckets.set(g, arr);
        } else {
          ungrouped.push(s);
        }
      }
      const sections: Array<{ key: string; label: string; groupValue: string | null; items: SourceListItemDto[] }> = [];
      for (const [g, items] of buckets.entries()) {
        if (items.length > 0 || !searchText.trim()) {
          sections.push({ key: `g:${g}`, label: g, groupValue: g, items });
        }
      }
      if (ungrouped.length > 0 || existingGroups.length > 0) {
        sections.push({ key: "__ungrouped__", label: __t("k0792"), groupValue: null, items: ungrouped });
      }
      return sections;
    }, [existingGroups, filteredSources, searchText, locale]);

    const toggleGroupCollapsed = (key: string) => {
      setCollapsedGroups((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
    };

    const handleCreateGroupSubmit = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!newGroupTarget || !newGroupName.trim() || !onAssignSourceGroup || busy) return;
      setBusy(true);
      try {
        await onAssignSourceGroup(newGroupTarget.source_id, newGroupName.trim());
        setNewGroupTarget(null);
        setNewGroupName("");
      } finally {
        setBusy(false);
      }
    };

    const renderSourceRow = (src: SourceListItemDto, nested = false) => {
      return (
        <div
          key={src.source_id}
          className={`f-row${src.source_id === activeSourceId ? " active" : ""}${nested ? " is-nested" : ""}`}
          draggable={Boolean(onAssignSourceGroup)}
          onDragStart={(e) => {
            if (!onAssignSourceGroup) return;
            e.dataTransfer.setData("application/x-alt-review-source", src.source_id);
            e.dataTransfer.effectAllowed = "move";
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            const menuW = 168;
            const menuH = 190;
            const x = Math.max(8, Math.min(window.innerWidth - menuW - 8, e.clientX));
            const y = Math.max(8, Math.min(window.innerHeight - menuH - 8, e.clientY));
            setSrcCtxMenu({ source: src, x, y });
          }}
          onClick={() => onSelectSource(src.source_id)}
          title={__t("k0868", { v0: src.title, v1: src.harness, v2: src.primary_model ? " · " + src.primary_model : "", v3: src.group ? __t("k0869", { v0: src.group }) : "" })}
        >
          <span className="lbl">{src.title}</span>
          {changedSourceIds?.has(src.source_id) && (
            <button
              type="button"
              className="micro-btn"
              data-testid={`nav-sync-${src.source_id}`}
              style={{
                fontSize: 10,
                padding: "0 4px",
                color: "var(--steel)",
                borderColor: "var(--steel)",
                flexShrink: 0,
              }}
              title={__t("k0870")}
              onClick={(e) => {
                e.stopPropagation();
                onSyncChangedSource?.(src);
              }}
            >
              {__t("k0146")}
            </button>
          )}
          {aiEnabled && src.pending_ai_count > 0 && (
            <span
              title={__t("k0162", { v0: src.pending_ai_count })}
              style={{
                fontSize: 10,
                padding: "0 4px",
                borderRadius: 0,
                background: "var(--ai-ground)",
                color: "var(--ai-ink)",
                border: "1px solid var(--ai-border)",
                flexShrink: 0,
              }}
            >
              {src.pending_ai_count}
            </span>
          )}
          <span className="meta hide-hover" title={__t("k0871")}>
            {src.verdict === "pass" ? "✓ " : src.verdict === "fail" ? "✗ " : ""}
            {src.coded_segment_count ?? src.coding_count}
          </span>
          {onTrashSource && (
            <div className="hover-ops" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                className="micro-btn"
                data-testid={`nav-trash-${src.source_id}`}
                title={__t("k0872")}
                onClick={() => void onTrashSource(src)}
              >
                {__t("k0873")}
              </button>
            </div>
          )}
        </div>
      );
    };

    const handleCreateProject = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!newProjName.trim() || busy) return;
      setBusy(true);
      try {
        await onCreateProject(newProjName.trim());
        setNewProjName("");
        setShowNewProj(false);
      } finally {
        setBusy(false);
      }
    };

    return (
      <ResizableRail
        className="left-col-1"
        side="left"
        folded={folded}
        onFoldChange={onFoldChange}
        width={width}
        onWidthChange={onWidthChange}
        foldLabel={__t("k0874")}
        testId="left-col-1"
        idleDim={!searchText && !filterOpen && !showNewProj && !menuOpen && !srcCtxMenu && !newGroupTarget}
      >
        {/* Dedicated Project Bar: project switcher + project settings gear menu + subtle fold button */}
        <div className="proj-header-bar" ref={menuRef}>
          <select
            aria-label={__t("k0875")}
            className="flat-select"
            style={{ flex: 1, minWidth: 0 }}
            value={activeSlug ?? ""}
            onChange={(e) => e.target.value && onSelectProject(e.target.value)}
          >
            {projects.length === 0 && <option value="">{__t("k0876")}</option>}
            {projects.map((p) => (
              <option key={p.slug} value={p.slug}>
                {p.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className={`icon-menu-btn${menuOpen ? " active" : ""}`}
            data-testid="project-menu-btn"
            onClick={() => setMenuOpen((v) => !v)}
            title={__t("k0877")}
            aria-label={__t("k0878")}
            aria-expanded={menuOpen}
          >
            <span aria-hidden="true">•••</span>
            {(changedSourceIds?.size ?? 0) > 0 && <span className="menu-dot" />}
          </button>
          <button
            type="button"
            className="rail-fold-btn"
            data-testid="fold-left-col-1-btn"
            onClick={() => onFoldChange(true)}
            title={__t("k0879")}
            aria-label={__t("k0880")}
          >
            ‹
          </button>

          {menuOpen && (
            <div className="dropdown-menu" data-testid="project-menu-popover">
              <button
                type="button"
                className="dropdown-item"
                data-testid="new-project-menu-item"
                onClick={() => {
                  setMenuOpen(false);
                  setShowNewProj(true);
                }}
              >
                {__t("k0881")}
              </button>
              <div className="dropdown-sep" />
              {onCheckUpdates && (
                <button
                  type="button"
                  className="dropdown-item"
                  data-testid="check-updates-btn"
                  disabled={!activeSlug || checkingUpdates}
                  onClick={() => {
                    setMenuOpen(false);
                    void onCheckUpdates();
                  }}
                >
                  <span>{checkingUpdates ? __t("k0882") : __t("k0883")}</span>
                  {(changedSourceIds?.size ?? 0) > 0 && (
                    <span className="dropdown-badge">{changedSourceIds?.size}</span>
                  )}
                </button>
              )}
              {onOpenWorkingDoc && (
                <button
                  type="button"
                  className="dropdown-item"
                  data-testid="working-doc-btn"
                  disabled={!activeSlug}
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenWorkingDoc();
                  }}
                >
                  {__t("k0884")}
                </button>
              )}
              {onOpenExportHtml && (
                <button
                  type="button"
                  className="dropdown-item"
                  data-testid="export-html-btn"
                  disabled={!activeSlug}
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenExportHtml();
                  }}
                >
                  {__t("k0885")}
                </button>
              )}
              {onOpenExportQdpx && (
                <button
                  type="button"
                  className="dropdown-item"
                  data-testid="export-qdpx-btn"
                  disabled={!activeSlug}
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenExportQdpx();
                  }}
                >
                  {__t("k0886")}
                </button>
              )}
              {onOpenTrash && (
                <>
                  <div className="dropdown-sep" />
                  <button
                    type="button"
                    className="dropdown-item"
                    data-testid="open-trash-btn"
                    disabled={!activeSlug}
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenTrash();
                    }}
                  >
                    {__t("k0887")}
                  </button>
                </>
              )}
              <div className="dropdown-sep" />
              <div
                className="dropdown-item"
                role="group"
                aria-label={__t("k1316")}
                data-testid="language-switcher"
                style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, cursor: "default" }}
              >
                <span>{__t("k1314")}</span>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                  <button
                    type="button"
                    className={`micro-btn${locale === "en" ? " active" : ""}`}
                    data-testid="lang-en-btn"
                    aria-pressed={locale === "en"}
                    onClick={() => setLocale("en")}
                  >
                    EN
                  </button>
                  <span aria-hidden="true">|</span>
                  <button
                    type="button"
                    className={`micro-btn${locale === "zh" ? " active" : ""}`}
                    data-testid="lang-zh-btn"
                    aria-pressed={locale === "zh"}
                    onClick={() => setLocale("zh")}
                  >
                    {__t("k1315")}
                  </button>
                </span>
              </div>
            </div>
          )}
        </div>

        {showNewProj && (
          <form className="inline-panel-box" style={{ margin: "6px 8px" }} onSubmit={handleCreateProject}>
            <input
              className="flat-input"
              placeholder={__t("k0888")}
              value={newProjName}
              onChange={(e) => setNewProjName(e.target.value)}
              autoFocus
            />
            <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
              <button type="button" className="flat-btn" onClick={() => setShowNewProj(false)}>
                {__t("k0274")}
              </button>
              <button type="submit" className="flat-btn primary" disabled={busy || !newProjName.trim()}>
                {__t("k0458")}
              </button>
            </div>
          </form>
        )}

        {/* Module 1: Sources (clean single-line header + collapsible pinned filter panel) */}
        <section className={`mod${sourcesOpen ? "" : " collapsed"}`}>
          <div className="mod-head" onClick={() => setSourcesOpen((v) => !v)}>
            <div className="mod-head-l">
              <ChevronIcon open={sourcesOpen} />
              <span>{__t("k0337")}</span>
              <span className="mod-cnt">{sources.length}</span>
              {!filterOpen && (searchText.trim() !== "") && (
                <span
                  className="src-filter-active-pill"
                  data-testid="source-filter-active-pill"
                  onClick={(e) => {
                    e.stopPropagation();
                    setFilterOpen(true);
                  }}
                  title={__t("k0889")}
                >
                  <span>
                    {__t("k0890")}
                  </span>
                  <button
                    type="button"
                    className="src-filter-clear"
                    aria-label={__t("k0891")}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSearchText("");
                    }}
                  >
                    ×
                  </button>
                </span>
              )}
            </div>
            <div className="mod-ops" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                className={`micro-btn${filterOpen || searchText.trim() ? " active" : ""}`}
                data-testid="toggle-source-filter-btn"
                onClick={() => {
                  if (!sourcesOpen) setSourcesOpen(true);
                  setFilterOpen((v) => !v);
                }}
                title={filterOpen ? __t("k0892") : __t("k0893")}
                aria-label={__t("k0894")}
              >
                {__t("k0895")}
              </button>
              <button
                type="button"
                className="micro-btn"
                data-testid="open-import-btn"
                disabled={!activeSlug}
                onClick={() => {
                  setShowNewProj(false);
                  onOpenImport();
                }}
                title={__t("k0896")}
              >
                {__t("k0897")}
              </button>
            </div>
          </div>

          {sourcesOpen && filterOpen && (
            <div className="src-filter-panel" data-testid="source-filter-panel">
              {sources.length > 0 && (
                <div className="flat-bar">
                  <input
                    className="flat-input"
                    placeholder={__t("k0898")}
                    value={searchText}
                    onChange={(e) => setSearchText(e.target.value)}
                    autoFocus
                  />
                </div>
              )}

              <button
                type="button"
                className="agent-cfg-fold-bar"
                data-testid="source-filter-fold-bar"
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  filterGrabStartRef.current = { y: e.clientY, dragged: false };
                  e.currentTarget.setPointerCapture?.(e.pointerId);
                }}
                onPointerMove={(e) => {
                  const st = filterGrabStartRef.current;
                  if (!st || st.dragged) return;
                  if (e.clientY - st.y <= -8) {
                    st.dragged = true;
                    setFilterOpen(false);
                  }
                }}
                onPointerUp={() => {
                  const st = filterGrabStartRef.current;
                  if (st && !st.dragged) filterGrabStartRef.current = null;
                }}
                onClick={() => {
                  if (filterGrabStartRef.current?.dragged) {
                    filterGrabStartRef.current = null;
                    return;
                  }
                  filterGrabStartRef.current = null;
                  setFilterOpen(false);
                }}
                title={__t("k0899")}
                aria-label={__t("k0892")}
              >
                <span className="agent-cfg-fold-pill" />
              </button>
            </div>
          )}

          <div className="mod-body">

            {newGroupTarget && (
              <form
                className="inline-panel-box"
                style={{ margin: "4px 8px 6px" }}
                onSubmit={handleCreateGroupSubmit}
                data-testid="new-source-group-form"
              >
                <div style={{ fontSize: 11, color: "var(--text-3)" }}>
                  {__t("k0900")}{newGroupTarget.title.slice(0, 22)}{__t("k0901")}
                </div>
                <input
                  className="flat-input"
                  placeholder={__t("k0902")}
                  value={newGroupName}
                  onChange={(e) => setNewGroupName(e.target.value)}
                  autoFocus
                />
                <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
                  <button
                    type="button"
                    className="flat-btn"
                    onClick={() => {
                      setNewGroupTarget(null);
                      setNewGroupName("");
                    }}
                  >
                    {__t("k0274")}
                  </button>
                  <button
                    type="submit"
                    className="flat-btn primary"
                    disabled={busy || !newGroupName.trim()}
                  >
                    {__t("k0859")}
                  </button>
                </div>
              </form>
            )}

            {filteredSources.length === 0 ? (
              <div style={{ padding: "8px 12px", fontSize: 12, color: "var(--text-3)" }}>
                {__t("k0903")}
              </div>
            ) : groupedFilteredSources ? (
              groupedFilteredSources.map((sec) => {
                const isCollapsed = collapsedGroups.has(sec.key);
                const isDropTarget = dragOverGroup === sec.key;
                return (
                  <div key={sec.key} className="src-group-block">
                    <div
                      className={`src-group-head${isDropTarget ? " drop-target" : ""}`}
                      data-testid={`source-group-${sec.key}`}
                      onClick={() => toggleGroupCollapsed(sec.key)}
                      onDragOver={(e) => {
                        if (!onAssignSourceGroup) return;
                        if (!e.dataTransfer.types.includes("application/x-alt-review-source")) return;
                        e.preventDefault();
                        e.dataTransfer.dropEffect = "move";
                        if (dragOverGroup !== sec.key) setDragOverGroup(sec.key);
                      }}
                      onDragLeave={(e) => {
                        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                          setDragOverGroup((cur) => (cur === sec.key ? null : cur));
                        }
                      }}
                      onDrop={(e) => {
                        setDragOverGroup(null);
                        if (!onAssignSourceGroup) return;
                        const sid = e.dataTransfer.getData("application/x-alt-review-source");
                        if (!sid) return;
                        e.preventDefault();
                        e.stopPropagation();
                        void onAssignSourceGroup(sid, sec.groupValue);
                      }}
                    >
                      <ChevronIcon open={!isCollapsed} size={9} />
                      <span className="src-group-lbl">{sec.label}</span>
                      <span className="mod-cnt">{sec.items.length}</span>
                    </div>
                    {!isCollapsed && sec.items.map((src) => renderSourceRow(src, true))}
                  </div>
                );
              })
            ) : (
              filteredSources.map((src) => renderSourceRow(src, false))
            )}
          </div>
        </section>

        {srcCtxMenu && (
          <div
            ref={srcCtxRef}
            className="ctx-menu"
            data-testid="source-ctx-menu"
            style={{ position: "fixed", left: srcCtxMenu.x, top: srcCtxMenu.y, zIndex: 1200 }}
          >
            <button type="button" className="ctx-item" onClick={(e) => {
              e.stopPropagation();
              const target = srcCtxMenu.source;
              setSrcCtxMenu(null);
              void onOpenSourceFile(target.source_id);
            }}>
              {__t("k0904")}
            </button>
            {onAssignSourceGroup && (
              <>
                {existingGroups.map((g) => {
                  const isCurrent = (srcCtxMenu.source.group?.trim() ?? "") === g;
                  return (
                    <button
                      key={g}
                      type="button"
                      className="ctx-item"
                      onClick={() => {
                        const sid = srcCtxMenu.source.source_id;
                        setSrcCtxMenu(null);
                        if (!isCurrent) void onAssignSourceGroup(sid, g);
                      }}
                    >
                      <span>{isCurrent ? "✓ " : ""}{g}</span>
                    </button>
                  );
                })}
                <button
                  type="button"
                  className="ctx-item"
                  data-testid="ctx-new-source-group"
                  onClick={() => {
                    const target = srcCtxMenu.source;
                    setSrcCtxMenu(null);
                    setNewGroupTarget(target);
                    setNewGroupName("");
                  }}
                >
                  {__t("k0905")}
                </button>
                {srcCtxMenu.source.group?.trim() && (
                  <button
                    type="button"
                    className="ctx-item"
                    onClick={() => {
                      const sid = srcCtxMenu.source.source_id;
                      setSrcCtxMenu(null);
                      void onAssignSourceGroup(sid, null);
                    }}
                  >
                    {__t("k0906")}
                  </button>
                )}
              </>
            )}
            {onTrashSource && (
              <>
                {onAssignSourceGroup && <div className="ctx-sep" />}
                <button
                  type="button"
                  className="ctx-item danger"
                  onClick={() => {
                    const target = srcCtxMenu.source;
                    setSrcCtxMenu(null);
                    void onTrashSource(target);
                  }}
                >
                  {__t("k0347")}
                </button>
              </>
            )}
          </div>
        )}

        {/* Module 2: Turn / Section / PDF Bookmark Outline */}
        <section className={`mod${outlineOpen ? "" : " collapsed"}`}>
          <div className="mod-head" onClick={() => setOutlineOpen((v) => !v)}>
            <div className="mod-head-l">
              <ChevronIcon open={outlineOpen} />
              <span>
                {isPdf
                  ? pdfOutline.length > 0 && pdfOutlineTab === "toc"
                    ? __t("k0907")
                    : __t("k0908")
                  : isDocument
                    ? __t("k0909")
                    : __t("k0910")}
              </span>
              <span className="mod-cnt">
                {isPdf && pdfOutline.length > 0 && pdfOutlineTab === "toc"
                  ? pdfOutline.length
                  : turnOutline.length}
              </span>
            </div>
            {isPdf && pdfOutline.length > 0 && (
              <div className="mod-ops" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  className={`micro-btn${pdfOutlineTab === "toc" ? " active" : ""}`}
                  data-testid="pdf-outline-tab-toc"
                  onClick={() => setPdfOutlineTab("toc")}
                >
                  {__t("k0911")}
                </button>
                <button
                  type="button"
                  className={`micro-btn${pdfOutlineTab === "pages" ? " active" : ""}`}
                  data-testid="pdf-outline-tab-pages"
                  onClick={() => setPdfOutlineTab("pages")}
                >
                  {__t("k0912")}
                </button>
              </div>
            )}
          </div>
          <div className="mod-body">
            {isPdf && pdfOutline.length > 0 && pdfOutlineTab === "toc" ? (
              <div data-testid="pdf-outline-tree">
                {(() => {
                  const rows: React.ReactNode[] = [];
                  const walk = (nodes: PdfOutlineNode[], depth: number, prefix: string) => {
                    nodes.forEach((n, idx) => {
                      const key = `${prefix}-${idx}`;
                      rows.push(
                        <div
                          key={key}
                          className={`f-row pdf-outline-row${
                            n.pageNumber !== null && focusedTurn === n.pageNumber ? " active" : ""
                          }`}
                          style={{ paddingLeft: 10 + Math.min(depth, 4) * 12 }}
                          onClick={() => {
                            if (onJumpPdfOutline) onJumpPdfOutline(n);
                            else if (n.pageNumber !== null) onJumpTurn(n.pageNumber);
                          }}
                          title={`${n.title}${n.pageNumber ? ` (p.${n.pageNumber})` : ""}`}
                        >
                          <span className="lbl">{n.title}</span>
                          {n.pageNumber !== null && (
                            <span className="meta" style={{ marginLeft: "auto", width: "auto" }}>
                              p.{n.pageNumber}
                            </span>
                          )}
                        </div>,
                      );
                      if (n.children.length > 0) walk(n.children, depth + 1, key);
                    });
                  };
                  walk(pdfOutline, 0, "o");
                  return rows;
                })()}
              </div>
            ) : turnOutline.length === 0 ? (
              <div style={{ padding: "8px 12px", fontSize: 12, color: "var(--text-3)" }}>
                {__t("k0913")}
              </div>
            ) : (
              turnOutline.map((t) => (
                <div
                  key={t.turn_idx}
                  className={`f-row${focusedTurn === t.turn_idx ? " active" : ""}`}
                  onClick={() => onJumpTurn(t.turn_idx)}
                  title={
                    isPdf
                      ? __t("k0914", { v0: t.turn_idx })
                      : isDocument
                        ? `§${t.turn_idx}: ${t.preview_60}`
                        : `#${t.turn_idx} ${roleLabel(t.role)}: ${t.preview_60}`
                  }
                >
                  <span className="meta" style={{ width: 26 }}>
                    {isPdf ? `p.${t.turn_idx}` : isDocument ? `§${t.turn_idx}` : `#${t.turn_idx}`}
                  </span>
                  {!isDocument && (
                    <span
                      style={{
                        fontSize: 10.5,
                        color: t.role === "user" ? "var(--steel)" : "var(--text-3)",
                        flexShrink: 0,
                      }}
                    >
                      {t.role === "user" ? __t("k0915") : t.role === "assistant" ? __t("k0916") : __t("k0917")}
                    </span>
                  )}
                  <span className="lbl">
                    {isPdf ? __t("k0914", { v0: t.turn_idx }) : t.preview_60 || __t("k0501")}
                  </span>
                  {t.tool_error_count > 0 && (
                    <span style={{ color: "var(--c-red)", fontSize: 10 }} title={__t("k0918")}>
                      !
                    </span>
                  )}
                  {t.code_colors.slice(0, 4).map((c, idx) => (
                    <span key={idx} className="code-dot" style={{ background: c }} />
                  ))}
                  {t.code_colors.length > 4 && (
                    <span
                      className="code-dot"
                      style={{
                        background:
                          "linear-gradient(135deg, #b85d56, #c48a3a, #4d8a5e, #4a78a8, #8a639c)",
                      }}
                      title={__t("k0919", { v0: t.code_colors.length })}
                    />
                  )}
                </div>
              ))
            )}
          </div>
        </section>
      </ResizableRail>
    );
  },
);

LeftSourceNav.displayName = "LeftSourceNav";
