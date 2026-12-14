import { EvidenceActions } from "./EvidenceActions.js";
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
} from "@tracecraft/core";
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

/* ==================== 1. ANCHORED CODE PICKER POPOVER ==================== */

interface CodePickerPopoverProps {
  rect: DOMRect;
  target: QuotationTarget;
  existingCodeIds: string[];
  existingMemo: string;
  codes: CodeNode[];
  onClose: () => void;
  onSave: (codeIds: string[], memo: string) => Promise<void>;
  onQuickAddCode: (name: string) => Promise<CodeNode>;
}

export const CodePickerPopover: React.FC<CodePickerPopoverProps> = ({
  rect,
  existingCodeIds,
  existingMemo,
  codes,
  onClose,
  onSave,
  onQuickAddCode,
}) => {
  const activeCodes = useMemo(
    () => codes.filter((c) => !c.merged_into && c.is_codable !== false),
    [codes],
  );
  const [selected, setSelected] = useState<string[]>(existingCodeIds);
  const [memo, setMemo] = useState(existingMemo);
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return activeCodes;
    return activeCodes.filter(
      (c) => c.name.toLowerCase().includes(q) || c.definition.toLowerCase().includes(q),
    );
  }, [activeCodes, query]);

  const templates = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const cid of selected) {
      const node = activeCodes.find((c) => c.code_id === cid);
      for (const tpl of node?.templates ?? []) {
        if (!seen.has(tpl)) {
          seen.add(tpl);
          out.push(tpl);
        }
      }
    }
    return out;
  }, [selected, activeCodes]);

  const toggle = (cid: string) => {
    setSelected((prev) =>
      prev.includes(cid) ? prev.filter((id) => id !== cid) : [...prev, cid],
    );
  };

  const pos = clampPopoverPos(rect, 320, 320);

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    try {
      let nextSelected = selected;
      const pendingName = query.trim();
      if (pendingName && filtered.length === 0) {
        const existing = activeCodes.find((c) => c.name === pendingName);
        if (existing) {
          if (!nextSelected.includes(existing.code_id)) {
            nextSelected = [...nextSelected, existing.code_id];
          }
        } else {
          const created = await onQuickAddCode(pendingName);
          nextSelected = nextSelected.includes(created.code_id)
            ? nextSelected
            : [...nextSelected, created.code_id];
        }
        setSelected(nextSelected);
        setQuery("");
      }
      await onSave(nextSelected, memo);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleQuickCreate = async () => {
    const name = query.trim();
    if (!name || saving) return;
    setSaving(true);
    try {
      const existing = activeCodes.find((c) => c.name === name);
      if (existing) {
        setSelected((prev) => (prev.includes(existing.code_id) ? prev : [...prev, existing.code_id]));
        setQuery("");
        return;
      }
      const created = await onQuickAddCode(name);
      setSelected((prev) => (prev.includes(created.code_id) ? prev : [...prev, created.code_id]));
      setQuery("");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="anchored-pop"
      data-testid="code-picker-popover"
      style={{ left: pos.left, top: pos.top }}
      onClick={(e) => e.stopPropagation()}
    >
      <div style={{ display: "flex", gap: 4, marginBottom: 6 }}>
        <input
          className="flat-input"
          placeholder="搜索编码，或直接输入新编码名（回车新建）…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape") onClose();
            else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void handleSave();
            } else if (e.key === "Enter" && query.trim()) {
              e.preventDefault();
              void handleQuickCreate();
            }
          }}
          autoFocus
        />
        {query.trim() && !activeCodes.some((c) => c.name === query.trim()) && (
          <button type="button" className="flat-btn" onClick={() => void handleQuickCreate()}>
            + 新建
          </button>
        )}
      </div>

      <div style={{ maxHeight: 150, overflowY: "auto", marginBottom: 6 }}>
        {filtered.length === 0 ? (
          <div style={{ fontSize: 11.5, color: "var(--text-3)", padding: "4px 2px" }}>
            回车或直接点「保存」将自动创建编码「{query.trim()}」并挂载
          </div>
        ) : (
          filtered.map((c) => {
            const on = selected.includes(c.code_id);
            return (
              <div
                key={c.code_id}
                className={`f-row${on ? " active" : ""}`}
                style={{ borderRadius: 0, padding: "2px 6px" }}
                onClick={() => toggle(c.code_id)}
              >
                <input
                  type="checkbox"
                  checked={on}
                  onChange={() => {}}
                  style={{ accentColor: "var(--steel)" }}
                />
                <span className="code-dot" style={{ background: c.color }} />
                <span className="lbl">{c.name}</span>
              </div>
            );
          })
        )}
      </div>

      <div style={{ fontSize: 10.5, color: "var(--text-3)", marginBottom: 3 }}>
        Segment Memo（本选段批注，可选）
      </div>
      <textarea
        className="flat-input"
        data-testid="code-picker-segment-memo"
        style={{ height: 50, padding: "4px 7px", resize: "vertical", marginBottom: 5 }}
        placeholder="选段批注（Ctrl+Enter 保存）"
        value={memo}
        onChange={(e) => setMemo(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void handleSave();
        }}
      />

      {templates.length > 0 && (
        <div className="wc-templates" style={{ marginBottom: 6 }}>
          {templates.map((tpl, i) => (
            <button
              key={i}
              type="button"
              className="tpl-chip"
              onClick={() => setMemo((m) => (m.trim() ? `${m.trim()}；${tpl}` : tpl))}
            >
              + {tpl}
            </button>
          ))}
        </div>
      )}

      <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
        <button type="button" className="flat-btn" onClick={onClose}>
          取消
        </button>
        <button
          type="button"
          className="flat-btn primary"
          disabled={saving}
          data-testid="code-picker-save"
          onClick={() => void handleSave()}
        >
          {saving ? "保存中…" : "保存"}
        </button>
      </div>
    </div>
  );
};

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
        拒为低价值噪音（可选一句理由）
      </div>
      <input
        className="flat-input"
        placeholder="直接回车跳过，或写下拒因供后续避雷…"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
        }}
        autoFocus
      />
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 6, marginTop: 8 }}>
        <button type="button" className="flat-btn" onClick={onClose}>
          取消
        </button>
        <button
          type="submit"
          className="flat-btn primary"
          data-testid="dismiss-confirm-btn"
          disabled={busy}
        >
          确认拒噪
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
          ? "改判为哪个正式编码？"
          : `候选编码「${item.suggested_code_name ?? ""}」尚未入库`}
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
            选定
          </button>
        </div>
      )}

      <div style={{ fontSize: 11, color: "var(--text-3)", marginBottom: 4 }}>
        或直接新建正式编码并应用：
      </div>
      <div style={{ display: "flex", gap: 4 }}>
        <input
          className="flat-input"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder="新编码名称"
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
          新建并应用
        </button>
      </div>

      <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 8 }}>
        <button type="button" className="flat-btn" onClick={onClose}>
          取消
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
        <strong style={{ fontSize: 12.5 }}>轻量 QDA 快照</strong>
        <button type="button" className="micro-btn" onClick={onClose}>
          关闭
        </button>
      </div>

      <form onSubmit={(e) => void handleSave(e)} style={{ display: "flex", flexDirection: "column", gap: 5, marginBottom: 10 }}>
        <input
          className="flat-input"
          placeholder="快照名，如 v1-初轮编码"
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoFocus
        />
        <div style={{ display: "flex", gap: 4 }}>
          <input
            className="flat-input"
            placeholder="可选备注"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <button type="submit" className="flat-btn primary" disabled={busy || !name.trim()}>
            保存快照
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
            对比当前：编码 +{diff.codes.added.length} / -{diff.codes.removed.length} / 改{" "}
            {diff.codes.modified.length}
          </div>
          <div>
            批注 +{diff.codings.added} / -{diff.codings.removed} / 改 {diff.codings.modified}
          </div>
        </div>
      )}

      <div style={{ maxHeight: 160, overflowY: "auto", display: "flex", flexDirection: "column", gap: 4 }}>
        {snapshots.length === 0 ? (
          <div style={{ fontSize: 11.5, color: "var(--text-3)" }}>尚无快照。</div>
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
                  {s.auto ? " (自动)" : ""}
                </div>
                <div style={{ fontSize: 10.5, color: "var(--text-3)" }}>
                  {s.code_count} 码 · {s.coding_count} 批注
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
                  对比/挑回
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
                    确认恢复
                  </button>
                ) : (
                  <button
                    type="button"
                    className="micro-btn"
                    onClick={() => setConfirmRestoreId(s.snapshot_id)}
                  >
                    恢复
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
            placeholder="跨项目全文搜索正文、思考与工具记录…"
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
            全部项目 ({projects.length})
          </button>
          {activeSlug && (
            <button
              type="button"
              className={`filter-chip${projectScope === activeSlug ? " active" : ""}`}
              onClick={() => setProjectScope(activeSlug)}
            >
              仅当前项目
            </button>
          )}
          <span style={{ width: 1, height: 12, background: "var(--hairline)" }} />
          {(
            [
              ["", "全部角色"],
              ["user", "用户"],
              ["assistant", "助手"],
              ["tool", "工具"],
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
            <div style={{ padding: 14, fontSize: 12, color: "var(--text-3)" }}>搜索中…</div>
          ) : !q.trim() ? (
            <div style={{ padding: 14, fontSize: 12, color: "var(--text-3)" }}>
              输入关键词检索全部轨迹与笔记（支持中文及精确短语）。
            </div>
          ) : hits.length === 0 ? (
            <div style={{ padding: 14, fontSize: 12, color: "var(--text-3)" }}>无匹配结果。</div>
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

export const ShortcutsHelpPopover: React.FC<{ onClose: () => void }> = ({ onClose }) => (
  <div className="modal-bg" onClick={onClose}>
    <div className="modal-card" style={{ width: 420 }} onClick={(e) => e.stopPropagation()}>
      <div className="m-head">
        <strong style={{ flex: 1, fontSize: 13 }}>快捷键一览</strong>
        <button type="button" className="micro-btn" onClick={onClose}>
          关闭
        </button>
      </div>
      <div style={{ padding: 14, display: "grid", gridTemplateColumns: "1fr auto", rowGap: 8, columnGap: 14, fontSize: 12.5 }}>
        <span>上一轮 / 下一轮</span>
        <span>
          <span className="kbd">k</span> / <span className="kbd">j</span>
        </span>
        <span>上一条轨迹 / 下一条轨迹</span>
        <span>
          <span className="kbd">K</span> / <span className="kbd">J</span>
        </span>
        <span>展开或折叠当前轮思考/工具块</span>
        <span className="kbd">o</span>
        <span>给当前聚焦段落/轮次添加编码</span>
        <span className="kbd">c</span>
        <span>标记当前轨迹已看并切下一条</span>
        <span className="kbd">Space</span>
        <span>暂缓当前轨迹 (Defer)</span>
        <span className="kbd">f</span>
        <span>切换「随文边注（全文扫视）」模式</span>
        <span className="kbd">m</span>
        <span>打开/关闭 AI 建议层</span>
        <span className="kbd">a</span>
        <span>撤销最近一次标注或审校决定</span>
        <span className="kbd">u</span>
        <span>跨项目全文搜索</span>
        <span className="kbd">Ctrl+K</span>
      </div>
    </div>
  </div>
);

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
            工作文档与原件库 · {projectName}
          </strong>
          <button type="button" className="micro-btn" onClick={() => setEditingCfg((v) => !v)}>
            {editingCfg ? "收起设置" : "配置路径"}
          </button>
          <button type="button" className="micro-btn" onClick={() => void onRefresh()} disabled={loading}>
            {loading ? "读取中…" : "刷新"}
          </button>
          <button type="button" className="micro-btn" onClick={onClose}>
            关闭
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
              <span>项目工作文档（Markdown / 文本 / CSV 路径，写入 project.yaml fields.working_doc，外部代理可见）</span>
              <input
                className="flat-input"
                placeholder="例如 <private-workspace>/.../coding-memo.md（留空则解绑）"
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
              本项目默认导入时保留原始文件副本到 raw-library（跨 Win/Mac 同步）
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: "var(--fs-xs)", color: "var(--text-2)" }}>
              <span>自定义原件库路径（可选，类似 Zotero 数据目录；留空默认用 &lt;data-dir&gt;/raw-library）</span>
              <input
                className="flat-input"
                placeholder="留空使用默认 raw-library/"
                value={rawLibDir}
                onChange={(e) => setRawLibDir(e.target.value)}
              />
            </label>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
              <button type="submit" className="flat-btn primary" disabled={saving}>
                {saving ? "保存中…" : "保存项目配置"}
              </button>
            </div>
          </form>
        )}

        <div style={{ padding: 14, overflowY: "auto", flex: 1 }}>
          {!docState?.path ? (
            <div style={{ fontSize: "var(--fs-sm)", color: "var(--text-3)" }}>
              尚未挂接工作文档。点右上角「配置路径」关联你的 Markdown 编码笔记、方案表或研究备忘录（只读查看，继续在 Obsidian / VSCode 里编辑即可）。
            </div>
          ) : !docState.exists ? (
            <div style={{ fontSize: "var(--fs-sm)", color: "var(--c-red)" }}>
              未找到文件：<code>{docState.path}</code>
            </div>
          ) : (
            <>
              <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)", marginBottom: 8, fontFamily: "var(--font-mono)" }}>
                {docState.path} · {(docState.size_bytes / 1024).toFixed(1)} KB
                {docState.truncated ? "（已截断前 512 KB）" : ""}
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
          此处重叠 {items.length} 条批注，选择要聚焦的片段
        </span>
        <button type="button" className="micro-btn" onClick={onClose}>
          关闭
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
                「{excerpt}」
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 4, alignItems: "center" }}>
                {coding.code_ids.length === 0 ? (
                  <span className="uncoded-pill">未编码短注</span>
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
              ? "已审完会话出现新增轮次"
              : conflict.code === "HISTORY_DIVERGED"
                ? "原对话历史已分叉 / 回溯"
                : conflict.code === "TRASHED_DUPLICATE"
                  ? "回收站中已存在同一会话"
                  : "检测到多份相同来源会话"}
          </span>
          <button type="button" className="micro-btn" onClick={onClose}>
            取消
          </button>
        </div>

        <div style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ fontSize: "var(--fs-sm)", color: "var(--ink)", lineHeight: 1.55 }}>
            {conflict.code === "REVIEWED_APPEND_CONFIRM" && (
              <>
                该会话已标记为「已看」，原文件新增了{" "}
                <strong>{String(conflict.details.added_blocks ?? "若干")}</strong> 个片段。请选择处理方式：
              </>
            )}
            {conflict.code === "HISTORY_DIVERGED" && (
              <>
                原对话从第{" "}
                <strong>
                  {String(
                    (conflict.details.first_divergence as { block_index?: number } | undefined)
                      ?.block_index ?? "?",
                  )}
                </strong>{" "}
                个片段起发生回溯、编辑或压缩，直接追加会破坏既有锚点。可另存为分叉新会话以保留原标注。
              </>
            )}
            {conflict.code === "TRASHED_DUPLICATE" && (
              <>
                同一原始会话正位于回收站（含{" "}
                <strong>{String(conflict.details.coding_count ?? 0)}</strong> 条历史标注）。你想恢复旧记录并检查新轮，还是当作全新会话重导？
              </>
            )}
            {conflict.code === "AMBIGUOUS_IMPORT_TARGET" && (
              <>项目中存在多份来自同一原始文件的会话副本，请选择要更新哪一份：</>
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
                原地追加新轮，并切回「审阅中」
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
                另存为新会话副本（不动已审完版本）
              </button>
              <button type="button" className="flat-btn" disabled={busy} onClick={onClose}>
                跳过本次更新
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
                分叉新版并迁移已有编码（自动快照备份）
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
                作为空白新副本另存（原版本与编码保持不动）
              </button>
              <button type="button" className="flat-btn" disabled={busy} onClick={onClose}>
                跳过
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
                恢复回收站旧记录（保留历史标注与防复活记录）
              </button>
              <button
                type="button"
                className="flat-btn"
                disabled={busy}
                data-testid="conflict-import-new-from-trash"
                onClick={() => void onResolve({ trashed_policy: "import_new" })}
              >
                当作全新会话重导（不继承旧标注）
              </button>
              <button type="button" className="flat-btn" disabled={busy} onClick={onClose}>
                取消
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
                    {cand.title} ({cand.block_count} 块 · {cand.review_state})
                  </span>
                  <span style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>更新此份</span>
                </button>
              ))}
              <button
                type="button"
                className="flat-btn"
                disabled={busy}
                onClick={() => void onResolve({ as_new: true })}
              >
                另建全新独立副本
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

