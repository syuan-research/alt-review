import { translate, useI18n } from "../i18n/index.js";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  type AgentEvidenceRefDto,
  type AgentProviderId,
  type AgentProviderInfoDto,
  type AgentWorkspaceDto,
  type AgentThreadConfigDto,
  type AgentThreadDto,
} from "../api.js";
import { ArrowUpIcon, GearIcon, StopSquareIcon } from "./Icons.js";
import { AgentMarkdown } from "./AgentMarkdown.js";
import { useStickToBottom } from "../hooks/useStickToBottom.js";

/** Alt Theory-style anti-jump textarea autosize: holds parent minHeight while measuring scrollHeight. */
function autosizeTextarea(el: HTMLTextAreaElement | null) {
  if (!el) return;
  const parent = el.parentElement;
  const held = parent?.style.minHeight ?? "";
  if (parent) parent.style.minHeight = `${parent.offsetHeight}px`;
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
  if (parent) parent.style.minHeight = held;
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  thinking?: string;
  tools?: Array<{ name: string; status: "running" | "done" }>;
  streaming?: boolean;
}

interface PendingApproval {
  provider: AgentProviderId;
  request_id: string | number;
  kind?: "confirm" | "select" | "input";
  method?: string;
  title: string;
  detail?: string;
  options?: Array<{ id: string; label: string }>;
}

interface NeedsHumanInputState {
  run_id: string;
  prompt: string;
  settled: boolean;
}

export interface AgentSidebarTabProps {
  projectSlug: string | null;
  activeSourceId: string | null;
  activeSourceTitle: string | null;
  focusedTurn: number;
  activeQuotationId: string | null;
  aiEnabled?: boolean;
  onTurnCompleted: () => Promise<number | void>;
  onRevealAiSuggestions?: () => void;
  onToast: (msg: string) => void;
  onActivityChange?: (active: boolean) => void;
}

function asObj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function asStr(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

/** Parse SSE response body stream cleanly across arbitrary UTF-8 chunk boundaries. */
async function consumeSseResponse(
  res: Response,
  signal: AbortSignal,
  onEvent: (eventName: string, payload: Record<string, unknown>) => void,
): Promise<void> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let eventName = "message";
  let dataLines: string[] = [];

  const flushFrame = () => {
    if (dataLines.length === 0) {
      eventName = "message";
      return;
    }
    const raw = dataLines.join("\n");
    dataLines = [];
    const name = eventName || "message";
    eventName = "message";
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      onEvent(name, parsed);
    } catch {
      // ignore non-json comments/frames
    }
  };

  try {
    for (;;) {
      if (signal.aborted) break;
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (line === "") {
          flushFrame();
          continue;
        }
        if (line.startsWith(":")) continue;
        const colon = line.indexOf(":");
        const field = colon === -1 ? line : line.slice(0, colon);
        let val = colon === -1 ? "" : line.slice(colon + 1);
        if (val.startsWith(" ")) val = val.slice(1);
        if (field === "event") eventName = val;
        else if (field === "data") dataLines.push(val);
      }
    }
    if (dataLines.length > 0) flushFrame();
  } finally {
    try {
      await reader.cancel();
    } catch {
      // ignore
    }
  }
}

function extractHistoryMessages(provider: AgentProviderId, state: Record<string, unknown>): ChatMessage[] {
  const out: ChatMessage[] = [];
  if (provider === "alt-theory") {
    // Alt Theory GET /sessions/:id returns `transcript: TranscriptWindow { messages, hasMore, userRows }`
    const rawTranscript = state.transcript;
    const transcript = Array.isArray(rawTranscript)
      ? rawTranscript
      : Array.isArray(asObj(rawTranscript).messages)
        ? (asObj(rawTranscript).messages as unknown[])
        : [];
    for (let i = 0; i < transcript.length; i++) {
      const item = asObj(transcript[i]);
      const role = asStr(item.role);
      const id = asStr(item.rowId) ?? asStr(item.id) ?? asStr(item.entryId) ?? `alt-${i}`;

      if (role === "tool") {
        // Attach tool call pills to the surrounding assistant turn; skip raw tool result blobs
        if (asStr(item.toolType) === "call" || (!asStr(item.toolType) && asStr(item.toolName))) {
          const toolName = asStr(item.toolName) ?? "tool";
          const last = out[out.length - 1];
          if (last && last.role === "assistant") {
            last.tools = [...(last.tools ?? []), { name: toolName, status: "done" }];
          } else {
            out.push({
              id,
              role: "assistant",
              text: "",
              tools: [{ name: toolName, status: "done" }],
            });
          }
        }
        continue;
      }

      const text =
        asStr(item.text) ??
        asStr(item.content) ??
        (Array.isArray(item.parts)
          ? item.parts
              .map((p) => asStr(asObj(p).text) ?? "")
              .filter(Boolean)
              .join("\n")
          : "");
      const thinking = asStr(item.thinking);
      if (!text && !thinking) continue;

      if (role === "assistant") {
        // Merge into an assistant bubble that only holds thinking/tools so far
        const last = out[out.length - 1];
        if (last && last.role === "assistant" && !last.text && (last.tools?.length || last.thinking)) {
          last.text = text ?? "";
          if (thinking) last.thinking = last.thinking ? `${last.thinking}\n${thinking}` : thinking;
          continue;
        }
        out.push({ id, role: "assistant", text: text ?? "", thinking });
      } else if (role === "user") {
        out.push({ id, role: "user", text: text ?? "" });
      } else if (role === "system" && text) {
        out.push({ id, role: "system", text });
      }
    }
    return out;
  }

  // Codex: state.history.data is returned descending (newest first) -> reverse to chronological order
  const history = asObj(state.history);
  const turns = Array.isArray(history.data) ? [...history.data].reverse() : [];
  for (let t = 0; t < turns.length; t++) {
    const turn = asObj(turns[t]);
    const items = Array.isArray(turn.items) ? turn.items : [];
    for (let i = 0; i < items.length; i++) {
      const item = asObj(items[i]);
      const type = asStr(item.type) ?? "";
      if (type === "userMessage" || type === "user_message") {
        const content = Array.isArray(item.content) ? item.content : [];
        const text = content
          .map((c) => asStr(asObj(c).text) ?? "")
          .filter(Boolean)
          .join("\n");
        if (text) out.push({ id: asStr(item.id) ?? `cx-u-${t}-${i}`, role: "user", text });
      } else if (type === "agentMessage" || type === "assistantMessage" || type === "agent_message") {
        const text =
          asStr(item.text) ??
          (Array.isArray(item.content)
            ? item.content.map((c) => asStr(asObj(c).text) ?? "").filter(Boolean).join("\n")
            : "");
        if (text) out.push({ id: asStr(item.id) ?? `cx-a-${t}-${i}`, role: "assistant", text });
      }
    }
  }
  return out;
}

