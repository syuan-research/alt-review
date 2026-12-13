import React, { useEffect, useMemo, useRef, useState } from "react";
import type { CodeNode, QdcImportReport } from "@tracecraft/core";
import { api } from "../api.js";

type QdcField = "name" | "parent_id" | "is_codable" | "definition" | "color";

const FIELD_LABELS: Record<QdcField, string> = {
  name: "名称",
  parent_id: "父级",
  is_codable: "可编码性",
  definition: "Definition",
  color: "颜色",
};

interface ImportQdcModalProps {
  projectSlug: string;
  codes: CodeNode[];
  onClose: () => void;
  onImported: () => Promise<void>;
  onToast: (msg: string, isError?: boolean) => void;
}

export const ImportQdcModal: React.FC<ImportQdcModalProps> = ({
  projectSlug,
  codes,
  onClose,
  onImported,
  onToast,
}) => {
  const [xml, setXml] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [overwriteFields, setOverwriteFields] = useState<QdcField[]>([]);
  const [preview, setPreview] = useState<QdcImportReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [applying, setApplying] = useState(false);
  const seqRef = useRef(0);

  const codeMap = useMemo(() => new Map(codes.map((c) => [c.code_id, c])), [codes]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    if (!xml.trim()) {
      setPreview(null);
      setError(null);
      return;
    }
    const seq = ++seqRef.current;
    setLoadingPreview(true);
    setError(null);
    api
      .importQdc(projectSlug, {
        xml,
        dry_run: true,
        overwrite_fields: overwriteFields.length ? overwriteFields : undefined,
      })
      .then((res) => {
        if (seq !== seqRef.current) return;
        setPreview(res);
      })
      .catch((err) => {
        if (seq !== seqRef.current) return;
        setPreview(null);
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (seq === seqRef.current) setLoadingPreview(false);
      });
  }, [projectSlug, xml, overwriteFields]);

  const conflictFields = useMemo(() => {
    if (!preview) return [] as QdcField[];
    const set = new Set<QdcField>();
    for (const c of preview.conflicts) set.add(c.field);
    return Array.from(set);
  }, [preview]);

  const formatFieldVal = (field: QdcField, val: string | boolean | null) => {
    if (val === null || val === "") return "（空）";
    if (field === "is_codable") return val ? "可贴码" : "仅分类";
    if (field === "parent_id" && typeof val === "string") {
      return codeMap.get(val)?.name ?? val;
    }
    return String(val);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      setFileName(file.name);
      setOverwriteFields([]);
      setXml(text);
    } catch (err) {
      setError(err instanceof Error ? err.message : "读取文件失败");
    }
  };

  const toggleOverwrite = (field: QdcField) => {
    setOverwriteFields((prev) =>
      prev.includes(field) ? prev.filter((f) => f !== field) : [...prev, field],
    );
  };

  const handleConfirm = async () => {
    if (!xml.trim() || !preview || applying) return;
    setApplying(true);
    setError(null);
    try {
      const res = await api.importQdc(projectSlug, {
        xml,
        dry_run: false,
        overwrite_fields: overwriteFields.length ? overwriteFields : undefined,
      });
      await onImported();
      onToast(
        `编码本导入完成：新增 ${res.added} · 更新 ${res.updated} · 跳过 ${res.skipped}` +
          (res.omitted_sets_count > 0 ? `（省略 QDC Sets ${res.omitted_sets_count}）` : ""),
      );
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onToast(`导入编码本失败：${msg}`, true);
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="modal-bg" onClick={onClose} data-testid="import-qdc-modal">
      <div
        className="modal-card"
        style={{ width: 540, maxWidth: "94vw", maxHeight: "86vh", display: "flex", flexDirection: "column" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="m-head">
          <strong style={{ flex: 1, fontSize: "var(--fs-base)" }}>导入 REFI-QDA 编码本（.qdc）</strong>
          <button type="button" className="micro-btn" onClick={onClose}>
            关闭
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
            按 REFI GUID 合并编码树。<strong>默认不会覆盖本地已有非空字段</strong>，只新增编码并补填本地空字段；
            如存在差异，可先在下方查看再按需勾选允许覆写的字段。
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <label
              className="flat-btn"
              style={{ cursor: "pointer", display: "inline-flex", alignItems: "center" }}
            >
              选择 .qdc / .xml 文件…
              <input
                type="file"
                accept=".qdc,.xml,application/xml,text/xml"
                data-testid="import-qdc-file-input"
                style={{ display: "none" }}
                onChange={(e) => void handleFileChange(e)}
              />
            </label>
            <span style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>
              {fileName ? `已选：${fileName}` : "也可直接在下方粘贴 .qdc XML 内容"}
            </span>
          </div>

          <textarea
            className="flat-input"
            data-testid="import-qdc-xml-input"
            style={{ height: 84, padding: "6px 8px", fontFamily: "var(--font-mono)", fontSize: 11, resize: "vertical" }}
            placeholder='粘贴 <?xml version="1.0"?> <CodeBook xmlns="urn:QDA-XML:codebook:1.0">…'
            value={xml}
            onChange={(e) => {
              setFileName(null);
              setXml(e.target.value);
            }}
          />

          {loadingPreview && (
            <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>正在预检编码本差异…</div>
          )}

          {error && (
            <div
              data-testid="import-qdc-error"
              style={{
                padding: "7px 9px",
                background: "rgba(180,62,46,0.08)",
                border: "1px solid rgba(180,62,46,0.3)",
                color: "var(--c-red)",
                fontSize: "var(--fs-xs)",
              }}
            >
              {error}
            </div>
          )}

          {preview && !error && (
            <div
              data-testid="import-qdc-preview"
              style={{
                padding: "9px 10px",
                background: "var(--panel-soft)",
                border: "1px solid var(--hairline-soft)",
                display: "flex",
                flexDirection: "column",
                gap: 8,
                fontSize: "var(--fs-xs)",
              }}
            >
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap", color: "var(--text-1)" }}>
                <span>
                  新增 <strong>{preview.added}</strong>
                </span>
                <span>
                  更新 <strong>{preview.updated}</strong>
                </span>
                <span>
                  跳过 <strong>{preview.skipped}</strong>
                </span>
                {preview.omitted_sets_count > 0 && (
                  <span style={{ color: "var(--c-ochre)" }}>
                    省略 QDC Sets：{preview.omitted_sets_count}
                  </span>
                )}
              </div>

              {preview.conflicts.length > 0 && (
                <>
                  <div style={{ borderTop: "1px solid var(--hairline-soft)", paddingTop: 6 }}>
                    <div style={{ color: "var(--text-2)", marginBottom: 4 }}>
                      检测到 {preview.conflicts.length} 处本地已有字段与导入值不同（勾选即允许按字段覆写）：
                    </div>
                    <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                      {conflictFields.map((field) => (
                        <label
                          key={field}
                          style={{ display: "inline-flex", alignItems: "center", gap: 4, cursor: "pointer" }}
                        >
                          <input
                            type="checkbox"
                            data-testid={`import-qdc-overwrite-${field}`}
                            checked={overwriteFields.includes(field)}
                            onChange={() => toggleOverwrite(field)}
                          />
                          <span>{FIELD_LABELS[field]}</span>
                        </label>
                      ))}
                    </div>
                  </div>

                  <div
                    data-testid="import-qdc-conflicts"
                    style={{
                      maxHeight: 160,
                      overflowY: "auto",
                      border: "1px solid var(--hairline-soft)",
                      background: "var(--surface)",
                    }}
                  >
                    {preview.conflicts.map((c, idx) => {
                      const accepted = overwriteFields.includes(c.field);
                      const codeLabel = codeMap.get(c.code_id)?.name ?? c.code_id;
                      return (
                        <div
                          key={`${c.guid}-${c.field}-${idx}`}
                          style={{
                            padding: "5px 8px",
                            borderBottom:
                              idx < preview.conflicts.length - 1 ? "1px solid var(--hairline-soft)" : "none",
                            display: "flex",
                            justifyContent: "space-between",
                            gap: 8,
                            lineHeight: 1.45,
                          }}
                        >
                          <div style={{ minWidth: 0 }}>
                            <strong>{codeLabel}</strong> · {FIELD_LABELS[c.field]}：
                            <span style={{ color: "var(--text-3)" }}>
                              {formatFieldVal(c.field, c.local)}
                            </span>
                            {" → "}
                            <span style={{ color: accepted ? "var(--c-green)" : "var(--text-2)" }}>
                              {formatFieldVal(c.field, c.incoming)}
                            </span>
                          </div>
                          <span
                            style={{
                              flexShrink: 0,
                              color: accepted ? "var(--c-green)" : "var(--text-3)",
                            }}
                          >
                            {accepted ? "将覆写" : "保留本地"}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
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
            取消
          </button>
          <button
            type="button"
            className="flat-btn primary"
            data-testid="import-qdc-confirm-btn"
            disabled={!preview || Boolean(error) || loadingPreview || applying}
            onClick={() => void handleConfirm()}
          >
            {applying ? "导入中…" : "确认导入编码本"}
          </button>
        </div>
      </div>
    </div>
  );
};
