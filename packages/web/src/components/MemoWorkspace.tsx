import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AnalyticalMemo,
  CodeNode,
  MemoLinkDto,
  Quotation,
  SourceListItemDto,
} from "@tracecraft/core";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import { Markdown } from "@tiptap/markdown";
import { api, ApiError } from "../api.js";

interface MemoWorkspaceProps {
  projectSlug: string;
  codes: CodeNode[];
  sources: SourceListItemDto[];
  dataVersion: number;
  initialMemoId?: string | null;
  compact?: boolean;
  testId?: string;
  pendingInsertQuote?: { quotationId: string; seq: number } | null;
  onConsumedInsertQuote?: () => void;
  onActiveMemoChange?: (memoId: string | null) => void;
  onJumpToQuotation: (sourceId: string, quotationId: string, blockId?: string) => void;
  onDataMutated: () => Promise<void>;
  onToast: (msg: string, isError?: boolean) => void;
}

function formatQuotationPreview(q: Quotation): string {
  if (q.target.kind === "pdf_region") return `PDF p.${q.target.page_number} · ${q.target.excerpt || "区域"}`;
  if (q.target.kind === "text_span") return `「${q.target.exact.slice(0, 48)}」`;
  if (q.target.kind === "multi_span") return `「${q.target.segments.map((s) => s.exact).join(" … ").slice(0, 48)}」`;
  if (q.target.kind === "whole_source") return "【整篇/整条】";
  return "【轮次片段】";
}

const AUTOSAVE_MS = 1000;

/**
 * `@tiptap/markdown` escapes `[`, `]`, and `_` when serializing plain text,
 * turning `[[quote:quot_abc]]` into `\[\[quote:quot\_abc\]\]`. Unescape
 * Tracecraft's `[[quote:<qid>]]` wikilink tokens so saved `.md` files remain
 * valid for the backend link resolver and external editors like Obsidian.
 */
function normalizeTipTapMarkdown(md: string): string {
  return md.replace(
    /\\?\[\\?\[quote:((?:\\_|[A-Za-z0-9_-])+)\\?\]\\?\]/g,
    (_match, rawId: string) => `[[quote:${rawId.replace(/\\_/g, "_")}]]`,
  );
}