function extractPendingApprovals(provider: AgentProviderId, state: Record<string, unknown>): PendingApproval[] {
  const pending = Array.isArray(state.pending) ? state.pending : [];
  const out: PendingApproval[] = [];
  for (const raw of pending) {
    const obj = asObj(raw);
    if (provider === "alt-theory") {
      const approvalId = asStr(obj.approvalId);
      if (!approvalId) continue;
      const kind = asStr(obj.kind) as PendingApproval["kind"];
      const opts = Array.isArray(obj.options)
        ? obj.options.map((o, idx) => {
            if (typeof o === "string") return { id: o, label: o };
            const oo = asObj(o);
            const id = asStr(oo.id) ?? asStr(oo.value) ?? String(idx);
            const label = asStr(oo.label) ?? id;
            return { id, label };
          })
        : undefined;
      out.push({
        provider: "alt-theory",
        request_id: approvalId,
        kind: kind ?? "confirm",
        title: asStr(obj.title) ?? asStr(obj.prompt) ?? asStr(obj.message) ?? translate("k0218"),
        detail: asStr(obj.detail) ?? asStr(obj.command) ?? asStr(obj.description),
        options: opts,
      });
    } else {
      const evData = obj.type === "approval_required" ? asObj(obj.data) : obj;
      const reqId = evData.request_id;
      if (typeof reqId !== "string" && typeof reqId !== "number") continue;
      const params = asObj(evData.params);
      out.push({
        provider: "codex",
        request_id: reqId,
        method: asStr(evData.method),
        title: asStr(evData.method) ?? translate("k0219"),
        detail:
          asStr(params.command) ??
          asStr(params.reason) ??
          asStr(params.question) ??
          (Object.keys(params).length > 0 ? JSON.stringify(params).slice(0, 220) : undefined),
      });
    }
  }
  return out;
}

