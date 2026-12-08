import React, { useMemo, useState } from "react";
import type { CodeNode, Coding, EvalMethod } from "@tracecraft/core";
import { MUTED_CODE_COLORS } from "../utils.js";
import { ResizableRail } from "./ResizableRail.js";

interface LeftCodeTreeProps {
  folded: boolean;
  onFoldChange: (folded: boolean) => void;
  width: number;
  onWidthChange: (w: number) => void;
  codes: CodeNode[];
  codings: Coding[];
  activeFilterCodeId: string | null;
  onToggleFilterCode: (codeId: string | null) => void;
  onApplyCodeToFocused: (codeId: string) => void;
  onAddCode: (payload: {
    name: string;
    parent_id?: string | null;
    color?: string;
    definition?: string;
    templates?: string[];
    eval_method?: EvalMethod | null;
  }) => Promise<void>;
  onPatchCode: (
    codeId: string,
    payload: {
      name?: string;
      color?: string;
      definition?: string;
      templates?: string[];
      eval_method?: EvalMethod | null;
      needs_review?: boolean;
    },
  ) => Promise<void>;
  onMergeCodes: (fromCodeId: string, toCodeId: string) => Promise<void>;
  onSplitCode: (sourceCodeId: string, newNames: string[], asChildren: boolean) => Promise<void>;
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
    folded,
    onFoldChange,
    width,
    onWidthChange,
    codes,
    codings,
    activeFilterCodeId,
    onToggleFilterCode,
    onApplyCodeToFocused,
    onAddCode,
    onPatchCode,
    onMergeCodes,
    onSplitCode,
  }) => {
    const [q, setQ] = useState("");
    const [showNew, setShowNew] = useState(false);
    const [newName, setNewName] = useState("");
    const [newParent, setNewParent] = useState<string>("");
    const [newColor, setNewColor] = useState(MUTED_CODE_COLORS[0]);
    const [newDef, setNewDef] = useState("");
    const [newTpls, setNewTpls] = useState("");

    const [editingId, setEditingId] = useState<string | null>(null);
    const [editName, setEditName] = useState("");
    const [editDef, setEditDef] = useState("");
    const [editTpls, setEditTpls] = useState("");
    const [editColor, setEditColor] = useState(MUTED_CODE_COLORS[0]);
    const [editMode, setEditMode] = useState<"edit" | "split" | "merge">("edit");
    const [splitNames, setSplitNames] = useState("");
    const [splitAsChildren, setSplitAsChildren] = useState(true);
    const [mergeTargetId, setMergeTargetId] = useState("");

    const [hoverTip, setHoverTip] = useState<{ code: CodeNode; x: number; y: number } | null>(null);

    const activeCodes = useMemo(() => codes.filter((c) => !c.merged_into), [codes]);
    const rows = useMemo(() => {
      const flat = flattenCodeTree(codes);
      if (!q.trim()) return flat;
      const needle = q.trim().toLowerCase();
      return flat.filter(
        ({ node }) =>
          node.name.toLowerCase().includes(needle) ||
          node.definition.toLowerCase().includes(needle),
      );
    }, [codes, q]);

    const countByCode = useMemo(() => {
      const counts = new Map<string, number>();
      for (const c of codings) {
        for (const id of c.code_ids) {
          counts.set(id, (counts.get(id) ?? 0) + 1);
        }
      }
      return counts;
    }, [codings]);

    const openEditor = (code: CodeNode) => {
      if (editingId === code.code_id) {
        setEditingId(null);
        return;
      }
      setEditingId(code.code_id);
      setEditMode("edit");
      setEditName(code.name);
      setEditDef(code.definition);
      setEditTpls((code.templates ?? []).join(" / "));
      setEditColor(code.color || MUTED_CODE_COLORS[0]);
      setSplitNames("");
      const firstOther = activeCodes.find((c) => c.code_id !== code.code_id);
      setMergeTargetId(firstOther?.code_id ?? "");
    };

    const submitNewCode = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!newName.trim()) return;
      const templates = newTpls
        .split(/[\/\n,，]/)
        .map((s) => s.trim())
        .filter(Boolean);
      await onAddCode({
        name: newName.trim(),
        parent_id: newParent || null,
        color: newColor,
        definition: newDef.trim(),
        templates,
      });
      setNewName("");
      setNewDef("");
      setNewTpls("");
      setNewParent("");
      setShowNew(false);
    };

    const submitEdit = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!editingId) return;
      if (editMode === "edit") {
        const templates = editTpls
          .split(/[\/\n,，]/)
          .map((s) => s.trim())
          .filter(Boolean);
        await onPatchCode(editingId, {
          name: editName.trim() || undefined,
          definition: editDef.trim(),
          templates,
          color: editColor,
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
        foldLabel="编码树"
        testId="left-col-2"
      >
        <section className="mod" style={{ flex: 1 }}>
          <div className="mod-head">
            <div className="mod-head-l">
              <span>编码树</span>
              <span className="mod-cnt">{activeCodes.length}</span>
            </div>
            <div className="mod-ops">
              {activeFilterCodeId && (
                <button
                  type="button"
                  className="micro-btn"
                  onClick={() => onToggleFilterCode(null)}
                  title="清除编码过滤"
                >
                  清除过滤
                </button>
              )}
              <button
                type="button"
                className="micro-btn"
                onClick={() => setShowNew((v) => !v)}
                data-testid="new-code-btn"
              >
                + 新建
              </button>
            </div>
          </div>

          <div className="mod-body">
            <div className="flat-bar">
              <input
                className="flat-input"
                placeholder="搜编码或定义…"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </div>

            {showNew && (
              <form className="inline-panel-box" onSubmit={submitNewCode} data-testid="new-code-form">
                <input
                  className="flat-input"
                  placeholder="编码名称"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  autoFocus
                />
                <select
                  className="flat-select"
                  value={newParent}
                  onChange={(e) => setNewParent(e.target.value)}
                >
                  <option value="">顶层编码（无父级）</option>
                  {activeCodes.map((c) => (
                    <option key={c.code_id} value={c.code_id}>
                      父级：{c.name}
                    </option>
                  ))}
                </select>
                <input
                  className="flat-input"
                  placeholder="判据释义（悬停可见）"
                  value={newDef}
                  onChange={(e) => setNewDef(e.target.value)}
                />
                <input
                  className="flat-input"
                  placeholder="常用批注短语，用 / 分隔"
                  value={newTpls}
                  onChange={(e) => setNewTpls(e.target.value)}
                />
                <div className="color-swatches">
                  {MUTED_CODE_COLORS.map((col) => (
                    <button
                      key={col}
                      type="button"
                      className={`color-swatch${newColor === col ? " active" : ""}`}
                      style={{ background: col }}
                      onClick={() => setNewColor(col)}
                      aria-label={`颜色 ${col}`}
                    />
                  ))}
                </div>
                <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
                  <button type="button" className="flat-btn" onClick={() => setShowNew(false)}>
                    取消
                  </button>
                  <button type="submit" className="flat-btn primary" disabled={!newName.trim()}>
                    保存
                  </button>
                </div>
              </form>
            )}

            {rows.length === 0 ? (
              <div style={{ padding: "10px 12px", fontSize: 12, color: "var(--text-3)" }}>
                暂无编码，点右上角「+ 新建」开始建立编码本。
              </div>
            ) : (
              rows.map(({ node, depth }) => {
                const count = countByCode.get(node.code_id) ?? 0;
                const isActive = activeFilterCodeId === node.code_id;
                return (
                  <React.Fragment key={node.code_id}>
                    <div
                      className={`f-row${isActive ? " active" : ""}`}
                      style={{ paddingLeft: 10 + depth * 14 }}
                      onClick={() =>
                        onToggleFilterCode(isActive ? null : node.code_id)
                      }
                      onMouseEnter={(e) => {
                        if (node.definition || node.templates.length > 0) {
                          const rect = e.currentTarget.getBoundingClientRect();
                          setHoverTip({ code: node, x: rect.right + 8, y: rect.top });
                        }
                      }}
                      onMouseLeave={() => setHoverTip(null)}
                    >
                      {Array.from({ length: depth }).map((_, i) => (
                        <span
                          key={i}
                          className="tree-guide"
                          style={{ left: 13 + i * 14 }}
                        />
                      ))}
                      <span
                        className="code-dot"
                        style={{ background: node.color || "var(--steel)" }}
                      />
                      <span className="lbl">{node.name}</span>
                      {node.needs_review && (
                        <span
                          style={{
                            fontSize: 10,
                            color: "var(--c-ochre)",
                            background: "rgba(168,122,40,0.12)",
                            padding: "0 4px",
                            borderRadius: 3,
                            flexShrink: 0,
                          }}
                          title="拆分后待复核"
                        >
                          复核
                        </span>
                      )}
                      <span className="meta hide-hover">{count > 0 ? count : ""}</span>
                      <span className="hover-ops" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          className="micro-btn"
                          onClick={() => onApplyCodeToFocused(node.code_id)}
                          title="直接贴到当前聚焦轮次"
                        >
                          +贴
                        </button>
                        <button
                          type="button"
                          className="micro-btn"
                          onClick={() => openEditor(node)}
                          title="编辑定义 / 模板 / 拆分 / 合并"
                        >
                          编
                        </button>
                      </span>
                    </div>

                    {editingId === node.code_id && (
                      <form className="inline-panel-box" onSubmit={submitEdit}>
                        <div style={{ display: "flex", gap: 3 }}>
                          {(
                            [
                              ["edit", "编辑"],
                              ["split", "拆分"],
                              ["merge", "合并"],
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
                              已复核✓
                            </button>
                          )}
                        </div>

                        {editMode === "edit" && (
                          <>
                            <input
                              className="flat-input"
                              value={editName}
                              onChange={(e) => setEditName(e.target.value)}
                              placeholder="编码名"
                            />
                            <textarea
                              className="flat-input"
                              style={{ height: 50, padding: "4px 6px", resize: "vertical" }}
                              value={editDef}
                              onChange={(e) => setEditDef(e.target.value)}
                              placeholder="判据释义"
                            />
                            <input
                              className="flat-input"
                              value={editTpls}
                              onChange={(e) => setEditTpls(e.target.value)}
                              placeholder="批注模板，用 / 分隔"
                            />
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
                            </div>
                          </>
                        )}

                        {editMode === "split" && (
                          <>
                            <input
                              className="flat-input"
                              value={splitNames}
                              onChange={(e) => setSplitNames(e.target.value)}
                              placeholder="新编码名，用 / 或逗号分隔"
                            />
                            <label style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 11, color: "var(--text-2)" }}>
                              <input
                                type="checkbox"
                                checked={splitAsChildren}
                                onChange={(e) => setSplitAsChildren(e.target.checked)}
                              />
                              作为子编码（并标记原编码待复核）
                            </label>
                          </>
                        )}

                        {editMode === "merge" && (
                          <select
                            className="flat-select"
                            value={mergeTargetId}
                            onChange={(e) => setMergeTargetId(e.target.value)}
                          >
                            {activeCodes
                              .filter((c) => c.code_id !== node.code_id)
                              .map((c) => (
                                <option key={c.code_id} value={c.code_id}>
                                  合并入：{c.name}
                                </option>
                              ))}
                          </select>
                        )}

                        <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
                          <button type="button" className="flat-btn" onClick={() => setEditingId(null)}>
                            取消
                          </button>
                          <button type="submit" className="flat-btn primary">
                            确定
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
            {hoverTip.code.definition && (
              <div style={{ color: "var(--text-2)", lineHeight: 1.5 }}>{hoverTip.code.definition}</div>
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
      </ResizableRail>
    );
  },
);

LeftCodeTree.displayName = "LeftCodeTree";
