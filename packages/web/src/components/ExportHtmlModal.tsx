import { useI18n } from "../i18n/index.js";
import React, { useEffect, useState } from "react";
import type { CodeNode } from "@alt-review/core";
import { api } from "../api.js";

interface ExportHtmlModalProps {
  projectSlug: string;
  projectName: string;
  codes: CodeNode[];
  onClose: () => void;
  onToast: (msg: string, isError?: boolean) => void;
}

export const ExportHtmlModal: React.FC<ExportHtmlModalProps> = ({
  projectSlug,
  projectName,
  codes,
  onClose,
  onToast,
}) => {
  const { t: __t } = useI18n();
  const [title, setTitle] = useState(projectName);
  const [selectedCodeId, setSelectedCodeId] = useState("");
  const [includeMemos, setIncludeMemos] = useState(true);
  const [includeExemplars, setIncludeExemplars] = useState(true);
  const [downloading, setDownloading] = useState(false);

  const activeCodes = codes.filter((c) => !c.merged_into);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const buildUrl = () =>
    api.exportProjectHtmlUrl(projectSlug, {
      codes: selectedCodeId ? [selectedCodeId] : undefined,
      include_memos: includeMemos,
      include_exemplars: includeExemplars,
      title: title.trim() || undefined,
    });

  const handlePreview = () => {
    window.open(buildUrl(), "_blank", "noopener,noreferrer");
  };

  const handleDownload = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      const res = await fetch(buildUrl());
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const html = await res.text();
      const filename = `${projectSlug}-alt-review.html`;
      const blob = new Blob([html], { type: "text/html;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onToast(__t("k0577", { v0: filename }));
      onClose();
    } catch (err) {
      onToast(__t("k0578", { v0: err instanceof Error ? err.message : String(err) }), true);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="modal-bg" onClick={onClose} data-testid="export-html-modal">
      <div
        className="modal-card"
        style={{ width: 480, maxWidth: "92vw" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="m-head">
          <strong style={{ flex: 1, fontSize: "var(--fs-base)" }}>{__t("k0579")}</strong>
          <button type="button" className="micro-btn" onClick={onClose}>
            {__t("k0312")}
          </button>
        </div>

        <div style={{ padding: "12px 14px", display: "flex", flexDirection: "column", gap: 10, fontSize: "var(--fs-sm)" }}>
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
            {__t("k0580")}<strong>{__t("k0581")}</strong>{__t("k0582")}<strong>{__t("k0583")}</strong>{__t("k0584")}
          </div>

          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: "var(--fs-xs)", color: "var(--text-2)" }}>
            <span>{__t("k0585")}</span>
            <input
              className="flat-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={projectName}
            />
          </label>

          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: "var(--fs-xs)", color: "var(--text-2)" }}>
            <span>{__t("k0586")}</span>
            <select
              className="flat-select"
              value={selectedCodeId}
              onChange={(e) => setSelectedCodeId(e.target.value)}
            >
              <option value="">{__t("k0587")}</option>
              {activeCodes.map((c) => (
                <option key={c.code_id} value={c.code_id}>
                  {__t("k0588")}{c.name}
                </option>
              ))}
            </select>
          </label>

          <div style={{ display: "flex", gap: 16, fontSize: "var(--fs-xs)", color: "var(--text-2)" }}>
            <label style={{ display: "flex", alignItems: "center", gap: 5, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={includeMemos}
                onChange={(e) => setIncludeMemos(e.target.checked)}
              />
              {__t("k0589")}
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 5, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={includeExemplars}
                onChange={(e) => setIncludeExemplars(e.target.checked)}
              />
              {__t("k0590")}
            </label>
          </div>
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
          <button
            type="button"
            className="flat-btn"
            data-testid="export-html-preview-btn"
            onClick={handlePreview}
          >
            {__t("k0591")}
          </button>
          <button
            type="button"
            className="flat-btn primary"
            data-testid="export-html-download-btn"
            disabled={downloading}
            onClick={() => void handleDownload()}
          >
            {downloading ? __t("k0266") : __t("k0592")}
          </button>
        </div>
      </div>
    </div>
  );
};
