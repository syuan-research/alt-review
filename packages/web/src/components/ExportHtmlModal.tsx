import React, { useEffect, useState } from "react";
import type { CodeNode } from "@tracecraft/core";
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
      const filename = `${projectSlug}-tracecraft.html`;
      const blob = new Blob([html], { type: "text/html;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onToast(`已下载到浏览器默认「下载」文件夹：${filename}（单向只读，双击即可离线打开）`);
      onClose();
    } catch (err) {
      onToast(`导出失败：${err instanceof Error ? err.message : String(err)}`, true);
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
          <strong style={{ flex: 1, fontSize: "var(--fs-base)" }}>导出只读离线网页（.html）</strong>
          <button type="button" className="micro-btn" onClick={onClose}>
            关闭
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
            将当前项目的轨迹、编码、Memo 与代表案例打包成一个<strong>零依赖的单文件只读 HTML</strong>，
            适合断网双击查阅或发给合作者。<strong>不会写回项目</strong>，每次导出都会按当前状态生成一份独立副本。
          </div>

          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: "var(--fs-xs)", color: "var(--text-2)" }}>
            <span>页面标题</span>
            <input
              className="flat-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={projectName}
            />
          </label>

          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: "var(--fs-xs)", color: "var(--text-2)" }}>
            <span>导出范围（按编码筛选，自动含子编码）</span>
            <select
              className="flat-select"
              value={selectedCodeId}
              onChange={(e) => setSelectedCodeId(e.target.value)}
            >
              <option value="">全部活跃轨迹与编码</option>
              {activeCodes.map((c) => (
                <option key={c.code_id} value={c.code_id}>
                  仅含编码：{c.name}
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
              包含分析 Memo 与引用跳转
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 5, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={includeExemplars}
                onChange={(e) => setIncludeExemplars(e.target.checked)}
              />
              包含代表案例（Key Cases）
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
            新标签页预览
          </button>
          <button
            type="button"
            className="flat-btn primary"
            data-testid="export-html-download-btn"
            disabled={downloading}
            onClick={() => void handleDownload()}
          >
            {downloading ? "生成中…" : "下载 .html 文件"}
          </button>
        </div>
      </div>
    </div>
  );
};
