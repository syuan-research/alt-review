import React, { useCallback, useEffect, useMemo, useState } from "react";
import type {
  AnalyticalMemo,
  CodeExemplar,
  CodeJudgeSliceDto,
  CodeNode,
  Quotation,
  SourceListItemDto,
} from "@tracecraft/core";
import { api } from "../api.js";

interface CodeDetailPanelProps {
  projectSlug: string;
  code: CodeNode;
  sources: SourceListItemDto[];
  dataVersion: number;
  onBack: () => void;
  onOpenMemo: (memoId: string) => void;
  onJumpToQuotation: (sourceId: string, quotationId: string) => void;
  onDataMutated: () => Promise<void>;
  onToast: (msg: string, isError?: boolean) => void;
}

const ROLE_SECTIONS: Array<{ role: CodeExemplar["role"]; label: string; hint: string }> = [
  { role: "typical", label: "典型正例 · Typical", hint: "最能代表本编码核心特征的标杆片段" },
  { role: "atypical", label: "非典型正例 · Atypical", hint: "形式特殊但仍属于本编码的多样性样本" },
  { role: "close_but_no", label: "边界反例 · Close-but-no", hint: "极易误判为本编码、实则不属于的边界对照" },
];

export const CodeDetailPanel: React.FC<CodeDetailPanelProps> = ({
  projectSlug,
  code,
  sources,
  dataVersion,
  onBack,
  onOpenMemo,
  onJumpToQuotation,
  onDataMutated,
  onToast,
}) => {
  const sourceMap = useMemo(() => new Map(sources.map((s) => [s.source_id, s])), [sources]);

  const [exemplars, setExemplars] = useState<CodeExemplar[]>([]);
  const [quotations, setQuotations] = useState<Map<string, Quotation>>(new Map());
  const [codeMemos, setCodeMemos] = useState<AnalyticalMemo[]>([]);
  const [judgeSlice, setJudgeSlice] = useState<CodeJudgeSliceDto | null>(null);
  const [loading, setLoading] = useState(true);

  const loadDetail = useCallback(async () => {
    setLoading(true);
    try {
      const [ann, memos] = await Promise.all([
        api.getProjectAnnotations(projectSlug),
        api.listMemos(projectSlug, { scope: "code", code_id: code.code_id }),
      ]);
      setExemplars(ann.exemplars.filter((e) => e.code_id === code.code_id));
      setQuotations(new Map(ann.quotations.map((q) => [q.quotation_id, q])));
      setCodeMemos(memos);
    } finally {
      setLoading(false);
    }
  }, [projectSlug, code.code_id]);

  useEffect(() => {
    void loadDetail();
    // Keep Judge slice preview fresh if it was already opened
    setJudgeSlice((prev) => {
      if (prev) {
        api
          .exportCodeJudgeSlice(projectSlug, code.code_id)
          .then(setJudgeSlice)
          .catch(() => setJudgeSlice(null));
      }
      return prev;
    });
  }, [loadDetail, dataVersion, projectSlug, code.code_id]);

  const handleExportJudgeSlice = async () => {
    try {
      const slice = await api.exportCodeJudgeSlice(projectSlug, code.code_id);
      setJudgeSlice(slice);
    } catch (err) {
      onToast(err instanceof Error ? err.message : "导出 Judge 切片失败", true);
    }
  };

  const handleCopyJudgeJson = async () => {
    if (!judgeSlice) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(judgeSlice, null, 2));
      onToast("已复制 Judge 切片 JSON");
    } catch {
      onToast("复制失败，请检查剪贴板权限", true);
    }
  };

  const handleDeleteExemplar = async (exemplarId: string) => {
    await api.deleteExemplar(projectSlug, exemplarId);
    await loadDetail();
    await onDataMutated();
    onToast("已移除代表案例");
  };

  const handleCreateCodeMemo = async () => {
    const created = await api.createMemo(projectSlug, {
      title: `${code.name} — 边界与演进 Memo`,
      scope: "code",
      code_id: code.code_id,
      markdown: `## 边界定义\n\n${code.definition || "（补充本编码边界与典型/反例区分）"}\n`,
    });
    await onDataMutated();
    onOpenMemo(created.memo_id);
  };

  return (
    <div className="code-detail-shell" data-testid="code-detail-panel">
      <div className="code-detail-inner">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span className="code-dot" style={{ width: 10, height: 10, background: code.color }} />
            <h2 style={{ margin: 0, fontSize: "var(--fs-xl)", color: "var(--ink)" }}>{code.name}</h2>
          </div>
          <div style={{ display: "flex", gap: 6 }}>
            <button
              type="button"
              className="flat-btn primary"
              data-testid="export-judge-slice-btn"
              onClick={() => void handleExportJudgeSlice()}
            >
              导出 Judge 代表切片
            </button>
            <button type="button" className="flat-btn" onClick={onBack}>
              返回阅读器
            </button>
          </div>
        </div>

        {/* Code Memo & Formal Definition */}
        <div className="code-detail-card">
          <div style={{ fontSize: "var(--fs-xs)", fontWeight: 600, color: "var(--text-3)" }}>
            Code Memo
          </div>
          <div style={{ fontSize: "var(--fs-sm)", color: "var(--ink)", lineHeight: 1.55, whiteSpace: "pre-wrap" }}>
            {code.memo?.trim() || "（暂无 Code Memo；可在编码树点击 ✎ 随时记录）"}
          </div>
          <div style={{ fontSize: "var(--fs-xs)", fontWeight: 600, color: "var(--text-3)", marginTop: 8 }}>
            正式定义 · Definition
          </div>
          <div style={{ fontSize: "var(--fs-sm)", color: "var(--text-2)", lineHeight: 1.55, whiteSpace: "pre-wrap" }}>
            {code.definition?.trim() || "（尚未定稿正式定义）"}
          </div>
        </div>

        {/* Judge Slice Export Preview + Imbalance Warnings */}
        {judgeSlice && (
          <div className="code-detail-card" data-testid="judge-slice-preview">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong style={{ fontSize: "var(--fs-sm)" }}>
                Judge 切片就绪：典型 {judgeSlice.samples.typical.length} · 非典型{" "}
                {judgeSlice.samples.atypical.length} · 边界反例 {judgeSlice.samples.close_but_no.length}
              </strong>
              <button type="button" className="flat-btn" onClick={() => void handleCopyJudgeJson()}>
                复制 JSON
              </button>
            </div>
            {judgeSlice.warnings.length > 0 && (
              <div className="judge-warn-box" data-testid="judge-imbalance-warning">
                {judgeSlice.warnings.map((w, idx) => (
                  <div key={idx}>
                    {w.code === "MISSING_CLOSE_BUT_NO"
                      ? "⚠ 分布告警：缺少「边界反例（close_but_no）」，Few-shot Judge 易出现高假阳性偏置。"
                      : "⚠ 分布告警：典型 / 非典型 / 边界反例比例严重失衡（≥ 4:1），建议补齐薄弱类别后再用于自动评分。"}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Single-Code Key Cases (Typical / Atypical / Close-but-no) */}
        <div className="code-detail-card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <strong style={{ fontSize: "var(--fs-sm)" }}>单 Code 代表案例 · Key Cases ({exemplars.length})</strong>
            <span style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>
              在阅读器右栏任意卡片点「☆ 案例」即可加入
            </span>
          </div>

          {loading ? (
            <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>加载中…</div>
          ) : (
            ROLE_SECTIONS.map((sec) => {
              const list = exemplars.filter((e) => e.role === sec.role);
              return (
                <div key={sec.role} data-testid={`exemplar-section-${sec.role}`}>
                  <div className="sheet-section-label">
                    <span>
                      <span className={`role-badge ${sec.role}`}>{sec.label}</span> ({list.length})
                    </span>
                    <span style={{ fontWeight: 400, color: "var(--text-3)" }}>{sec.hint}</span>
                  </div>
                  {list.length === 0 ? (
                    <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)", padding: "4px 0" }}>
                      暂无案例
                    </div>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      {list.map((ex) => {
                        const q = quotations.get(ex.quotation_id);
                        const excerpt =
                          q?.target.kind === "pdf_region" ? `PDF p.${q.target.page_number} · ${q.target.excerpt || "区域"}`
                          : q?.target.kind === "text_span"
                            ? `「${q.target.exact}」`
                            : q?.target.kind === "multi_span"
                              ? `「${q.target.segments.map((s) => s.exact).join(" … ")}」`
                              : q?.target.kind === "whole_source"
                                ? "【整篇/整条】"
                                : q?.target.kind === "block_range"
                                  ? "【轮次片段】"
                                  : "【标注片段】";
                        return (
                          <div key={ex.exemplar_id} className="trash-row">
                            <div style={{ fontSize: "var(--fs-sm)", color: "var(--ink)" }}>{excerpt}</div>
                            {ex.rationale && (
                              <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-2)" }}>
                                理由：{ex.rationale}
                              </div>
                            )}
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>
                              <span>{sourceMap.get(ex.source_id)?.title ?? ex.source_id}</span>
                              <div style={{ display: "flex", gap: 6 }}>
                                <button
                                  type="button"
                                  className="micro-btn"
                                  onClick={() => onJumpToQuotation(ex.source_id, ex.quotation_id)}
                                >
                                  跳原文
                                </button>
                                <button
                                  type="button"
                                  className="micro-btn"
                                  onClick={() => void handleDeleteExemplar(ex.exemplar_id)}
                                >
                                  移除
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Code-Level Analytical Memos */}
        <div className="code-detail-card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <strong style={{ fontSize: "var(--fs-sm)" }}>Code Memo ({codeMemos.length})</strong>
            <button
              type="button"
              className="micro-btn"
              data-testid="create-code-memo-btn"
              onClick={() => void handleCreateCodeMemo()}
            >
              + 新建 Code Memo
            </button>
          </div>
          {codeMemos.length === 0 ? (
            <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>
              尚未为该编码记录 Code Memo（可随时记录边界疑惑、演化过程，作为沉淀 Definition 的上游素材）。
            </div>
          ) : (
            codeMemos.map((m) => (
              <button
                key={m.memo_id}
                type="button"
                className="f-row"
                style={{ textAlign: "left" }}
                onClick={() => onOpenMemo(m.memo_id)}
              >
                <span className="lbl">{m.title}</span>
                <span className="meta">打开 →</span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
