import { translate, useI18n } from "../i18n/index.js";
import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
  AnchoredQuotationDto,
  CodeNode,
  Coding,
  ProjectConfig,
  QuotationTarget,
  ResolvedStagingItem,
  SearchHitDto,
  SnapshotDiffDto,
  SnapshotMeta,
  SourceUpdatePolicy,
  TrashedSourcePolicy,
} from "@alt-review/core";
import { MUTED_CODE_COLORS } from "../utils.js";

export function clampPopoverPos(rect: DOMRect, width = 320, height = 280): { left: number; top: number } {
  const left = Math.max(12, Math.min(window.innerWidth - width - 12, rect.left));
  const preferBelow = rect.bottom + 8;
  const top =
    preferBelow + height > window.innerHeight - 12
      ? Math.max(12, rect.top - height - 8)
      : preferBelow;
  return { left, top };
}

/* ==================== 2. INLINE DISMISS-NOISE POPOVER (RULE 2: ZERO window.prompt) ==================== */

interface DismissNoisePopoverProps {
  rect: DOMRect;
  item: ResolvedStagingItem;
  onClose: () => void;
  onConfirm: (rationale: string) => Promise<void>;
}

export const DismissNoisePopover: React.FC<DismissNoisePopoverProps> = ({
  rect,
  onClose,
  onConfirm,
}) => {
  const { t: __t } = useI18n();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const pos = clampPopoverPos(rect, 300, 128);

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      await onConfirm(reason.trim());
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="anchored-pop"
      data-testid="dismiss-noise-popover"
      style={{ left: pos.left, top: pos.top, width: 300 }}
      onSubmit={(e) => void submit(e)}
      onClick={(e) => e.stopPropagation()}
    >
      <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6, color: "var(--ink)" }}>
        {__t("k0711")}
      </div>
      <input
        className="flat-input"
        placeholder={__t("k0712")}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
        }}
        autoFocus
      />
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 6, marginTop: 8 }}>
        <button type="button" className="flat-btn" onClick={onClose}>
          {__t("k0274")}
        </button>
        <button
          type="submit"
          className="flat-btn primary"
          data-testid="dismiss-confirm-btn"
          disabled={busy}
        >
          {__t("k0713")}
        </button>
      </div>
    </form>
  );
};

/* ==================== 3. INLINE STAGING CODE RESOLVER (REASSIGN OR NEW-CODE APPROVE) ==================== */

interface StagingCodeResolvePopoverProps {
  rect: DOMRect;
  mode: "approve_named" | "reassign";
  item: ResolvedStagingItem;
  codes: CodeNode[];
  onClose: () => void;
  onConfirm: (confirmedCodeId: string) => Promise<void>;
  onCreateAndConfirm: (newName: string, color: string) => Promise<void>;
}

export const StagingCodeResolvePopover: React.FC<StagingCodeResolvePopoverProps> = ({
  rect,
  mode,
  item,
  codes,
  onClose,
  onConfirm,
  onCreateAndConfirm,
}) => {
  const { t: __t } = useI18n();
  const activeCodes = useMemo(
    () => codes.filter((c) => !c.merged_into && c.is_codable !== false),
    [codes],
  );
  const [selectedId, setSelectedId] = useState(
    item.suggested_code_id ?? activeCodes[0]?.code_id ?? "",
  );
  const [newName, setNewName] = useState(item.suggested_code_name ?? "");
  const [busy, setBusy] = useState(false);
  const pos = clampPopoverPos(rect, 310, 210);

  return (
    <div
      className="anchored-pop"
      data-testid="staging-code-popover"
      style={{ left: pos.left, top: pos.top, width: 310 }}
      onClick={(e) => e.stopPropagation()}
    >
      <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
        {mode === "reassign"
          ? __t("k0714")
          : __t("k0715", { v0: item.suggested_code_name ?? "" })}
      </div>

      {activeCodes.length > 0 && (
        <div style={{ display: "flex", gap: 4, marginBottom: 8 }}>
          <select
            className="flat-select"
            value={selectedId}
            onChange={(e) => setSelectedId(e.target.value)}
          >
            {activeCodes.map((c) => (
              <option key={c.code_id} value={c.code_id}>
                {c.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="flat-btn primary"
            disabled={busy || !selectedId}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm(selectedId);
                onClose();
              } finally {
                setBusy(false);
              }
            }}
          >
            {__t("k0716")}
          </button>
        </div>
      )}

      <div style={{ fontSize: 11, color: "var(--text-3)", marginBottom: 4 }}>
        {__t("k0717")}
      </div>
      <div style={{ display: "flex", gap: 4 }}>
        <input
          className="flat-input"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder={__t("k0718")}
        />
        <button
          type="button"
          className="flat-btn"
          disabled={busy || !newName.trim()}
          onClick={async () => {
            setBusy(true);
            try {
              await onCreateAndConfirm(
                newName.trim(),
                MUTED_CODE_COLORS[activeCodes.length % MUTED_CODE_COLORS.length],
              );
              onClose();
            } finally {
              setBusy(false);
            }
          }}
        >
          {__t("k0719")}
        </button>
      </div>

      <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 8 }}>
        <button type="button" className="flat-btn" onClick={onClose}>
          {__t("k0274")}
        </button>
      </div>
    </div>
  );
};

