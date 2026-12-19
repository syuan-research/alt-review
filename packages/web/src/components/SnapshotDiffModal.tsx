import React, { useEffect, useMemo, useState } from "react";
import type {
  ImportSnapshotResult,
  SnapshotConflictPolicy,
  SnapshotDiffDto,
  SnapshotMeta,
} from "@alt-review/core";
import { api } from "../api.js";

type DiffTab = "codings" | "codes" | "quotations" | "memos" | "exemplars";

interface SnapshotDiffModalProps {
  projectSlug: string;
  snapshot: SnapshotMeta;
  snapshots: SnapshotMeta[];
  onClose: () => void;
  onImported: (result: ImportSnapshotResult) => Promise<void>;
  onToast: (msg: string) => void;
}

function summarizeTarget(target: SnapshotDiffDto["quotations"]["added"][number]["target"]): string {
  if (target.kind === "pdf_region") {
    const { x, y, width, height } = target.rect_pt;
    return `PDF p.${target.page_number} · (${x}, ${y}) ${width}×${height} pt ${target.excerpt ?? ""}`;
  }
  if (target.kind === "text_span") {
    const t = target.exact.trim();
    return `文本「${t.length > 48 ? t.slice(0, 48) + "…" : t}」`;
  }
  if (target.kind === "multi_span") {
    const t = target.segments.map((s) => s.exact.trim()).join(" … ");
    return `跨段文本「${t.length > 48 ? t.slice(0, 48) + "…" : t}」`;
  }
  if (target.kind === "block_range") {
    return `块区 ${target.start_block_id} → ${target.end_block_id}`;
  }
  return target.kind === "whole_source" ? "整篇/整条" : "未知选区";
}

