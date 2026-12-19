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
      setError(err instanceof Error ? err.message : "读取回收站失败");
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
      await onChanged(`已从回收站恢复「${item.title}」`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "恢复失败");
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
      setError(err instanceof Error ? err.message : "读取清空影响失败");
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
      await onChanged(`已彻底清空「${item.title}」`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "彻底清空失败");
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
          <strong style={{ flex: 1, fontSize: 13 }}>回收站（已移出当前分析的会话）</strong>
          <button type="button" className="micro-btn" onClick={onClose}>
            关闭
          </button>
        </div>

        <div style={{ padding: 14, overflowY: "auto", display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)", lineHeight: 1.5 }}>
            移入回收站的会话不计入 Code 统计与默认导出，但底层片段与标注完好保留，随时可恢复；只有点「彻底清空」才会删除文件。
          </div>

          {error && (
            <div style={{ fontSize: "var(--fs-xs)", color: "var(--c-red)" }}>{error}</div>
          )}

          {loading ? (
            <div style={{ fontSize: "var(--fs-sm)", color: "var(--text-3)" }}>加载中…</div>
          ) : items.length === 0 ? (
            <div style={{ fontSize: "var(--fs-sm)", color: "var(--text-3)", padding: "12px 0" }}>
              回收站为空。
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
                        {item.harness} · {item.turn_count} 轮 · {item.coding_count} 条批注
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
                        恢复
                      </button>
                      <button
                        type="button"
                        className="flat-btn danger"
                        disabled={busyId === item.source_id}
                        data-testid={`trash-purge-init-${item.source_id}`}
                        onClick={() => void handleOpenPurgeConfirm(item.source_id)}
                      >
                        {confirming ? "取消" : "彻底清空"}
                      </button>
                    </div>
                  </div>

                  {confirming && purgePreview && (
                    <div className="trash-purge-box" data-testid={`trash-purge-confirm-box-${item.source_id}`}>
                      <div>
                        二次确认：将永久删除 <strong>{purgePreview.coding_count}</strong> 条标注、
                        <strong>{purgePreview.exemplar_count}</strong> 条代表案例
                        {brokenTotal > 0 ? (
                          <>
                            ，并将使 <strong>{brokenTotal}</strong> 处分析 Memo 证据引用变为「来源已删」
                          </>
                        ) : (
                          "（无分析 Memo 引用受影响）"
                        )}
                        。此操作不可撤销。
                      </div>
                      {purgePreview.broken_memo_refs.length > 0 && (
                        <div style={{ color: "var(--text-2)" }}>
                          受影响 Memo：
                          {purgePreview.broken_memo_refs
                            .map((r) => `「${r.title}」(${r.count} 处)`)
                            .join("、")}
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
                          先保留
                        </button>
                        <button
                          type="button"
                          className="flat-btn danger"
                          disabled={busyId === item.source_id}
                          data-testid={`trash-purge-confirm-${item.source_id}`}
                          onClick={() => void handleConfirmPurge(item)}
                        >
                          确认永久清空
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
          <strong style={{ flex: 1, fontSize: 13 }}>快照「{result.restored.name}」已恢复</strong>
          <button type="button" className="micro-btn" onClick={onClose}>
            关闭
          </button>
        </div>

        <div style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10, fontSize: "var(--fs-sm)" }}>
          <div style={{ color: "var(--text-2)" }}>
            标注层已恢复（当前状态已自动备份为「{result.backup.name}」）。快照只管标注层，检测到以下来源状态差异：
          </div>

          {result.trashed_referenced_sources.length > 0 && (
            <div className="trash-row">
              <div style={{ fontWeight: 550 }}>
                有 {result.trashed_referenced_sources.length} 条被引用的会话目前在回收站：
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
                  {busy ? "恢复中…" : `顺带恢复所选 ${selected.size} 条会话`}
                </button>
              </div>
            </div>
          )}

          {result.deleted_referenced_sources.length > 0 && (
            <div className="trash-purge-box">
              <div>
                有 <strong>{result.deleted_referenced_sources.length}</strong> 条被引用的会话已被彻底清空（
                {result.deleted_referenced_sources.join(", ")}）。对应编码已完整保留并标为「来源已删」，未静默丢失。
              </div>
            </div>
          )}

          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button type="button" className="flat-btn" onClick={onClose}>
              知道了
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