export const AgentSidebarTab: React.FC<AgentSidebarTabProps> = ({
  projectSlug,
  activeSourceId,
  activeSourceTitle,
  focusedTurn,
  activeQuotationId,
  aiEnabled = false,
  onTurnCompleted,
  onRevealAiSuggestions,
  onToast,
  onActivityChange,
}) => {
  const { t: __t } = useI18n();
  const [providers, setProviders] = useState<AgentProviderInfoDto[]>([]);
  const [threads, setThreads] = useState<AgentThreadDto[]>([]);
  const [discoveryWarning, setDiscoveryWarning] = useState<string | null>(null);
  const [selectedProvider, setSelectedProvider] = useState<AgentProviderId>("alt-theory");
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [threadRefreshNonce, setThreadRefreshNonce] = useState(0);
  const [loadingInit, setLoadingInit] = useState(false);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<PendingApproval[]>([]);
  const [needsInput, setNeedsInput] = useState<NeedsHumanInputState | null>(null);
  const [needsInputDraft, setNeedsInputDraft] = useState("");
  const [approvalInputDraft, setApprovalInputDraft] = useState("");
  const [running, setRunning] = useState(false);
  const [activeTurnId, setActiveTurnId] = useState<string | undefined>(undefined);
  const [activeRunId, setActiveRunId] = useState<string | undefined>(undefined);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [newStagingHintCount, setNewStagingHintCount] = useState(0);

  // Composer state + localStorage draft persistence (400ms debounce)
  const draftStorageKey = projectSlug
    ? `tc:agent-draft:${projectSlug}:${activeThreadId ?? "new"}`
    : null;
  const [draft, setDraft] = useState("");
  const draftRestoredKeyRef = useRef<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const cfgGrabStartRef = useRef<{ y: number; dragged: boolean } | null>(null);
  const thinkDownPosRef = useRef<{ x: number; y: number } | null>(null);
  const [attachedRefs, setAttachedRefs] = useState<AgentEvidenceRefDto[]>([]);
  const [dropRefHover, setDropRefHover] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [modelValue, setModelValue] = useState("");
  const [customWorkspace, setCustomWorkspace] = useState<string | null>(null);
  const [savingWorkspace, setSavingWorkspace] = useState(false);
  const [effortValue, setEffortValue] = useState("");
  const [approvalMode, setApprovalMode] = useState("");
  const [visibility, setVisibility] = useState<"visible" | "background">("visible");

  // Restore saved draft when switching project/thread
  useEffect(() => {
    draftRestoredKeyRef.current = draftStorageKey;
    if (!draftStorageKey) {
      setDraft("");
      return;
    }
    try {
      const saved = window.localStorage.getItem(draftStorageKey) ?? "";
      setDraft(saved);
    } catch {
      // ignore storage errors
    }
  }, [draftStorageKey]);

  // Persist draft with 400ms debounce
  useEffect(() => {
    if (!draftStorageKey || draftRestoredKeyRef.current !== draftStorageKey) return;
    const key = draftStorageKey;
    const val = draft;
    const t = window.setTimeout(() => {
      try {
        if (val) window.localStorage.setItem(key, val);
        else window.localStorage.removeItem(key);
      } catch {
        // ignore quota errors
      }
    }, 400);
    return () => window.clearTimeout(t);
  }, [draft, draftStorageKey]);

  // Auto-grow composer textarea smoothly up to CSS max-height, and re-measure on pane resize
  useEffect(() => {
    autosizeTextarea(textareaRef.current);
  }, [draft]);
  useEffect(() => {
    const el = textareaRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let w = el.clientWidth;
    const obs = new ResizeObserver(() => {
      if (el.clientWidth === w) return;
      w = el.clientWidth;
      autosizeTextarea(el);
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const notifyTurnCompleted = useCallback(async () => {
    const count = await onTurnCompleted();
    if (typeof count === "number" && count > 0) {
      setNewStagingHintCount(count);
    }
  }, [onTurnCompleted]);

  const streamAbortRef = useRef<AbortController | null>(null);
  const { scrollRef: chatScrollRef, scrollToBottom } = useStickToBottom(
    `${projectSlug ?? ""}:${activeThreadId ?? ""}`,
  );
  const skipNextThreadLoadRef = useRef<string | null>(null);
  const activeRunIdRef = useRef<string | undefined>(undefined);
  const activeTurnIdRef = useRef<string | undefined>(undefined);
  const runningRef = useRef(false);
  const lastFocusSyncAtRef = useRef(0);
  const lastLoadedThreadIdRef = useRef<string | null>(null);

  useEffect(() => {
    runningRef.current = running;
  }, [running]);

  const setActiveRun = useCallback((runId: string | undefined) => {
    activeRunIdRef.current = runId;
    setActiveRunId(runId);
  }, []);

  const setActiveTurn = useCallback((turnId: string | undefined) => {
    activeTurnIdRef.current = turnId;
    setActiveTurnId(turnId);
  }, []);

  const activeThread = useMemo(
    () => threads.find((t) => t.thread_id === activeThreadId) ?? null,
    [threads, activeThreadId],
  );

  const providerInfoMap = useMemo(() => {
    const m = new Map<AgentProviderId, AgentProviderInfoDto>();
    for (const p of providers) m.set(p.provider, p);
    return m;
  }, [providers]);

  const currentProviderInfo = providerInfoMap.get(activeThread?.provider ?? selectedProvider);

  useEffect(() => {
    onActivityChange?.(running || pendingApprovals.length > 0 || Boolean(needsInput));
  }, [running, pendingApprovals.length, needsInput, onActivityChange]);

  const lastAssistantIdx = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === "assistant") return i;
    }
    return -1;
  }, [messages]);

  // Abort active SSE stream on unmount or project change
  const abortStream = useCallback(() => {
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
  }, []);

  useEffect(() => abortStream, [abortStream]);

  const loadProvidersAndThreads = useCallback(async () => {
    if (!projectSlug) return;
    setLoadingInit(true);
    setStreamError(null);
    try {
      const [provRes, threadRes] = await Promise.all([
        api.listAgentProviders(projectSlug),
        api.listAgentThreads(projectSlug, { discover: true }),
      ]);
      setProviders(provRes.providers);
      setThreads(threadRes.threads);
      setDiscoveryWarning(threadRes.discovery_warning ?? null);

      // Prefer last_provider if ready, otherwise pick whichever provider is ready
      const readyFirst = provRes.providers.find((p) => p.status === "ready");
      if (threadRes.last_provider) {
        setSelectedProvider(threadRes.last_provider);
      } else if (readyFirst) {
        setSelectedProvider(readyFirst.provider);
      }

      if (threadRes.threads.length > 0) {
        setActiveThreadId((prev) =>
          prev && threadRes.threads.some((t) => t.thread_id === prev)
            ? prev
            : threadRes.threads[0].thread_id,
        );
        // Always re-fetch the active thread transcript on manual refresh (↻), even if activeThreadId didn't change
        setThreadRefreshNonce((n) => n + 1);
      } else {
        setActiveThreadId(null);
        setMessages([]);
      }
    } catch (err) {
      setStreamError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingInit(false);
    }
  }, [projectSlug]);

  useEffect(() => {
    abortStream();
    skipNextThreadLoadRef.current = null;
    setActiveThreadId(null);
    setMessages([]);
    setPendingApprovals([]);
    setNeedsInput(null);
    setAttachedRefs([]);
    setRunning(false);
    setActiveRun(undefined);
    setActiveTurn(undefined);
    if (projectSlug) void loadProvidersAndThreads();
  }, [projectSlug, abortStream, loadProvidersAndThreads, setActiveRun, setActiveTurn]);

  const availableModels = useMemo(() => {
    const caps = asObj(currentProviderInfo?.capabilities);
    const list = Array.isArray(caps.models) ? caps.models : [];
    return list.flatMap((raw) => {
      const model = asObj(raw);
      const id = asStr(model.id);
      const provider = asStr(model.provider) ?? (currentProviderInfo?.provider === "codex" ? "openai" : undefined);
      if (!id || !provider) return [];
      const key = provider + "/" + id;
      return [{ key, model: { provider, id } }];
    });
  }, [currentProviderInfo]);
  const selectedModel = availableModels.find((entry) => entry.key === modelValue)
    ?? availableModels.find((entry) => entry.model.id === modelValue);

  const workspaceProvider = activeThread?.provider ?? selectedProvider;
  const workspace = currentProviderInfo?.workspace;
  const projectId = workspace && "project_id" in workspace ? workspace.project_id : "";
  const customCwd = workspace && "cwd" in workspace ? workspace.cwd : "";
  const projectOptions = currentProviderInfo?.capabilities?.projects;
  const availableProjects = Array.isArray(projectOptions) ? projectOptions.flatMap((raw) => {
    const item = asObj(raw);
    const id = asStr(item.id);
    const primary = asStr(item.primary_dir);
    if (!id || !primary) return [];
    const additional = Array.isArray(item.additional_dirs) ? item.additional_dirs.filter((dir) => typeof dir === "string") : [];
    return [{ id, name: asStr(item.name) ?? primary, folders: [primary, ...additional] }];
  }) : [];

  useEffect(() => setCustomWorkspace(null), [projectSlug, workspaceProvider]);

  const saveWorkspace = async (binding: AgentWorkspaceDto | null) => {
    if (!projectSlug) return;
    setSavingWorkspace(true);
    try {
      await api.setAgentWorkspace(projectSlug, workspaceProvider, binding);
      const { providers: updates } = await api.listAgentProviders(projectSlug);
      const updated = updates.find((item) => item.provider === workspaceProvider);
      if (updated) setProviders((previous) => previous.map((item) => item.provider === workspaceProvider ? updated : item));
      setCustomWorkspace(null);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingWorkspace(false);
    }
  };

  const availablePermissions = useMemo(() => {
    const caps = asObj(currentProviderInfo?.capabilities);
    return Array.isArray(caps.permissions)
      ? caps.permissions.filter((p): p is string => typeof p === "string")
      : [];
  }, [currentProviderInfo]);

  const handleSseEvent = useCallback(
    (provider: AgentProviderId, eventName: string, envelope: Record<string, unknown>) => {
      const data = asObj(envelope.data);
      if (eventName === "accepted") {
        setRunning(true);
        const runId = asStr(data.run_id);
        const turnId = asStr(data.turn_id);
        if (runId) setActiveRun(runId);
        if (turnId) setActiveTurn(turnId);
        return;
      }
      if (eventName === "bridge_error" || eventName === "provider_disconnected") {
        setRunning(false);
        setStreamError(asStr(data.message) ?? __t("k0220"));
        return;
      }

      if (provider === "alt-theory") {
        if (eventName === "assistant_delta") {
          const delta = asStr(data.text) ?? "";
          if (!delta) return;
          setMessages((prev) => {
            const last = prev[prev.length - 1];
            if (last && last.role === "assistant" && last.streaming) {
              return [...prev.slice(0, -1), { ...last, text: last.text + delta }];
            }
            return [...prev, { id: `asst-${Date.now()}`, role: "assistant", text: delta, streaming: true }];
          });
        } else if (eventName === "thinking_delta") {
          const delta = asStr(data.text) ?? "";
          if (!delta) return;
          setMessages((prev) => {
            const last = prev[prev.length - 1];
            if (last && last.role === "assistant" && last.streaming) {
              return [...prev.slice(0, -1), { ...last, thinking: (last.thinking ?? "") + delta }];
            }
            return [
              ...prev,
              { id: `asst-${Date.now()}`, role: "assistant", text: "", thinking: delta, streaming: true },
            ];
          });
        } else if (eventName === "tool_started") {
          const toolName = asStr(data.name) ?? asStr(data.toolName) ?? "tool";
          setMessages((prev) => {
            const last = prev[prev.length - 1];
            if (last && last.role === "assistant" && last.streaming) {
              return [
                ...prev.slice(0, -1),
                { ...last, tools: [...(last.tools ?? []), { name: toolName, status: "running" }] },
              ];
            }
            return [
              ...prev,
              {
                id: `asst-${Date.now()}`,
                role: "assistant",
                text: "",
                tools: [{ name: toolName, status: "running" }],
                streaming: true,
              },
            ];
          });
        } else if (eventName === "tool_finished") {
          const toolName = asStr(data.name) ?? asStr(data.toolName);
          setMessages((prev) => {
            const last = prev[prev.length - 1];
            if (!last || !last.tools?.length) return prev;
            const nextTools = last.tools.map((t, idx) =>
              (toolName ? t.name === toolName : idx === last.tools!.length - 1) && t.status === "running"
                ? { ...t, status: "done" as const }
                : t,
            );
            return [...prev.slice(0, -1), { ...last, tools: nextTools }];
          });
        } else if (eventName === "approval_required") {
          const approvalId = asStr(data.approvalId);
          if (approvalId) {
            const opts = Array.isArray(data.options)
              ? data.options.map((o, idx) => {
                  if (typeof o === "string") return { id: o, label: o };
                  const oo = asObj(o);
                  const id = asStr(oo.id) ?? asStr(oo.value) ?? String(idx);
                  return { id, label: asStr(oo.label) ?? id };
                })
              : undefined;
            setPendingApprovals((prev) => [
              ...prev.filter((p) => p.request_id !== approvalId),
              {
                provider: "alt-theory",
                request_id: approvalId,
                kind: (asStr(data.kind) as PendingApproval["kind"]) ?? "confirm",
                title: asStr(data.title) ?? asStr(data.prompt) ?? asStr(data.message) ?? __t("k0218"),
                detail: asStr(data.detail) ?? asStr(data.command),
                options: opts,
              },
            ]);
          }
        } else if (eventName === "needs_human_input") {
          const runId = asStr(data.runId) ?? activeRunIdRef.current ?? "";
          const hi = asObj(data.humanInput);
          const prompt = asStr(hi.question) ?? asStr(hi.prompt) ?? asStr(data.message) ?? __t("k0221");
          setNeedsInput({ run_id: runId, prompt, settled: false });
        } else if (eventName === "run_completed" || eventName === "run_failed" || eventName === "run_interrupted") {
          setRunning(false);
          setActiveTurn(undefined);
          setMessages((prev) =>
            prev.map((m, idx) => (idx === prev.length - 1 && m.streaming ? { ...m, streaming: false } : m)),
          );
          if (eventName === "run_interrupted") {
            setNeedsInput((prev) => (prev ? { ...prev, settled: true } : prev));
          } else {
            setNeedsInput(null);
          }
          if (eventName === "run_failed") {
            setStreamError(asStr(asObj(data.run).error) ?? asStr(data.error) ?? __t("k0222"));
          }
          void notifyTurnCompleted();
        }
        return;
      }

      // Codex native JSON-RPC notifications
      if (eventName === "turn/started") {
        setRunning(true);
        const tid = asStr(asObj(data.turn).id);
        if (tid) setActiveTurn(tid);
      } else if (eventName === "item/agentMessage/delta") {
        const delta = asStr(data.delta) ?? "";
        if (!delta) return;
        setMessages((prev) => {
          const last = prev[prev.length - 1];
          if (last && last.role === "assistant" && last.streaming) {
            return [...prev.slice(0, -1), { ...last, text: last.text + delta }];
          }
          return [...prev, { id: `cx-${Date.now()}`, role: "assistant", text: delta, streaming: true }];
        });
      } else if (eventName === "item/reasoning/summaryTextDelta" || eventName === "item/reasoning/textDelta") {
        const delta = asStr(data.delta) ?? "";
        if (!delta) return;
        setMessages((prev) => {
          const last = prev[prev.length - 1];
          if (last && last.role === "assistant" && last.streaming) {
            return [...prev.slice(0, -1), { ...last, thinking: (last.thinking ?? "") + delta }];
          }
          return [
            ...prev,
            { id: `cx-${Date.now()}`, role: "assistant", text: "", thinking: delta, streaming: true },
          ];
        });
      } else if (eventName === "approval_required") {
        const reqId = data.request_id;
        if (typeof reqId === "string" || typeof reqId === "number") {
          const params = asObj(data.params);
          setPendingApprovals((prev) => [
            ...prev.filter((p) => p.request_id !== reqId),
            {
              provider: "codex",
              request_id: reqId,
              method: asStr(data.method),
              title: asStr(data.method) ?? __t("k0219"),
              detail:
                asStr(params.command) ??
                asStr(params.reason) ??
                asStr(params.question) ??
                (Object.keys(params).length > 0 ? JSON.stringify(params).slice(0, 220) : undefined),
            },
          ]);
        }
      } else if (eventName === "serverRequest/resolved") {
        const reqId = data.requestId;
        if (typeof reqId === "string" || typeof reqId === "number") {
          setPendingApprovals((prev) => prev.filter((p) => p.request_id !== reqId));
        }
      } else if (eventName === "turn/completed") {
        setRunning(false);
        setActiveTurn(undefined);
        setMessages((prev) =>
          prev.map((m, idx) => (idx === prev.length - 1 && m.streaming ? { ...m, streaming: false } : m)),
        );
        void notifyTurnCompleted();
      } else if (eventName === "error") {
        setStreamError(asStr(data.message) ?? __t("k0223"));
      }
    },
    [notifyTurnCompleted, setActiveRun, setActiveTurn],
  );

  const openEventsFollow = useCallback(
    async (slug: string, thread: AgentThreadDto) => {
      abortStream();
      const ctrl = new AbortController();
      streamAbortRef.current = ctrl;
      try {
        const res = await fetch(api.agentEventStreamUrl(slug, thread.thread_id), {
          headers: { Accept: "text/event-stream" },
          signal: ctrl.signal,
        });
        if (!res.ok) return;
        await consumeSseResponse(res, ctrl.signal, (name, env) =>
          handleSseEvent(thread.provider, name, env),
        );
      } catch (err) {
        if (!ctrl.signal.aborted) {
          setStreamError(err instanceof Error ? err.message : String(err));
        }
      }
    },
    [abortStream, handleSseEvent],
  );

  // Re-sync active thread when user returns from Alt Theory / Codex desktop window
  useEffect(() => {
    if (!projectSlug || !activeThreadId) return;
    const triggerSync = () => {
      if (document.visibilityState === "hidden") return;
      if (runningRef.current) return;
      const now = Date.now();
      if (now - lastFocusSyncAtRef.current < 2000) return;
      lastFocusSyncAtRef.current = now;
      setThreadRefreshNonce((n) => n + 1);
    };
    window.addEventListener("focus", triggerSync);
    document.addEventListener("visibilitychange", triggerSync);
    return () => {
      window.removeEventListener("focus", triggerSync);
      document.removeEventListener("visibilitychange", triggerSync);
    };
  }, [projectSlug, activeThreadId]);

  // Load selected thread history & state
  useEffect(() => {
    if (!projectSlug) return;
    if (!activeThreadId) {
      lastLoadedThreadIdRef.current = null;
      abortStream();
      setRunning(false);
      setActiveRun(undefined);
      setActiveTurn(undefined);
      setPendingApprovals([]);
      setNeedsInput(null);
      setStreamError(null);
      return;
    }
    if (skipNextThreadLoadRef.current === activeThreadId) {
      skipNextThreadLoadRef.current = null;
      lastLoadedThreadIdRef.current = activeThreadId;
      return;
    }
    const thread = threads.find((t) => t.thread_id === activeThreadId);
    if (!thread) return;
    const isSameThreadRefresh = lastLoadedThreadIdRef.current === activeThreadId;
    lastLoadedThreadIdRef.current = activeThreadId;
    if (isSameThreadRefresh && runningRef.current) return;

    let cancelled = false;
    if (!isSameThreadRefresh) {
      abortStream();
      setStreamError(null);
      setPendingApprovals([]);
      setNeedsInput(null);
      setRunning(false);
      setActiveRun(undefined);
      setActiveTurn(undefined);
      setSelectedProvider(thread.provider);
      setVisibility(thread.visibility);
      setApprovalMode(thread.config.approval_mode ?? "");
      setEffortValue(thread.config.reasoning_effort ?? "");
      if (typeof thread.config.model === "string") setModelValue(thread.config.model);
      else if (thread.config.model) setModelValue(`${thread.config.model.provider}/${thread.config.model.id}`);
      else setModelValue("");
    }

    api
      .getAgentThread(projectSlug, activeThreadId)
      .then(({ state }) => {
        if (cancelled) return;
        setStreamError(null);
        setMessages(extractHistoryMessages(thread.provider, state));
        setPendingApprovals(extractPendingApprovals(thread.provider, state));
        const liveRun = asObj(state.run);
        const liveRunStatus = asStr(liveRun.status);
        const turnId = asStr(state.turn_id) ?? asStr(liveRun.turnId);
        const isLive =
          thread.provider === "alt-theory"
            ? Boolean(state.live && typeof state.live === "object") ||
              state.live === true ||
              ((liveRunStatus === "running" || liveRunStatus === "accepted") && !liveRun.completedAt)
            : Boolean(turnId);
        setRunning(isLive);
        setActiveTurn(turnId);
        setActiveRun(asStr(liveRun.runId));
        if (thread.provider === "alt-theory" && liveRun.status === "needs_human_input" && liveRun.completedAt) {
          setNeedsInput({
            run_id: asStr(liveRun.runId) ?? "",
            prompt: __t("k0224"),
            settled: true,
          });
        } else {
          setNeedsInput(null);
        }
        if (isLive) {
          void openEventsFollow(projectSlug, thread);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setStreamError(err instanceof Error ? err.message : String(err));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [projectSlug, activeThreadId, threadRefreshNonce]);

  const handleNewThread = async (providerOverride?: AgentProviderId) => {
    if (!projectSlug) return;
    const prov = providerOverride ?? selectedProvider;
    const info = providerInfoMap.get(prov);
    if (info && info.status !== "ready") {
      onToast(
        prov === "alt-theory"
          ? __t("k0225")
          : __t("k0226", { v0: info.status, v1: info.detail ?? __t("k0227") }),
      );
      return;
    }
    try {
      const { thread } = await api.createAgentThread(projectSlug, {
        provider: prov,
        visibility,
        model: prov === workspaceProvider ? selectedModel?.model ?? (modelValue || undefined) : undefined,
        approval_mode: approvalMode || undefined,
        reasoning_effort: effortValue || undefined,
        evidence_refs: attachedRefs.length > 0 ? attachedRefs : undefined,
      });
      setThreads((prev) => [thread, ...prev.filter((t) => t.thread_id !== thread.thread_id)]);
      setActiveThreadId(thread.thread_id);
      setMessages([]);
      setPendingApprovals([]);
      setNeedsInput(null);
      setStreamError(null);
    } catch (err) {
      setStreamError(err instanceof Error ? err.message : String(err));
    }
  };

  const appendEvidenceRef = (ref: AgentEvidenceRefDto) => {
    setAttachedRefs((prev) => {
      const exists = prev.some(
        (r) =>
          r.source_id === ref.source_id &&
          r.turn_idx === ref.turn_idx &&
          r.quotation_id === ref.quotation_id,
      );
      return exists ? prev : [...prev, ref];
    });
  };

  const handleAttachCurrentContext = () => {
    if (!activeSourceId) return;
    appendEvidenceRef({
      source_id: activeSourceId,
      turn_idx: focusedTurn,
      ...(activeQuotationId ? { quotation_id: activeQuotationId, blind: true } : {}),
    });
  };

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!projectSlug) return;
    const text = draft.trim();
    if (!text && attachedRefs.length === 0) return;

    let targetThread = activeThread;
    if (!targetThread) {
      const info = providerInfoMap.get(selectedProvider);
      if (info && info.status !== "ready") {
        setStreamError(
          selectedProvider === "alt-theory"
            ? __t("k0228")
            : __t("k0229", { v0: info.detail ?? info.status }),
        );
        return;
      }
      try {
        const created = await api.createAgentThread(projectSlug, {
          provider: selectedProvider,
          visibility,
          model: selectedModel?.model ?? (modelValue || undefined),
          approval_mode: approvalMode || undefined,
          reasoning_effort: effortValue || undefined,
          evidence_refs: attachedRefs.length > 0 ? attachedRefs : undefined,
        });
        targetThread = created.thread;
        skipNextThreadLoadRef.current = created.thread.thread_id;
        setThreads((prev) => [created.thread, ...prev]);
        setActiveThreadId(created.thread.thread_id);
      } catch (err) {
        setStreamError(err instanceof Error ? err.message : String(err));
        return;
      }
    }

    const refsToSend = attachedRefs;
    const prevDraftKey = draftStorageKey;
    setDraft("");
    if (prevDraftKey) {
      try {
        window.localStorage.removeItem(prevDraftKey);
      } catch {
        // ignore
      }
    }
    setAttachedRefs([]);
    setStreamError(null);
    setMessages((prev) => [...prev, { id: `u-${Date.now()}`, role: "user", text: text || __t("k0230") }]);
    window.requestAnimationFrame(() => scrollToBottom());

    const currentTurnId = activeTurnIdRef.current;
    const payload: Record<string, unknown> = {
      text,
      evidence_refs: refsToSend,
      ...(running && currentTurnId ? { expected_turn_id: currentTurnId } : {}),
    };

    // If steering while an SSE stream is already active, send as JSON 202 so we don't duplicate every event on two SSE streams!
    const hasLiveStream = Boolean(streamAbortRef.current && !streamAbortRef.current.signal.aborted);
    if (running && currentTurnId && hasLiveStream) {
      try {
        const res = await fetch(api.agentMessageStreamUrl(projectSlug, targetThread.thread_id), {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          let msg = `HTTP ${res.status}`;
          try {
            const errJson = (await res.json()) as { error?: string };
            if (errJson?.error) msg = errJson.error;
          } catch {
            // ignore
          }
          throw new Error(msg);
        }
      } catch (err) {
        setStreamError(err instanceof Error ? err.message : String(err));
        if (text) setDraft((cur) => (cur ? cur : text));
      }
      return;
    }

    abortStream();
    const ctrl = new AbortController();
    streamAbortRef.current = ctrl;

    setRunning(true);
    try {
      const res = await fetch(api.agentMessageStreamUrl(projectSlug, targetThread.thread_id), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        let msg = `HTTP ${res.status}`;
        try {
          const errJson = (await res.json()) as { error?: string };
          if (errJson?.error) msg = errJson.error;
        } catch {
          // ignore
        }
        throw new Error(msg);
      }
      let wasQueued = false;
      let sawTerminal = false;
      await consumeSseResponse(res, ctrl.signal, (name, env) => {
        if (name === "accepted" && asObj(env.data).delivery === "queued") {
          wasQueued = true;
        }
        if (
          name === "run_completed" ||
          name === "run_failed" ||
          name === "run_interrupted" ||
          name === "turn/completed" ||
          name === "provider_disconnected" ||
          name === "bridge_error"
        ) {
          sawTerminal = true;
        }
        handleSseEvent(targetThread!.provider, name, env);
      });
      if (wasQueued && !ctrl.signal.aborted) {
        void openEventsFollow(projectSlug, targetThread);
      } else if (!sawTerminal && !ctrl.signal.aborted) {
        setRunning(false);
        setActiveTurn(undefined);
        setMessages((prev) =>
          prev.map((m, idx) => (idx === prev.length - 1 && m.streaming ? { ...m, streaming: false } : m)),
        );
      }
    } catch (err) {
      if (!ctrl.signal.aborted) {
        setRunning(false);
        setStreamError(err instanceof Error ? err.message : String(err));
        if (text) setDraft((cur) => (cur ? cur : text));
      }
    }
  };

  const handleStop = async () => {
    if (!projectSlug || !activeThread) return;
    try {
      await api.stopAgentThread(projectSlug, activeThread.thread_id, activeRunId);
      setRunning(false);
    } catch (err) {
      onToast(__t("k0231", { v0: err instanceof Error ? err.message : String(err) }));
    }
  };

  const handleRespondApproval = async (
    item: PendingApproval,
    response: Record<string, unknown>,
  ) => {
    if (!projectSlug || !activeThread) return;
    try {
      await api.respondAgentThread(projectSlug, activeThread.thread_id, {
        request_id: item.request_id,
        response,
      });
      setPendingApprovals((prev) => prev.filter((p) => p.request_id !== item.request_id));
      setApprovalInputDraft("");
    } catch (err) {
      onToast(__t("k0232", { v0: err instanceof Error ? err.message : String(err) }));
    }
  };

  const handleSubmitNeedsInput = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!projectSlug || !activeThread || !needsInput || !needsInputDraft.trim()) return;
    const replyText = needsInputDraft.trim();
    // Subscribe to /events BEFORE submitting the reply so fast responses are never missed
    void openEventsFollow(projectSlug, activeThread);
    try {
      const res = await api.respondAgentThread(projectSlug, activeThread.thread_id, {
        run_id: needsInput.run_id,
        text: replyText,
      });
      if (res.run?.run_id) setActiveRun(res.run.run_id);
      if (res.run?.turn_id) setActiveTurn(res.run.turn_id);
      setMessages((prev) => [...prev, { id: `u-${Date.now()}`, role: "user", text: replyText }]);
      setNeedsInputDraft("");
      setNeedsInput(null);
      setRunning(true);
    } catch (err) {
      abortStream();
      onToast(__t("k0233", { v0: err instanceof Error ? err.message : String(err) }));
    }
  };

  const handlePatchConfig = async (patch: AgentThreadConfigDto) => {
    if (!projectSlug || !activeThread) return;
    try {
      const { thread } = await api.patchAgentThreadConfig(projectSlug, activeThread.thread_id, patch);
      setThreads((prev) => prev.map((t) => (t.thread_id === thread.thread_id ? thread : t)));
      if (patch.visibility) setVisibility(patch.visibility);
      onToast(__t("k0234"));
    } catch (err) {
      onToast(__t("k0235", { v0: err instanceof Error ? err.message : String(err) }));
    }
  };

  if (!projectSlug) {
    return (
      <div className="right-scroll" data-testid="agent-tab-empty">
        <div style={{ fontSize: 12, color: "var(--text-3)" }}>{__t("k0236")}</div>
      </div>
    );
  }

  return (
    <div
      className={`agent-tab-shell${dropRefHover ? " is-drop-ref" : ""}`}
      data-testid="agent-sidebar-tab"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("application/x-alt-review-quotation")) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        setDropRefHover(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropRefHover(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes("application/x-alt-review-quotation")) return;
        e.preventDefault();
        setDropRefHover(false);
        try {
          const parsed = JSON.parse(e.dataTransfer.getData("application/x-alt-review-quotation")) as {
            source_id?: string;
            quotation_id?: string;
            turn_idx?: number;
          };
          if (parsed.source_id && parsed.quotation_id) {
            appendEvidenceRef({
              source_id: parsed.source_id,
              quotation_id: parsed.quotation_id,
              ...(typeof parsed.turn_idx === "number" ? { turn_idx: parsed.turn_idx } : {}),
              blind: true,
            });
          }
        } catch {
          // ignore malformed drag payload
        }
      }}
    >
      {/* Compact single-row header: provider pills + thread picker + new */}
      <div className="agent-top-bar">
        <div className="agent-provider-pills">
          {(["alt-theory", "codex"] as const).map((prov) => {
            const info = providerInfoMap.get(prov);
            const ready = info?.status === "ready";
            const active = (activeThread?.provider ?? selectedProvider) === prov;
            return (
              <button
                key={prov}
                type="button"
                className={`filter-chip${active ? " active" : ""}`}
                data-testid={`agent-provider-${prov}`}
                onClick={() => {
                  setSelectedProvider(prov);
                  const match = threads.find((t) => t.provider === prov);
                  setActiveThreadId(match?.thread_id ?? null);
                  if (!match) setMessages([]);
                }}
                title={info ? `${prov}: ${info.status}${info.detail ? ` (${info.detail})` : ""}` : prov}
              >
                <span className={`agent-status-dot ${ready ? "ready" : "off"}`} />
                {prov === "alt-theory" ? "AT" : "Codex"}
              </button>
            );
          })}
        </div>
        <select
          className="flat-input"
          style={{ flex: 1, minWidth: 0, fontSize: "var(--fs-xs)", padding: "2px 6px" }}
          value={activeThreadId ?? ""}
          onChange={(e) => setActiveThreadId(e.target.value || null)}
          data-testid="agent-thread-select"
          aria-label={__t("k0237")}
        >
          <option value="">{__t("k0238")}</option>
          {threads.map((t) => (
            <option key={t.thread_id} value={t.thread_id}>
              [{t.provider === "alt-theory" ? "AT" : "CX"}] {t.title}
              {t.visibility === "background" ? __t("k0239") : ""}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="micro-btn"
          data-testid="agent-new-thread-btn"
          onClick={() => void handleNewThread()}
          title={__t("k0240")}
        >
          +
        </button>
        <button
          type="button"
          className="micro-btn"
          onClick={() => void loadProvidersAndThreads()}
          disabled={loadingInit}
          title={__t("k0241")}
        >
          ↻
        </button>
        <button
          type="button"
          className={`micro-btn${configOpen ? " active" : ""}`}
          data-testid="agent-config-toggle"
          onClick={() => setConfigOpen((v) => !v)}
          title={__t("k0242")}
          aria-label={__t("k0243")}
        >
          <GearIcon size={12} />
        </button>
      </div>

      {/* Collapsible compact settings strip (off by default to keep right rail clean) */}
      {configOpen && (
        <div className="agent-config-strip" data-testid="agent-config-strip">
          <label className="agent-cfg-row">
            <span>{__t("k0244")}</span>
            <select
              className="flat-input"
              disabled={savingWorkspace}
              value={customWorkspace !== null || customCwd ? "cwd" : projectId ? "project:" + projectId : ""}
              onChange={(event) => {
                const value = event.target.value;
                if (value === "cwd") setCustomWorkspace(customCwd);
                else void saveWorkspace(value ? { project_id: value.slice("project:".length) } : null);
              }}
            >
              <option value="">{workspaceProvider === "alt-theory" ? __t("k0245") : __t("k0246")}</option>
              {projectId && !availableProjects.some((item) => item.id === projectId) && (
                <option value={"project:" + projectId}>{__t("k0247")}</option>
              )}
              {availableProjects.map((item) => (
                <option key={item.id} value={"project:" + item.id} title={item.folders.join("\n")}>
                  {item.name}
                </option>
              ))}
              <option value="cwd">{__t("k0248")}</option>
            </select>
          </label>
          {(customWorkspace !== null || customCwd) && (
            <div className="agent-cfg-row">
              <input
                className="flat-input"
                aria-label={__t("k0249")}
                placeholder={__t("k0249")}
                value={customWorkspace ?? customCwd}
                onChange={(event) => setCustomWorkspace(event.target.value)}
              />
              <button type="button" disabled={savingWorkspace || !(customWorkspace ?? customCwd).trim()}
                onClick={() => void saveWorkspace({ cwd: (customWorkspace ?? customCwd).trim() })}>{__t("k0250")}</button>
            </div>
          )}
          {availableModels.length > 0 && (
            <label className="agent-cfg-row">
              <span>{__t("k0251")}</span>
              <select
                className="flat-input"
                value={selectedModel?.key ?? modelValue}
                onChange={(e) => {
                  const val = e.target.value;
                  setModelValue(val);
                  if (activeThread && val) {
                    void handlePatchConfig({ model: availableModels.find((entry) => entry.key === val)?.model ?? val });
                  }
                }}
              >
                <option value="">{__t("k0252")}</option>
                {availableModels.map((m) => (
                  <option key={m.key} value={m.key}>
                    {m.key}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="agent-cfg-row">
            <span>{__t("k0253")}</span>
            <select
              className="flat-input"
              value={approvalMode}
              onChange={(e) => {
                const val = e.target.value;
                setApprovalMode(val);
                if (activeThread && val) void handlePatchConfig({ approval_mode: val });
              }}
            >
              <option value="">{__t("k0252")}</option>
              {availablePermissions.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </label>
          <label className="agent-cfg-row">
            <span>{__t("k0254")}</span>
            <select
              className="flat-input"
              value={effortValue}
              onChange={(e) => {
                const val = e.target.value;
                setEffortValue(val);
                if (activeThread && val) void handlePatchConfig({ reasoning_effort: val });
              }}
            >
              <option value="">{__t("k0252")}</option>
              <option value="low">low</option>
              <option value="medium">medium</option>
              <option value="high">high</option>
            </select>
          </label>
          <label className="agent-cfg-row">
            <span>{__t("k0255")}</span>
            <select
              className="flat-input"
              data-testid="agent-visibility-select"
              value={visibility}
              onChange={(e) => {
                const val = e.target.value as "visible" | "background";
                setVisibility(val);
                if (activeThread) void handlePatchConfig({ visibility: val });
              }}
            >
              <option value="visible">{__t("k0256")}</option>
              <option value="background">{__t("k0257")}</option>
            </select>
          </label>
          <button
            type="button"
            className="agent-cfg-fold-bar"
            data-testid="agent-config-fold-bar"
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              cfgGrabStartRef.current = { y: e.clientY, dragged: false };
              e.currentTarget.setPointerCapture?.(e.pointerId);
            }}
            onPointerMove={(e) => {
              const st = cfgGrabStartRef.current;
              if (!st || st.dragged) return;
              const dy = e.clientY - st.y;
              if (dy <= -8) {
                st.dragged = true;
                setConfigOpen(false);
              }
            }}
            onPointerUp={() => {
              const st = cfgGrabStartRef.current;
              if (st && !st.dragged) cfgGrabStartRef.current = null;
            }}
            onClick={() => {
              if (cfgGrabStartRef.current?.dragged) {
                cfgGrabStartRef.current = null;
                return;
              }
              cfgGrabStartRef.current = null;
              setConfigOpen(false);
            }}
            title={__t("k0258")}
            aria-label={__t("k0259")}
          >
            <span className="agent-cfg-fold-pill" />
          </button>
        </div>
      )}

      {discoveryWarning && (
        <div className="agent-notice" data-testid="agent-discovery-warning">
          {__t("k0260")}
        </div>
      )}

      {streamError && (
        <div className="agent-error-banner" data-testid="agent-error-banner">
          {streamError}
        </div>
      )}

      {/* Conversation stream */}
      <div className="agent-chat-scroll" ref={chatScrollRef} data-testid="agent-chat-scroll">
        {messages.length === 0 ? (
          <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)", lineHeight: 1.6 }}>
            {__t("k0261")} {selectedProvider === "alt-theory" ? "Alt Theory" : "Codex"} {__t("k0262")} <code>alt-review</code> {__t("k0263")}
          </div>
        ) : (
          messages.map((m, idx) => (
            <div
              key={m.id}
              className={`agent-msg agent-msg-${m.role}${idx === lastAssistantIdx ? " is-latest" : ""}`}
            >
              <div className="agent-msg-role">
                <span>
                  {m.role === "user" ? __t("k0264") : m.role === "assistant" ? (activeThread?.provider === "codex" ? "Codex" : "Alt Theory") : __t("k0265")}
                  {m.streaming && <span style={{ marginLeft: 6, color: "var(--steel)" }}>{__t("k0266")}</span>}
                </span>
                {!m.streaming && m.text && (
                  <button
                    type="button"
                    className="micro-btn agent-msg-copy-btn"
                    onClick={() => {
                      void navigator.clipboard
                        .writeText(m.text)
                        .then(() => onToast(__t("k0267")))
                        .catch(() => onToast(__t("k0268")));
                    }}
                    title={__t("k0216")}
                  >
                    {__t("k0193")}
                  </button>
                )}
              </div>
              {m.thinking && (
                <details className="agent-think-fold">
                  <summary>{__t("k0269")}</summary>
                  <div
                    className="agent-think-body"
                    title={__t("k0270")}
                    onPointerDown={(e) => {
                      thinkDownPosRef.current = { x: e.clientX, y: e.clientY };
                    }}
                    onClick={(e) => {
                      const down = thinkDownPosRef.current;
                      thinkDownPosRef.current = null;
                      if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
                      const sel = window.getSelection();
                      if (sel && !sel.isCollapsed && sel.toString().trim()) return;
                      const target = e.target as HTMLElement | null;
                      if (target?.closest("a, button, input, textarea, select")) return;
                      const det = e.currentTarget.closest("details");
                      if (det) det.open = false;
                    }}
                  >
                    {m.thinking}
                  </div>
                </details>
              )}
              {m.tools && m.tools.length > 0 && (
                <div className="agent-tools-line">
                  {m.tools.map((t, tIdx) => (
                    <span key={tIdx} className="agent-tool-pill">
                      {t.name} {t.status === "running" ? "…" : "✓"}
                    </span>
                  ))}
                </div>
              )}
              <div className="agent-msg-body">
                <AgentMarkdown text={m.text} streaming={m.streaming} onToast={onToast} />
              </div>
            </div>
          ))
        )}

        {newStagingHintCount > 0 && !aiEnabled && onRevealAiSuggestions && (
          <div className="agent-staging-hint" data-testid="agent-staging-hint">
            <span>{__t("k0271")} {newStagingHintCount} {__t("k0272")}</span>
            <button
              type="button"
              className="micro-btn"
              onClick={() => {
                setNewStagingHintCount(0);
                onRevealAiSuggestions();
              }}
            >
              {__t("k0273")}
            </button>
          </div>
        )}
      </div>

      {/* Fixed ApprovalDock right above Composer (Alt Theory pattern: never lost in scrollback) */}
      {(pendingApprovals.length > 0 || needsInput) && (
        <div className="agent-approval-dock" data-testid="agent-approval-dock">
          {pendingApprovals.map((item) => (
            <div key={String(item.request_id)} className="agent-approval-box" data-testid="agent-approval-box">
              <div style={{ fontWeight: 560, fontSize: "var(--fs-xs)" }}>{item.title}</div>
              {item.detail && <pre className="agent-approval-detail">{item.detail}</pre>}
              {item.provider === "alt-theory" ? (
                item.kind === "select" && item.options?.length ? (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 6 }}>
                    {item.options.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className="micro-btn"
                        onClick={() => void handleRespondApproval(item, { choice: opt.id })}
                      >
                        {opt.label}
                      </button>
                    ))}
                    <button
                      type="button"
                      className="micro-btn"
                      onClick={() => void handleRespondApproval(item, { decision: "cancel" })}
                    >
                      {__t("k0274")}
                    </button>
                  </div>
                ) : item.kind === "input" ? (
                  <div style={{ display: "flex", gap: 4, marginTop: 6 }}>
                    <input
                      className="flat-input"
                      value={approvalInputDraft}
                      onChange={(e) => setApprovalInputDraft(e.target.value)}
                      placeholder={__t("k0275")}
                    />
                    <button
                      type="button"
                      className="flat-btn primary"
                      onClick={() => void handleRespondApproval(item, { text: approvalInputDraft })}
                    >
                      {__t("k0276")}
                    </button>
                  </div>
                ) : (
                  <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
                    <button
                      type="button"
                      className="flat-btn primary"
                      onClick={() => void handleRespondApproval(item, { accept: true })}
                    >
                      {__t("k0277")}
                    </button>
                    <button
                      type="button"
                      className="flat-btn"
                      onClick={() => void handleRespondApproval(item, { accept: false })}
                    >
                      {__t("k0278")}
                    </button>
                  </div>
                )
              ) : (
                <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
                  <button
                    type="button"
                    className="flat-btn primary"
                    onClick={() => void handleRespondApproval(item, { decision: "accept" })}
                  >
                    {__t("k0279")}
                  </button>
                  <button
                    type="button"
                    className="flat-btn"
                    onClick={() => void handleRespondApproval(item, { decision: "decline" })}
                  >
                    {__t("k0280")}
                  </button>
                </div>
              )}
            </div>
          ))}

          {needsInput && (
            <form className="agent-approval-box" onSubmit={(e) => void handleSubmitNeedsInput(e)} data-testid="agent-human-input-box">
              <div style={{ fontWeight: 560, fontSize: "var(--fs-xs)" }}>{needsInput.prompt}</div>
              {!needsInput.settled ? (
                <div style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)", marginTop: 4 }}>
                  {__t("k0281")}
                </div>
              ) : (
                <div style={{ display: "flex", gap: 4, marginTop: 6 }}>
                  <input
                    className="flat-input"
                    value={needsInputDraft}
                    onChange={(e) => setNeedsInputDraft(e.target.value)}
                    placeholder={__t("k0282")}
                  />
                  <button type="submit" className="flat-btn primary" disabled={!needsInputDraft.trim()}>
                    {__t("k0283")}
                  </button>
                </div>
              )}
            </form>
          )}
        </div>
      )}

      {/* Alt Theory-style unified Composer box: auto-grow textarea + integrated inner action row */}
      <form className="agent-composer" onSubmit={(e) => void handleSend(e)}>
        {attachedRefs.length > 0 && (
          <div className="agent-refs-bar">
            {attachedRefs.map((ref, idx) => (
              <span
                key={`${ref.source_id}-${ref.turn_idx ?? ""}-${ref.quotation_id ?? ""}-${idx}`}
                className="agent-ref-chip"
                title={
                  ref.quotation_id
                    ? __t("k0284", { v0: ref.quotation_id, v1: ref.blind ? __t("k0285") : __t("k0286") })
                    : __t("k0287", { v0: ref.source_id, v1: ref.turn_idx !== undefined ? __t("k0288", { v0: ref.turn_idx }) : "" })
                }
              >
                {ref.quotation_id
                  ? __t("k0289", { v0: ref.quotation_id.slice(0, 6) })
                  : ref.source_id.slice(0, 10)}
                {ref.turn_idx !== undefined ? ` #${ref.turn_idx}` : ""}
                {ref.quotation_id && (
                  <button
                    type="button"
                    className={`agent-ref-blind${ref.blind ? " active" : ""}`}
                    data-testid={`agent-ref-blind-${idx}`}
                    onClick={() =>
                      setAttachedRefs((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, blind: !item.blind } : item)),
                      )
                    }
                    title={ref.blind ? __t("k0290") : __t("k0291")}
                  >
                    {ref.blind ? __t("k0292") : __t("k0293")}
                  </button>
                )}
                <button
                  type="button"
                  className="agent-ref-rm"
                  onClick={() => setAttachedRefs((prev) => prev.filter((_, i) => i !== idx))}
                  aria-label={__t("k0294")}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}

        <div className="agent-composer-box">
          <textarea
            ref={textareaRef}
            className="agent-composer-textarea"
            rows={1}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={
              running
                ? __t("k0295")
                : __t("k0296")
            }
            data-testid="agent-composer-input"
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape") {
                if (configOpen) {
                  e.preventDefault();
                  setConfigOpen(false);
                } else if (running) {
                  e.preventDefault();
                  void handleStop();
                }
                return;
              }
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handleSend();
              }
            }}
          />
          <div className="agent-composer-row">
            <div className="agent-composer-row-l">
              {activeSourceId && (
                <button
                  type="button"
                  className="composer-chip-btn"
                  data-testid="agent-attach-context-btn"
                  onClick={handleAttachCurrentContext}
                  title={
                    activeQuotationId
                      ? __t("k0297", { v0: activeSourceTitle ?? activeSourceId, v1: focusedTurn })
                      : __t("k0298", { v0: activeSourceTitle ?? activeSourceId, v1: focusedTurn })
                  }
                >
                  {activeQuotationId ? __t("k0299") : `+ #${focusedTurn}`}
                </button>
              )}
            </div>
            <div className="agent-composer-row-r">
              {running && (
                <button
                  type="button"
                  className="composer-send-btn stop"
                  onClick={() => void handleStop()}
                  data-testid="agent-stop-btn"
                  title={__t("k0300")}
                  aria-label={__t("k0301")}
                >
                  <StopSquareIcon size={10} />
                </button>
              )}
              <button
                type="submit"
                className="composer-send-btn"
                data-testid="agent-send-btn"
                disabled={!draft.trim() && attachedRefs.length === 0}
                title={running ? __t("k0302") : __t("k0303")}
                aria-label={running ? __t("k0304") : __t("k0305")}
              >
                <ArrowUpIcon size={13} />
              </button>
            </div>
          </div>
        </div>
      </form>
    </div>
  );
};
