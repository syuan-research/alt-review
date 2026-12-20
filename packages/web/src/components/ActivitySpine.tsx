import { useI18n } from "../i18n/index.js";
import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ProjectConfig } from "@alt-review/core";
import { SearchIcon } from "./Icons.js";
import {
  getDesktopBridge,
  type IntegrationActionResult,
  type IntegrationStatus,
  type SkillDestinationStatus,
} from "../desktop.js";

type CenterMode = "reader" | "dual" | "sheet" | "memo" | "code" | "organize";

interface ActivitySpineProps {
  projects: ProjectConfig[];
  activeSlug: string | null;
  onSelectProject: (slug: string) => void;
  onCreateProject: (name: string) => Promise<void>;
  onCheckUpdates: () => Promise<void>;
  checkingUpdates: boolean;
  changedSourceIds: ReadonlySet<string>;
  onOpenWorkingDoc: () => void;
  onOpenExportHtml: () => void;
  onOpenExportQdpx: () => void;
  onOpenTrash: () => void;
  centerMode: CenterMode;
  onSelectReader: () => void;
  onSelectSheet: () => void;
  onSelectOrganize: () => void;
  onSelectMemo: () => void;
  onOpenSearch: () => void;
  hasSources: boolean;
  onOpenSnapshots: (rect: DOMRect) => void;
  undoStackLength: number;
  undoLabel: string | null;
  onUndo: () => void;
  aiEnabled: boolean;
  evalMode: boolean;
  pendingStagingCount: number;
  onToggleAi: () => void;
  onToggleEval: () => void;
  onOpenHelp: () => void;
}

const ReaderIcon: React.FC = () => (
  <svg width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
    <path d="M2.5 3.8C4.6 3.2 6.8 3.4 9 4.6C11.2 3.4 13.4 3.2 15.5 3.8V14.2C13.4 13.6 11.2 13.8 9 15C6.8 13.8 4.6 13.6 2.5 14.2V3.8Z" strokeLinejoin="round" />
    <path d="M9 4.6V15" />
  </svg>
);


const SheetIcon: React.FC = () => (
  <svg width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
    <rect x="2.5" y="3.5" width="13" height="11" rx="1.2" />
    <path d="M2.5 7.2H15.5M2.5 10.9H15.5M7 7.2V14.5" />
  </svg>
);

const NodesIcon: React.FC = () => (
  <svg width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
    <rect x="2.5" y="3" width="5" height="4" rx="1" />
    <rect x="10.5" y="11" width="5" height="4" rx="1" />
    <rect x="10.5" y="3" width="5" height="4" rx="1" />
    <path d="M5 7V13H10.5M7.5 5H10.5" />
  </svg>
);

const MemoIcon: React.FC = () => (
  <svg width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
    <path d="M4 2.5H11.5L14.5 5.5V15.5H4V2.5Z" strokeLinejoin="round" />
    <path d="M6.5 8H12M6.5 10.8H12M6.5 13.2H10" />
  </svg>
);

