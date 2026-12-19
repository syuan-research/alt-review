import { translate, useI18n } from "../i18n/index.js";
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
    return translate("k1130", { v0: t.length > 48 ? t.slice(0, 48) + "…" : t });
  }
  if (target.kind === "multi_span") {
    const t = target.segments.map((s) => s.exact.trim()).join(" … ");
    return translate("k1131", { v0: t.length > 48 ? t.slice(0, 48) + "…" : t });
  }
  if (target.kind === "block_range") {
    return translate("k1132", { v0: target.start_block_id, v1: target.end_block_id });
  }
  return target.kind === "whole_source" ? translate("k1133") : translate("k1134");
}

export const SnapshotDiffModal: React.FC<SnapshotDiffModalProps> = ({
  projectSlug,
  snapshot,
  snapshots,
  onClose,
  onImported,
  onToast,
}) => {
  const { t: __t, locale } = useI18n();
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
      onToast(__t("k1135", { v0: err instanceof Error ? err.message : String(err) }));
    } finally {
      setImporting(false);
    }
  };

  const targetLabel = useMemo(() => {
    if (compareTo === "current") return __t("k1136");
    const found = snapshots.find((s) => s.snapshot_id === compareTo);
    return found ? __t("k1137", { v0: found.name }) : __t("k1138");
  }, [compareTo, snapshots, locale]);

  const scopeSummary = useMemo(() => {
    const parts: string[] = [];
    if (selectedSourceIds.size > 0) parts.push(__t("k1139", { v0: selectedSourceIds.size }));
    if (selectedCodeIds.size > 0) parts.push(__t("k1140", { v0: selectedCodeIds.size }));
    return parts.length > 0
      ? __t("k1141", { v0: parts.join(" + ") })
      : __t("k1142", { v0: snapshot.name });
  }, [selectedSourceIds.size, selectedCodeIds.size, snapshot.name, locale]);

  return (
    <div className="modal-bg" onClick={onClose} data-testid="snapshot-diff-modal">
      <div
        className="modal-card"
        style={{ width: 780, maxWidth: "92vw", maxHeight: "86vh", display: "flex", flexDirection: "column" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="m-head" style={{ gap: 8 }}>
          <strong style={{ fontSize: "var(--fs-base)", flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {__t("k1143")} {snapshot.name}
          </strong>
          <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "var(--fs-xs)", color: "var(--text-2)" }}>
            <span>{__t("k1144")}</span>
            <select
              className="flat-input"
              style={{ width: 190, padding: "2px 6px", fontSize: "var(--fs-xs)" }}
              value={compareTo}
              onChange={(e) => setCompareTo(e.target.value)}
              data-testid="snapshot-diff-compare-select"
            >
              <option value="current">{__t("k1136")}</option>
              {snapshots
                .filter((s) => s.snapshot_id !== snapshot.snapshot_id)
                .map((s) => (
                  <option key={s.snapshot_id} value={s.snapshot_id}>
                    {__t("k1145")}{s.name}
                  </option>
                ))}
            </select>
          </label>
          <button type="button" className="micro-btn" onClick={onClose}>
            {__t("k0312")}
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
              ["codings", __t("k1146"), counts.codings],
              ["codes", __t("k0793"), counts.codes],
              ["quotations", __t("k1147"), counts.quotations],
              ["memos", __t("k1148"), counts.memos],
              ["exemplars", __t("k1149"), counts.exemplars],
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
              {__t("k1150")}
            </button>
          )}
        </div>

        <div style={{ flex: 1, overflowY: "auto", padding: "12px 14px" }}>
          {loading ? (
            <div style={{ fontSize: "var(--fs-sm)", color: "var(--text-3)" }}>{__t("k1151")}</div>
          ) : error ? (
            <div style={{ fontSize: "var(--fs-sm)", color: "var(--c-red)" }}>{__t("k1152")}{error}</div>
          ) : !diff ? null : (
            <>
              {tab === "codings" && (
                <div>
                  <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)", marginBottom: 8 }}>
                    {__t("k1153")}{snapshot.name}{__t("k1311")}{targetLabel}{__t("k1154")}{diff.codings.added} {__t("k1155")}{diff.codings.removed} {__t("k1156")}{diff.codings.modified}{__t("k1157")}
                  </div>
                  {diff.codings.by_source.length === 0 ? (
                    <div style={{ fontSize: "var(--fs-sm)", color: "var(--text-3)" }}>{__t("k1158")}</div>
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
                    {__t("k1159")}
                  </div>
                  {counts.codes === 0 ? (
                    <div style={{ fontSize: "var(--fs-sm)", color: "var(--text-3)" }}>{__t("k1160")}</div>
                  ) : (
                    <>
                      {diff.codes.removed.length > 0 && (
                        <div>
                          <div className="sec-title">{__t("k1161")}{targetLabel}{__t("k1162")}{diff.codes.removed.length})</div>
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
                          <div className="sec-title">{__t("k1163")}{diff.codes.modified.length})</div>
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
                                {__t("k1313", { v0: c.changes.join(", ") })}
                              </span>
                            </label>
                          ))}
                        </div>
                      )}
                      {diff.codes.added.length > 0 && (
                        <div>
                          <div className="sec-title">{__t("k1164")}{diff.codes.added.length})</div>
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
                    <div style={{ fontSize: "var(--fs-sm)", color: "var(--text-3)" }}>{__t("k1165")}</div>
                  ) : (
                    <>
                      {diff.quotations.modified.map(({ before, after }) => (
                        <div key={before.quotation_id} className="diff-item-card">
                          <div style={{ fontSize: "var(--fs-xs)", fontFamily: "var(--font-mono)", color: "var(--text-3)" }}>
                            {__t("k1166")} {before.quotation_id}
                          </div>
                          <div style={{ fontSize: "var(--fs-xs)", color: "var(--c-red)" }}>{__t("k1167")}{summarizeTarget(before.target)}{before.fields.migration_needs_reanchor === true && __t("k1168")}</div>
                          <div style={{ fontSize: "var(--fs-xs)", color: "var(--c-green)" }}>{__t("k1169")}{summarizeTarget(after.target)}{after.fields.migration_needs_reanchor === true && __t("k1168")}</div>
                        </div>
                      ))}
                      {diff.quotations.removed.map((q) => (
                        <div key={q.quotation_id} className="diff-item-card">
                          <span style={{ color: "var(--c-red)", fontSize: "var(--fs-xs)" }}>{__t("k1170")}{summarizeTarget(q.target)}{q.fields.migration_needs_reanchor === true && __t("k1168")}</span>
                        </div>
                      ))}
                      {diff.quotations.added.map((q) => (
                        <div key={q.quotation_id} className="diff-item-card">
                          <span style={{ color: "var(--c-green)", fontSize: "var(--fs-xs)" }}>{__t("k1171")}{summarizeTarget(q.target)}{q.fields.migration_needs_reanchor === true && __t("k1168")}</span>
                        </div>
                      ))}
                    </>
                  )}
                </div>
              )}

              {tab === "memos" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {counts.memos === 0 ? (
                    <div style={{ fontSize: "var(--fs-sm)", color: "var(--text-3)" }}>{__t("k1172")}</div>
                  ) : (
                    <>
                      {diff.memos.modified.map(({ before, after }) => (
                        <details key={before.memo_id} className="diff-item-card" open>
                          <summary style={{ cursor: "pointer", fontSize: "var(--fs-sm)", fontWeight: 520 }}>
                            ~ {before.title === after.title ? after.title : `${before.title} → ${after.title}`}
                          </summary>
                          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginTop: 6 }}>
                            <pre className="tool-pre" style={{ maxHeight: 140, whiteSpace: "pre-wrap" }}>{before.markdown || __t("k1173")}</pre>
                            <pre className="tool-pre" style={{ maxHeight: 140, whiteSpace: "pre-wrap" }}>{after.markdown || __t("k1173")}</pre>
                          </div>
                        </details>
                      ))}
                      {diff.memos.removed.map((m) => (
                        <div key={m.memo_id} className="diff-item-card" style={{ color: "var(--c-red)", fontSize: "var(--fs-sm)" }}>
                          − {m.title}{__t("k1313", { v0: m.scope })}
                        </div>
                      ))}
                      {diff.memos.added.map((m) => (
                        <div key={m.memo_id} className="diff-item-card" style={{ color: "var(--c-green)", fontSize: "var(--fs-sm)" }}>
                          + {m.title}{__t("k1313", { v0: m.scope })}
                        </div>
                      ))}
                    </>
                  )}
                </div>
              )}

              {tab === "exemplars" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {counts.exemplars === 0 ? (
                    <div style={{ fontSize: "var(--fs-sm)", color: "var(--text-3)" }}>{__t("k1174")}</div>
                  ) : (
                    <>
                      {diff.exemplars.modified.map(({ before, after }) => (
                        <div key={before.exemplar_id} className="diff-item-card" style={{ fontSize: "var(--fs-xs)" }}>
                          <div>~ {before.quotation_id} {__t("k1175")}{before.role} → {after.role}</div>
                          {before.rationale !== after.rationale && (
                            <div style={{ color: "var(--text-2)" }}>{__t("k0391")}{before.rationale || __t("k1173")} → {after.rationale || __t("k1173")}</div>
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
            <span>{__t("k1176")}</span>
            <select
              className="flat-input"
              style={{ width: 210, padding: "3px 6px", fontSize: "var(--fs-xs)" }}
              value={conflictPolicy}
              onChange={(e) => setConflictPolicy(e.target.value as SnapshotConflictPolicy)}
              data-testid="snapshot-import-policy"
            >
              <option value="stage">{__t("k1177")}</option>
              <option value="skip">{__t("k1178")}</option>
              <option value="overwrite">{__t("k1179")}</option>
            </select>
          </label>
          <button
            type="button"
            className="flat-btn primary"
            disabled={importing || loading || Boolean(error)}
            onClick={() => void handleCherryPick()}
            data-testid="snapshot-cherry-pick-btn"
          >
            {importing ? __t("k0680") : scopeSummary}
          </button>
        </div>
      </div>
    </div>
  );
};