/* ==================== 4. LIGHTWEIGHT SNAPSHOT POPOVER ==================== */

interface SnapshotPopoverProps {
  rect: DOMRect;
  snapshots: SnapshotMeta[];
  onClose: () => void;
  onSaveSnapshot: (name: string, note: string) => Promise<void>;
  onRestoreSnapshot: (snapshotId: string) => Promise<void>;
  onDiffSnapshot: (snapshotId: string) => Promise<SnapshotDiffDto>;
  onOpenDiffModal?: (snapshot: SnapshotMeta) => void;
}

export const SnapshotPopover: React.FC<SnapshotPopoverProps> = ({
  rect,
  snapshots,
  onClose,
  onSaveSnapshot,
  onRestoreSnapshot,
  onDiffSnapshot,
  onOpenDiffModal,
}) => {
  const { t: __t } = useI18n();
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [diff, setDiff] = useState<SnapshotDiffDto | null>(null);
  const [confirmRestoreId, setConfirmRestoreId] = useState<string | null>(null);
  const pos = clampPopoverPos(rect, 340, 340);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      await onSaveSnapshot(name.trim(), note.trim());
      setName("");
      setNote("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="anchored-pop"
      data-testid="snapshot-popover"
      style={{ left: pos.left, top: pos.top, width: 340 }}
      onClick={(e) => e.stopPropagation()}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
        <strong style={{ fontSize: 12.5 }}>{__t("k0720")}</strong>
        <button type="button" className="micro-btn" onClick={onClose}>
          {__t("k0312")}
        </button>
      </div>

      <form onSubmit={(e) => void handleSave(e)} style={{ display: "flex", flexDirection: "column", gap: 5, marginBottom: 10 }}>
        <input
          className="flat-input"
          placeholder={__t("k0721")}
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoFocus
        />
        <div style={{ display: "flex", gap: 4 }}>
          <input
            className="flat-input"
            placeholder={__t("k0722")}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <button type="submit" className="flat-btn primary" disabled={busy || !name.trim()}>
            {__t("k0723")}
          </button>
        </div>
      </form>

      {diff && (
        <div
          style={{
            padding: "6px 8px",
            marginBottom: 8,
            background: "var(--canvas)",
            border: "1px solid var(--hairline-soft)",
            borderRadius: 0,
            fontSize: 11.5,
          }}
        >
          <div>
            {__t("k0724")}{diff.codes.added.length} / -{diff.codes.removed.length} {__t("k0725")}{" "}
            {diff.codes.modified.length}
          </div>
          <div>
            {__t("k0726")}{diff.codings.added} / -{diff.codings.removed} {__t("k0725")} {diff.codings.modified}
          </div>
        </div>
      )}

      <div style={{ maxHeight: 160, overflowY: "auto", display: "flex", flexDirection: "column", gap: 4 }}>
        {snapshots.length === 0 ? (
          <div style={{ fontSize: 11.5, color: "var(--text-3)" }}>{__t("k0727")}</div>
        ) : (
          snapshots.map((s) => (
            <div
              key={s.snapshot_id}
              style={{
                padding: "5px 7px",
                borderRadius: 0,
                background: "var(--canvas)",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 6,
                fontSize: 11.5,
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 550, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {s.name}
                  {s.auto ? __t("k0728") : ""}
                </div>
                <div style={{ fontSize: 10.5, color: "var(--text-3)" }}>
                  {s.code_count} {__t("k0729")} {s.coding_count} {__t("k0730")}
                </div>
              </div>
              <div style={{ display: "flex", gap: 3, flexShrink: 0 }}>
                <button
                  type="button"
                  className="micro-btn"
                  data-testid={`snapshot-diff-btn-${s.snapshot_id}`}
                  onClick={async () => {
                    if (onOpenDiffModal) {
                      onOpenDiffModal(s);
                      onClose();
                      return;
                    }
                    const res = await onDiffSnapshot(s.snapshot_id);
                    setDiff(res);
                  }}
                >
                  {__t("k0731")}
                </button>
                {confirmRestoreId === s.snapshot_id ? (
                  <button
                    type="button"
                    className="micro-btn"
                    style={{ color: "var(--c-red)" }}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await onRestoreSnapshot(s.snapshot_id);
                        setConfirmRestoreId(null);
                        onClose();
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    {__t("k0732")}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="micro-btn"
                    onClick={() => setConfirmRestoreId(s.snapshot_id)}
                  >
                    {__t("k0733")}
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};

/* ==================== 5. CTRL+K CROSS-PROJECT SEARCH PALETTE ==================== */

interface SearchPaletteProps {
  projects: ProjectConfig[];
  activeSlug: string | null;
  onClose: () => void;
  onSearch: (q: string, opts: { project?: string; role?: string }) => Promise<SearchHitDto[]>;
  onSelectHit: (hit: SearchHitDto) => void;
}

export const SearchPalette: React.FC<SearchPaletteProps> = ({
  projects,
  activeSlug,
  onClose,
  onSearch,
  onSelectHit,
}) => {
  const { t: __t } = useI18n();
  const [q, setQ] = useState("");
  const [projectScope, setProjectScope] = useState<string>("");
  const [roleScope, setRoleScope] = useState<string>("");
  const [hits, setHits] = useState<SearchHitDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [cursor, setCursor] = useState(0);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
    const trimmed = q.trim();
    if (!trimmed) {
      setHits([]);
      return;
    }
    timerRef.current = window.setTimeout(async () => {
      setLoading(true);
      try {
        const res = await onSearch(trimmed, {
          project: projectScope || undefined,
          role: roleScope || undefined,
        });
        setHits(res);
        setCursor(0);
      } catch {
        setHits([]);
      } finally {
        setLoading(false);
      }
    }, 180);
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, [q, projectScope, roleScope, onSearch]);

  return (
    <div className="modal-bg" onClick={onClose} data-testid="search-palette">
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="m-head">
          <input
            className="m-input"
            placeholder={__t("k0734")}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") onClose();
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setCursor((c) => Math.min(hits.length - 1, c + 1));
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setCursor((c) => Math.max(0, c - 1));
              }
              if (e.key === "Enter" && hits[cursor]) {
                onSelectHit(hits[cursor]);
                onClose();
              }
            }}
            autoFocus
          />
          <span className="kbd">Esc</span>
        </div>

        <div className="m-sub">
          <button
            type="button"
            className={`filter-chip${projectScope === "" ? " active" : ""}`}
            onClick={() => setProjectScope("")}
          >
            {__t("k0735")}{projects.length})
          </button>
          {activeSlug && (
            <button
              type="button"
              className={`filter-chip${projectScope === activeSlug ? " active" : ""}`}
              onClick={() => setProjectScope(activeSlug)}
            >
              {__t("k0736")}
            </button>
          )}
          <span style={{ width: 1, height: 12, background: "var(--hairline)" }} />
          {(
            [
              ["", __t("k0737")],
              ["user", __t("k0738")],
              ["assistant", __t("k0739")],
              ["tool", __t("k0740")],
            ] as const
          ).map(([r, lbl]) => (
            <button
              key={r}
              type="button"
              className={`filter-chip${roleScope === r ? " active" : ""}`}
              onClick={() => setRoleScope(r)}
            >
              {lbl}
            </button>
          ))}
        </div>

        <div className="m-list">
          {loading ? (
            <div style={{ padding: 14, fontSize: 12, color: "var(--text-3)" }}>{__t("k0741")}</div>
          ) : !q.trim() ? (
            <div style={{ padding: 14, fontSize: 12, color: "var(--text-3)" }}>
              {__t("k0742")}
            </div>
          ) : hits.length === 0 ? (
            <div style={{ padding: 14, fontSize: 12, color: "var(--text-3)" }}>{__t("k0743")}</div>
          ) : (
            hits.map((h, idx) => (
              <div
                key={`${h.source_id}-${h.block_id}-${idx}`}
                className={`m-hit${idx === cursor ? " active" : ""}`}
                onClick={() => {
                  onSelectHit(h);
                  onClose();
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, fontWeight: 550 }}>
                  <span>{h.source_title}</span>
                  <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--text-3)" }}>
                    {h.project_slug} · #{h.turn_idx} · {h.role}
                  </span>
                </div>
                <div style={{ fontSize: 12, color: "var(--text-2)", marginTop: 2 }}>{h.snippet}</div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};

/* ==================== 6. KEYBOARD SHORTCUTS HELP POPOVER ==================== */

export const ShortcutsHelpPopover: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { t: __t } = useI18n();
  return (
  <div className="modal-bg" onClick={onClose}>
    <div className="modal-card" style={{ width: 420 }} onClick={(e) => e.stopPropagation()}>
      <div className="m-head">
        <strong style={{ flex: 1, fontSize: 13 }}>{__t("k0744")}</strong>
        <button type="button" className="micro-btn" onClick={onClose}>
          {__t("k0312")}
        </button>
      </div>
      <div style={{ padding: 14, display: "grid", gridTemplateColumns: "1fr auto", rowGap: 8, columnGap: 14, fontSize: 12.5 }}>
        <span>{__t("k0745")}</span>
        <span>
          <span className="kbd">k</span> / <span className="kbd">j</span>
        </span>
        <span>{__t("k0746")}</span>
        <span>
          <span className="kbd">K</span> / <span className="kbd">J</span>
        </span>
        <span>{__t("k0747")}</span>
        <span className="kbd">o</span>
        <span>{__t("k0748")}</span>
        <span className="kbd">c</span>
        <span>{__t("k0749")}</span>
        <span className="kbd">m</span>
        <span>{__t("k0750")}</span>
        <span className="kbd">a</span>
        <span>{__t("k0751")}</span>
        <span className="kbd">u</span>
        <span>{__t("k0752")}</span>
        <span className="kbd">Ctrl+K</span>
      </div>
    </div>
  </div>
  );
};

/* ==================== 7. PROJECT WORKING DOC & LIBRARY POPOVER ==================== */

interface WorkingDocPopoverProps {
  projectName: string;
  initialWorkingDoc: string;
  initialArchiveRaw: boolean;
  initialRawLibraryDir: string;
  docState: { path: string | null; exists: boolean; content: string; truncated: boolean; size_bytes: number } | null;
  loading: boolean;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onSaveConfig: (patch: {
    working_doc: string | null;
    archive_raw: boolean;
    raw_library_dir: string | null;
  }) => Promise<void>;
}

export const WorkingDocPopover: React.FC<WorkingDocPopoverProps> = ({
  projectName,
  initialWorkingDoc,
  initialArchiveRaw,
  initialRawLibraryDir,
  docState,
  loading,
  onClose,
  onRefresh,
  onSaveConfig,
}) => {
  const { t: __t } = useI18n();
  const [docPath, setDocPath] = useState(initialWorkingDoc);
  const [archiveRaw, setArchiveRaw] = useState(initialArchiveRaw);
  const [rawLibDir, setRawLibDir] = useState(initialRawLibraryDir);
  const [editingCfg, setEditingCfg] = useState(!initialWorkingDoc);
  const [saving, setSaving] = useState(false);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      await onSaveConfig({
        working_doc: docPath.trim() ? docPath.trim() : null,
        archive_raw: archiveRaw,
        raw_library_dir: rawLibDir.trim() ? rawLibDir.trim() : null,
      });
      setEditingCfg(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-bg" onClick={onClose}>
      <div
        className="modal-card"
        style={{ width: 680, maxHeight: "82vh", display: "flex", flexDirection: "column" }}
        data-testid="working-doc-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="m-head">
          <strong style={{ flex: 1, fontSize: "var(--fs-base)" }}>
            {__t("k0753")} {projectName}
          </strong>
          <button type="button" className="micro-btn" onClick={() => setEditingCfg((v) => !v)}>
            {editingCfg ? __t("k0754") : __t("k0755")}
          </button>
          <button type="button" className="micro-btn" onClick={() => void onRefresh()} disabled={loading}>
            {loading ? __t("k0756") : __t("k0670")}
          </button>
          <button type="button" className="micro-btn" onClick={onClose}>
            {__t("k0312")}
          </button>
        </div>

        {editingCfg && (
          <form
            onSubmit={handleSave}
            style={{
              padding: "10px 14px",
              borderBottom: "1px solid var(--hairline-soft)",
              display: "flex",
              flexDirection: "column",
              gap: 8,
              background: "var(--panel-soft)",
            }}
          >
            <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: "var(--fs-xs)", color: "var(--text-2)" }}>
              <span>{__t("k0757")}</span>
              <input
                className="flat-input"
                placeholder={__t("k0758")}
                value={docPath}
                onChange={(e) => setDocPath(e.target.value)}
              />
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "var(--fs-xs)", color: "var(--text-2)" }}>
              <input
                type="checkbox"
                checked={archiveRaw}
                onChange={(e) => setArchiveRaw(e.target.checked)}
              />
              {__t("k0759")}
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: "var(--fs-xs)", color: "var(--text-2)" }}>
              <span>{__t("k0760")}</span>
              <input
                className="flat-input"
                placeholder={__t("k0761")}
                value={rawLibDir}
                onChange={(e) => setRawLibDir(e.target.value)}
              />
            </label>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
              <button type="submit" className="flat-btn primary" disabled={saving}>
                {saving ? __t("k0762") : __t("k0763")}
              </button>
            </div>
          </form>
        )}

        <div style={{ padding: 14, overflowY: "auto", flex: 1 }}>
          {!docState?.path ? (
            <div style={{ fontSize: "var(--fs-sm)", color: "var(--text-3)" }}>
              {__t("k0764")}
            </div>
          ) : !docState.exists ? (
            <div style={{ fontSize: "var(--fs-sm)", color: "var(--c-red)" }}>
              {__t("k0765")}<code>{docState.path}</code>
            </div>
          ) : (
            <>
              <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)", marginBottom: 8, fontFamily: "var(--font-mono)" }}>
                {docState.path} · {(docState.size_bytes / 1024).toFixed(1)} KB
                {docState.truncated ? __t("k0766") : ""}
              </div>
              <pre className="tool-pre" style={{ maxHeight: "54vh", whiteSpace: "pre-wrap" }}>
                {docState.content}
              </pre>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

/* ==================== 8. OVERLAP SPAN DISAMBIGUATION POPOVER ==================== */

export interface OverlapCandidateItem {
  quotation: AnchoredQuotationDto;
  coding: Coding;
}

interface OverlapDisambiguationPopoverProps {
  rect: DOMRect;
  items: OverlapCandidateItem[];
  codeMap: Map<string, CodeNode>;
  onSelect: (quotationId: string) => void;
  onClose: () => void;
}

export const OverlapDisambiguationPopover: React.FC<OverlapDisambiguationPopoverProps> = ({
  rect,
  items,
  codeMap,
  onSelect,
  onClose,
}) => {
  const { t: __t } = useI18n();
  const pos = clampPopoverPos(rect, 320, Math.min(260, 56 + items.length * 56));
  return (
    <div
      className="anchored-pop"
      data-testid="overlap-disambiguation-popover"
      style={{ left: pos.left, top: pos.top, width: 320 }}
      onClick={(e) => e.stopPropagation()}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
        <span style={{ fontSize: "var(--fs-xs)", fontWeight: 600, color: "var(--ink)" }}>
          {__t("k0767")} {items.length} {__t("k0768")}
        </span>
        <button type="button" className="micro-btn" onClick={onClose}>
          {__t("k0312")}
        </button>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 210, overflowY: "auto" }}>
        {items.map(({ quotation, coding }) => {
          const excerpt =
            quotation.target.kind === "text_span"
              ? quotation.target.exact.slice(0, 44)
              : quotation.target.kind === "multi_span"
                ? quotation.target.segments.map((s) => s.exact).join(" … ").slice(0, 44)
                : quotation.quotation_id;
          return (
            <button
              key={quotation.quotation_id}
              type="button"
              data-testid={`overlap-pick-${quotation.quotation_id}`}
              style={{
                textAlign: "left",
                padding: "6px 8px",
                borderRadius: 0,
                border: "1px solid var(--hairline)",
                background: "var(--canvas)",
                display: "flex",
                flexDirection: "column",
                gap: 3,
              }}
              onClick={() => {
                onSelect(quotation.quotation_id);
                onClose();
              }}
            >
              <div style={{ fontSize: "var(--fs-sm)", color: "var(--ink)", fontWeight: 500 }}>
                {__t("k1305", { v0: excerpt })}
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 4, alignItems: "center" }}>
                {coding.code_ids.length === 0 ? (
                  <span className="uncoded-pill">{__t("k0769")}</span>
                ) : (
                  coding.code_ids.map((cid) => {
                    const node = codeMap.get(cid);
                    return (
                      <span key={cid} className="chip" style={{ pointerEvents: "none" }}>
                        <span className="code-dot" style={{ background: node?.color || "var(--steel)" }} />
                        <span>{node?.name ?? cid}</span>
                      </span>
                    );
                  })
                )}
              </div>
              {coding.memo && (
                <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-2)" }}>
                  {coding.memo.slice(0, 60)}
                </div>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
};

/* ==================== 9. IMPORT / CONTINUED-SESSION CONFLICT MODAL ==================== */

export interface ImportConflictState {
  code:
    | "REVIEWED_APPEND_CONFIRM"
    | "HISTORY_DIVERGED"
    | "TRASHED_DUPLICATE"
    | "AMBIGUOUS_IMPORT_TARGET";
  message: string;
  importPath: string;
  title?: string;
  importMarks?: boolean;
  archiveRaw?: boolean;
  accumulatedPolicies?: {
    target_source_id?: string;
    trashed_policy?: TrashedSourcePolicy;
  };
  details: Record<string, unknown>;
}

interface ImportConflictModalProps {
  conflict: ImportConflictState;
  busy?: boolean;
  onResolve: (opts: {
    target_source_id?: string;
    update_policy?: SourceUpdatePolicy;
    trashed_policy?: TrashedSourcePolicy;
    as_new?: boolean;
  }) => Promise<void>;
  onClose: () => void;
}

export const ImportConflictModal: React.FC<ImportConflictModalProps> = ({
  conflict,
  busy,
  onResolve,
  onClose,
}) => {
  const { t: __t } = useI18n();
  const candidates = Array.isArray(conflict.details.candidates)
    ? (conflict.details.candidates as Array<{
        source_id: string;
        title: string;
        imported_at: string;
        review_state: string;
        block_count: number;
      }>)
    : [];

  return (
    <div className="modal-bg" onClick={onClose}>
      <div
        className="modal-card"
        data-testid="import-conflict-modal"
        style={{ width: 460, maxWidth: "92vw" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="m-head">
          <span>
            {conflict.code === "REVIEWED_APPEND_CONFIRM"
              ? __t("k0770")
              : conflict.code === "HISTORY_DIVERGED"
                ? __t("k0771")
                : conflict.code === "TRASHED_DUPLICATE"
                  ? __t("k0772")
                  : __t("k0773")}
          </span>
          <button type="button" className="micro-btn" onClick={onClose}>
            {__t("k0274")}
          </button>
        </div>

        <div style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ fontSize: "var(--fs-sm)", color: "var(--ink)", lineHeight: 1.55 }}>
            {conflict.code === "REVIEWED_APPEND_CONFIRM" && (
              <>
                {__t("k0774")}{" "}
                <strong>{String(conflict.details.added_blocks ?? __t("k0775"))}</strong> {__t("k0776")}
              </>
            )}
            {conflict.code === "HISTORY_DIVERGED" && (
              <>
                {__t("k0777")}{" "}
                <strong>
                  {String(
                    (conflict.details.first_divergence as { block_index?: number } | undefined)
                      ?.block_index ?? "?",
                  )}
                </strong>{" "}
                {__t("k0778")}
              </>
            )}
            {conflict.code === "TRASHED_DUPLICATE" && (
              <>
                {__t("k0779")}{" "}
                <strong>{String(conflict.details.coding_count ?? 0)}</strong> {__t("k0780")}
              </>
            )}
            {conflict.code === "AMBIGUOUS_IMPORT_TARGET" && (
              <>{__t("k0781")}</>
            )}
          </div>

          {conflict.code === "REVIEWED_APPEND_CONFIRM" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <button
                type="button"
                className="flat-btn primary"
                disabled={busy}
                data-testid="conflict-append-in-progress"
                onClick={() =>
                  void onResolve({
                    target_source_id:
                      typeof conflict.details.existing_source_id === "string"
                        ? conflict.details.existing_source_id
                        : undefined,
                    update_policy: "append_in_progress",
                  })
                }
              >
                {__t("k0782")}
              </button>
              <button
                type="button"
                className="flat-btn"
                disabled={busy}
                data-testid="conflict-fork-new"
                onClick={() =>
                  void onResolve({
                    target_source_id:
                      typeof conflict.details.existing_source_id === "string"
                        ? conflict.details.existing_source_id
                        : undefined,
                    update_policy: "fork_new",
                  })
                }
              >
                {__t("k0783")}
              </button>
              <button type="button" className="flat-btn" disabled={busy} onClick={onClose}>
                {__t("k0784")}
              </button>
            </div>
          )}

          {conflict.code === "HISTORY_DIVERGED" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <button
                type="button"
                className="flat-btn primary"
                disabled={busy}
                data-testid="conflict-fork-migrate"
                onClick={() =>
                  void onResolve({
                    target_source_id:
                      typeof conflict.details.existing_source_id === "string"
                        ? conflict.details.existing_source_id
                        : undefined,
                    update_policy: "fork_migrate",
                  })
                }
              >
                {__t("k0785")}
              </button>
              <button
                type="button"
                className="flat-btn"
                disabled={busy}
                data-testid="conflict-fork-new"
                onClick={() =>
                  void onResolve({
                    target_source_id:
                      typeof conflict.details.existing_source_id === "string"
                        ? conflict.details.existing_source_id
                        : undefined,
                    update_policy: "fork_new",
                  })
                }
              >
                {__t("k0786")}
              </button>
              <button type="button" className="flat-btn" disabled={busy} onClick={onClose}>
                {__t("k0704")}
              </button>
            </div>
          )}

          {conflict.code === "TRASHED_DUPLICATE" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <button
                type="button"
                className="flat-btn primary"
                disabled={busy}
                data-testid="conflict-restore-trashed"
                onClick={() => void onResolve({ trashed_policy: "restore" })}
              >
                {__t("k0787")}
              </button>
              <button
                type="button"
                className="flat-btn"
                disabled={busy}
                data-testid="conflict-import-new-from-trash"
                onClick={() => void onResolve({ trashed_policy: "import_new" })}
              >
                {__t("k0788")}
              </button>
              <button type="button" className="flat-btn" disabled={busy} onClick={onClose}>
                {__t("k0274")}
              </button>
            </div>
          )}

          {conflict.code === "AMBIGUOUS_IMPORT_TARGET" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {candidates.map((cand) => (
                <button
                  key={cand.source_id}
                  type="button"
                  className="flat-btn"
                  style={{ justifyContent: "space-between", height: "auto", padding: "6px 10px" }}
                  disabled={busy}
                  onClick={() => void onResolve({ target_source_id: cand.source_id })}
                >
                  <span>
                    {cand.title} ({cand.block_count} {__t("k0789")} {cand.review_state})
                  </span>
                  <span style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>{__t("k0790")}</span>
                </button>
              ))}
              <button
                type="button"
                className="flat-btn"
                disabled={busy}
                onClick={() => void onResolve({ as_new: true })}
              >
                {__t("k0791")}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
