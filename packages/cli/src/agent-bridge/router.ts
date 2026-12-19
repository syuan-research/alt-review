import { once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { OpenFields, WorkspaceStore } from "@alt-review/core";
import { choice, InputError, integer, object, projectSlug, required } from "../inputs.js";
import { AltTheoryClient } from "./alt-theory-client.js";
import { CodexClient, type CodexCommand } from "./codex-client.js";
import { ThreadStore } from "./thread-store.js";
import {
  AgentError, fields, string, type AgentConfig, type AgentEvent, type AgentThread,
  type AgentWorkspace, type Connector, type EvidenceRef, type EventSource, type Provider, type StartedRun,
} from "./types.js";

export interface AgentBridgeOptions {
  altTheoryInstancePath?: string;
  codexCommand?: CodexCommand;
}

function optionalText(input: unknown, name: string): string | undefined {
  return input === undefined ? undefined : required(input, name);
}

const providers = ["alt-theory", "codex"] as const;

function normalizeCwd(raw: string): string {
  let value = raw.trim();
  while (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'")) ||
    (value.startsWith("`") && value.endsWith("`"))
  ) {
    value = value.slice(1, -1).trim();
  }
  if (/^file:\/\//i.test(value)) {
    try {
      value = decodeURIComponent(value.replace(/^file:\/\//i, ""));
    } catch {
      value = value.replace(/^file:\/\//i, "");
    }
    if (process.platform === "win32" && /^\/[a-zA-Z]:/.test(value)) {
      value = value.slice(1);
    }
  }
  return value ? path.normalize(value) : value;
}

function workspace(input: OpenFields): AgentWorkspace | undefined {
  const project_id = optionalText(input.project_id, "project_id");
  const rawCwd = optionalText(input.cwd, "cwd");
  const cwd = rawCwd ? normalizeCwd(rawCwd) : undefined;
  if (project_id && cwd) throw new InputError("Choose project_id or cwd.");
  if (cwd && !path.isAbsolute(cwd)) throw new InputError("cwd must be an absolute working directory.");
  return project_id ? { project_id } : cwd ? { cwd } : undefined;
}

function workspaceField(provider: Provider): string {
  return "agent_workspace_" + provider;
}

function config(input: OpenFields): AgentConfig {
  const result: AgentConfig = {};
  if (input.model !== undefined) {
    if (typeof input.model === "string") result.model = required(input.model, "model");
    else {
      const model = object(input.model, "model");
      result.model = { provider: required(model.provider, "model.provider"), id: required(model.id, "model.id") };
    }
  }
  if (input.reasoning_effort !== undefined) result.reasoning_effort = required(input.reasoning_effort, "reasoning_effort");
  if (input.approval_mode !== undefined) result.approval_mode = required(input.approval_mode, "approval_mode");
  if (input.visibility !== undefined) result.visibility = choice(input.visibility, ["visible", "background"], "visibility");
  return result;
}

function evidence(store: WorkspaceStore, project: string, input: unknown): EvidenceRef[] {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 100) throw new InputError("evidence_refs must be an array of at most 100 references.");
  const quotes = input.some((entry) => fields(entry).quotation_id !== undefined)
    ? new Map(store.listQuotations(project).map((quote) => [quote.quotation_id, quote.source_id])) : undefined;
  return input.map((entry) => {
    const raw = object(entry, "evidence reference");
    const source_id = required(raw.source_id, "source_id");
    const meta = store.getSourceMeta(project, source_id);
    if (meta.trashed_at) throw new InputError("Restore the Source before referencing it.", 409);
    const turn_idx = raw.turn_idx === undefined ? undefined : integer(raw.turn_idx, "turn_idx");
    const quotation_id = optionalText(raw.quotation_id, "quotation_id");
    if (quotation_id && quotes?.get(quotation_id) !== source_id) {
      throw new InputError("Quotation not found in the referenced Source.", 404);
    }
    if (turn_idx !== undefined && !store.getSourceBlocks(project, source_id).some((block) => block.turn_idx === turn_idx)) {
      throw new InputError("Turn not found in the referenced Source.", 404);
    }
    if (raw.blind !== undefined && typeof raw.blind !== "boolean") {
      throw new InputError("blind must be a boolean.");
    }
    if (raw.blind && !quotation_id) throw new InputError("Blind review requires a quotation_id.");
    return { source_id, turn_idx, quotation_id, ...(raw.blind === undefined ? {} : { blind: raw.blind }) };
  });
}

function withEvidence(text: string, project: string, refs: EvidenceRef[]): string {
  if (!refs.length) return text;
  const lines = refs.map((ref) => [
    "source=" + ref.source_id,
    ref.turn_idx === undefined ? undefined : "turn=" + ref.turn_idx,
    ref.quotation_id === undefined ? undefined : "quotation=" + ref.quotation_id +
      (ref.blind ? " (blind: use alt-review quotation show " + ref.quotation_id + " --project " + project + " --blind)" : ""),
  ].filter(Boolean).join(", "));
  return [text, "", "Alt Review context: project=" + project, ...lines.map((line) => "- " + line)].join("\n").trim();
}

function finalEvent(event: AgentEvent, run: StartedRun): boolean {
  if (event.type === "provider_disconnected") return true;
  const value = fields(event.data);
  if (event.type === "turn/completed") return fields(value.turn).id === run.turn_id;
  return ["run_completed", "run_failed", "run_interrupted"].includes(event.type) &&
    fields(value.run).runId === run.run_id;
}

export function createAgentBridge(
  store: WorkspaceStore,
  inputBody: (req: IncomingMessage) => Promise<OpenFields>,
  json: (res: ServerResponse, status: number, value: unknown) => void,
  options: AgentBridgeOptions = {},
) {
  const alt = new AltTheoryClient(options.altTheoryInstancePath);
  const codex = new CodexClient(options.codexCommand);
  const index = new ThreadStore(store);
  const streams = new Set<AbortController>();
  const connectors: Record<AgentThread["provider"], Connector> = { "alt-theory": alt, codex };

  async function relay(
    req: IncomingMessage, res: ServerResponse, thread: AgentThread,
    start?: () => Promise<StartedRun>,
  ): Promise<void> {
    const abort = new AbortController();
    const close = () => abort.abort();
    streams.add(abort);
    res.once("close", close);
    if (req.aborted || res.destroyed) close();
    let source: EventSource | undefined;
    let heartbeat: NodeJS.Timeout | undefined;
    const emit = async (event: AgentEvent) => {
      if (!res.write("event: " + event.type + "\ndata: " + JSON.stringify({
        thread_id: thread.thread_id, provider: thread.provider, data: event.data,
      }) + "\n\n")) await once(res, "drain", { signal: abort.signal });
    };
    try {
      if (abort.signal.aborted) return;
      source = await connectors[thread.provider].watch(thread, abort.signal);
      if (abort.signal.aborted) return;
      const run = start ? await start() : undefined;
      if (abort.signal.aborted) return;
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no",
      });
      res.flushHeaders();
      heartbeat = setInterval(() => {
        if (!res.destroyed && !res.writableNeedDrain) res.write(": keepalive\n\n");
      }, 15_000);
      if (run) {
        await emit({ type: "accepted", data: run });
        if (run.delivery === "queued") return;
      }
      for await (const event of source.events) {
        if (abort.signal.aborted) return;
        await emit(event);
        if (run && finalEvent(event, run)) return;
      }
    } catch (error) {
      if (!abort.signal.aborted) {
        if (!res.headersSent) throw error;
        await emit({ type: "bridge_error", data: {
          message: error instanceof Error ? error.message : String(error),
          code: error instanceof AgentError ? error.code : "STREAM_LOST",
        } }).catch(() => {});
      }
    } finally {
      clearInterval(heartbeat);
      source?.close();
      streams.delete(abort);
      res.off("close", close);
      if (res.headersSent && !res.destroyed) res.end();
    }
  }

  function saved(thread: AgentThread, updates: AgentConfig = {}): AgentThread {
    const current = index.get(thread.project_slug, thread.thread_id);
    const next = { ...current, config: { ...current.config, ...updates },
      visibility: updates.visibility ?? current.visibility, updated_at: new Date().toISOString() };
    index.update(next);
    return next;
  }

  function defaultWorkspace(project: string, provider: Provider) {
    return workspace(fields(store.getProject(project).fields[workspaceField(provider)]));
  }

  async function handle(req: IncomingMessage, res: ServerResponse, url: URL, segments: string[]): Promise<boolean> {
    const method = req.method;
    if (segments.join("/") === "agent/providers" && method === "GET") {
      const slug = url.searchParams.get("project_slug");
      const project = slug === null ? undefined : projectSlug(store, slug);
      const descriptions = await Promise.all(providers.map(async (provider) => {
        const binding = project ? defaultWorkspace(project, provider) : undefined;
        return { ...await connectors[provider].describe(binding), workspace: binding };
      }));
      json(res, 200, { providers: descriptions });
      return true;
    }
    if (segments[0] !== "projects" || segments[2] !== "agent") return false;
    if (segments[3] === "workspace" && segments.length === 4 && method === "PATCH") {
      const project = projectSlug(store, segments[1]);
      const input = await inputBody(req);
      const provider = choice(input.provider, providers, "provider");
      const binding = input.workspace === null ? null : workspace(object(input.workspace, "workspace"));
      if (binding === undefined) throw new InputError("Choose a project_id, cwd, or null workspace.");
      await store.updateProject(project, { fields: { [workspaceField(provider)]: binding } });
      json(res, 200, { workspace: binding });
      return true;
    }
    if (segments[3] !== "threads") return false;
    const project = projectSlug(store, segments[1]);
    const id = segments[4];
    const action = segments[5];
    if (segments.length > 6) throw new InputError("Agent route not found.", 404);
    const externalRef = "alt-review:" + index.workspaceKey + ":" + project;
    const routeBody = () => inputBody(req);
    if (!id && method === "GET") {
      let discovery_warning: string | undefined;
      if (url.searchParams.get("discover") === "1") {
        try {
          for (const native of await alt.list(externalRef)) {
            const native_id = string(native.sessionId);
            if (!native_id) continue;
            const visibility = fields(native.externalOrigin).listVisibility === "background" ? "background" : "visible";
            const alias = string(native.alias);
            const snippet = string(native.snippet);
            const fallbackTitle = alias || snippet || "Alt Theory";
            const local = index.add({
              project_slug: project, provider: "alt-theory", native_id, title: fallbackTitle,
              visibility, updated_at: string(native.updatedAt) ?? new Date().toISOString(), evidence_refs: [], config: {},
            });
            const nextTitle = alias ?? (local.title && local.title !== "Alt Theory" ? local.title : snippet ?? local.title);
            index.update({ ...local, title: nextTitle, visibility, updated_at: string(native.updatedAt) ?? local.updated_at });
          }
        } catch (err) {
          if (err instanceof AgentError) {
            discovery_warning = err.message;
          } else {
            throw err;
          }
        }
      }
      const threads = index.list(project);
      json(res, 200, {
        threads,
        last_provider: threads[0]?.provider ?? null,
        ...(discovery_warning ? { discovery_warning } : {}),
      });
      return true;
    }
    if (!id && method === "POST") {
      const input = await routeBody();
      const provider = choice(input.provider, providers, "provider");
      const updates = config(input);
      const refs = evidence(store, project, input.evidence_refs);
      const title = optionalText(input.title, "title");
      const localSettings = input.settings === undefined ? undefined : object(input.settings, "settings");
      const nativeWorkspace = provider === "alt-theory" ? workspace({
        project_id: localSettings?.projectId,
        cwd: localSettings?.workspacePrimaryDir ?? undefined,
      }) : undefined;
      const independent = provider === "alt-theory" && localSettings?.workspacePrimaryDir === null;
      const binding = workspace(input) ?? nativeWorkspace ?? (independent ? undefined : defaultWorkspace(project, provider));
      // Open the local index before allocating a native thread.
      index.list(project);
      const native = await connectors[provider].create({ ...updates, ...binding, title, settings: localSettings }, externalRef);
      const thread = index.add({
        project_slug: project, provider, native_id: native.id, title: title ?? native.title ?? (provider === "codex" ? "Codex" : "Alt Theory"),
        visibility: updates.visibility ?? "visible", updated_at: new Date().toISOString(), evidence_refs: refs, config: updates,
      });
      json(res, 201, { thread });
      return true;
    }
    if (!id) throw new InputError("Agent route not found.", 404);
    const thread = index.get(project, id);
    const connector = connectors[thread.provider];
    if (!action && method === "GET") {
      const state = await connector.read(thread);
      json(res, 200, { thread, state });
    } else if (action === "events" && method === "GET") {
      await relay(req, res, thread);
    } else if (action === "messages" && method === "POST") {
      const input = await routeBody();
      const updates = config(input);
      const skill = optionalText(input.skill, "skill");
      const text = optionalText(input.text, "text") ?? "";
      const refs = input.evidence_refs !== undefined
        ? evidence(store, project, input.evidence_refs)
        : thread.evidence_refs.filter((ref) => {
          try {
            evidence(store, project, [ref]);
            return true;
          } catch {
            return false;
          }
        });
      if (!text && !skill && !refs.length) throw new InputError("Send text, a Skill, or evidence.");
      const interaction_mode = input.interaction_mode === undefined ? undefined
        : choice(input.interaction_mode, ["interactive", "policy-bounded"], "interaction_mode");
      const expected_turn_id = optionalText(input.expected_turn_id, "expected_turn_id");
      const send = async () => {
        const run = await connector.send(thread, { ...updates, text: withEvidence(text, project, refs), skill, interaction_mode, expected_turn_id });
        saved(thread, updates);
        return run;
      };
      if (req.headers.accept?.split(",").some((part) => part.split(";")[0]?.trim() === "text/event-stream")) {
        await relay(req, res, thread, send);
      } else {
        json(res, 202, { run: await send() });
      }
    } else if (action === "stop" && method === "POST") {
      const input = Number(req.headers["content-length"] ?? 0) || req.headers["transfer-encoding"] ? await routeBody() : {};
      json(res, 200, await connector.stop(thread, optionalText(input.run_id, "run_id")));
    } else if (action === "respond" && method === "POST") {
      const input = await routeBody();
      if (input.run_id !== undefined) {
        if (thread.provider !== "alt-theory") throw new InputError("A stopped-run reply is supported for Alt Theory.");
        const run = await alt.answerAfterStop(thread, required(input.run_id, "run_id"), required(input.text, "text"));
        saved(thread);
        json(res, 202, { run });
      } else {
        const requestId = typeof input.request_id === "number" && Number.isSafeInteger(input.request_id)
          ? input.request_id : required(input.request_id, "request_id");
        await connector.respond(thread, requestId, object(input.response, "response"));
        res.writeHead(204).end();
      }
    } else if (action === "config" && method === "PATCH") {
      const updates = config(await routeBody());
      const state = await connector.config(thread, updates);
      json(res, 200, { thread: saved(thread, updates), state });
    } else {
      throw new InputError("Agent route not found.", 404);
    }
    return true;
  }

  return {
    handle,
    close() {
      for (const stream of streams) stream.abort();
      codex.close();
      index.close();
    },
  };
}
