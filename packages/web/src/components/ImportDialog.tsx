import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  isImportConflictError,
  type DiscoveredHarnessDto,
  type DiscoveredSessionDto,
  type ImportPreviewDto,
} from "../api.js";
import type { ImportConflictState } from "./InlinePopovers.js";
import { extractDesktopFilePaths, getDesktopBridge } from "../desktop.js";
import { formatBytes, roleLabel } from "../utils.js";

type ImportTab = "recent" | "files";

interface ImportDialogProps {
  projectSlug: string;
  projectName: string;
  defaultArchiveRaw: boolean;
  onClose: () => void;
  onImported: (lastSourceId: string | null, summaryMessage: string) => Promise<void>;
  onImportConflict?: (conflict: ImportConflictState) => void;
}

const HARNESS_LABELS: Record<string, string> = {
  "alt-theory": "Alt Theory",
  codex: "Codex",
  agy: "Antigravity",
  zcode: "ZCode",
  markdown: "Markdown",
  "generic-jsonl": "JSONL",
};

function formatRelTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const diff = Date.now() - ts;
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "刚刚";
  if (mins < 60) return `${mins} 分钟前`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} 小时前`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days} 天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function folderBase(cwd: string | null): string {
  if (!cwd) return "";
  const clean = cwd.replace(/[\\/]+$/, "");
  const idx = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

interface DroppedEntryFile {
  relative_path: string;
  file: File;
}

async function readEntryRecursive(
  entry: FileSystemEntry,
  prefix = "",
): Promise<DroppedEntryFile[]> {
  if (entry.isFile) {
    return new Promise((resolve) => {
      (entry as FileSystemFileEntry).file(
        (file) => resolve([{ relative_path: prefix ? `${prefix}/${file.name}` : file.name, file }]),
        () => resolve([]),
      );
    });
  }
  if (entry.isDirectory) {
    const dirReader = (entry as FileSystemDirectoryEntry).createReader();
    const out: DroppedEntryFile[] = [];
    const readBatch = (): Promise<FileSystemEntry[]> =>
      new Promise((resolve) => dirReader.readEntries((entries) => resolve(entries), () => resolve([])));
    let batch = await readBatch();
    while (batch.length > 0) {
      for (const child of batch) {
        if (child.name === "node_modules" || child.name === ".git") continue;
        const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
        const sub = await readEntryRecursive(child, nextPrefix);
        out.push(...sub);
      }
      batch = await readBatch();
    }
    return out;
  }
  return [];
}

export async function collectUploadPayloadFromDataTransfer(
  dt: DataTransfer,
): Promise<Array<{ relative_path: string; content_base64: string }>> {
  const collected: DroppedEntryFile[] = [];
  const items = Array.from(dt.items ?? []);
  const entries = items
    .map((item) => item.webkitGetAsEntry?.())
    .filter((e): e is FileSystemEntry => Boolean(e));

  if (entries.length > 0) {
    for (const entry of entries) {
      collected.push(...(await readEntryRecursive(entry)));
    }
  } else {
    for (const file of Array.from(dt.files ?? [])) {
      collected.push({ relative_path: file.name, file });
    }
  }

  const out: Array<{ relative_path: string; content_base64: string }> = [];
  for (const item of collected) {
    const buf = await item.file.arrayBuffer();
    out.push({
      relative_path: item.relative_path,
      content_base64: arrayBufferToBase64(buf),
    });
  }
  return out;
}

export async function collectUploadPayloadFromFileList(
  files: FileList | File[],
): Promise<Array<{ relative_path: string; content_base64: string }>> {
  const out: Array<{ relative_path: string; content_base64: string }> = [];
  for (const file of Array.from(files)) {
    const buf = await file.arrayBuffer();
    const rel =
      (file as File & { webkitRelativePath?: string }).webkitRelativePath?.trim() || file.name;
    out.push({
      relative_path: rel,
      content_base64: arrayBufferToBase64(buf),
    });
  }
  return out;
}

const IMPORT_TAB_KEY = "tc.importTab";

function cleanPastedPaths(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => {
      let v = line.trim();
      while (
        (v.startsWith('"') && v.endsWith('"')) ||
        (v.startsWith("'") && v.endsWith("'")) ||
        (v.startsWith("`") && v.endsWith("`"))
      ) {
        v = v.slice(1, -1).trim();
      }
      if (/^file:\/\//i.test(v)) {
        try {
          v = decodeURIComponent(v.replace(/^file:\/\//i, ""));
        } catch {
          v = v.replace(/^file:\/\//i, "");
        }
        if (/^\/[a-zA-Z]:/.test(v)) v = v.slice(1);
      }
      return v;
    })
    .filter(Boolean);
}

export const ImportDialog: React.FC<ImportDialogProps> = ({
  projectSlug,
  projectName,
  defaultArchiveRaw,
  onClose,
  onImported,
  onImportConflict,
}) => {
  const [tab, setTab] = useState<ImportTab>(() => {
    try {
      return localStorage.getItem(IMPORT_TAB_KEY) === "files" ? "files" : "recent";
    } catch {
      return "recent";
    }
  });
  const [directPathInput, setDirectPathInput] = useState("");
  const switchTab = (next: ImportTab) => {
    setTab(next);
    try {
      localStorage.setItem(IMPORT_TAB_KEY, next);
    } catch {
      // ignore
    }
  };

  // ---- Tab 1: Auto-discovered local sessions ----
  const [harnesses, setHarnesses] = useState<DiscoveredHarnessDto[]>([]);
  const [sessions, setSessions] = useState<DiscoveredSessionDto[]>([]);
  const [discoverLoading, setDiscoverLoading] = useState(true);
  const [harnessFilter, setHarnessFilter] = useState<string>("all");
  const [query, setQuery] = useState("");

  // ---- Tab 2: Picked local folder scan ----
  const [pickedFolder, setPickedFolder] = useState<string | null>(null);
  const [folderSessions, setFolderSessions] = useState<DiscoveredSessionDto[]>([]);
  const [dragOver, setDragOver] = useState(false);

  // ---- Shared selection + right-hand live preview ----
  const [activeTarget, setActiveTarget] = useState<string | null>(null);
  const [checkedTargets, setCheckedTargets] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<ImportPreviewDto | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  // ---- Import options & status ----
  const [archiveRaw, setArchiveRaw] = useState(defaultArchiveRaw);
  const [importMarks, setImportMarks] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // ---- WP-E Early-Exit Full-Text Search across local transcripts ----
  const [fullTextMode, setFullTextMode] = useState(false);
  const [fullTextResults, setFullTextResults] = useState<
    Array<DiscoveredSessionDto & { match?: { block_id: string; turn_idx: number; snippet: string } }> | null
  >(null);
  const [fullTextLoading, setFullTextLoading] = useState(false);
  const seenSessionsRef = useRef<Map<string, DiscoveredSessionDto>>(new Map());

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadDiscovered = useCallback(async () => {
    setDiscoverLoading(true);
    setErrorMsg(null);
    try {
      const res = await api.discoverLocalSessions(projectSlug, 60);
      for (const s of res.sessions) seenSessionsRef.current.set(s.import_target, s);
      setHarnesses(res.harnesses);
      setSessions(res.sessions);
      if (res.sessions.length > 0) {
        setActiveTarget((prev) => prev ?? res.sessions[0].import_target);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "扫描本机对话失败");
    } finally {
      setDiscoverLoading(false);
    }
  }, [projectSlug]);

  useEffect(() => {
    void loadDiscovered();
  }, [loadDiscovered]);

  // WP-E: Debounced, cancellable early-exit full-text search across local sessions
  useEffect(() => {
    if (tab !== "recent" || !fullTextMode || query.trim().length < 2) {
      setFullTextResults(null);
      setFullTextLoading(false);
      return;
    }
    const ctrl = new AbortController();
    const timer = window.setTimeout(async () => {
      setFullTextLoading(true);
      setErrorMsg(null);
      try {
        const res = await api.searchLocalSessions(projectSlug, query.trim(), {
          harness: harnessFilter,
          limit: 40,
          signal: ctrl.signal,
        });
        if (!ctrl.signal.aborted) {
          for (const s of res.sessions) seenSessionsRef.current.set(s.import_target, s);
          setFullTextResults(res.sessions);
        }
      } catch (err) {
        if (!ctrl.signal.aborted) {
          setErrorMsg(err instanceof Error ? err.message : "全文搜索失败");
        }
      } finally {
        if (!ctrl.signal.aborted) setFullTextLoading(false);
      }
    }, 260);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [tab, fullTextMode, query, harnessFilter, projectSlug]);

  // Visible list depending on active tab
  const visibleSessions = useMemo<
    Array<DiscoveredSessionDto & { match?: { block_id: string; turn_idx: number; snippet: string } }>
  >(() => {
    if (tab === "recent" && fullTextMode && query.trim().length >= 2 && fullTextResults !== null) {
      return fullTextResults;
    }
    const base = tab === "recent" ? sessions : folderSessions;
    return base.filter((s) => {
      if (tab === "recent" && harnessFilter !== "all" && s.harness !== harnessFilter) {
        return false;
      }
      if (query.trim()) {
        const needle = query.trim().toLowerCase();
        return (
          s.title.toLowerCase().includes(needle) ||
          s.preview.toLowerCase().includes(needle) ||
          (s.cwd ?? "").toLowerCase().includes(needle) ||
          (s.model ?? "").toLowerCase().includes(needle) ||
          s.harness.toLowerCase().includes(needle)
        );
      }
      return true;
    });
  }, [tab, fullTextMode, fullTextResults, sessions, folderSessions, harnessFilter, query]);

  const activeTabPool = tab === "recent" ? sessions : folderSessions;
  const activeItem = useMemo(
    () =>
      visibleSessions.find((s) => s.import_target === activeTarget) ??
      activeTabPool.find((s) => s.import_target === activeTarget) ??
      null,
    [visibleSessions, activeTabPool, activeTarget],
  );

  // Load right-pane multi-turn preview on active item change
  useEffect(() => {
    const target = activeItem?.import_target ?? null;
    if (!target) {
      setPreview(null);
      setPreviewError(null);
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);
    setPreviewError(null);
    api
      .previewImportTarget(projectSlug, target)
      .then((res) => {
        if (!cancelled) setPreview(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setPreview(null);
          setPreviewError(err instanceof Error ? err.message : "预览加载失败");
        }
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectSlug, activeItem?.import_target]);

  const toggleChecked = (target: string) => {
    setCheckedTargets((prev) => {
      const next = new Set(prev);
      if (next.has(target)) next.delete(target);
      else next.add(target);
      return next;
    });
  };

  // Targets to import when user hits the primary button
  const importQueue = useMemo(() => {
    if (checkedTargets.size > 0) {
      const lookup = new Map<string, DiscoveredSessionDto>(seenSessionsRef.current);
      for (const s of [...sessions, ...(fullTextResults ?? []), ...folderSessions]) {
        lookup.set(s.import_target, s);
      }
      const out: DiscoveredSessionDto[] = [];
      for (const target of checkedTargets) {
        const hit = lookup.get(target);
        if (hit) out.push(hit);
      }
      return out;
    }
    return activeItem ? [activeItem] : [];
  }, [checkedTargets, sessions, fullTextResults, folderSessions, activeItem]);

  const includesAltTheory = useMemo(
    () => importQueue.some((s) => s.harness === "alt-theory" && s.has_marks),
    [importQueue],
  );

  // ---- Import Selected Discovered / Scanned Items ----
  const handleImportQueue = async () => {
    if (importQueue.length === 0 || busy) return;
    setBusy(true);
    setErrorMsg(null);
    let lastId: string | null = null;
    let okCount = 0;
    const errs: string[] = [];
    try {
      for (const item of importQueue) {
        try {
          const res = await api.importPath(projectSlug, {
            path: item.import_target,
            import_marks: item.harness === "alt-theory" ? importMarks : false,
            archive_raw: archiveRaw,
          });
          lastId = res.meta.source_id;
          okCount++;
        } catch (err) {
          if (onImportConflict && isImportConflictError(err)) {
            onClose();
            onImportConflict({
              code: err.code,
              message: err.message,
              importPath: item.import_target,
              title: item.title,
              importMarks: item.harness === "alt-theory" ? importMarks : false,
              archiveRaw,
              details: err.details ?? {},
            });
            return;
          }
          errs.push(`${item.title}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (errs.length > 0 && okCount === 0) {
        setErrorMsg(errs.join("；"));
        return;
      }
      const msg =
        errs.length > 0
          ? `已导入 ${okCount} 条（${errs.length} 条失败：${errs[0]}）`
          : okCount === 1
            ? `已导入：${importQueue[0].title}`
            : `已批量导入 ${okCount} 条对话/笔记`;
      await onImported(lastId, msg);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  // ---- Upload Dropped or Chosen Files ----
  const uploadPayload = async (
    payload: Array<{ relative_path: string; content_base64: string }>,
  ) => {
    if (payload.length === 0 || busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await api.uploadImportFiles(projectSlug, {
        files: payload,
        import_marks: importMarks,
        archive_raw: archiveRaw,
      });
      if (res.imported.length === 0) {
        setErrorMsg(res.errors[0]?.error || "未能识别拖入的文件格式");
        return;
      }
      const last = res.imported[res.imported.length - 1];
      const msg =
        res.imported.length === 1
          ? `已导入：${last.meta.title}`
          : `已导入 ${res.imported.length} 个文件${res.errors.length ? `（${res.errors.length} 个未识别）` : ""}`;
      await onImported(last.meta.source_id, msg);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "上传导入失败");
    } finally {
      setBusy(false);
    }
  };

  // ---- Import Real Local Paths directly (Electron Desktop preserves original_path for检查更新!) ----
  const importLocalPaths = async (paths: string[]) => {
    if (paths.length === 0 || busy) return;
    setBusy(true);
    setErrorMsg(null);
    let lastId: string | null = null;
    let okCount = 0;
    const errs: string[] = [];
    try {
      for (const p of paths) {
        try {
          const res = await api.importPath(projectSlug, {
            path: p,
            import_marks: importMarks,
            archive_raw: archiveRaw,
          });
          lastId = res.meta.source_id;
          okCount++;
        } catch (err) {
          if (onImportConflict && isImportConflictError(err)) {
            onClose();
            onImportConflict({
              code: err.code,
              message: err.message,
              importPath: p,
              title: folderBase(p) || p,
              importMarks,
              archiveRaw,
              details: err.details ?? {},
            });
            return;
          }
          // If the dropped path was a general directory containing multiple files, scan it into the folder list
          try {
            const scanned = await api.scanImportFolder(projectSlug, p);
            if (scanned.sessions.length > 0) {
              setTab("files");
              setPickedFolder(scanned.folder);
              setFolderSessions(scanned.sessions);
              setCheckedTargets(new Set(scanned.sessions.map((s) => s.import_target)));
              setActiveTarget(scanned.sessions[0]?.import_target ?? null);
              return;
            }
          } catch {
            // not a scannable folder; record original error
          }
          errs.push(`${folderBase(p) || p}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (errs.length > 0 && okCount === 0) {
        setErrorMsg(errs.join("；"));
        return;
      }
      const msg =
        errs.length > 0
          ? `已导入 ${okCount} 个文件（${errs.length} 个失败：${errs[0]}）`
          : okCount === 1
            ? `已导入并关联原路径：${folderBase(paths[0])}`
            : `已导入并关联原路径：${okCount} 个文件`;
      await onImported(lastId, msg);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const handlePickNativeFiles = async () => {
    const desktop = getDesktopBridge();
    if (!desktop) {
      fileInputRef.current?.click();
      return;
    }
    if (busy) return;
    try {
      const picked = await desktop.pickFiles();
      if (picked.cancelled || picked.paths.length === 0) return;
      await importLocalPaths(picked.paths);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "打开文件选择器失败");
    }
  };

  const handleFileInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    try {
      const desktopPaths = extractDesktopFilePaths(files);
      if (desktopPaths.length > 0) {
        await importLocalPaths(desktopPaths);
      } else {
        const payload = await collectUploadPayloadFromFileList(files);
        await uploadPayload(payload);
      }
    } finally {
      e.target.value = "";
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    const desktopPaths = extractDesktopFilePaths(e.dataTransfer?.files);
    if (desktopPaths.length > 0) {
      await importLocalPaths(desktopPaths);
      return;
    }
    const payload = await collectUploadPayloadFromDataTransfer(e.dataTransfer);
    await uploadPayload(payload);
  };

  // ---- Native OS Folder Picker ----
  const handlePickNativeFolder = async () => {
    if (busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const desktop = getDesktopBridge();
      const picked = desktop ? await desktop.pickDirectory() : await api.pickLocalFolder();
      if (picked.cancelled || !picked.path) return;
      const scanned = await api.scanImportFolder(projectSlug, picked.path);
      setPickedFolder(scanned.folder);
      setFolderSessions(scanned.sessions);
      setCheckedTargets(new Set(scanned.sessions.map((s) => s.import_target)));
      setActiveTarget(scanned.sessions[0]?.import_target ?? null);
      if (scanned.sessions.length === 0) {
        setErrorMsg(`所选文件夹「${folderBase(scanned.folder)}」下未找到可导入的会话或 Markdown 文件。`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "打开文件夹选择器失败");
    } finally {
      setBusy(false);
    }
  };

  const renderDualPane = () => (
    <div className="import-split">
      {/* Left list */}
      <div className="import-list">
        {tab === "recent" && (discoverLoading || fullTextLoading) ? (
          <div className="import-empty">
            {fullTextLoading ? "正在全文检索本机对话正文…" : "正在扫描本机 Alt Theory / Codex / Antigravity / ZCode 对话…"}
          </div>
        ) : visibleSessions.length === 0 ? (
          <div className="import-empty">
            {tab === "recent"
              ? "未在当前筛选下发现本机对话。可切换上方来源，或切到「文件与文件夹」直接拖入。"
              : pickedFolder
                ? "该文件夹中未发现可导入项。"
                : "选择本地文件夹后，这里会列出其中全部可导入的会话与笔记。"}
          </div>
        ) : (
          visibleSessions.map((item) => {
            const isActive = item.import_target === activeTarget;
            const isChecked = checkedTargets.has(item.import_target);
            const dirName = folderBase(item.cwd);
            return (
              <div
                key={item.import_target}
                className={`import-row${isActive ? " active" : ""}`}
                onClick={() => setActiveTarget(item.import_target)}
                data-testid={`import-row-${item.harness}`}
              >
                <input
                  type="checkbox"
                  checked={isChecked}
                  onChange={() => {}}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleChecked(item.import_target);
                  }}
                  style={{ marginTop: 3, accentColor: "var(--steel)", flexShrink: 0 }}
                />
                <div className="import-row-body">
                  <div className="import-row-top">
                    <span className="import-harness-tag">
                      {HARNESS_LABELS[item.harness] ?? item.harness}
                    </span>
                    {item.already_imported && <span className="import-done-tag">已导入</span>}
                    {item.has_marks && <span className="import-mark-tag">含书签</span>}
                    <span className="import-time">{formatRelTime(item.updated_at)}</span>
                  </div>
                  <div className="import-row-title">{item.title}</div>
                  {item.match?.snippet && (
                    <div style={{ fontSize: 11, color: "var(--steel)", marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      命中 #{item.match.turn_idx}：{item.match.snippet}
                    </div>
                  )}
                  <div className="import-row-sub">
                    {dirName && <span>{dirName}</span>}
                    {item.model && <span>· {item.model}</span>}
                    {item.message_count !== null && <span>· {item.message_count} 条</span>}
                    {item.size_bytes > 0 && <span>· {formatBytes(item.size_bytes)}</span>}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Right large real conversation preview */}
      <div className="import-preview">
        {!activeItem ? (
          <div className="import-empty">点击左侧任意一条对话，在此预览前 16 轮真实内容后再导入。</div>
        ) : previewLoading ? (
          <div className="import-empty">正在读取对话预览…</div>
        ) : previewError ? (
          <div className="import-empty" style={{ color: "var(--c-red)" }}>
            预览读取失败：{previewError}
          </div>
        ) : preview ? (
          <>
            <div className="import-preview-head">
              <div className="import-preview-title">{activeItem.title || preview.title}</div>
              <div className="import-preview-meta">
                <span>{HARNESS_LABELS[preview.harness] ?? preview.harness}</span>
                {preview.primary_model && <span>· {preview.primary_model}</span>}
                <span>· 共 {preview.total_turns} 轮</span>
                {activeItem.cwd && <span title={activeItem.cwd}>· {folderBase(activeItem.cwd)}</span>}
                {preview.has_marks && <span className="import-mark-tag">含 Alt Theory 书签</span>}
              </div>
            </div>
            <div className="import-preview-turns">
              {preview.turns.map((t) => (
                <div
                  key={t.turn_idx}
                  className={`import-prev-turn${t.role === "user" ? " is-user" : ""}`}
                >
                  <div className="import-prev-turn-head">
                    <span>
                      {roleLabel(t.role)} #{t.turn_idx}
                    </span>
                    <span style={{ color: "var(--text-3)", fontFamily: "var(--font-mono)", fontSize: 10.5 }}>
                      {t.has_thinking ? "含思考 " : ""}
                      {t.tool_count > 0 ? `${t.tool_count} 工具` : ""}
                    </span>
                  </div>
                  <div className="import-prev-turn-text">{t.text || "（仅含思考或工具调用）"}</div>
                </div>
              ))}
              {preview.total_turns > preview.turns.length && (
                <div style={{ fontSize: 11.5, color: "var(--text-3)", padding: "6px 2px" }}>
                  … 还有 {preview.total_turns - preview.turns.length} 轮，导入后可完整无损阅读。
                </div>
              )}
            </div>
          </>
        ) : null}
      </div>
    </div>
  );

  return (
    <div
      className="modal-bg"
      style={{ paddingTop: "5vh" }}
      onClick={onClose}
      data-testid="import-dialog"
    >
      <div
        className="import-modal"
        onClick={(e) => e.stopPropagation()}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => void handleDrop(e)}
      >
        {/* Header + Mode Tabs */}
        <div className="import-head">
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <strong style={{ fontSize: 14 }}>导入到「{projectName}」</strong>
            <div className="import-tabs">
              <button
                type="button"
                className={`import-tab${tab === "recent" ? " active" : ""}`}
                onClick={() => switchTab("recent")}
                data-testid="import-tab-recent"
              >
                本机最近对话 ({sessions.length})
              </button>
              <button
                type="button"
                className={`import-tab${tab === "files" ? " active" : ""}`}
                onClick={() => switchTab("files")}
                data-testid="import-tab-files"
              >
                文件与文件夹
              </button>
            </div>
          </div>
          <button type="button" className="micro-btn" onClick={onClose}>
            关闭
          </button>
        </div>

        {/* Always-available Quick Path & File Strip (no tab switching required) */}
        <form
          className="import-toolbar"
          style={{ borderBottom: "1px solid var(--hairline-soft)", background: "var(--canvas)", gap: 6 }}
          onSubmit={(e) => {
            e.preventDefault();
            const paths = cleanPastedPaths(directPathInput);
            if (paths.length === 0) return;
            void importLocalPaths(paths);
          }}
        >
          <input
            className="flat-input"
            data-testid="import-direct-path-input"
            style={{ flex: 1, minWidth: 220 }}
            placeholder="粘贴本地文件/文件夹路径（自动处理 / \\ 引号 file:///，回车直接导入）…"
            value={directPathInput}
            onChange={(e) => setDirectPathInput(e.target.value)}
            disabled={busy}
          />
          <button
            type="submit"
            className="flat-btn primary"
            data-testid="import-direct-path-btn"
            disabled={busy || !directPathInput.trim()}
            style={{ flexShrink: 0 }}
          >
            导入路径
          </button>
          <button
            type="button"
            className="flat-btn"
            data-testid="quick-pick-files-btn"
            disabled={busy}
            onClick={() => void handlePickNativeFiles()}
            style={{ flexShrink: 0 }}
          >
            选文件…
          </button>
          <button
            type="button"
            className="flat-btn"
            data-testid="quick-pick-folder-btn"
            disabled={busy}
            onClick={() => void handlePickNativeFolder()}
            style={{ flexShrink: 0 }}
          >
            选文件夹…
          </button>
        </form>

        {/* Tab 1 Controls: Harness filters + Search */}
        {tab === "recent" && (
          <div className="import-toolbar">
            <div style={{ display: "flex", gap: 4, flexWrap: "wrap", alignItems: "center" }}>
              <button
                type="button"
                className={`filter-chip${harnessFilter === "all" ? " active" : ""}`}
                onClick={() => setHarnessFilter("all")}
              >
                全部 ({sessions.length})
              </button>
              {harnesses.map((h) => (
                <button
                  key={h.harness}
                  type="button"
                  className={`filter-chip${harnessFilter === h.harness ? " active" : ""}`}
                  onClick={() => setHarnessFilter(h.harness)}
                >
                  {h.label} ({h.count})
                </button>
              ))}
            </div>
            <div style={{ display: "flex", gap: 6, alignItems: "center", minWidth: 280 }}>
              <input
                className="flat-input"
                placeholder={fullTextMode ? "全文搜消息正文（≥2 字符，自动早停）…" : "搜标题、首轮内容或目录…"}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                data-testid="import-search-input"
              />
              <button
                type="button"
                className={`filter-chip${fullTextMode ? " active" : ""}`}
                data-testid="import-fulltext-toggle"
                onClick={() => setFullTextMode((v) => !v)}
                title="开启后直接检索本机所有历史会话的正文内容（支持自动取消与早停）"
                style={{ flexShrink: 0 }}
              >
                全文搜
              </button>
              <button
                type="button"
                className="flat-btn"
                disabled={discoverLoading}
                onClick={() => void loadDiscovered()}
              >
                刷新
              </button>
            </div>
          </div>
        )}

        {/* Tab 2 Controls: Drag & Drop Zone + Native File & Folder Pickers */}
        {tab === "files" && (
          <div className={`import-dropzone${dragOver ? " over" : ""}`} data-testid="import-dropzone">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".md,.markdown,.txt,.docx,.pdf,.jsonl,.zst,.json"
              style={{ display: "none" }}
              onChange={(e) => void handleFileInputChange(e)}
              data-testid="import-file-input"
            />
            <div style={{ fontSize: 13, fontWeight: 550, color: "var(--ink)" }}>
              把 DOCX、PDF、Markdown、TXT、JSONL、.zst 文件或 Alt Theory 会话文件夹拖到这里直接导入
            </div>
            <div style={{ fontSize: 12, color: "var(--text-3)", marginTop: 2 }}>
              无需知道本机路径，也支持直接打开系统文件/文件夹选择器批量扫描
            </div>
            <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
              <button
                type="button"
                className="flat-btn primary"
                disabled={busy}
                onClick={() => void handlePickNativeFiles()}
                data-testid="pick-files-btn"
              >
                选择本地文件…
              </button>
              <button
                type="button"
                className="flat-btn"
                disabled={busy}
                onClick={() => void handlePickNativeFolder()}
                data-testid="pick-folder-btn"
              >
                选择本地文件夹…
              </button>
              {pickedFolder && (
                <span style={{ fontSize: 11.5, color: "var(--text-2)", alignSelf: "center" }}>
                  已扫描：{pickedFolder}（{folderSessions.length} 项）
                </span>
              )}
            </div>
          </div>
        )}

        {/* Main Dual-Pane Selector + Preview */}
        {renderDualPane()}

        {/* Error banner */}
        {errorMsg && (
          <div className="import-error" role="alert">
            {errorMsg}
          </div>
        )}

        {/* Footer */}
        <div className="import-foot">
          <div style={{ display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap" }}>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12, color: "var(--text-2)" }}>
              <input
                type="checkbox"
                checked={archiveRaw}
                onChange={(e) => setArchiveRaw(e.target.checked)}
                style={{ accentColor: "var(--steel)" }}
              />
              保留原文件副本到 raw-library（跨设备保真）
            </label>
            {includesAltTheory && (
              <label style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12, color: "var(--text-2)" }}>
                <input
                  type="checkbox"
                  checked={importMarks}
                  onChange={(e) => setImportMarks(e.target.checked)}
                  style={{ accentColor: "var(--steel)" }}
                />
                同步导入 Alt Theory 书签
              </label>
            )}
          </div>

          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            {checkedTargets.size > 0 && (
              <button
                type="button"
                className="micro-btn"
                onClick={() => setCheckedTargets(new Set())}
              >
                清空勾选 ({checkedTargets.size})
              </button>
            )}
            <button type="button" className="flat-btn" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="flat-btn primary"
              disabled={busy || importQueue.length === 0}
              onClick={() => void handleImportQueue()}
              data-testid="import-confirm-btn"
            >
              {busy
                ? "导入中…"
                : checkedTargets.size > 0
                  ? `导入所选 (${checkedTargets.size})`
                  : "导入当前这条"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
