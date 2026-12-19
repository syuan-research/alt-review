import { useI18n } from "../i18n/index.js";
import React, { useEffect, useMemo, useRef, useState } from "react";
import type { CodeNode, QdpxExportReport, SourceListItemDto } from "@alt-review/core";
import { api } from "../api.js";

interface ExportQdpxModalProps {
  projectSlug: string;
  projectName: string;
  sources: SourceListItemDto[];
  codes: CodeNode[];
  onClose: () => void;
  onToast: (msg: string, isError?: boolean) => void;
}

export const ExportQdpxModal: React.FC<ExportQdpxModalProps> = ({
  projectSlug,
  projectName,
  sources,
  codes,
  onClose,
  onToast,
}) => {
  const { t: __t } = useI18n();
  const [selectedSourceId, setSelectedSourceId] = useState("");
  const [selectedCodeId, setSelectedCodeId] = useState("");
  const [lineEndings, setLineEndings] = useState<"lf" | "crlf">("lf");
  const [report, setReport] = useState<QdpxExportReport | null>(null);
  const [loadingReport, setLoadingReport] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const seqRef = useRef(0);

  const activeCodes = useMemo(() => codes.filter((c) => !c.merged_into), [codes]);
  const sourceTitleById = useMemo(
    () => new Map(sources.map((s) => [s.source_id, s.title])),
    [sources],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const exportOpts = useMemo(
    () => ({
      source_ids: selectedSourceId ? [selectedSourceId] : undefined,
      code_ids: selectedCodeId ? [selectedCodeId] : undefined,
      line_endings: lineEndings,
    }),
    [selectedSourceId, selectedCodeId, lineEndings],
  );

  useEffect(() => {
    const seq = ++seqRef.current;
    setLoadingReport(true);
    setReportError(null);
    api
      .previewQdpxReport(projectSlug, exportOpts)
      .then((res) => {
        if (seq !== seqRef.current) return;
        setReport(res);
      })
      .catch((err) => {
        if (seq !== seqRef.current) return;
        setReport(null);
        setReportError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (seq === seqRef.current) setLoadingReport(false);
      });
  }, [projectSlug, exportOpts]);

  const handleDownload = async () => {
    if (downloading || reportError) return;
    setDownloading(true);
    try {
      const blob = await api.exportQdpxBlob(projectSlug, exportOpts);
      const filename = `${projectSlug}.qdpx`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onToast(__t("k0593", { v0: filename }));
      onClose();
    } catch (err) {
      onToast(__t("k0578", { v0: err instanceof Error ? err.message : String(err) }), true);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="modal-bg" onClick={onClose} data-testid="export-qdpx-modal">
      <div
        className="modal-card"
        style={{ width: 540, maxWidth: "94vw", maxHeight: "86vh", display: "flex", flexDirection: "column" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="m-head">
          <strong style={{ flex: 1, fontSize: "var(--fs-base)" }}>
            {__t("k0594")} {projectName}
          </strong>
          <button type="button" className="micro-btn" onClick={onClose}>
            {__t("k0312")}
          </button>
        </div>

        <div
          style={{
            padding: "12px 14px",
            display: "flex",
            flexDirection: "column",
            gap: 10,
            fontSize: "var(--fs-sm)",
            overflowY: "auto",
          }}
        >
          <div
            style={{
              padding: "8px 10px",
              borderRadius: 0,
              background: "var(--canvas)",
              border: "1px solid var(--hairline-soft)",
              fontSize: "var(--fs-xs)",
              color: "var(--text-2)",
              lineHeight: 1.55,
            }}
          >
            {__t("k0595")} <code>.qdpx</code> {__t("k0596")}
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: "var(--fs-xs)", color: "var(--text-2)" }}>
              <span>{__t("k0597")}</span>
              <select
                className="flat-select"
                data-testid="export-qdpx-source-select"
                value={selectedSourceId}
                onChange={(e) => setSelectedSourceId(e.target.value)}
              >
                <option value="">{__t("k0598")}{sources.length}{__t("k1307")}</option>
                {sources.map((s) => (
                  <option key={s.source_id} value={s.source_id}>
                    {s.title}
                  </option>
                ))}
              </select>
            </label>

            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: "var(--fs-xs)", color: "var(--text-2)" }}>
              <span>{__t("k0599")}</span>
              <select
                className="flat-select"
                data-testid="export-qdpx-code-select"
                value={selectedCodeId}
                onChange={(e) => setSelectedCodeId(e.target.value)}
              >
                <option value="">{__t("k0600")}{activeCodes.length}{__t("k1307")}</option>
                {activeCodes.map((c) => (
                  <option key={c.code_id} value={c.code_id}>
                    {__t("k0588")}{c.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: "var(--fs-xs)", color: "var(--text-2)" }}>
            <span>{__t("k0601")}</span>
            <select
              className="flat-select"
              data-testid="export-qdpx-line-endings"
              value={lineEndings}
              onChange={(e) => setLineEndings(e.target.value === "crlf" ? "crlf" : "lf")}
            >
              <option value="lf">{__t("k0602")}</option>
              <option value="crlf">{__t("k0603")}</option>
            </select>
          </label>

          {loadingReport && (
            <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>{__t("k0604")}</div>
          )}

          {reportError && (
            <div
              data-testid="export-qdpx-error"
              style={{
                padding: "7px 9px",
                background: "rgba(180,62,46,0.08)",
                border: "1px solid rgba(180,62,46,0.3)",
                color: "var(--c-red)",
                fontSize: "var(--fs-xs)",
              }}
            >
              {reportError}
            </div>
          )}

          {report && !reportError && (
            <div
              data-testid="export-qdpx-report"
              style={{
                padding: "9px 10px",
                background: "var(--panel-soft)",
                border: "1px solid var(--hairline-soft)",
                display: "flex",
                flexDirection: "column",
                gap: 7,
                fontSize: "var(--fs-xs)",
                lineHeight: 1.5,
              }}
            >
              <div style={{ fontWeight: 600, color: "var(--text-1)" }}>{__t("k0605")}</div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                <div style={{ padding: "6px 8px", background: "var(--surface)", border: "1px solid var(--hairline-soft)" }}>
                  <div style={{ color: "var(--text-3)", marginBottom: 2 }}>{__t("k0606")}</div>
                  <div>
                    {__t("k0354")} <strong>{report.source_count}</strong> {__t("k0607")} <strong>{report.code_count}</strong>
                  </div>
                  <div>
                    {__t("k0608")} <strong>{report.quotation_count}</strong> {__t("k0609")} <strong>{report.coding_count}</strong> · Memo{" "}
                    <strong>{report.memo_count}</strong>
                  </div>
                </div>
                <div style={{ padding: "6px 8px", background: "var(--surface)", border: "1px solid var(--hairline-soft)" }}>
                  <div style={{ color: "var(--text-3)", marginBottom: 2 }}>{__t("k0610")}</div>
                  <div>
                    Selection <strong>{report.selection_count}</strong> · Coding{" "}
                    <strong>{report.exported_coding_count}</strong>
                  </div>
                  <div>
                    Note <strong>{report.note_count}</strong>{__t("k0611")} {report.complete.length}{__t("k1307")}
                  </div>
                </div>
              </div>

              {(report.split_multi_span.length > 0 ||
                report.partial.length > 0 ||
                report.unexported.length > 0 ||
                report.memo_relinked.length > 0) && (
                <div
                  style={{
                    padding: "6px 8px",
                    background: "rgba(168,122,40,0.08)",
                    border: "1px solid rgba(168,122,40,0.28)",
                    color: "var(--text-2)",
                  }}
                >
                  {report.split_multi_span.length > 0 && (
                    <div>
                      {__t("k0612")}<strong>{report.split_multi_span.length}</strong> {__t("k0613")}
                    </div>
                  )}
                  {report.partial.length > 0 && (
                    <div>
                      {__t("k0614")}<strong>{report.partial.length}</strong> {__t("k0613")}
                    </div>
                  )}
                  {report.unexported.length > 0 && (
                    <div>
                      {__t("k0615")}<strong>{report.unexported.length}</strong> {__t("k0613")}
                    </div>
                  )}
                  {report.memo_relinked.length > 0 && (
                    <div>
                      {__t("k0616")}<strong>{report.memo_relinked.length}</strong> {__t("k0613")}
                    </div>
                  )}
                </div>
              )}

              {report.source_warnings.length > 0 && (
                <div
                  style={{
                    padding: "6px 8px",
                    background: "rgba(180,62,46,0.07)",
                    border: "1px solid rgba(180,62,46,0.25)",
                    color: "var(--text-2)",
                  }}
                >
                  <div style={{ fontWeight: 600, color: "var(--c-red)", marginBottom: 2 }}>{__t("k0617")}</div>
                  {report.source_warnings.map((w, idx) => (
                    <div key={`${w.source_id}-${idx}`}>
                      {sourceTitleById.get(w.source_id) ?? w.source_id}{__t("k1308")}
                      {w.reason === "original_version_mismatch"
                        ? __t("k0618")
                        : __t("k0619")}
                    </div>
                  ))}
                </div>
              )}

              <div style={{ color: "var(--text-3)" }}>
                {__t("k0620")} {report.staging_count} · Key Cases {report.exemplar_count} {__t("k0621")}{" "}
                {report.merged_code_count} · Calibration {report.calibration_count}
              </div>
            </div>
          )}
        </div>

        <div
          style={{
            padding: "10px 14px",
            borderTop: "1px solid var(--hairline-soft)",
            background: "var(--panel-soft)",
            display: "flex",
            justifyContent: "flex-end",
            gap: 8,
          }}
        >
          <button type="button" className="flat-btn" onClick={onClose}>
            {__t("k0274")}
          </button>
          <button
            type="button"
            className="flat-btn primary"
            data-testid="export-qdpx-download-btn"
            disabled={downloading || loadingReport || Boolean(reportError)}
            onClick={() => void handleDownload()}
          >
            {downloading ? __t("k0622") : __t("k0623")}
          </button>
        </div>
      </div>
    </div>
  );
};