export const ActivitySpine: React.FC<ActivitySpineProps> = React.memo(({
  projects,
  activeSlug,
  onSelectProject,
  onCreateProject,
  onCheckUpdates,
  checkingUpdates,
  changedSourceIds,
  onOpenWorkingDoc,
  onOpenExportHtml,
  onOpenExportQdpx,
  onOpenTrash,
  centerMode,
  onSelectReader,
  onSelectSheet,
  onSelectOrganize,
  onSelectMemo,
  onOpenSearch,
  hasSources,
  onOpenSnapshots,
  undoStackLength,
  undoLabel,
  onUndo,
  aiEnabled,
  evalMode,
  pendingStagingCount,
  onToggleAi,
  onToggleEval,
  onOpenHelp,
}) => {
  const { t: __t, locale, setLocale } = useI18n();
  const rootRef = useRef<HTMLElement | null>(null);
  const hoverPillRef = useRef<HTMLSpanElement | null>(null);
  const [projectOpen, setProjectOpen] = useState(false);
  const [miscOpen, setMiscOpen] = useState(false);
  const [showNewProj, setShowNewProj] = useState(false);
  const [newProjName, setNewProjName] = useState("");
  const [busy, setBusy] = useState(false);
  const [integrationOpen, setIntegrationOpen] = useState(false);
  const [integrationStatus, setIntegrationStatus] = useState<IntegrationStatus | null>(null);
  const [skillTargets, setSkillTargets] = useState<SkillDestinationStatus[]>([]);
  const [integrationLoading, setIntegrationLoading] = useState(false);
  const [integrationBusy, setIntegrationBusy] = useState<string | null>(null);
  const [integrationError, setIntegrationError] = useState("");

  const activeProject = projects.find((p) => p.slug === activeSlug) ?? null;
  const activeProjectName = activeProject?.name ?? "";
  const activeInitial = activeProjectName.trim()
    ? (Array.from(activeProjectName.trim())[0] ?? "+").toUpperCase()
    : "+";
  const hasProject = Boolean(activeSlug);

  useEffect(() => {
    if (!projectOpen && !miscOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) {
        setProjectOpen(false);
        setMiscOpen(false);
        setShowNewProj(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setProjectOpen(false);
        setMiscOpen(false);
        setShowNewProj(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [projectOpen, miscOpen]);

  useEffect(() => {
    if (!integrationOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIntegrationOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [integrationOpen]);

  const closeProjectMenu = () => {
    setProjectOpen(false);
    setShowNewProj(false);
  };

  const closeAllMenus = () => {
    setProjectOpen(false);
    setMiscOpen(false);
    setShowNewProj(false);
  };

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newProjName.trim();
    if (!name || busy) return;
    setBusy(true);
    try {
      await onCreateProject(name);
      setNewProjName("");
      setShowNewProj(false);
      setProjectOpen(false);
    } finally {
      setBusy(false);
    }
  };

  const desktopBridge = getDesktopBridge();
  const isDesktop = Boolean(desktopBridge);

  const refreshIntegration = async () => {
    const bridge = getDesktopBridge();
    if (!bridge) return;
    setIntegrationLoading(true);
    try {
      const [status, listed] = await Promise.all([
        typeof bridge.getIntegrationStatus === "function"
          ? bridge.getIntegrationStatus()
          : Promise.resolve(null),
        typeof bridge.listSkillDestinations === "function"
          ? bridge.listSkillDestinations()
          : Promise.resolve(null),
      ]);
      setIntegrationStatus(status ?? null);
      if (Array.isArray(listed)) {
        setSkillTargets(listed);
      } else if (status && Array.isArray(status.skills)) {
        setSkillTargets(status.skills);
      } else {
        setSkillTargets([]);
      }
      const listedError = listed && !Array.isArray(listed) && listed.error ? String(listed.error) : "";
      setIntegrationError(listedError || (status && status.error ? String(status.error) : ""));
    } catch (err) {
      setIntegrationError(err instanceof Error ? err.message : String(err));
    } finally {
      setIntegrationLoading(false);
    }
  };

  const openIntegrationModal = () => {
    closeAllMenus();
    setIntegrationOpen(true);
    setIntegrationError("");
    void refreshIntegration();
  };

  const runIntegrationAction = async (
    key: string,
    action: () => Promise<IntegrationActionResult | null>,
  ) => {
    setIntegrationBusy(key);
    setIntegrationError("");
    try {
      const result = await action();
      if (result && result.ok === false) {
        setIntegrationError(result.error ? String(result.error) : __t("k1347"));
      } else if (result && Array.isArray(result.errors) && result.errors.length > 0) {
        setIntegrationError(
          result.errors
            .map((item) => (typeof item === "string" ? item : item.message || item.target || ""))
            .filter(Boolean)
            .join("; "),
        );
      }
      await refreshIntegration();
    } catch (err) {
      setIntegrationError(err instanceof Error ? err.message : String(err));
    } finally {
      setIntegrationBusy(null);
    }
  };

  const installCliIntegration = () => {
    const bridge = getDesktopBridge();
    if (!bridge || typeof bridge.installLocalIntegration !== "function") return;
    void runIntegrationAction("cli", () => bridge.installLocalIntegration!());
  };

  const installSkillTarget = (id: string) => {
    const bridge = getDesktopBridge();
    if (!bridge || typeof bridge.installSkillDestination !== "function") return;
    void runIntegrationAction(id, () => bridge.installSkillDestination!(id));
  };

  const miscHint = aiEnabled || evalMode || undoStackLength > 0;

  const handleSpinePointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const pill = hoverPillRef.current;
    const root = rootRef.current;
    if (!pill || !root) return;
    const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>(".spine-btn:not(:disabled)");
    if (!btn || !root.contains(btn) || btn.classList.contains("active")) {
      pill.classList.remove("visible");
      return;
    }
    const rootRect = root.getBoundingClientRect();
    const btnRect = btn.getBoundingClientRect();
    pill.style.transform = `translate3d(0, ${Math.round(btnRect.top - rootRect.top)}px, 0)`;
    pill.style.height = `${Math.round(btnRect.height)}px`;
    pill.style.width = `${Math.round(btnRect.width)}px`;
    pill.style.left = `${Math.round(btnRect.left - rootRect.left)}px`;
    pill.classList.add("visible");
  };

  const handleSpinePointerLeave = () => {
    hoverPillRef.current?.classList.remove("visible");
  };

  return (
    <aside
      className="activity-spine has-hover-pill"
      data-testid="activity-spine"
      aria-label={__t("k1331")}
      ref={rootRef}
      onClick={(e) => e.stopPropagation()}
      onPointerMove={handleSpinePointerMove}
      onPointerLeave={handleSpinePointerLeave}
    >
      <span className="spine-hover-pill" ref={hoverPillRef} aria-hidden="true" />
      {/* Top: project switcher + project menu */}
      <div className="spine-group spine-top">
        <button
          type="button"
          className={`spine-btn spine-proj-btn${projectOpen ? " active" : ""}`}
          data-testid="project-menu-btn"
          onClick={() => {
            setProjectOpen((v) => !v);
            setMiscOpen(false);
          }}
          title={activeProjectName || __t("k0875")}
          aria-label={__t("k1333")}
          aria-expanded={projectOpen}
        >
          <span className="spine-proj-initial">{activeInitial}</span>
          <span className="spine-caret" aria-hidden="true">▾</span>
          {(changedSourceIds.size ?? 0) > 0 && <span className="spine-dot" />}
        </button>
      </div>

      <div className="spine-sep" role="separator" />

      {/* Upper section: 4 peer project workspace views */}
      <div className="spine-group spine-mid">
        <button
          type="button"
          className={`spine-btn${centerMode === "reader" || centerMode === "code" || centerMode === "dual" ? " active" : ""}`}
          data-testid="mode-reader-btn"
          disabled={!hasProject}
          onClick={() => {
            closeAllMenus();
            onSelectReader();
          }}
          title={__t("k0126")}
          aria-label={__t("k0126")}
        >
          <ReaderIcon />
        </button>
        <button
          type="button"
          className={`spine-btn${centerMode === "sheet" ? " active" : ""}`}
          data-testid="mode-sheet-btn"
          disabled={!hasProject}
          onClick={() => {
            closeAllMenus();
            onSelectSheet();
          }}
          title={__t("k0129")}
          aria-label={__t("k0130")}
        >
          <SheetIcon />
        </button>
        <button
          type="button"
          className={`spine-btn${centerMode === "organize" ? " active" : ""}`}
          data-testid="mode-organize-btn"
          disabled={!hasProject}
          onClick={() => {
            closeAllMenus();
            onSelectOrganize();
          }}
          title={__t("k0132")}
          aria-label={__t("k0133")}
        >
          <NodesIcon />
        </button>
        <button
          type="button"
          className={`spine-btn${centerMode === "memo" ? " active" : ""}`}
          data-testid="mode-memo-btn"
          disabled={!hasProject}
          onClick={() => {
            closeAllMenus();
            onSelectMemo();
          }}
          title={__t("k0131")}
          aria-label="Memo"
        >
          <MemoIcon />
        </button>
      </div>

      {/* Bottom: cross-project / global & miscellaneous */}
      <div className="spine-group spine-bottom">
        <button
          type="button"
          className="spine-btn"
          data-testid="open-search-btn"
          onClick={() => {
            closeAllMenus();
            onOpenSearch();
          }}
          title={__t("k0134")}
          aria-label={__t("k0134")}
        >
          <SearchIcon size={15} />
        </button>
        <button
          type="button"
          className={`spine-btn${miscOpen ? " active" : ""}`}
          data-testid="global-misc-btn"
          onClick={() => {
            setMiscOpen((v) => !v);
            setProjectOpen(false);
            setShowNewProj(false);
          }}
          title={__t("k1318")}
          aria-label={__t("k1318")}
          aria-expanded={miscOpen}
        >
          <span className="spine-misc-dots" aria-hidden="true">•••</span>
          {miscHint && <span className="spine-dot" />}
        </button>
        <div className="spine-sep" role="separator" />
        <button
          type="button"
          className="spine-btn spine-lang-btn"
          data-testid="spine-lang-btn"
          onClick={() => {
            closeAllMenus();
            setLocale(locale === "zh" ? "en" : "zh");
          }}
          title={__t("k1329")}
          aria-label={__t("k1329")}
        >
          {__t("k1328")}
        </button>
        <button
          type="button"
          className="spine-btn spine-help-btn"
          data-testid="shortcuts-help-btn"
          onClick={() => {
            closeAllMenus();
            onOpenHelp();
          }}
          title={__t("k0139")}
          aria-label={__t("k0139")}
        >
          ?
        </button>
      </div>

      {/* Project menu popover */}
      {projectOpen && (
        <div className="spine-menu spine-project-menu" data-testid="project-menu-popover">
          <div className="spine-menu-label">{__t("k0875")}</div>
          <div className="spine-project-list">
            {projects.length === 0 && (
              <div className="spine-menu-empty">{__t("k0876")}</div>
            )}
            {projects.map((p) => (
              <button
                key={p.slug}
                type="button"
                className={`dropdown-item${p.slug === activeSlug ? " active" : ""}`}
                data-testid={`project-switch-${p.slug}`}
                onClick={() => {
                  closeProjectMenu();
                  if (p.slug !== activeSlug) onSelectProject(p.slug);
                }}
              >
                <span className="spine-project-name">{p.name}</span>
                {p.slug === activeSlug && <span aria-hidden="true">✓</span>}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="dropdown-item"
            data-testid="new-project-menu-item"
            onClick={() => setShowNewProj((v) => !v)}
          >
            {__t("k0881")}
          </button>
          {showNewProj && (
            <form className="inline-panel-box spine-new-proj-form" onSubmit={handleCreateProject}>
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
          <div className="dropdown-sep" />
          <button
            type="button"
            className="dropdown-item"
            data-testid="check-updates-btn"
            disabled={!activeSlug || checkingUpdates}
            onClick={() => {
              closeProjectMenu();
              void onCheckUpdates();
            }}
          >
            <span>{checkingUpdates ? __t("k0882") : __t("k0883")}</span>
            {(changedSourceIds.size ?? 0) > 0 && (
              <span className="dropdown-badge">{changedSourceIds.size}</span>
            )}
          </button>
          <button
            type="button"
            className="dropdown-item"
            data-testid="working-doc-btn"
            disabled={!activeSlug}
            onClick={() => {
              closeProjectMenu();
              onOpenWorkingDoc();
            }}
          >
            {__t("k0884")}
          </button>
          <button
            type="button"
            className="dropdown-item"
            data-testid="export-html-btn"
            disabled={!activeSlug}
            onClick={() => {
              closeProjectMenu();
              onOpenExportHtml();
            }}
          >
            {__t("k0885")}
          </button>
          <button
            type="button"
            className="dropdown-item"
            data-testid="export-qdpx-btn"
            disabled={!activeSlug}
            onClick={() => {
              closeProjectMenu();
              onOpenExportQdpx();
            }}
          >
            {__t("k0886")}
          </button>
          <div className="dropdown-sep" />
          <button
            type="button"
            className="dropdown-item"
            data-testid="open-trash-btn"
            disabled={!activeSlug}
            onClick={() => {
              closeProjectMenu();
              onOpenTrash();
            }}
          >
            {__t("k0887")}
          </button>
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

      {/* Global & miscellaneous popover */}
      {miscOpen && (
        <div className="spine-menu spine-misc-menu" data-testid="global-misc-popover">
          <div className="spine-menu-label">{__t("k1318")}</div>
          <button
            type="button"
            className="dropdown-item"
            data-testid="snapshot-btn"
            disabled={!hasSources}
            title={__t("k0135")}
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              setMiscOpen(false);
              onOpenSnapshots(rect);
            }}
          >
            {__t("k0136")}
          </button>
          {undoStackLength > 0 && (
            <button
              type="button"
              className="dropdown-item"
              data-testid="undo-btn"
              title={undoLabel ? __t("k0137", { v0: undoLabel }) : undefined}
              onClick={() => {
                setMiscOpen(false);
                onUndo();
              }}
            >
              {__t("k0138")}
            </button>
          )}
          <div className="dropdown-sep" />
          <button
            type="button"
            className={`dropdown-item${aiEnabled ? " active" : ""}`}
            data-testid="toggle-ai-btn"
            onClick={() => {
              onToggleAi();
            }}
          >
            <span>
              {__t("k0159")}
              {aiEnabled && pendingStagingCount > 0 ? ` ${pendingStagingCount}` : ""}
            </span>
            {aiEnabled && <span aria-hidden="true">✓</span>}
          </button>
          <button
            type="button"
            className={`dropdown-item${evalMode ? " active" : ""}`}
            data-testid="toggle-eval-mode-btn"
            onClick={() => {
              onToggleEval();
            }}
          >
            <span>{__t("k0157")}</span>
            {evalMode && <span aria-hidden="true">✓</span>}
          </button>
          {isDesktop && (
            <>
              <div className="dropdown-sep" />
              <button
                type="button"
                className="dropdown-item"
                data-testid="desktop-integration-btn"
                onClick={openIntegrationModal}
              >
                {__t("k1334")}
              </button>
            </>
          )}
        </div>
      )}

      {isDesktop &&
        integrationOpen &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="modal-bg"
            data-testid="desktop-integration-modal"
            onClick={() => setIntegrationOpen(false)}
          >
            <div
              className="modal-card"
              role="dialog"
              aria-modal="true"
              aria-label={__t("k1335")}
              style={{ width: 580, maxWidth: "92vw" }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="m-head">
                <strong style={{ flex: 1, fontSize: "var(--fs-sm)", fontWeight: 600 }}>
                  {__t("k1335")}
                </strong>
                <button
                  type="button"
                  className="flat-btn"
                  data-testid="desktop-integration-close-btn"
                  onClick={() => setIntegrationOpen(false)}
                >
                  {__t("k0312")}
                </button>
              </div>
              <div
                style={{
                  padding: "10px 12px",
                  display: "flex",
                  flexDirection: "column",
                  gap: 12,
                  overflowY: "auto",
                }}
              >
                <div>
                  <div className="spine-menu-label" style={{ padding: "0 0 4px" }}>
                    {__t("k1336")}
                  </div>
                  <div
                    data-testid="desktop-integration-cli-path"
                    style={{
                      fontFamily: "var(--font-mono)",
                      fontSize: "var(--fs-xs)",
                      color: "var(--ink-soft)",
                      wordBreak: "break-all",
                      background: "var(--canvas)",
                      border: "1px solid var(--hairline-soft)",
                      padding: "5px 7px",
                    }}
                  >
                    {integrationStatus?.cli?.path || __t("k1337")}
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 6 }}>
                    <span style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>
                      {integrationLoading
                        ? __t("k1348")
                        : integrationStatus?.cli?.exists
                          ? __t("k1339")
                          : __t("k1337")}
                    </span>
                    <button
                      type="button"
                      className="flat-btn"
                      data-testid="desktop-integration-install-cli-btn"
                      disabled={integrationBusy !== null || integrationLoading}
                      onClick={installCliIntegration}
                    >
                      {integrationBusy === "cli" ? __t("k1344") : __t("k1345")}
                    </button>
                  </div>
                </div>
                <div>
                  <div className="spine-menu-label" style={{ padding: "0 0 4px" }}>
                    {__t("k1338")}
                  </div>
                  {integrationLoading && skillTargets.length === 0 && (
                    <div className="spine-menu-empty">{__t("k1348")}</div>
                  )}
                  {!integrationLoading && skillTargets.length === 0 && (
                    <div className="spine-menu-empty">{__t("k1337")}</div>
                  )}
                  {skillTargets.map((target: SkillDestinationStatus) => (
                    <div
                      key={target.id}
                      data-testid={`desktop-skill-row-${target.id}`}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        padding: "6px 0",
                        borderTop: "1px solid var(--hairline-soft)",
                      }}
                    >
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: "var(--fs-sm)", color: "var(--ink)" }}>
                          {target.label}
                        </div>
                        <div
                          style={{
                            fontSize: "var(--fs-xs)",
                            color: "var(--text-3)",
                            wordBreak: "break-all",
                          }}
                        >
                          {target.path}
                        </div>
                      </div>
                      <span
                        className="w-pill"
                        data-testid={`desktop-skill-status-${target.id}`}
                        style={{ flexShrink: 0 }}
                      >
                        {target.linked
                          ? __t("k1341")
                          : target.installed
                            ? __t("k1339")
                            : __t("k1340")}
                      </span>
                      <button
                        type="button"
                        className="flat-btn"
                        data-testid={`desktop-skill-install-${target.id}`}
                        disabled={target.linked || integrationBusy !== null || integrationLoading}
                        onClick={() => installSkillTarget(target.id)}
                      >
                        {integrationBusy === target.id
                          ? __t("k1344")
                          : target.installed
                            ? __t("k1343")
                            : __t("k1342")}
                      </button>
                    </div>
                  ))}
                </div>
                {integrationError && (
                  <div role="alert" style={{ fontSize: "var(--fs-xs)", color: "var(--c-red)" }}>
                    {integrationError}
                  </div>
                )}
              </div>
            </div>
          </div>,
          document.body,
        )}
    </aside>
  );
});

ActivitySpine.displayName = "ActivitySpine";
