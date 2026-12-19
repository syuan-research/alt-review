import { useI18n } from "../i18n/index.js";
import React, { useCallback, useEffect, useState } from "react";
import type { PurgeSourcePreview, RestoreSnapshotResult, SourceListItemDto } from "@alt-review/core";
import { api } from "../api.js";

/* ==================== 1. GRADED TRASH DRAWER (Q1-A) ==================== */

interface TrashDrawerProps {
  projectSlug: string;
  onClose: () => void;
  onChanged: (message: string) => Promise<void>;
}

export const TrashDrawer: React.FC<TrashDrawerProps> = ({ projectSlug, onClose, onChanged }) => {
  const { t: __t } = useI18n();
  const [items, setItems] = useState<SourceListItemDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [purgeTargetId, setPurgeTargetId] = useState<string | null>(null);
  const [purgePreview, setPurgePreview] = useState<PurgeSourcePreview | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadTrash = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const all = await api.listSources(projectSlug, { include_trashed: true });
      setItems(all.filter((s) => Boolean(s.trashed_at)));
    } catch (err) {
      setError(err instanceof Error ? err.message : __t("k1180"));
    } finally {
      setLoading(false);
    }
  }, [projectSlug]);

  useEffect(() => {
    void loadTrash();
  }, [loadTrash]);

  const handleRestore = async (item: SourceListItemDto) => {
    if (busyId) return;
    setBusyId(item.source_id);
    try {
      await api.restoreSource(projectSlug, item.source_id);
      if (purgeTargetId === item.source_id) {
        setPurgeTargetId(null);
        setPurgePreview(null);
      }
      await loadTrash();
      await onChanged(__t("k1181", { v0: item.title }));
    } catch (err) {
      setError(err instanceof Error ? err.message : __t("k1182"));
    } finally {
      setBusyId(null);
    }
  };

  const handleOpenPurgeConfirm = async (sourceId: string) => {
    if (busyId) return;
    if (purgeTargetId === sourceId) {
      setPurgeTargetId(null);
      setPurgePreview(null);
      return;
    }
    setBusyId(sourceId);
    setError(null);
    try {
      const preview = await api.previewPurgeSource(projectSlug, sourceId);
      setPurgeTargetId(sourceId);
      setPurgePreview(preview);
    } catch (err) {
      setError(err instanceof Error ? err.message : __t("k1183"));
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmPurge = async (item: SourceListItemDto) => {
    if (busyId) return;
    setBusyId(item.source_id);
    setError(null);
    try {
      await api.purgeSource(projectSlug, item.source_id);
      setPurgeTargetId(null);
      setPurgePreview(null);
      await loadTrash();
      await onChanged(__t("k1184", { v0: item.title }));
    } catch (err) {
      setError(err instanceof Error ? err.message : __t("k1185"));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="modal-bg" onClick={onClose}>
      <div
        className="modal-card"
        data-testid="trash-drawer"
        style={{ width: 520, maxWidth: "92vw", maxHeight: "82vh", display: "flex", flexDirection: "column" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="m-head">
          <strong style={{ flex: 1, fontSize: 13 }}>{__t("k1186")}</strong>
          <button type="button" className="micro-btn" onClick={onClose}>
            {__t("k0312")}
          </button>
        </div>

        <div style={{ padding: 14, overflowY: "auto", display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)", lineHeight: 1.5 }}>
            {__t("k1187")}
          </div>

          {error && (
            <div style={{ fontSize: "var(--fs-xs)", color: "var(--c-red)" }}>{error}</div>
          )}

          {loading ? (
            <div style={{ fontSize: "var(--fs-sm)", color: "var(--text-3)" }}>{__t("k0336")}</div>
          ) : items.length === 0 ? (
            <div style={{ fontSize: "var(--fs-sm)", color: "var(--text-3)", padding: "12px 0" }}>
              {__t("k1188")}
            </div>
          ) : (
            items.map((item) => {
              const confirming = purgeTargetId === item.source_id && purgePreview !== null;
              const brokenTotal =
                purgePreview?.broken_memo_refs.reduce((sum, r) => sum + r.count, 0) ?? 0;
              return (
                <div key={item.source_id} className="trash-row" data-testid={`trash-item-${item.source_id}`}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: "var(--fs-sm)", fontWeight: 550, color: "var(--ink)" }}>
                        {item.title}
                      </div>
                      <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>
                        {item.harness} · {item.turn_count} {__t("k1189")} {item.coding_count} {__t("k1190")}
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                      <button
                        type="button"
                        className="flat-btn primary"
                        disabled={busyId === item.source_id}
                        data-testid={`trash-restore-${item.source_id}`}
                        onClick={() => void handleRestore(item)}
                      >
                        {__t("k0733")}
                      </button>
                      <button
                        type="button"
                        className="flat-btn danger"
                        disabled={busyId === item.source_id}
                        data-testid={`trash-purge-init-${item.source_id}`}
                        onClick={() => void handleOpenPurgeConfirm(item.source_id)}
                      >
                        {confirming ? __t("k0274") : __t("k1191")}
                      </button>
                    </div>
                  </div>

                  {confirming && purgePreview && (
                    <div className="trash-purge-box" data-testid={`trash-purge-confirm-box-${item.source_id}`}>
                      <div>
                        {__t("k1192")} <strong>{purgePreview.coding_count}</strong> {__t("k1193")}
                        <strong>{purgePreview.exemplar_count}</strong> {__t("k1194")}
                        {brokenTotal > 0 ? (
                          <>
                            {__t("k1195")} <strong>{brokenTotal}</strong> {__t("k1196")}
                          </>
                        ) : (
                          __t("k1197")
                        )}
                        {__t("k1198")}
                      </div>
                      {purgePreview.broken_memo_refs.length > 0 && (
                        <div style={{ color: "var(--text-2)" }}>
                          {__t("k1199")}
                          {purgePreview.broken_memo_refs
                            .map((r) => __t("k1200", { v0: r.title, v1: r.count }))
                            .join(__t("k1310"))}
                        </div>
                      )}
                      <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                        <button
                          type="button"
                          className="flat-btn"
                          onClick={() => {
                            setPurgeTargetId(null);
                            setPurgePreview(null);
                          }}
                        >
                          {__t("k1201")}
                        </button>
                        <button
                          type="button"
                          className="flat-btn danger"
                          disabled={busyId === item.source_id}
                          data-testid={`trash-purge-confirm-${item.source_id}`}
                          onClick={() => void handleConfirmPurge(item)}
                        >
                          {__t("k1202")}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};

/* ==================== 2. SNAPSHOT RESTORE REFERENCED-SOURCE REPORT (Q3-A) ==================== */

interface SnapshotRestoreReportModalProps {
  projectSlug: string;
  result: RestoreSnapshotResult;
  onClose: () => void;
  onRestoredSources: (count: number) => Promise<void>;
}

export const SnapshotRestoreReportModal: React.FC<SnapshotRestoreReportModalProps> = ({
  projectSlug,
  result,
  onClose,
  onRestoredSources,
}) => {
  const { t: __t } = useI18n();
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(result.trashed_referenced_sources),
  );
  const [busy, setBusy] = useState(false);

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleRestoreSelected = async () => {
    if (busy || selected.size === 0) return;
    setBusy(true);
    try {
      const ids = Array.from(selected);
      for (const id of ids) {
        await api.restoreSource(projectSlug, id);
      }
      await onRestoredSources(ids.length);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-bg" onClick={onClose}>
      <div
        className="modal-card"
        data-testid="snapshot-restore-report-modal"
        style={{ width: 460, maxWidth: "92vw" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="m-head">
          <strong style={{ flex: 1, fontSize: 13 }}>{__t("k1203")}{result.restored.name}{__t("k1204")}</strong>
          <button type="button" className="micro-btn" onClick={onClose}>
            {__t("k0312")}
          </button>
        </div>

        <div style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10, fontSize: "var(--fs-sm)" }}>
          <div style={{ color: "var(--text-2)" }}>
            {__t("k1205")}{result.backup.name}{__t("k1206")}
          </div>

          {result.trashed_referenced_sources.length > 0 && (
            <div className="trash-row">
              <div style={{ fontWeight: 550 }}>
                {__t("k1207")} {result.trashed_referenced_sources.length} {__t("k1208")}
              </div>
              {result.trashed_referenced_sources.map((id) => (
                <label key={id} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "var(--fs-xs)" }}>
                  <input
                    type="checkbox"
                    checked={selected.has(id)}
                    onChange={() => toggle(id)}
                  />
                  <span style={{ fontFamily: "var(--font-mono)" }}>{id}</span>
                </label>
              ))}
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 6, marginTop: 4 }}>
                <button
                  type="button"
                  className="flat-btn primary"
                  disabled={busy || selected.size === 0}
                  data-testid="snapshot-report-restore-trashed"
                  onClick={() => void handleRestoreSelected()}
                >
                  {busy ? __t("k1209") : __t("k1210", { v0: selected.size })}
                </button>
              </div>
            </div>
          )}

          {result.deleted_referenced_sources.length > 0 && (
            <div className="trash-purge-box">
              <div>
                {__t("k1207")} <strong>{result.deleted_referenced_sources.length}</strong> {__t("k1211")}
                {result.deleted_referenced_sources.join(", ")}{__t("k1212")}
              </div>
            </div>
          )}

          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button type="button" className="flat-btn" onClick={onClose}>
              {__t("k1213")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
