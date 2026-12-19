import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { OpenFields } from "@alt-review/core";
import {
  AgentError, fields, string, type AgentConfig, type AgentWorkspace, type AgentEvent, type AgentMessage,
  type AgentThread, type Connector, type EventSource, type ProviderInfo, type ThreadCreate,
} from "./types.js";

const client = "alt-review-sidebar";
const scope = "/api/external/v1";
const sessionPath = (id: string) => "/sessions/" + encodeURIComponent(id);

async function* sse(body: ReadableStream<Uint8Array>): AsyncGenerator<AgentEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let type = "message";
  let data: string[] = [];
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return;
      pending += decoder.decode(chunk.value, { stream: true });
      let newline: number;
      while ((newline = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, newline).replace(/\r$/, "");
        pending = pending.slice(newline + 1);
        if (!line) {
          if (data.length) {
            const value = data.join("\n");
            let parsed: unknown = value;
            try { parsed = JSON.parse(value); } catch { /* SSE can carry text. */ }
            yield { type, data: parsed };
          }
          type = "message";
          data = [];
        } else if (line.startsWith("event:")) {
          type = line.slice(6).replace(/^ /, "");
        } else if (line.startsWith("data:")) {
          data.push(line.slice(5).replace(/^ /, ""));
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

const accessMode = {
  "read-only": { mode: "read-only", fullAccess: false, smartApproval: false },
  ask: { mode: "work", fullAccess: false, smartApproval: false },
  smart: { mode: "work", fullAccess: false, smartApproval: true },
  strict: { mode: "work", fullAccess: false, smartApproval: "strict" },
  full: { mode: "work", fullAccess: true, smartApproval: false },
} as const;

export class AltTheoryClient implements Connector {
  constructor(readonly discoveryPath = process.env.ALT_REVIEW_ALT_THEORY_INSTANCE ??
    path.join(process.env.ALT_THEORY_DATA_DIR ?? path.join(homedir(), ".alt-theory", "data"), "instance.json")) {}

  private async instance(): Promise<{ url: string; token: string }> {
    let raw: string;
    try {
      raw = await readFile(this.discoveryPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new AgentError("Start Alt Theory to connect.", 503, "NOT_RUNNING");
      }
      throw new AgentError("Cannot read Alt Theory's local discovery file.", 502, "UNREACHABLE");
    }
    let info: OpenFields;
    try { info = fields(JSON.parse(raw)); } catch {
      throw new AgentError("Alt Theory's discovery file is invalid.", 502, "UNREACHABLE");
    }
    const { host, port, token, pid } = info;
    if (host !== "127.0.0.1" || typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535 ||
      typeof pid !== "number" || !Number.isSafeInteger(pid) || pid < 1) {
      throw new AgentError("Alt Theory's local address or process ID is invalid.", 502, "UNREACHABLE");
    }
    if (typeof token !== "string" || !token || !/^[\x21-\x7e]+$/.test(token)) {
      throw new AgentError("Alt Theory did not publish a valid connection token.", 401, "AUTH_ERROR");
    }
    try { process.kill(pid, 0); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") {
        throw new AgentError("Alt Theory's published process has exited.", 503, "NOT_RUNNING");
      }
    }
    return { url: "http://127.0.0.1:" + port + scope, token };
  }

  private async request(route: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<Response> {
    const { url, token } = await this.instance();
    let result: Response;
    try {
      result = await fetch(url + route, {
        method, redirect: "error", signal: signal ?? AbortSignal.timeout(15_000),
        headers: {
          Authorization: "Bearer " + token,
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...(signal ? { Accept: "text/event-stream" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new AgentError("Could not connect to the published Alt Theory address.", 502, "UNREACHABLE");
    }
    if (result.ok) return result;
    const error = fields(await result.json().catch(() => ({})));
    if (result.status === 401) throw new AgentError("Alt Theory rejected the connection token.", 401, "AUTH_ERROR");
    throw new AgentError(string(error.error) ?? "Alt Theory refused the request.", result.status, string(error.code) ?? "ALT_THEORY_ERROR");
  }

  private async json(route: string, method?: string, body?: unknown): Promise<OpenFields> {
    return fields(await (await this.request(route, method, body)).json());
  }

  async describe(workspace?: AgentWorkspace): Promise<ProviderInfo> {
    try {
      const catalog = await this.json("/describe");
      const projects = Array.isArray(catalog.projects) ? catalog.projects.flatMap((value) => {
        const project = fields(value);
        const id = string(project.projectId) ?? string(project.id);
        const primary_dir = string(project.primaryDir);
        if (!id || !primary_dir) return [];
        return [{ id, name: string(project.name) ?? path.basename(primary_dir), primary_dir,
          additional_dirs: Array.isArray(project.secondaryDirs) ? project.secondaryDirs.filter((dir) => typeof dir === "string") : [] }];
      }) : [];
      const cwd = workspace && "cwd" in workspace ? workspace.cwd
        : workspace && projects.find((project) => project.id === workspace.project_id)?.primary_dir;
      const capabilities = cwd ? await this.json("/describe?workspaceDir=" + encodeURIComponent(cwd)) : catalog;
      const models = Array.isArray(capabilities.models) ? capabilities.models.map((value) => {
        const model = fields(value);
        return { ...model, label: model.provider && model.id ? model.provider + "/" + model.id : model.label };
      }) : [];
      return { provider: "alt-theory", status: "ready", capabilities: {
        ...capabilities, models, projects: fields(catalog.capabilities).namedProjects === true ? projects : [],
      } };
    } catch (error) {
      const code = error instanceof AgentError ? error.code : "";
      return { provider: "alt-theory", status: code === "NOT_RUNNING" ? "not_running"
        : code === "AUTH_ERROR" ? "auth_error" : "unreachable", detail: error instanceof Error ? error.message : undefined };
    }
  }

  async list(externalRef: string): Promise<OpenFields[]> {
    const query = new URLSearchParams({ client, externalRef });
    const result = await this.json("/sessions?" + query);
    return Array.isArray(result.sessions) ? result.sessions.map(fields) : [];
  }

  private model(input: AgentConfig, current?: OpenFields): OpenFields {
    let provider = string(current?.provider);
    let modelId = string(current?.modelId);
    if (typeof input.model === "string") {
      const slash = input.model.indexOf("/");
      if (slash < 1 || slash === input.model.length - 1) {
        throw new AgentError("Select an Alt Theory model as provider/id.", 400, "INVALID_MODEL");
      }
      provider = input.model.slice(0, slash);
      modelId = input.model.slice(slash + 1);
    } else if (input.model) {
      ({ provider, id: modelId } = input.model);
    }
    if (!provider || !modelId) throw new AgentError("Select a model before changing thinking effort.", 400, "INVALID_MODEL");
    return { provider, modelId, thinkingLevel: input.reasoning_effort };
  }

  private permission(mode: string): (typeof accessMode)[keyof typeof accessMode] {
    if (!Object.hasOwn(accessMode, mode)) throw new AgentError("Unknown Alt Theory approval mode.", 400, "INVALID_APPROVAL_MODE");
    return accessMode[mode as keyof typeof accessMode];
  }

  async create(input: ThreadCreate, externalRef: string): Promise<{ id: string }> {
    const defaults = input.reasoning_effort && !input.model ? fields((await this.json("/describe")).defaults) : {};
    if (input.project_id && fields((await this.json("/describe")).capabilities).namedProjects !== true) {
      throw new AgentError("Update Alt Theory to bind a named project.", 409, "NAMED_PROJECTS_UNSUPPORTED");
    }
    const { projectId: _project, workspacePrimaryDir: explicitDirectory, ...settings } = input.settings ?? {};
    const result = await this.json("/sessions", "POST", {
      settings: {
        ...settings,
        ...(input.project_id ? { projectId: input.project_id } :
          input.cwd ? { workspacePrimaryDir: input.cwd } :
          explicitDirectory === null ? { workspacePrimaryDir: null } : {}),
        ...(input.model || input.reasoning_effort ? { modelOverride: this.model(input, fields(defaults.model)) } : {}),
        ...(input.approval_mode ? this.permission(input.approval_mode) : {}),
      },
      externalOrigin: { client, externalRef, listVisibility: input.visibility ?? "visible" },
    });
    const id = string(result.sessionId);
    if (!id) throw new AgentError("Alt Theory did not return a session ID.", 502, "INVALID_AGENT_REPLY");
    return { id };
  }

  read(thread: AgentThread) {
    return this.json(sessionPath(thread.native_id));
  }

  async config(thread: AgentThread, input: AgentConfig) {
    const route = sessionPath(thread.native_id) + "/config";
    let state;
    if (input.approval_mode) this.permission(input.approval_mode);
    if (input.model) {
      state = await this.json(route, "PATCH", { kind: "model", modelOverride: this.model(input) });
    } else if (input.reasoning_effort) {
      state = await this.json(route, "PATCH", { kind: "thinking", thinkingLevel: input.reasoning_effort });
    }
    if (input.approval_mode) state = await this.json(route, "PATCH", { kind: "permission", permission: input.approval_mode });
    if (input.visibility) state = await this.json(route, "PATCH", { kind: "visibility", listVisibility: input.visibility });
    return state ?? this.read(thread);
  }

  async send(thread: AgentThread, input: AgentMessage) {
    if (input.model || input.reasoning_effort || input.approval_mode || input.visibility) await this.config(thread, input);
    const result = await this.json(sessionPath(thread.native_id) + "/prompts", "POST", {
      text: input.text, skill: input.skill, interactionMode: input.interaction_mode, expectedTurnId: input.expected_turn_id,
    });
    const delivery = string(result.delivery) ?? "started";
    const steering = delivery === "steering";
    return {
      run_id: steering ? string(result.afterRunId) : string(result.runId),
      turn_id: steering ? input.expected_turn_id : string(result.turnId),
      delivery,
      native: result,
    };
  }

  async watch(thread: AgentThread, signal: AbortSignal): Promise<EventSource> {
    const controller = new AbortController();
    const combined = AbortSignal.any([signal, controller.signal]);
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await this.request(sessionPath(thread.native_id) + "/events", "GET", undefined, combined);
      if (!response.body || !response.headers.get("content-type")?.toLowerCase().startsWith("text/event-stream")) {
        throw new AgentError("Alt Theory did not return an event stream.", 502, "INVALID_AGENT_REPLY");
      }
      return { events: sse(response.body), close: () => controller.abort() };
    } catch (error) {
      controller.abort();
      if (error instanceof AgentError || signal.aborted) throw error;
      throw new AgentError("Timed out opening Alt Theory's event stream.", 502, "UNREACHABLE");
    } finally {
      clearTimeout(timeout);
    }
  }

  stop(thread: AgentThread, runId?: string) {
    return this.json(sessionPath(thread.native_id) + "/interrupt", "POST", { runId });
  }

  async respond(thread: AgentThread, requestId: string | number, response: OpenFields): Promise<void> {
    await this.request(sessionPath(thread.native_id) + "/requests/" + encodeURIComponent(requestId) + "/respond", "POST", response);
  }

  async answerAfterStop(thread: AgentThread, runId: string, answer: string) {
    const run = await this.json(sessionPath(thread.native_id) + "/runs/" + encodeURIComponent(runId));
    if (run.status !== "needs_human_input" || !run.completedAt) {
      throw new AgentError("Wait for the run to stop before sending the answer.", 409, "RUN_NOT_WAITING_FOR_INPUT");
    }
    const current = fields((await this.read(thread)).run);
    if (current.runId !== runId) throw new AgentError("This answer belongs to an earlier run.", 409, "RUN_MISMATCH");
    return this.send(thread, { text: answer, interaction_mode: "interactive" });
  }
}