/* ==================== 10. HIGHLIGHT CLICK ACTION BAR (v0.2.1) ==================== */

interface HighlightActionPopoverProps {
  rect: DOMRect;
  quotation: AnchoredQuotationDto;
  coding: Coding;
  codeMap: Map<string, CodeNode>;
  onClose: () => void;
  onEditCodes: () => void;
  onStartTrim?: () => void;
  onInsertIntoMemo?: () => void;
  onDelete: () => Promise<void>;
}

export const HighlightActionPopover: React.FC<HighlightActionPopoverProps> = ({
  rect,
  quotation,
  coding,
  codeMap,
  onClose,
  onEditCodes,
  onStartTrim,
  onInsertIntoMemo,
  onDelete,
}) => {
  const left = Math.max(12, Math.min(window.innerWidth - 520, rect.left));
  const top = rect.top > 56 ? rect.top - 42 : rect.bottom + 8;
  const codeNames = coding.code_ids
    .map((id) => codeMap.get(id)?.name)
    .filter((n): n is string => Boolean(n));

  return (
    <div
      className="sel-bar highlight-action-bar"
      data-testid="highlight-action-popover"
      style={{ left, top }}
      onClick={(e) => e.stopPropagation()}
    >
      {codeNames.length > 0 && (
        <span
          style={{
            fontSize: 11,
            opacity: 0.85,
            maxWidth: 110,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            padding: "0 4px",
          }}
          title={codeNames.join(" · ")}
        >
          {codeNames[0]}
          {codeNames.length > 1 ? ` +${codeNames.length - 1}` : ""}
        </span>
      )}
      <EvidenceActions quote={quotation} coding={coding} />
      <button
        type="button"
        data-testid="hl-action-edit-codes"
        onClick={() => {
          onClose();
          onEditCodes();
        }}
      >
        {coding.code_ids.length === 0 ? "添加编码" : "改编码 / Memo"}
      </button>
      {onInsertIntoMemo && (
        <button
          type="button"
          data-testid="hl-action-memo"
          onClick={() => {
            onClose();
            onInsertIntoMemo();
          }}
        >
          插入 Memo
        </button>
      )}
      <button
        type="button"
        data-testid="hl-action-delete"
        style={{ color: "#f6b8b3" }}
        onClick={() => {
          onClose();
          void onDelete();
        }}
      >
        删除
      </button>
    </div>
  );
};