export const MemoWorkspace: React.FC<MemoWorkspaceProps> = ({
  projectSlug,
  codes,
  sources,
  dataVersion,
  initialMemoId,
  compact = false,
  testId,
  pendingInsertQuote = null,
  onConsumedInsertQuote,
  onActiveMemoChange,
  onJumpToQuotation,
  onDataMutated,
  onToast,
}) => {
  const activeCodes = useMemo(() => codes.filter((c) => !c.merged_into), [codes]);
  const codeMap = useMemo(() => new Map(codes.map((c) => [c.code_id, c])), [codes]);
  const sourceMap = useMemo(() => new Map(sources.map((s) => [s.source_id, s])), [sources]);

  // Left list state
  const [memos, setMemos] = useState<AnalyticalMemo[]>([]);
  const [memosLoaded, setMemosLoaded] = useState(false);
  const [scopeFilter, setScopeFilter] = useState<"all" | "free" | "code">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchIds, setSearchIds] = useState<Set<string> | null>(null);
  const [activeMemoId, setActiveMemoId] = useState<string | null>(initialMemoId ?? null);
  const lastConsumedInsertSeqRef = useRef<number>(0);

  // Create form
  const [showNew, setShowNew] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newScope, setNewScope] = useState<"free" | "code">("free");
  const [newCodeId, setNewCodeId] = useState<string>(activeCodes[0]?.code_id ?? "");

  // Active editor state
  const [loadedMemo, setLoadedMemo] = useState<AnalyticalMemo | null>(null);
  const [titleDraft, setTitleDraft] = useState("");
  const [markdownDraft, setMarkdownDraft] = useState("");
  const [editMode, setEditMode] = useState<"wysiwyg" | "source">("wysiwyg");
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "conflict">("idle");
  const [conflictDiskMemo, setConflictDiskMemo] = useState<AnalyticalMemo | null>(null);

  // Evidence links & Quotation picker
  const [resolvedLinks, setResolvedLinks] = useState<MemoLinkDto[]>([]);
  const [quotePickerOpen, setQuotePickerOpen] = useState(false);
  const [quoteSearch, setQuoteSearch] = useState("");
  const [projectQuotes, setProjectQuotes] = useState<Quotation[]>([]);

  // Find-in-memo (Ctrl+F)
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const rawAreaRef = useRef<HTMLTextAreaElement | null>(null);

  // Dirty-tracking refs (CRITICAL: prevents TipTap false dirty writes on initial load!)
  const dirtyRef = useRef(false);
  const conflictRef = useRef(false);
  const editSeqRef = useRef(0);
  const hydratingRef = useRef(false);
  const hydratedMemoIdRef = useRef<string | null>(null);
  const expectedUpdatedAtRef = useRef<string | undefined>(undefined);
  const latestMemoIdRef = useRef<string | null>(null);
  const latestTitleRef = useRef("");
  const latestMarkdownRef = useRef("");
  const autosaveTimerRef = useRef<number | null>(null);
  const inFlightSaveRef = useRef<Promise<boolean> | null>(null);
  const onDataMutatedRef = useRef(onDataMutated);
  const onToastRef = useRef(onToast);
  const onActiveMemoChangeRef = useRef(onActiveMemoChange);
  onDataMutatedRef.current = onDataMutated;
  onToastRef.current = onToast;
  onActiveMemoChangeRef.current = onActiveMemoChange;

  useEffect(() => {
    if (initialMemoId) setActiveMemoId(initialMemoId);
  }, [initialMemoId]);

  useEffect(() => {
    onActiveMemoChangeRef.current?.(activeMemoId);
  }, [activeMemoId]);

  const resolvedNewCodeId = useMemo(() => {
    if (activeCodes.some((c) => c.code_id === newCodeId)) return newCodeId;
    return activeCodes[0]?.code_id ?? "";
  }, [activeCodes, newCodeId]);

  // Load memo list
  const refreshMemoList = useCallback(async () => {
    try {
      const list = await api.listMemos(projectSlug);
      setMemos(list);
      setMemosLoaded(true);
      setActiveMemoId((prev) => {
        if (prev && list.some((m) => m.memo_id === prev)) return prev;
        return list[0]?.memo_id ?? null;
      });
    } catch {
      setMemosLoaded(true);
    }
  }, [projectSlug]);

  useEffect(() => {
    void refreshMemoList();
  }, [refreshMemoList, dataVersion]);

  // FTS5 search over memos
  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      setSearchIds(null);
      return;
    }
    let cancelled = false;
    api
      .searchMemos(projectSlug, q, 50)
      .then((hits) => {
        if (!cancelled) setSearchIds(new Set(hits.map((h) => h.memo_id)));
      })
      .catch(() => {
        if (!cancelled) setSearchIds(null);
      });
    return () => {
      cancelled = true;
    };
  }, [projectSlug, searchQuery]);

  // Save helper with single-flight serialization and 409 optimistic lock handling.
  // Returns true if clean/saved, false if conflicted or failed.
  const flushSave = useCallback(
    async (opts?: { forceOverwrite?: boolean }): Promise<boolean> => {
      if (autosaveTimerRef.current) {
        window.clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      // Pause automatic saves while a disk conflict is awaiting explicit user choice
      if (conflictRef.current && !opts?.forceOverwrite) {
        return false;
      }
      // Serialize concurrent saves (e.g., onBlur + Ctrl+S) so the second save waits
      // for the fresh `expected_updated_at` instead of causing a self-inflicted 409.
      if (inFlightSaveRef.current) {
        const prevOk = await inFlightSaveRef.current;
        if (!prevOk && !opts?.forceOverwrite) return false;
      }
      const id = latestMemoIdRef.current;
      if (!id || (!dirtyRef.current && !opts?.forceOverwrite)) return true;
      const titleToSave = latestTitleRef.current.trim() || "未命名 Memo";
      const mdToSave = latestMarkdownRef.current;
      const capturedSeq = editSeqRef.current;
      setSaveState("saving");
      const task = (async (): Promise<boolean> => {
        try {
          const updated = await api.updateMemo(projectSlug, id, {
            title: titleToSave,
            markdown: mdToSave,
            expected_updated_at: opts?.forceOverwrite ? undefined : expectedUpdatedAtRef.current,
          });
          // Guard against committing stale state if the memo was switched or deleted mid-flight
          if (latestMemoIdRef.current !== id) return true;
          expectedUpdatedAtRef.current = updated.updated_at;
          conflictRef.current = false;
          setLoadedMemo(updated);
          setConflictDiskMemo(null);
          setMemos((prev) => prev.map((m) => (m.memo_id === updated.memo_id ? updated : m)));
          if (editSeqRef.current === capturedSeq) {
            dirtyRef.current = false;
            setSaveState("saved");
          } else {
            // Newer edits arrived while the save was in flight; keep dirty and schedule another save
            dirtyRef.current = true;
            setSaveState("idle");
            if (autosaveTimerRef.current) window.clearTimeout(autosaveTimerRef.current);
            autosaveTimerRef.current = window.setTimeout(() => {
              void flushSave();
            }, AUTOSAVE_MS);
          }
          await onDataMutatedRef.current();
          return true;
        } catch (err) {
          if (latestMemoIdRef.current !== id) return true;
          if (err instanceof ApiError && err.status === 409) {
            const current = err.details?.current as AnalyticalMemo | undefined;
            conflictRef.current = true;
            setConflictDiskMemo(current ?? null);
            setSaveState("conflict");
            onToastRef.current("Memo 在磁盘上已被外部修改，请选择合并处理", true);
          } else {
            setSaveState("idle");
            onToastRef.current(err instanceof Error ? err.message : "保存 Memo 失败", true);
          }
          return false;
        }
      })();
      inFlightSaveRef.current = task;
      try {
        return await task;
      } finally {
        if (inFlightSaveRef.current === task) {
          inFlightSaveRef.current = null;
        }
      }
    },
    [projectSlug],
  );

  const scheduleAutosave = useCallback(() => {
    if (conflictRef.current) return;
    if (autosaveTimerRef.current) window.clearTimeout(autosaveTimerRef.current);
    autosaveTimerRef.current = window.setTimeout(() => {
      void flushSave();
    }, AUTOSAVE_MS);
  }, [flushSave]);

  // TipTap v3 Editor instance (shouldRerenderOnTransaction keeps toolbar active states synced with caret)
  const editor = useEditor({
    shouldRerenderOnTransaction: true,
    extensions: [
      StarterKit,
      Placeholder.configure({
        placeholder: "写下跨会话分析思考… 输入 [[ 或点击上方「插入证据」可嵌入 [[quote:<qid>]] 可点击引用",
      }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
      Markdown,
    ],
    content: "",
    onUpdate: ({ editor: ed, transaction }) => {
      if (hydratingRef.current || !transaction.docChanged) return;
      const md = normalizeTipTapMarkdown(ed.getMarkdown());
      latestMarkdownRef.current = md;
      setMarkdownDraft(md);
      editSeqRef.current += 1;
      dirtyRef.current = true;
      if (!conflictRef.current) {
        setSaveState("idle");
        scheduleAutosave();
      }
      // Detect `[[` typed at cursor to pop the evidence picker smoothly
      const { from } = ed.state.selection;
      if (from >= 2) {
        const before = ed.state.doc.textBetween(Math.max(0, from - 2), from, "\n");
        if (before === "[[") {
          setQuotePickerOpen(true);
        }
      }
    },
  });

  // Load selected Memo into editor (flushing prior dirty memo first; abort switch if prior memo has unresolved conflict!)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if ((dirtyRef.current || conflictRef.current) && latestMemoIdRef.current && latestMemoIdRef.current !== activeMemoId) {
        const ok = await flushSave();
        if (!ok) {
          if (!cancelled) setActiveMemoId(latestMemoIdRef.current);
          return;
        }
      }
      if (!activeMemoId) {
        latestMemoIdRef.current = null;
        hydratedMemoIdRef.current = null;
        conflictRef.current = false;
        setLoadedMemo(null);
        setTitleDraft("");
        setMarkdownDraft("");
        setResolvedLinks([]);
        return;
      }
      if (hydratedMemoIdRef.current === `${projectSlug}::${activeMemoId}` && editor) {
        return;
      }
      try {
        const fresh = await api.getMemo(projectSlug, activeMemoId);
        if (cancelled) return;
        latestMemoIdRef.current = fresh.memo_id;
        expectedUpdatedAtRef.current = fresh.updated_at;
        latestTitleRef.current = fresh.title;
        latestMarkdownRef.current = fresh.markdown;
        dirtyRef.current = false;
        conflictRef.current = false;
        setLoadedMemo(fresh);
        setTitleDraft(fresh.title);
        setMarkdownDraft(fresh.markdown);
        setConflictDiskMemo(null);
        setSaveState("idle");
        if (editor) {
          hydratingRef.current = true;
          editor.commands.setContent(fresh.markdown, { contentType: "markdown" });
          hydratingRef.current = false;
          hydratedMemoIdRef.current = `${projectSlug}::${fresh.memo_id}`;
        }
      } catch {
        // ignore if deleted
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectSlug, activeMemoId, editor, flushSave]);

  // Silently re-hydrate an open CLEAN memo if disk updated_at changed (e.g., after Code merge or external edit)
  useEffect(() => {
    const id = latestMemoIdRef.current;
    if (!id || dirtyRef.current || conflictRef.current || inFlightSaveRef.current) return;
    const listed = memos.find((m) => m.memo_id === id);
    if (!listed || listed.updated_at === expectedUpdatedAtRef.current) return;
    let cancelled = false;
    api
      .getMemo(projectSlug, id)
      .then((fresh) => {
        if (cancelled || latestMemoIdRef.current !== id || dirtyRef.current || conflictRef.current) return;
        expectedUpdatedAtRef.current = fresh.updated_at;
        latestTitleRef.current = fresh.title;
        latestMarkdownRef.current = fresh.markdown;
        setLoadedMemo(fresh);
        setTitleDraft(fresh.title);
        setMarkdownDraft(fresh.markdown);
        if (editor) {
          hydratingRef.current = true;
          editor.commands.setContent(fresh.markdown, { contentType: "markdown" });
          hydratingRef.current = false;
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [projectSlug, memos, editor]);

  // Sync editor when switching back from raw source mode -> WYSIWYG
  const switchEditMode = (nextMode: "wysiwyg" | "source") => {
    if (nextMode === editMode) return;
    if (nextMode === "wysiwyg" && editor) {
      hydratingRef.current = true;
      editor.commands.setContent(latestMarkdownRef.current, { contentType: "markdown" });
      hydratingRef.current = false;
    }
    setEditMode(nextMode);
  };

  // Resolve `[[quote:<qid>]]` links via backend API (3 states: active / trashed / purged)
  useEffect(() => {
    if (!markdownDraft.includes("[[quote:")) {
      setResolvedLinks([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      api
        .resolveMemoLinks(projectSlug, markdownDraft)
        .then((links) => {
          if (!cancelled) setResolvedLinks(links);
        })
        .catch(() => {
          // non-fatal
        });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [projectSlug, markdownDraft, dataVersion]);

  // Load quotations when evidence picker opens
  useEffect(() => {
    if (!quotePickerOpen) return;
    api
      .getProjectAnnotations(projectSlug)
      .then((res) => setProjectQuotes(res.quotations))
      .catch(() => {});
  }, [projectSlug, quotePickerOpen]);

  // Keyboard shortcuts inside Memo workspace (Ctrl+S save, Escape closes inline pickers/bars; keep browser native Ctrl+F intact!)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void flushSave();
      } else if (e.key === "Escape") {
        setQuotePickerOpen(false);
        setFindOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [flushSave]);

  // Flush dirty memo on unmount
  useEffect(() => {
    return () => {
      if (autosaveTimerRef.current) window.clearTimeout(autosaveTimerRef.current);
      if (dirtyRef.current) void flushSave();
    };
  }, [flushSave]);

  const insertQuotationToken = useCallback((qid: string) => {
    const token = `[[quote:${qid}]]`;
    if (editMode === "wysiwyg" && editor) {
      const { from } = editor.state.selection;
      const before = from >= 2 ? editor.state.doc.textBetween(from - 2, from, "\n") : "";
      if (before === "[[") {
        editor.chain().focus().deleteRange({ from: from - 2, to: from }).insertContent(token + " ").run();
      } else {
        editor.chain().focus().insertContent(token + " ").run();
      }
    } else {
      const ta = rawAreaRef.current;
      const cur = latestMarkdownRef.current;
      const pos = ta ? ta.selectionStart : cur.length;
      const next = cur.slice(0, pos) + token + " " + cur.slice(pos);
      latestMarkdownRef.current = next;
      setMarkdownDraft(next);
      editSeqRef.current += 1;
      dirtyRef.current = true;
      scheduleAutosave();
    }
    setQuotePickerOpen(false);
    setQuoteSearch("");
  }, [editMode, editor, scheduleAutosave]);

  // Handle external 1-click "插入当前 Memo" trigger from Reader highlights/cards
  useEffect(() => {
    if (!pendingInsertQuote || pendingInsertQuote.seq === lastConsumedInsertSeqRef.current) return;
    if (!memosLoaded) return;

    const { quotationId, seq } = pendingInsertQuote;
    if (loadedMemo && hydratedMemoIdRef.current === `${projectSlug}::${loadedMemo.memo_id}`) {
      lastConsumedInsertSeqRef.current = seq;
      insertQuotationToken(quotationId);
      onConsumedInsertQuote?.();
      onToastRef.current(`已插入引用到「${loadedMemo.title}」`);
      return;
    }

    if (memos.length === 0) {
      lastConsumedInsertSeqRef.current = seq;
      void (async () => {
        try {
          const created = await api.createMemo(projectSlug, {
            title: "分析笔记",
            scope: "free",
            code_id: null,
            markdown: `[[quote:${quotationId}]] \n`,
          });
          await refreshMemoList();
          setActiveMemoId(created.memo_id);
          await onDataMutatedRef.current();
          onConsumedInsertQuote?.();
          onToastRef.current(`已新建「${created.title}」并插入引用`);
        } catch (err) {
          onToastRef.current(err instanceof Error ? err.message : "插入 Memo 失败", true);
        }
      })();
    }
  }, [
    pendingInsertQuote,
    memosLoaded,
    memos.length,
    loadedMemo,
    projectSlug,
    insertQuotationToken,
    refreshMemoList,
    onConsumedInsertQuote,
  ]);

  const handleCreateMemo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;
    if (dirtyRef.current || conflictRef.current) {
      const ok = await flushSave();
      if (!ok) return;
    }
    try {
      const created = await api.createMemo(projectSlug, {
        title: newTitle.trim(),
        scope: newScope,
        code_id: newScope === "code" ? (resolvedNewCodeId || null) : null,
        markdown: "",
      });
      setNewTitle("");
      setShowNew(false);
      await refreshMemoList();
      setActiveMemoId(created.memo_id);
      await onDataMutated();
      onToast(`已新建 Memo「${created.title}」`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : "新建 Memo 失败", true);
    }
  };

  const handleDeleteActiveMemo = async () => {
    if (!loadedMemo) return;
    const id = loadedMemo.memo_id;
    const title = loadedMemo.title;
    try {
      if (autosaveTimerRef.current) {
        window.clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      dirtyRef.current = false;
      conflictRef.current = false;
      latestMemoIdRef.current = null;
      hydratedMemoIdRef.current = null;
      if (inFlightSaveRef.current) {
        await inFlightSaveRef.current;
      }
      await api.deleteMemo(projectSlug, id);
      setActiveMemoId(null);
      await refreshMemoList();
      await onDataMutated();
      onToast(`已删除 Memo「${title}」`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : "删除 Memo 失败", true);
    }
  };

  const handleSaveConflictCopy = async () => {
    if (!loadedMemo) return;
    try {
      const copy = await api.createMemo(projectSlug, {
        title: `${latestTitleRef.current || loadedMemo.title}（冲突副本）`,
        scope: loadedMemo.scope,
        code_id: loadedMemo.code_id ?? null,
        markdown: latestMarkdownRef.current,
      });
      if (conflictDiskMemo) {
        expectedUpdatedAtRef.current = conflictDiskMemo.updated_at;
        latestTitleRef.current = conflictDiskMemo.title;
        latestMarkdownRef.current = conflictDiskMemo.markdown;
        setLoadedMemo(conflictDiskMemo);
        setTitleDraft(conflictDiskMemo.title);
        setMarkdownDraft(conflictDiskMemo.markdown);
        if (editor) {
          hydratingRef.current = true;
          editor.commands.setContent(conflictDiskMemo.markdown, { contentType: "markdown" });
          hydratingRef.current = false;
        }
      }
      dirtyRef.current = false;
      conflictRef.current = false;
      setConflictDiskMemo(null);
      setSaveState("saved");
      await refreshMemoList();
      onToast(`已另存冲突副本「${copy.title}」`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : "另存副本失败", true);
    }
  };

  const handleDiscardForDisk = () => {
    if (!conflictDiskMemo) return;
    if (autosaveTimerRef.current) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    expectedUpdatedAtRef.current = conflictDiskMemo.updated_at;
    latestTitleRef.current = conflictDiskMemo.title;
    latestMarkdownRef.current = conflictDiskMemo.markdown;
    dirtyRef.current = false;
    conflictRef.current = false;
    setLoadedMemo(conflictDiskMemo);
    setTitleDraft(conflictDiskMemo.title);
    setMarkdownDraft(conflictDiskMemo.markdown);
    setConflictDiskMemo(null);
    setSaveState("idle");
    if (editor) {
      hydratingRef.current = true;
      editor.commands.setContent(conflictDiskMemo.markdown, { contentType: "markdown" });
      hydratingRef.current = false;
    }
  };

  const visibleMemos = useMemo(() => {
    return memos.filter((m) => {
      if (scopeFilter !== "all" && m.scope !== scopeFilter) return false;
      if (searchIds && !searchIds.has(m.memo_id)) return false;
      return true;
    });
  }, [memos, scopeFilter, searchIds]);

  const findMatchCount = useMemo(() => {
    const q = findQuery.trim().toLowerCase();
    if (!q) return 0;
    const hay = markdownDraft.toLowerCase();
    let count = 0;
    let from = 0;
    while (from <= hay.length - q.length) {
      const idx = hay.indexOf(q, from);
      if (idx === -1) break;
      count++;
      from = idx + q.length;
    }
    return count;
  }, [findQuery, markdownDraft]);

  const filteredQuotes = useMemo(() => {
    const needle = quoteSearch.trim().toLowerCase();
    return projectQuotes
      .filter((q) => {
        if (!needle) return true;
        const txt =
          q.target.kind === "pdf_region" ? formatQuotationPreview(q).toLowerCase()
          : q.target.kind === "text_span"
            ? q.target.exact.toLowerCase()
            : q.target.kind === "multi_span"
              ? q.target.segments.map((s) => s.exact).join(" ").toLowerCase()
              : q.quotation_id.toLowerCase();
        const srcTitle = (sourceMap.get(q.source_id)?.title ?? "").toLowerCase();
        return txt.includes(needle) || srcTitle.includes(needle) || q.quotation_id.toLowerCase().includes(needle);
      })
      .slice(0, 25);
  }, [projectQuotes, quoteSearch, sourceMap]);

  return (
    <div
      className={`memo-shell${compact ? " compact" : ""}`}
      data-testid={testId ?? (compact ? "memo-compact-workspace" : "memo-workspace")}
    >
      {/* Left Memo List (hidden in compact sidebar/split mode; replaced by compact switcher bar) */}
      {!compact && (
      <aside className="memo-list-pane">
        <div className="memo-list-head">
          <strong style={{ fontSize: "var(--fs-sm)", color: "var(--ink)" }}>分析 Memo ({memos.length})</strong>
          <button
            type="button"
            className="micro-btn"
            data-testid="memo-new-btn"
            onClick={() => setShowNew((v) => !v)}
          >
            + 新建
          </button>
        </div>

        {showNew && (
          <form className="inline-panel-box" style={{ margin: 8 }} onSubmit={handleCreateMemo} data-testid="memo-new-form">
            <input
              className="flat-input"
              placeholder="Memo 标题"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              autoFocus
            />
            <div style={{ display: "flex", gap: 4 }}>
              <button
                type="button"
                className={`filter-chip${newScope === "free" ? " active" : ""}`}
                onClick={() => setNewScope("free")}
              >
                自由主题
              </button>
              <button
                type="button"
                className={`filter-chip${newScope === "code" ? " active" : ""}`}
                disabled={activeCodes.length === 0}
                onClick={() => setNewScope("code")}
              >
                绑定编码
              </button>
            </div>
            {newScope === "code" && (
              <select
                className="flat-select"
                value={resolvedNewCodeId}
                onChange={(e) => setNewCodeId(e.target.value)}
              >
                {activeCodes.map((c) => (
                  <option key={c.code_id} value={c.code_id}>
                    {c.name}
                  </option>
                ))}
              </select>
            )}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 4 }}>
              <button type="button" className="flat-btn" onClick={() => setShowNew(false)}>
                取消
              </button>
              <button type="submit" className="flat-btn primary" disabled={!newTitle.trim()}>
                创建
              </button>
            </div>
          </form>
        )}

        <div className="flat-bar" style={{ padding: "6px 8px" }}>
          <input
            className="flat-input"
            placeholder="全文搜 Memo…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>
        <div className="filter-strip" style={{ padding: "0 8px 6px" }}>
          {(
            [
              ["all", "全部"],
              ["free", "主题"],
              ["code", "编码"],
            ] as const
          ).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              className={`filter-chip${scopeFilter === k ? " active" : ""}`}
              onClick={() => setScopeFilter(k)}
            >
              {lbl}
            </button>
          ))}
        </div>

        <div className="memo-list-scroll">
          {visibleMemos.length === 0 ? (
            <div style={{ padding: "10px 12px", fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>
              暂无分析 Memo，点右上角「+ 新建」开始记录跨会话思考。
            </div>
          ) : (
            visibleMemos.map((m) => {
              const linkedCode = m.code_id ? codeMap.get(m.code_id) : null;
              return (
                <div
                  key={m.memo_id}
                  className={`memo-list-item${m.memo_id === activeMemoId ? " active" : ""}`}
                  data-testid={`memo-item-${m.memo_id}`}
                  onClick={() => setActiveMemoId(m.memo_id)}
                >
                  <div style={{ fontSize: "var(--fs-sm)", fontWeight: 550, color: "var(--ink)" }}>
                    {m.title}
                  </div>
                  <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)", display: "flex", gap: 5, alignItems: "center" }}>
                    {linkedCode ? (
                      <>
                        <span className="code-dot" style={{ background: linkedCode.color }} />
                        <span>{linkedCode.name}</span>
                      </>
                    ) : (
                      <span>自由主题</span>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </aside>
      )}

      {/* Right TipTap Rich Markdown Editor */}
      <section className="memo-editor-pane">
        {compact && (
          <div className="memo-compact-bar">
            <select
              className="flat-select"
              style={{ flex: 1, minWidth: 0 }}
              value={activeMemoId ?? ""}
              onChange={(e) => setActiveMemoId(e.target.value || null)}
              aria-label="选择 Memo"
              data-testid="memo-compact-select"
            >
              {memos.length === 0 && <option value="">暂无 Memo</option>}
              {memos.map((m) => (
                <option key={m.memo_id} value={m.memo_id}>
                  {m.title}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="micro-btn"
              data-testid="memo-compact-new-btn"
              onClick={() => setShowNew((v) => !v)}
            >
              + 新建
            </button>
          </div>
        )}
        {compact && showNew && (
          <form className="inline-panel-box" style={{ margin: "6px 10px" }} onSubmit={handleCreateMemo} data-testid="memo-compact-new-form">
            <input
              className="flat-input"
              placeholder="Memo 标题"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              autoFocus
            />
            <div style={{ display: "flex", gap: 4 }}>
              <button
                type="button"
                className={`filter-chip${newScope === "free" ? " active" : ""}`}
                onClick={() => setNewScope("free")}
              >
                自由主题
              </button>
              <button
                type="button"
                className={`filter-chip${newScope === "code" ? " active" : ""}`}
                disabled={activeCodes.length === 0}
                onClick={() => setNewScope("code")}
              >
                绑定编码
              </button>
            </div>
            {newScope === "code" && (
              <select
                className="flat-select"
                value={resolvedNewCodeId}
                onChange={(e) => setNewCodeId(e.target.value)}
              >
                {activeCodes.map((c) => (
                  <option key={c.code_id} value={c.code_id}>
                    {c.name}
                  </option>
                ))}
              </select>
            )}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 4 }}>
              <button type="button" className="flat-btn" onClick={() => setShowNew(false)}>
                取消
              </button>
              <button type="submit" className="flat-btn primary" disabled={!newTitle.trim()}>
                创建
              </button>
            </div>
          </form>
        )}
        {!loadedMemo ? (
          <div style={{ padding: compact ? 16 : 28, fontSize: "var(--fs-sm)", color: "var(--text-3)" }}>
            {compact
              ? "点上方「+ 新建」开始边读边写 Memo，或在任意高亮片段点「插入 Memo」自动创建。"
              : "选择左侧一篇分析 Memo，或新建一篇自由主题 / 编码级 Memo（底层落盘为标准 Markdown `.md` 文件，Obsidian 与外部 Agent 均可直接读写）。"}
          </div>
        ) : (
          <>
            <div className="memo-editor-top">
              <input
                className="memo-title-input"
                data-testid="memo-title-input"
                value={titleDraft}
                onChange={(e) => {
                  setTitleDraft(e.target.value);
                  latestTitleRef.current = e.target.value;
                  editSeqRef.current += 1;
                  dirtyRef.current = true;
                  scheduleAutosave();
                }}
                onBlur={() => void flushSave()}
              />
              <span
                style={{
                  fontSize: "var(--fs-xs)",
                  color: "var(--text-3)",
                  minWidth: 66,
                  textAlign: "right",
                  flexShrink: 0,
                  whiteSpace: "nowrap",
                }}
              >
                {saveState === "saving"
                  ? "保存中…"
                  : saveState === "saved"
                    ? "已自动保存"
                    : saveState === "conflict"
                      ? "磁盘冲突"
                      : ""}
              </span>
              <button
                type="button"
                className={`flat-btn${editMode === "wysiwyg" ? " primary" : ""}`}
                data-testid="memo-mode-wysiwyg"
                onClick={() => switchEditMode("wysiwyg")}
              >
                所见即所得
              </button>
              <button
                type="button"
                className={`flat-btn${editMode === "source" ? " primary" : ""}`}
                data-testid="memo-mode-source"
                onClick={() => switchEditMode("source")}
              >
                Markdown 源码
              </button>
              <button
                type="button"
                className="flat-btn danger"
                onClick={() => void handleDeleteActiveMemo()}
              >
                删除
              </button>
            </div>

            {/* Formatting Toolbar */}
            <div className="memo-toolbar" data-testid="memo-toolbar">
              {editMode === "wysiwyg" && editor && (
                <>
                  <button
                    type="button"
                    className={`tb-btn${editor.isActive("heading", { level: 1 }) ? " active" : ""}`}
                    onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
                  >
                    H1
                  </button>
                  <button
                    type="button"
                    className={`tb-btn${editor.isActive("heading", { level: 2 }) ? " active" : ""}`}
                    onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
                  >
                    H2
                  </button>
                  <button
                    type="button"
                    className={`tb-btn${editor.isActive("heading", { level: 3 }) ? " active" : ""}`}
                    onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
                  >
                    H3
                  </button>
                  <span className="tb-sep" />
                  <button
                    type="button"
                    className={`tb-btn${editor.isActive("bold") ? " active" : ""}`}
                    onClick={() => editor.chain().focus().toggleBold().run()}
                  >
                    B
                  </button>
                  <button
                    type="button"
                    className={`tb-btn${editor.isActive("italic") ? " active" : ""}`}
                    onClick={() => editor.chain().focus().toggleItalic().run()}
                  >
                    I
                  </button>
                  <button
                    type="button"
                    className={`tb-btn${editor.isActive("code") ? " active" : ""}`}
                    onClick={() => editor.chain().focus().toggleCode().run()}
                  >
                    `码`
                  </button>
                  <span className="tb-sep" />
                  <button
                    type="button"
                    className={`tb-btn${editor.isActive("bulletList") ? " active" : ""}`}
                    onClick={() => editor.chain().focus().toggleBulletList().run()}
                  >
                    列表
                  </button>
                  <button
                    type="button"
                    className={`tb-btn${editor.isActive("orderedList") ? " active" : ""}`}
                    onClick={() => editor.chain().focus().toggleOrderedList().run()}
                  >
                    编号
                  </button>
                  <button
                    type="button"
                    className={`tb-btn${editor.isActive("taskList") ? " active" : ""}`}
                    onClick={() => editor.chain().focus().toggleTaskList().run()}
                  >
                    清单
                  </button>
                  <button
                    type="button"
                    className={`tb-btn${editor.isActive("blockquote") ? " active" : ""}`}
                    onClick={() => editor.chain().focus().toggleBlockquote().run()}
                  >
                    引用
                  </button>
                  <button
                    type="button"
                    className={`tb-btn${editor.isActive("codeBlock") ? " active" : ""}`}
                    onClick={() => editor.chain().focus().toggleCodeBlock().run()}
                  >
                    代码块
                  </button>
                  <button
                    type="button"
                    className="tb-btn"
                    onClick={() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}
                  >
                    表格
                  </button>
                  <span className="tb-sep" />
                  <button
                    type="button"
                    className="tb-btn"
                    onClick={() => editor.chain().focus().undo().run()}
                  >
                    撤销
                  </button>
                  <button
                    type="button"
                    className="tb-btn"
                    onClick={() => editor.chain().focus().redo().run()}
                  >
                    重做
                  </button>
                  <span className="tb-sep" />
                </>
              )}
              <button
                type="button"
                className="tb-btn active"
                data-testid="memo-insert-quote-btn"
                onClick={() => setQuotePickerOpen((v) => !v)}
              >
                + 插入证据 [[quote]]
              </button>
              <button
                type="button"
                className={`tb-btn${findOpen ? " active" : ""}`}
                onClick={() => setFindOpen((v) => !v)}
              >
                计数查找
              </button>
            </div>

            {/* 409 External Disk Conflict Bar (preserves Alt Theory's discard / copy / overwrite model!) */}
            {saveState === "conflict" && (
              <div className="memo-conflict-bar" data-testid="memo-conflict-bar">
                <span>该 Memo 在磁盘上已被外部工具或 Agent 修改，自动保存已暂停：</span>
                <div style={{ display: "flex", gap: 6 }}>
                  <button type="button" className="flat-btn" onClick={handleDiscardForDisk}>
                    放弃本地改用磁盘版
                  </button>
                  <button type="button" className="flat-btn" onClick={() => void handleSaveConflictCopy()}>
                    另存副本
                  </button>
                  <button
                    type="button"
                    className="flat-btn danger"
                    onClick={() => void flushSave({ forceOverwrite: true })}
                  >
                    强制覆盖
                  </button>
                </div>
              </div>
            )}

            {/* Find-in-Memo Bar */}
            {findOpen && (
              <div className="memo-find-bar">
                <input
                  className="flat-input"
                  style={{ width: 200 }}
                  placeholder="在当前 Memo 内查找…"
                  value={findQuery}
                  onChange={(e) => setFindQuery(e.target.value)}
                  autoFocus
                />
                <span style={{ color: "var(--text-2)" }}>
                  {findQuery.trim() ? `命中 ${findMatchCount} 处` : ""}
                </span>
                <button type="button" className="micro-btn" onClick={() => setFindOpen(false)}>
                  关闭
                </button>
              </div>
            )}

            {/* Inline Quotation Evidence Picker */}
            {quotePickerOpen && (
              <div className="memo-find-bar" style={{ flexDirection: "column", alignItems: "stretch" }} data-testid="memo-quote-picker">
                <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <input
                    className="flat-input"
                    style={{ flex: 1 }}
                    placeholder="搜索要引用的标注片段（按摘录或会话标题）…"
                    value={quoteSearch}
                    onChange={(e) => setQuoteSearch(e.target.value)}
                    autoFocus
                  />
                  <button type="button" className="micro-btn" onClick={() => setQuotePickerOpen(false)}>
                    关闭
                  </button>
                </div>
                <div style={{ maxHeight: 150, overflowY: "auto", display: "flex", flexDirection: "column", gap: 4 }}>
                  {filteredQuotes.length === 0 ? (
                    <div style={{ color: "var(--text-3)" }}>无匹配标注片段</div>
                  ) : (
                    filteredQuotes.map((q) => (
                      <button
                        key={q.quotation_id}
                        type="button"
                        className="f-row"
                        style={{ textAlign: "left", background: "var(--surface)" }}
                        data-testid={`memo-pick-quote-${q.quotation_id}`}
                        onClick={() => insertQuotationToken(q.quotation_id)}
                      >
                        <span className="lbl">
                          {formatQuotationPreview(q)}
                        </span>
                        <span className="meta">{sourceMap.get(q.source_id)?.title ?? q.source_id}</span>
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}

            {/* Editor Surface */}
            <div className="memo-body-scroll" onBlur={() => void flushSave()}>
              {editMode === "wysiwyg" ? (
                <div className="tiptap-host" data-testid="memo-tiptap-editor">
                  <EditorContent editor={editor} />
                </div>
              ) : (
                <textarea
                  ref={rawAreaRef}
                  className="memo-raw-textarea"
                  data-testid="memo-raw-textarea"
                  value={markdownDraft}
                  onChange={(e) => {
                    setMarkdownDraft(e.target.value);
                    latestMarkdownRef.current = e.target.value;
                    editSeqRef.current += 1;
                    dirtyRef.current = true;
                    scheduleAutosave();
                  }}
                />
              )}
            </div>

            {/* Live Resolved `[[quote:<qid>]]` Evidence Chips (3 states: active / trashed / purged) */}
            {resolvedLinks.length > 0 && (
              <div className="memo-evidence-bar" data-testid="memo-evidence-bar">
                <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)", fontWeight: 600 }}>
                  本文引用的证据片段（{resolvedLinks.length}）— 点击直跳原文
                </div>
                <div className="memo-evidence-chips">
                  {resolvedLinks.map((link) => (
                    <div
                      key={link.quotation_id}
                      className={`evidence-chip ${link.status}`}
                      data-testid={`memo-evidence-chip-${link.quotation_id}`}
                      title={link.excerpt || link.quotation_id}
                    >
                      {link.status === "active" && link.source_id ? (
                        <button
                          type="button"
                          className="ev-txt"
                          style={{ color: "inherit", textAlign: "left" }}
                          onClick={() => onJumpToQuotation(link.source_id!, link.quotation_id, link.block_id)}
                        >
                          「{(link.excerpt ?? link.quotation_id).slice(0, 32)}」· {link.source_title}
                        </button>
                      ) : link.status === "trashed" && link.source_id ? (
                        <>
                          <span className="ev-txt">
                            在回收站：「{(link.excerpt ?? link.quotation_id).slice(0, 24)}」
                          </span>
                          <button
                            type="button"
                            className="micro-btn"
                            onClick={async () => {
                              await api.restoreSource(projectSlug, link.source_id!);
                              await onDataMutated();
                              onToast("已从回收站恢复该引用来源");
                            }}
                          >
                            恢复
                          </button>
                        </>
                      ) : (
                        <span className="ev-txt">来源已删（{link.quotation_id}）</span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
};
