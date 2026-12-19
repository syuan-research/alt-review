import { useI18n } from "../i18n/index.js";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import type {
  AnalyticalMemo,
  CodeExemplar,
  CodeJudgeSliceDto,
  CodeNode,
  Quotation,
  SourceListItemDto,
} from "@alt-review/core";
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

const ROLE_SECTIONS: Array<{ role: CodeExemplar["role"]; labelKey: "k0361" | "k0363" | "k0365"; hintKey: "k0362" | "k0364" | "k0366" }> = [
  { role: "typical", labelKey: "k0361", hintKey: "k0362" },
  { role: "atypical", labelKey: "k0363", hintKey: "k0364" },
  { role: "close_but_no", labelKey: "k0365", hintKey: "k0366" },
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
  const { t: __t } = useI18n();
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
      onToast(err instanceof Error ? err.message : __t("k0367"), true);
    }
  };

  const handleCopyJudgeJson = async () => {
    if (!judgeSlice) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(judgeSlice, null, 2));
      onToast(__t("k0368"));
    } catch {
      onToast(__t("k0369"), true);
    }
  };

  const handleDeleteExemplar = async (exemplarId: string) => {
    await api.deleteExemplar(projectSlug, exemplarId);
    await loadDetail();
    await onDataMutated();
    onToast(__t("k0370"));
  };

  const handleCreateCodeMemo = async () => {
    const created = await api.createMemo(projectSlug, {
      title: __t("k0371", { v0: code.name }),
      scope: "code",
      code_id: code.code_id,
      markdown: __t("k0372", { v0: code.definition || __t("k0373") }),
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
              {__t("k0374")}
            </button>
            <button type="button" className="flat-btn" onClick={onBack}>
              {__t("k0375")}
            </button>
          </div>
        </div>

        {/* Code Memo & Formal Definition */}
        <div className="code-detail-card">
          <div style={{ fontSize: "var(--fs-xs)", fontWeight: 600, color: "var(--text-3)" }}>
            Code Memo
          </div>
          <div style={{ fontSize: "var(--fs-sm)", color: "var(--ink)", lineHeight: 1.55, whiteSpace: "pre-wrap" }}>
            {code.memo?.trim() || __t("k0376")}
          </div>
          <div style={{ fontSize: "var(--fs-xs)", fontWeight: 600, color: "var(--text-3)", marginTop: 8 }}>
            {__t("k0377")}
          </div>
          <div style={{ fontSize: "var(--fs-sm)", color: "var(--text-2)", lineHeight: 1.55, whiteSpace: "pre-wrap" }}>
            {code.definition?.trim() || __t("k0378")}
          </div>
        </div>

        {/* Judge Slice Export Preview + Imbalance Warnings */}
        {judgeSlice && (
          <div className="code-detail-card" data-testid="judge-slice-preview">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong style={{ fontSize: "var(--fs-sm)" }}>
                {__t("k0379")} {judgeSlice.samples.typical.length} {__t("k0380")}{" "}
                {judgeSlice.samples.atypical.length} {__t("k0381")} {judgeSlice.samples.close_but_no.length}
              </strong>
              <button type="button" className="flat-btn" onClick={() => void handleCopyJudgeJson()}>
                {__t("k0382")}
              </button>
            </div>
            {judgeSlice.warnings.length > 0 && (
              <div className="judge-warn-box" data-testid="judge-imbalance-warning">
                {judgeSlice.warnings.map((w, idx) => (
                  <div key={idx}>
                    {w.code === "MISSING_CLOSE_BUT_NO"
                      ? __t("k0383")
                      : __t("k0384")}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Single-Code Key Cases (Typical / Atypical / Close-but-no) */}
        <div className="code-detail-card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <strong style={{ fontSize: "var(--fs-sm)" }}>{__t("k0385")}{exemplars.length})</strong>
            <span style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>
              {__t("k0386")}
            </span>
          </div>

          {loading ? (
            <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>{__t("k0336")}</div>
          ) : (
            ROLE_SECTIONS.map((sec) => {
              const list = exemplars.filter((e) => e.role === sec.role);
              return (
                <div key={sec.role} data-testid={`exemplar-section-${sec.role}`}>
                  <div className="sheet-section-label">
                    <span>
                      <span className={`role-badge ${sec.role}`}>{__t(sec.labelKey)}</span> ({list.length})
                    </span>
                    <span style={{ fontWeight: 400, color: "var(--text-3)" }}>{__t(sec.hintKey)}</span>
                  </div>
                  {list.length === 0 ? (
                    <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)", padding: "4px 0" }}>
                      {__t("k0387")}
                    </div>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      {list.map((ex) => {
                        const q = quotations.get(ex.quotation_id);
                        const excerpt =
                          q?.target.kind === "pdf_region" ? `PDF p.${q.target.page_number} · ${q.target.excerpt || __t("k0307")}`
                          : q?.target.kind === "text_span"
                            ? __t("k1305", { v0: q.target.exact })
                            : q?.target.kind === "multi_span"
                              ? __t("k1305", { v0: q.target.segments.map((s) => s.exact).join(" … ") })
                              : q?.target.kind === "whole_source"
                                ? __t("k0388")
                                : q?.target.kind === "block_range"
                                  ? __t("k0389")
                                  : __t("k0390");
                        return (
                          <div key={ex.exemplar_id} className="trash-row">
                            <div style={{ fontSize: "var(--fs-sm)", color: "var(--ink)" }}>{excerpt}</div>
                            {ex.rationale && (
                              <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-2)" }}>
                                {__t("k0391")}{ex.rationale}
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
                                  {__t("k0392")}
                                </button>
                                <button
                                  type="button"
                                  className="micro-btn"
                                  onClick={() => void handleDeleteExemplar(ex.exemplar_id)}
                                >
                                  {__t("k0393")}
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
              {__t("k0394")}
            </button>
          </div>
          {codeMemos.length === 0 ? (
            <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>
              {__t("k0395")}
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
                <span className="meta">{__t("k0396")}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
