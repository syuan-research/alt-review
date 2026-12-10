import React, { useEffect, useRef, useState } from "react";
import type { ProjectConfig, SourceListItemDto, TurnOutlineEntry } from "@tracecraft/core";
import { ChevronIcon, GearIcon } from "./Icons.js";
import { ResizableRail } from "./ResizableRail.js";
import { roleLabel } from "../utils.js";

export type SourceFilter = "all" | "unreviewed" | "in_progress" | "reviewed" | "deferred" | "drift";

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
  onOpenTrash?: () => void;
  onTrashSource?: (source: SourceListItemDto) => Promise<void>;
  sources: SourceListItemDto[];
  activeSourceId: string | null;
  onSelectSource: (sourceId: string) => void;
  turnOutline: TurnOutlineEntry[];
  focusedTurn: number;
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
    onOpenTrash,
    onTrashSource,
    sources,
    activeSourceId,
    onSelectSource,
    turnOutline,
    focusedTurn,
    onJumpTurn,
    aiEnabled,
  }) => {
    const [sourcesOpen, setSourcesOpen] = useState(true);
    const [outlineOpen, setOutlineOpen] = useState(true);
    const [filter, setFilter] = useState<SourceFilter>("all");
    const [searchText, setSearchText] = useState("");

    // Inline forms (ZERO window.prompt)
    const [showNewProj, setShowNewProj] = useState(false);
    const [newProjName, setNewProjName] = useState("");
    const [busy, setBusy] = useState(false);
    const [menuOpen, setMenuOpen] = useState(false);
    const menuRef = useRef<HTMLDivElement | null>(null);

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
      if (filter === "unreviewed" && s.review_state !== "unreviewed") return false;
      if (filter === "in_progress" && s.review_state !== "in_progress") return false;
      if (filter === "reviewed" && s.review_state !== "reviewed") return false;
      if (filter === "deferred" && s.review_state !== "deferred") return false;
      if (filter === "drift" && !s.needs_drift_rereview) return false;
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
        foldLabel="轨迹与大纲"
        testId="left-col-1"
      >
        {/* Dedicated Project Bar: project switcher + project settings gear menu */}
        <div className="proj-header-bar" ref={menuRef}>
          <select
            aria-label="选择项目"
            className="flat-select"
            style={{ flex: 1, minWidth: 0 }}
            value={activeSlug ?? ""}
            onChange={(e) => e.target.value && onSelectProject(e.target.value)}
          >
            {projects.length === 0 && <option value="">尚无项目</option>}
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
            title="项目操作与设置（新建项目、检查更新、工作文档、导出网页、回收站）"
            aria-label="项目操作与设置"
            aria-expanded={menuOpen}
          >
            <GearIcon size={13} />
            {(changedSourceIds?.size ?? 0) > 0 && <span className="menu-dot" />}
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
                + 新建项目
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
                  <span>{checkingUpdates ? "检查更新中…" : "检查源文件更新"}</span>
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
                  工作文档与原件库…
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
                  导出只读离线网页…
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
                    回收站
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        {showNewProj && (
          <form className="inline-panel-box" style={{ margin: "6px 8px" }} onSubmit={handleCreateProject}>
            <input
              className="flat-input"
              placeholder="新项目名称，如 <sample-project>"
              value={newProjName}
              onChange={(e) => setNewProjName(e.target.value)}
              autoFocus
            />
            <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
              <button type="button" className="flat-btn" onClick={() => setShowNewProj(false)}>
                取消
              </button>
              <button type="submit" className="flat-btn primary" disabled={busy || !newProjName.trim()}>
                创建
              </button>
            </div>
          </form>
        )}

        {/* Module 1: Sources (clean single-line header with only high-frequency Import) */}
        <section className={`mod${sourcesOpen ? "" : " collapsed"}`}>
          <div className="mod-head" onClick={() => setSourcesOpen((v) => !v)}>
            <div className="mod-head-l">
              <ChevronIcon open={sourcesOpen} />
              <span>轨迹</span>
              <span className="mod-cnt">{sources.length}</span>
            </div>
            <div className="mod-ops" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                className="micro-btn"
                data-testid="open-import-btn"
                disabled={!activeSlug}
                onClick={() => {
                  setShowNewProj(false);
                  onOpenImport();
                }}
                title="导入本机对话、文件或文件夹"
              >
                + 导入
              </button>
            </div>
          </div>

          <div className="mod-body">
            {sources.length > 0 && (
              <>
                <div className="flat-bar">
                  <input
                    className="flat-input"
                    placeholder="筛选标题 / harness…"
                    value={searchText}
                    onChange={(e) => setSearchText(e.target.value)}
                  />
                </div>
              </>
            )}

            <div className="filter-strip">
              {(
                [
                  ["all", "全部"],
                  ["unreviewed", "未看"],
                  ["in_progress", "审阅中"],
                  ["reviewed", "已看"],
                  ["deferred", "暂缓"],
                  ["drift", "复核"],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  className={`filter-chip${filter === k ? " active" : ""}`}
                  onClick={() => setFilter(k)}
                >
                  {lbl}
                </button>
              ))}
            </div>

            {filteredSources.length === 0 ? (
              <div style={{ padding: "8px 12px", fontSize: 12, color: "var(--text-3)" }}>
                无匹配轨迹
              </div>
            ) : (
              filteredSources.map((src) => {
                const statusGlyph =
                  src.review_state === "reviewed"
                    ? "✓"
                    : src.review_state === "in_progress"
                      ? "◐"
                      : src.review_state === "deferred"
                        ? "⏸"
                        : "○";
                const statusColor =
                  src.review_state === "reviewed"
                    ? "var(--c-green)"
                    : src.review_state === "in_progress"
                      ? "var(--steel)"
                      : src.review_state === "deferred"
                        ? "var(--c-ochre)"
                        : "var(--text-3)";
                return (
                  <div
                    key={src.source_id}
                    className={`f-row${src.source_id === activeSourceId ? " active" : ""}`}
                    onClick={() => onSelectSource(src.source_id)}
                    title={`${src.title} (${src.harness}${src.primary_model ? " · " + src.primary_model : ""})`}
                  >
                    <span style={{ color: statusColor, fontSize: 11, width: 11, textAlign: "center", flexShrink: 0 }}>
                      {statusGlyph}
                    </span>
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
                        title="原始文件有更新，点击安全同步续聊"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSyncChangedSource?.(src);
                        }}
                      >
                        有更新
                      </button>
                    )}
                    {src.needs_drift_rereview && (
                      <span
                        title="存在拆分/漂移后待复核编码"
                        style={{
                          width: 6,
                          height: 6,
                          borderRadius: "50%",
                          background: "var(--c-ochre)",
                          flexShrink: 0,
                        }}
                      />
                    )}
                    {aiEnabled && src.pending_ai_count > 0 && (
                      <span
                        title={`${src.pending_ai_count} 条待审 AI 建议`}
                        style={{
                          fontSize: 10,
                          padding: "0 4px",
                          borderRadius: 3,
                          background: "var(--ai-ground)",
                          color: "var(--ai-ink)",
                          border: "1px solid var(--ai-border)",
                          flexShrink: 0,
                        }}
                      >
                        {src.pending_ai_count}
                      </span>
                    )}
                    <span className="meta hide-hover">
                      {src.verdict === "pass" ? "✓ " : src.verdict === "fail" ? "✗ " : ""}
                      {src.coding_count > 0 ? src.coding_count : `${src.turn_count}t`}
                    </span>
                    {onTrashSource && (
                      <div className="hover-ops" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          className="micro-btn"
                          data-testid={`nav-trash-${src.source_id}`}
                          title="移入回收站（可随时恢复）"
                          onClick={() => void onTrashSource(src)}
                        >
                          删
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* Module 2: Turn Outline */}
        <section className={`mod${outlineOpen ? "" : " collapsed"}`}>
          <div className="mod-head" onClick={() => setOutlineOpen((v) => !v)}>
            <div className="mod-head-l">
              <ChevronIcon open={outlineOpen} />
              <span>轮次大纲</span>
              <span className="mod-cnt">{turnOutline.length}</span>
            </div>
          </div>
          <div className="mod-body">
            {turnOutline.length === 0 ? (
              <div style={{ padding: "8px 12px", fontSize: 12, color: "var(--text-3)" }}>
                未打开轨迹
              </div>
            ) : (
              turnOutline.map((t) => (
                <div
                  key={t.turn_idx}
                  className={`f-row${focusedTurn === t.turn_idx ? " active" : ""}`}
                  onClick={() => onJumpTurn(t.turn_idx)}
                  title={`#${t.turn_idx} ${roleLabel(t.role)}: ${t.preview_60}`}
                >
                  <span className="meta" style={{ width: 22 }}>
                    #{t.turn_idx}
                  </span>
                  <span
                    style={{
                      fontSize: 10.5,
                      color: t.role === "user" ? "var(--steel)" : "var(--text-3)",
                      flexShrink: 0,
                    }}
                  >
                    {t.role === "user" ? "用" : t.role === "assistant" ? "助" : "系"}
                  </span>
                  <span className="lbl">{t.preview_60 || "（无正文）"}</span>
                  {t.tool_error_count > 0 && (
                    <span style={{ color: "var(--c-red)", fontSize: 10 }} title="工具报错">
                      !
                    </span>
                  )}
                  {t.code_colors.slice(0, 3).map((c, idx) => (
                    <span key={idx} className="code-dot" style={{ background: c }} />
                  ))}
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