export const SnapshotDiffModal: React.FC<SnapshotDiffModalProps> = ({
  projectSlug,
  snapshot,
  snapshots,
  onClose,
  onImported,
  onToast,
}) => {
  const [compareTo, setCompareTo] = useState<string>("current");
  const [diff, setDiff] = useState<SnapshotDiffDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<DiffTab>("codings");

  // Cherry-pick filter selection
  const [selectedSourceIds, setSelectedSourceIds] = useState<Set<string>>(new Set());
  const [selectedCodeIds, setSelectedCodeIds] = useState<Set<string>>(new Set());
  const [conflictPolicy, setConflictPolicy] = useState<SnapshotConflictPolicy>("stage");
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setDiff(null);
    setSelectedSourceIds(new Set());
    setSelectedCodeIds(new Set());
    api
      .diffSnapshot(projectSlug, snapshot.snapshot_id, compareTo)
      .then((res) => {
        if (!cancelled) {
          setDiff(res);
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectSlug, snapshot.snapshot_id, compareTo]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const counts = useMemo(() => {
    if (!diff) return { codings: 0, codes: 0, quotations: 0, memos: 0, exemplars: 0 };
    return {
      codings: diff.codings.added + diff.codings.removed + diff.codings.modified,
      codes: diff.codes.added.length + diff.codes.removed.length + diff.codes.modified.length,
      quotations:
        diff.quotations.added.length + diff.quotations.removed.length + diff.quotations.modified.length,
      memos: diff.memos.added.length + diff.memos.removed.length + diff.memos.modified.length,
      exemplars:
        diff.exemplars.added.length + diff.exemplars.removed.length + diff.exemplars.modified.length,
    };
  }, [diff]);

  const toggleSource = (id: string) => {
    setSelectedSourceIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleCode = (id: string) => {
    setSelectedCodeIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleCherryPick = async () => {
    if (importing) return;
    setImporting(true);
    try {
      const res = await api.importSnapshot(projectSlug, snapshot.snapshot_id, {
        source_ids: selectedSourceIds.size > 0 ? Array.from(selectedSourceIds) : undefined,
        code_ids: selectedCodeIds.size > 0 ? Array.from(selectedCodeIds) : undefined,
        conflict_policy: conflictPolicy,
      });
      await onImported(res);
      onClose();
    } catch (err) {
      onToast(`挑回快照失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setImporting(false);
    }
  };

  const targetLabel = useMemo(() => {
    if (compareTo === "current") return "当前工作区";
    const found = snapshots.find((s) => s.snapshot_id === compareTo);
    return found ? `快照「${found.name}」` : "目标快照";
  }, [compareTo, snapshots]);

  const scopeSummary = useMemo(() => {
    const parts: string[] = [];
    if (selectedSourceIds.size > 0) parts.push(`${selectedSourceIds.size} 个会话`);
    if (selectedCodeIds.size > 0) parts.push(`${selectedCodeIds.size} 个编码`);
    return parts.length > 0
      ? `挑回选中到当前工作区（${parts.join(" + ")}）`
      : `从「${snapshot.name}」导入全部到当前工作区`;
  }, [selectedSourceIds.size, selectedCodeIds.size, snapshot.name]);

  return (
    <div className="modal-bg" onClick={onClose} data-testid="snapshot-diff-modal">
      <div
        className="modal-card"
        style={{ width: 780, maxWidth: "92vw", maxHeight: "86vh", display: "flex", flexDirection: "column" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="m-head" style={{ gap: 8 }}>
          <strong style={{ fontSize: "var(--fs-base)", flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            快照差异对比 · {snapshot.name}
          </strong>
          <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "var(--fs-xs)", color: "var(--text-2)" }}>
            <span>对比目标</span>
            <select
              className="flat-input"
              style={{ width: 190, padding: "2px 6px", fontSize: "var(--fs-xs)" }}
              value={compareTo}
              onChange={(e) => setCompareTo(e.target.value)}
              data-testid="snapshot-diff-compare-select"
            >
              <option value="current">当前工作区</option>
              {snapshots
                .filter((s) => s.snapshot_id !== snapshot.snapshot_id)
                .map((s) => (
                  <option key={s.snapshot_id} value={s.snapshot_id}>
                    快照：{s.name}
                  </option>
                ))}
            </select>
          </label>
          <button type="button" className="micro-btn" onClick={onClose}>
            关闭
          </button>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 4,
            padding: "6px 14px",
            borderBottom: "1px solid var(--hairline-soft)",
            background: "var(--panel-soft)",
            flexWrap: "wrap",
          }}
        >
          {(
            [
              ["codings", "按会话批注", counts.codings],
              ["codes", "编码树", counts.codes],
              ["quotations", "选区边界", counts.quotations],
              ["memos", "分析 Memo", counts.memos],
              ["exemplars", "代表案例", counts.exemplars],
            ] as const
          ).map(([key, label, count]) => (
            <button
              key={key}
              type="button"
              className={`filter-chip${tab === key ? " active" : ""}`}
              onClick={() => setTab(key)}
              data-testid={`snapshot-diff-tab-${key}`}
            >
              {label} ({count})
            </button>
          ))}
          {(selectedSourceIds.size > 0 || selectedCodeIds.size > 0) && (
            <button
              type="button"
              className="micro-btn"
              style={{ marginLeft: "auto" }}
              onClick={() => {
                setSelectedSourceIds(new Set());
                setSelectedCodeIds(new Set());
              }}
            >
              清空勾选
            </button>
          )}
        </div>

        <div style={{ flex: 1, overflowY: "auto", padding: "12px 14px" }}>
          {loading ? (
            <div style={{ fontSize: "var(--fs-sm)", color: "var(--text-3)" }}>正在计算语义差异…</div>
          ) : error ? (
            <div style={{ fontSize: "var(--fs-sm)", color: "var(--c-red)" }}>差异计算失败：{error}</div>
          ) : !diff ? null : (
            <>
              {tab === "codings" && (
                <div>
                  <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)", marginBottom: 8 }}>
                    相对于快照「{snapshot.name}」，{targetLabel}共有：
                    新增 +{diff.codings.added} · 删除 -{diff.codings.removed} · 修改 ~{diff.codings.modified}。
                    勾选下方会话可仅挑回这些会话的历史标注。
                  </div>
                  {diff.codings.by_source.length === 0 ? (
                    <div style={{ fontSize: "var(--fs-sm)", color: "var(--text-3)" }}>各会话批注完全一致。</div>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      {diff.codings.by_source.map((row) => {
                        const checked = selectedSourceIds.has(row.source_id);
                        return (
                          <label
                            key={row.source_id}
                            data-testid={`diff-source-row-${row.source_id}`}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 8,
                              padding: "7px 10px",
                              borderRadius: 0,
                              border: `1px solid ${checked ? "var(--steel)" : "var(--hairline-soft)"}`,
                              background: checked ? "var(--steel-soft)" : "var(--panel)",
                              cursor: "pointer",
                              fontSize: "var(--fs-sm)",
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleSource(row.source_id)}
                            />
                            <span style={{ flex: 1, fontWeight: 520, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {row.source_title}
                            </span>
                            <span style={{ fontFamily: "var(--font-mono)", fontSize: "var(--fs-xs)", color: "var(--text-2)" }}>
                              +{row.added} / -{row.removed} / ~{row.modified}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {tab === "codes" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>
                    勾选快照中存在的编码（已删或修改）可按编码子树挑回对应批注。
                  </div>
                  {counts.codes === 0 ? (
                    <div style={{ fontSize: "var(--fs-sm)", color: "var(--text-3)" }}>编码树完全一致。</div>
                  ) : (
                    <>
                      {diff.codes.removed.length > 0 && (
                        <div>
                          <div className="sec-title">快照中有、{targetLabel}中已移除 ({diff.codes.removed.length})</div>
                          {diff.codes.removed.map((c) => (
                            <label
                              key={c.code_id}
                              style={{ display: "flex", alignItems: "center", gap: 7, padding: "4px 6px", fontSize: "var(--fs-sm)", cursor: "pointer" }}
                            >
                              <input
                                type="checkbox"
                                checked={selectedCodeIds.has(c.code_id)}
                                onChange={() => toggleCode(c.code_id)}
                              />
                              <span style={{ color: "var(--c-red)" }}>− {c.name}</span>
                              <span style={{ fontFamily: "var(--font-mono)", fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>{c.code_id}</span>
                            </label>
                          ))}
                        </div>
                      )}
                      {diff.codes.modified.length > 0 && (
                        <div>
                          <div className="sec-title">已修改 ({diff.codes.modified.length})</div>
                          {diff.codes.modified.map((c) => (
                            <label
                              key={c.code_id}
                              style={{ display: "flex", alignItems: "center", gap: 7, padding: "4px 6px", fontSize: "var(--fs-sm)", cursor: "pointer" }}
                            >
                              <input
                                type="checkbox"
                                checked={selectedCodeIds.has(c.code_id)}
                                onChange={() => toggleCode(c.code_id)}
                              />
                              <span>
                                ~ {c.from_name === c.to_name ? c.to_name : `${c.from_name} → ${c.to_name}`}
                              </span>
                              <span style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>
                                （{c.changes.join(", ")}）
                              </span>
                            </label>
                          ))}
                        </div>
                      )}
                      {diff.codes.added.length > 0 && (
                        <div>
                          <div className="sec-title">目标侧新增 ({diff.codes.added.length})</div>
                          {diff.codes.added.map((c) => (
                            <div key={c.code_id} style={{ padding: "4px 6px", fontSize: "var(--fs-sm)", color: "var(--c-green)" }}>
                              + {c.name}
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {tab === "quotations" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {counts.quotations === 0 ? (
                    <div style={{ fontSize: "var(--fs-sm)", color: "var(--text-3)" }}>选区边界无变化。</div>
                  ) : (
                    <>
                      {diff.quotations.modified.map(({ before, after }) => (
                        <div key={before.quotation_id} className="diff-item-card">
                          <div style={{ fontSize: "var(--fs-xs)", fontFamily: "var(--font-mono)", color: "var(--text-3)" }}>
                            边界修剪 · {before.quotation_id}
                          </div>
                          <div style={{ fontSize: "var(--fs-xs)", color: "var(--c-red)" }}>前：{summarizeTarget(before.target)}{before.fields.migration_needs_reanchor === true && " · 待核对"}</div>
                          <div style={{ fontSize: "var(--fs-xs)", color: "var(--c-green)" }}>后：{summarizeTarget(after.target)}{after.fields.migration_needs_reanchor === true && " · 待核对"}</div>
                        </div>
                      ))}
                      {diff.quotations.removed.map((q) => (
                        <div key={q.quotation_id} className="diff-item-card">
                          <span style={{ color: "var(--c-red)", fontSize: "var(--fs-xs)" }}>− 快照选区：{summarizeTarget(q.target)}{q.fields.migration_needs_reanchor === true && " · 待核对"}</span>
                        </div>
                      ))}
                      {diff.quotations.added.map((q) => (
                        <div key={q.quotation_id} className="diff-item-card">
                          <span style={{ color: "var(--c-green)", fontSize: "var(--fs-xs)" }}>+ 新增选区：{summarizeTarget(q.target)}{q.fields.migration_needs_reanchor === true && " · 待核对"}</span>
                        </div>
                      ))}
                    </>
                  )}
                </div>
              )}

              {tab === "memos" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {counts.memos === 0 ? (
                    <div style={{ fontSize: "var(--fs-sm)", color: "var(--text-3)" }}>分析 Memo 无变化。</div>
                  ) : (
                    <>
                      {diff.memos.modified.map(({ before, after }) => (
                        <details key={before.memo_id} className="diff-item-card" open>
                          <summary style={{ cursor: "pointer", fontSize: "var(--fs-sm)", fontWeight: 520 }}>
                            ~ {before.title === after.title ? after.title : `${before.title} → ${after.title}`}
                          </summary>
                          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginTop: 6 }}>
                            <pre className="tool-pre" style={{ maxHeight: 140, whiteSpace: "pre-wrap" }}>{before.markdown || "(空)"}</pre>
                            <pre className="tool-pre" style={{ maxHeight: 140, whiteSpace: "pre-wrap" }}>{after.markdown || "(空)"}</pre>
                          </div>
                        </details>
                      ))}
                      {diff.memos.removed.map((m) => (
                        <div key={m.memo_id} className="diff-item-card" style={{ color: "var(--c-red)", fontSize: "var(--fs-sm)" }}>
                          − {m.title}（{m.scope}）
                        </div>
                      ))}
                      {diff.memos.added.map((m) => (
                        <div key={m.memo_id} className="diff-item-card" style={{ color: "var(--c-green)", fontSize: "var(--fs-sm)" }}>
                          + {m.title}（{m.scope}）
                        </div>
                      ))}
                    </>
                  )}
                </div>
              )}

              {tab === "exemplars" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {counts.exemplars === 0 ? (
                    <div style={{ fontSize: "var(--fs-sm)", color: "var(--text-3)" }}>代表案例无变化。</div>
                  ) : (
                    <>
                      {diff.exemplars.modified.map(({ before, after }) => (
                        <div key={before.exemplar_id} className="diff-item-card" style={{ fontSize: "var(--fs-xs)" }}>
                          <div>~ {before.quotation_id} · 角色：{before.role} → {after.role}</div>
                          {before.rationale !== after.rationale && (
                            <div style={{ color: "var(--text-2)" }}>理由：{before.rationale || "(空)"} → {after.rationale || "(空)"}</div>
                          )}
                        </div>
                      ))}
                      {diff.exemplars.removed.map((ex) => (
                        <div key={ex.exemplar_id} className="diff-item-card" style={{ color: "var(--c-red)", fontSize: "var(--fs-xs)" }}>
                          − [{ex.role}] {ex.quotation_id} {ex.rationale ? `— ${ex.rationale}` : ""}
                        </div>
                      ))}
                      {diff.exemplars.added.map((ex) => (
                        <div key={ex.exemplar_id} className="diff-item-card" style={{ color: "var(--c-green)", fontSize: "var(--fs-xs)" }}>
                          + [{ex.role}] {ex.quotation_id} {ex.rationale ? `— ${ex.rationale}` : ""}
                        </div>
                      ))}
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        <div
          style={{
            padding: "10px 14px",
            borderTop: "1px solid var(--hairline-soft)",
            background: "var(--panel-soft)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            flexWrap: "wrap",
          }}
        >
          <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "var(--fs-xs)", color: "var(--text-2)" }}>
            <span>冲突处理</span>
            <select
              className="flat-input"
              style={{ width: 210, padding: "3px 6px", fontSize: "var(--fs-xs)" }}
              value={conflictPolicy}
              onChange={(e) => setConflictPolicy(e.target.value as SnapshotConflictPolicy)}
              data-testid="snapshot-import-policy"
            >
              <option value="stage">送入 AI Staging 逐条复核（推荐）</option>
              <option value="skip">跳过冲突保留当前</option>
              <option value="overwrite">覆盖当前标注（自动备份）</option>
            </select>
          </label>
          <button
            type="button"
            className="flat-btn primary"
            disabled={importing || loading || Boolean(error)}
            onClick={() => void handleCherryPick()}
            data-testid="snapshot-cherry-pick-btn"
          >
            {importing ? "导入中…" : scopeSummary}
          </button>
        </div>
      </div>
    </div>
  );
};
