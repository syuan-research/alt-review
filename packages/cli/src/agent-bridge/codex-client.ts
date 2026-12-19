import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { OpenFields } from "@alt-review/core";
import {
  AgentError, fields, string, type AgentConfig, type AgentEvent, type AgentMessage, type AgentThread,
  type AgentProject, type AgentWorkspace, type Connector, type EventSource, type ProviderInfo, type ThreadCreate,
} from "./types.js";

export interface CodexCommand { command: string; args: readonly string[] }

type RequestId = string | number;
type Listener = (event: AgentEvent) => void;

const approvalMethods = new Set([
  "item/commandExecution/requestApproval", "item/fileChange/requestApproval",
  "item/permissions/requestApproval", "item/tool/requestUserInput", "mcpServer/elicitation/request",
]);
const policies = new Set(["untrusted", "on-request", "never"]);

function quoteCmdToken(token: string): string {
  return `"${token.replace(/"/g, '""')}"`;
}

function spawnCodexProcess(launch: CodexCommand): ChildProcessWithoutNullStreams {
  if (process.platform === "win32") {
    let command = launch.command;
    if (!/[\\/]/.test(command) && !/\.[a-z0-9]+$/i.test(command)) {
      const probe = spawnSync("where.exe", [command], { encoding: "utf8", windowsHide: true });
      if (probe.status === 0 && probe.stdout) {
        const candidates = probe.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
        const exe = candidates.find((p) => /\.(exe|com)$/i.test(p));
        const shim = candidates.find((p) => /\.(cmd|bat)$/i.test(p));
        if (exe) command = exe;
        else if (shim) command = shim;
      }
    }
    if (/\.(cmd|bat)$/i.test(command)) {
      const cmdLine = `"${[command, ...launch.args].map(quoteCmdToken).join(" ")}"`;
      return spawn("cmd.exe", ["/d", "/s", "/c", cmdLine], {
        stdio: "pipe",
        windowsHide: true,
        windowsVerbatimArguments: true,
      });
    }
    return spawn(command, [...launch.args], { stdio: "pipe", windowsHide: true });
  }
  return spawn(launch.command, [...launch.args], { stdio: "pipe", windowsHide: true });
}

function options(input: AgentConfig) {
  if (input.approval_mode && !policies.has(input.approval_mode)) {
    throw new AgentError("Unknown Codex approval policy.", 400, "INVALID_APPROVAL_MODE");
  }
  return { model: typeof input.model === "string" ? input.model : input.model?.id, approvalPolicy: input.approval_mode };
}

type CodexProject = AgentProject & { native: boolean };

function localProject(id: string | undefined, name: string | undefined, roots: unknown, native: boolean): CodexProject[] {
  if (!id || !Array.isArray(roots)) return [];
  const rootPath = (root: unknown) => native ? string(fields(root).path) : string(root);
  const primary_dir = rootPath(roots[0]);
  if (!primary_dir || !path.isAbsolute(primary_dir)) return [];
  const additional_dirs = roots.slice(1).map(rootPath).filter((dir): dir is string => !!dir && path.isAbsolute(dir));
  return [{ id, name: name ?? path.basename(primary_dir), primary_dir, additional_dirs, native }];
}

function legacyDesktopProjects(): CodexProject[] {
  try {
    const file = path.join(process.env.CODEX_HOME || path.join(homedir(), ".codex"), ".codex-global-state.json");
    const state = fields(JSON.parse(readFileSync(file, "utf8")));
    return Object.entries(fields(state["local-projects"])).flatMap(([key, value]) => {
      const entry = fields(value);
      return localProject(string(entry.id) ?? key, string(entry.name), entry.rootPaths, false);
    });
  } catch {
    return [];
  }
}

class Rpc {
  private nextId = 0;
  private waiting = new Map<number, { done(reply: OpenFields): void; reject(error: Error): void }>();
  private requests = new Map<RequestId, { thread: string; event: AgentEvent }>();
  private listeners = new Map<string, Set<Listener>>();
  private active = new Map<string, string>();
  private loaded = new Map<string, Promise<OpenFields>>();
  private stopped = false;

  constructor(private readonly child: ChildProcessWithoutNullStreams, onClose: () => void) {
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on("line", (line) => {
      let parsed: unknown;
      try { parsed = JSON.parse(line); } catch { return; }
      this.receive(fields(parsed));
    });
    child.stderr.resume();
    child.stdin.on("error", () => { /* The process close event rejects in-flight requests. */ });
    const closed = (error?: NodeJS.ErrnoException) => {
      if (this.stopped) return;
      this.stopped = true;
      lines.close();
      onClose();
      const reason = new AgentError(
        error?.code === "ENOENT" ? "Codex is not installed on PATH." : "The Codex app-server disconnected.",
        503, error?.code === "ENOENT" ? "NOT_RUNNING" : "UNREACHABLE",
      );
      for (const waiter of this.waiting.values()) waiter.reject(reason);
      this.waiting.clear();
      for (const group of this.listeners.values()) {
        for (const listener of group) listener({ type: "provider_disconnected", data: { message: reason.message } });
      }
      this.listeners.clear();
      this.requests.clear();
      this.active.clear();
      this.loaded.clear();
    };
    child.once("error", closed);
    child.once("close", () => closed());
  }

  private write(data: OpenFields): void {
    if (this.stopped || !this.child.stdin.writable) throw new AgentError("Codex is disconnected.", 503, "UNREACHABLE");
    this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...data }) + "\n");
  }

  async call(method: string, params: OpenFields = {}): Promise<OpenFields> {
    const id = ++this.nextId;
    let timer: NodeJS.Timeout | undefined;
    try {
      const reply = await new Promise<OpenFields>((done, reject) => {
        this.waiting.set(id, { done, reject });
        timer = setTimeout(() => reject(new AgentError("Codex did not answer " + method + ".", 504, "RPC_TIMEOUT")), 15_000);
        this.write({ id, method, params });
      });
      if (reply.error) {
        const error = fields(reply.error);
        throw new AgentError(string(error.message) ?? "Codex refused " + method + ".", 502, "CODEX_RPC_" + error.code);
      }
      return fields(reply.result);
    } finally {
      clearTimeout(timer);
      this.waiting.delete(id);
    }
  }

  async initialize(): Promise<void> {
    await this.call("initialize", {
      clientInfo: { name: "alt-review", title: "Alt Review", version: "0.2.0" },
      capabilities: { experimentalApi: true },
    });
    this.write({ method: "initialized" });
  }

  resume(id: string): Promise<OpenFields> {
    let loading = this.loaded.get(id);
    if (!loading) {
      loading = this.call("thread/resume", { threadId: id, excludeTurns: true }).catch((error) => {
        this.loaded.delete(id);
        throw error;
      });
      this.loaded.set(id, loading);
    }
    return loading;
  }

  register(id: string, reply: OpenFields): void {
    this.loaded.set(id, Promise.resolve(reply));
  }

  private receive(reply: OpenFields): void {
    const method = string(reply.method);
    if (!method) {
      if (typeof reply.id === "number") this.waiting.get(reply.id)?.done(reply);
      return;
    }
    const params = fields(reply.params);
    const thread = string(params.threadId) ?? string(fields(params.thread).id);
    const turnId = string(fields(params.turn).id);
    const id = reply.id;
    if (typeof id === "string" || typeof id === "number") {
      if (!thread || !approvalMethods.has(method)) {
        this.write({ id, error: { code: -32601, message: "Unsupported client request." } });
        return;
      }
      const event = { type: "approval_required", data: { method, request_id: id, params } };
      this.requests.set(id, { thread, event });
      this.publish(thread, event);
      return;
    }
    if (!thread) return;
    if (method === "turn/started" && turnId) this.active.set(thread, turnId);
    if (method === "turn/completed" && turnId === this.active.get(thread)) this.active.delete(thread);
    if (method === "serverRequest/resolved") {
      const requestId = params.requestId;
      if (typeof requestId === "number" || typeof requestId === "string") this.requests.delete(requestId);
    }
    if (method === "thread/closed") this.loaded.delete(thread);
    this.publish(thread, { type: method, data: params });
  }

  private publish(thread: string, event: AgentEvent): void {
    this.listeners.get(thread)?.forEach((listener) => listener(event));
  }

  pending(thread: string): AgentEvent[] {
    return [...this.requests.values()].filter((value) => value.thread === thread).map((value) => value.event);
  }

  async watch(thread: string, signal: AbortSignal): Promise<EventSource> {
    let group = this.listeners.get(thread);
    if (!group) this.listeners.set(thread, group = new Set());
    const subscribers = group;
    let controller: ReadableStreamDefaultController<AgentEvent>;
    const stream = new ReadableStream<AgentEvent>({ start(value) { controller = value; }, cancel: () => close() }, { highWaterMark: 2048 });
    const close = () => {
      if (!subscribers.delete(listener)) return;
      if (!subscribers.size) this.listeners.delete(thread);
      signal.removeEventListener("abort", close);
      try { controller.close(); } catch { /* A cancelled reader is already closed. */ }
    };
    const fail = (err: Error) => {
      if (!subscribers.delete(listener)) return;
      if (!subscribers.size) this.listeners.delete(thread);
      signal.removeEventListener("abort", close);
      try { controller.error(err); } catch { /* Already closed or errored. */ }
    };
    const listener = (event: AgentEvent) => {
      if ((controller.desiredSize ?? 0) <= 0) {
        fail(new AgentError("Codex event stream fell behind consumer.", 503, "STREAM_OVERFLOW"));
        return;
      }
      controller.enqueue(event);
      if (event.type === "provider_disconnected") close();
    };
    subscribers.add(listener);
    if (signal.aborted) close();
    else {
      signal.addEventListener("abort", close, { once: true });
      for (const event of this.pending(thread)) listener(event);
    }
    return {
      events: (async function* () {
        const reader = stream.getReader();
        try {
          for (;;) {
            const next = await reader.read();
            if (next.done) return;
            yield next.value;
          }
        } finally {
          close();
          reader.releaseLock();
        }
      })(),
      close,
    };
  }

  activeTurn(thread: string): string | undefined { return this.active.get(thread); }

  respond(thread: string, requestId: RequestId, result: OpenFields): void {
    if (this.requests.get(requestId)?.thread !== thread) {
      throw new AgentError("Codex is no longer waiting for this request.", 409, "REQUEST_CLOSED");
    }
    this.write({ id: requestId, result });
    this.requests.delete(requestId);
  }

  close(): void {
    if (this.stopped || this.child.stdin.writableEnded) return;
    this.child.stdin.end();
    const child = this.child;
    const force = setTimeout(() => {
      if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
      if (process.platform === "win32") {
        const killer = spawn("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
        killer.once("error", () => child.kill());
        killer.once("exit", () => child.kill());
      } else {
        child.kill("SIGKILL");
      }
    }, 1_000);
    force.unref();
    child.once("exit", () => clearTimeout(force));
  }
}

export class CodexClient implements Connector {
  private connection?: Promise<Rpc>;
  private peer?: Rpc;

  constructor(private readonly launch: CodexCommand = {
    command: process.env.ALT_REVIEW_CODEX_COMMAND ?? "codex", args: ["app-server"],
  }) {}

  private connect(): Promise<Rpc> {
    this.connection ??= (async () => {
      let rpc: Rpc | undefined;
      try {
        const child = spawnCodexProcess(this.launch);
        rpc = new Rpc(child, () => {
          if (this.peer === rpc) {
            this.connection = undefined;
            this.peer = undefined;
          }
        });
        this.peer = rpc;
        await rpc.initialize();
        return rpc;
      } catch (error) {
        rpc?.close();
        if (!rpc || this.peer === rpc) {
          this.connection = undefined;
          this.peer = undefined;
        }
        throw error;
      }
    })();
    return this.connection;
  }

  async describe(workspace?: AgentWorkspace): Promise<ProviderInfo> {
    try {
      const rpc = await this.connect();
      const account = await rpc.call("account/read");
      if (account.requiresOpenaiAuth && !account.account) {
        return { provider: "codex", status: "auth_error", detail: "Sign in to the local Codex CLI." };
      }
      const projects = await this.projects(rpc);
      const selected = workspace && "project_id" in workspace
        ? projects.find((project) => project.id === workspace.project_id) : undefined;
      const cwd = selected?.primary_dir ?? (workspace && "cwd" in workspace ? workspace.cwd : undefined);
      const [models, skills] = await Promise.all([
        this.models(rpc),
        this.skills(rpc, cwd ? [cwd, ...(selected?.additional_dirs ?? [])] : []),
      ]);
      return { provider: "codex", status: "ready", capabilities: {
        models, skills, permissions: [...policies],
        projects: projects.map(({ native: _native, ...project }) => project),
      } };
    } catch (error) {
      const code = error instanceof AgentError ? error.code : "";
      return { provider: "codex", status: code === "NOT_RUNNING" ? "not_running" : "unreachable",
        detail: error instanceof Error ? error.message : undefined };
    }
  }

  private async projects(rpc: Rpc): Promise<CodexProject[]> {
    const native: CodexProject[] = [];
    try {
      let cursor: string | undefined;
      do {
        const page = await rpc.call("project/list", { cursor });
        if (Array.isArray(page.data)) {
          native.push(...page.data.flatMap((value) => {
            const item = fields(value);
            return localProject(string(item.id), string(item.name), item.roots, true);
          }));
        }
        cursor = string(page.nextCursor);
      } while (cursor);
    } catch (error) {
      if (!(error instanceof AgentError) || error.code !== "CODEX_RPC_-32601") throw error;
    }
    return native.length ? native : legacyDesktopProjects();
  }

  private async models(rpc: Rpc): Promise<OpenFields[]> {
    const reply: OpenFields = await rpc.call("config/read").catch((error) => {
      if (error instanceof AgentError && error.code === "CODEX_RPC_-32601") return {};
      throw error;
    });
    const configured = string(fields(reply.config).model_provider) ?? "openai";
    let cursor: string | undefined;
    const models: OpenFields[] = [];
    do {
      const page = await rpc.call("model/list", { cursor });
      if (Array.isArray(page.data)) models.push(...page.data.map((value) => {
        const model = fields(value);
        const provider = string(model.modelProvider) ?? string(model.provider) ?? configured;
        return { ...model, provider, label: provider + "/" + model.id };
      }));
      cursor = string(page.nextCursor);
    } while (cursor);
    return models;
  }

  private async skills(rpc: Rpc, cwds: string[]): Promise<OpenFields[]> {
    const { data } = await rpc.call("skills/list", { cwds });
    return Array.isArray(data) ? data.flatMap((entry) => {
      const { skills } = fields(entry);
      return Array.isArray(skills) ? skills.map(fields) : [];
    }) : [];
  }

  async create(input: ThreadCreate) {
    const rpc = await this.connect();
    const selected = input.project_id ? (await this.projects(rpc)).find((project) => project.id === input.project_id) : undefined;
    if (input.project_id && !selected) throw new AgentError("Codex project not found.", 404, "PROJECT_NOT_FOUND");
    const result = await rpc.call("thread/start", {
      ...options(input),
      modelProvider: typeof input.model === "object" ? input.model.provider : undefined,
      cwd: selected?.primary_dir ?? input.cwd,
      ...(selected?.native ? { projectId: selected.id } : {}),
      ...(selected ? { runtimeWorkspaceRoots: [selected.primary_dir, ...selected.additional_dirs] } : {}),
    });
    const info = fields(result.thread);
    const id = string(info.id);
    if (!id) throw new AgentError("Codex did not return a thread ID.", 502, "INVALID_AGENT_REPLY");
    rpc.register(id, result);
    return { id, title: string(info.name) };
  }

  async read(thread: AgentThread) {
    const rpc = await this.connect();
    const resumed = await rpc.resume(thread.native_id);
    const history = await rpc.call("thread/turns/list", {
      threadId: thread.native_id, limit: 20, sortDirection: "desc", itemsView: "full",
    }).catch((error: unknown) => {
      // A new conversation may not have saved its first rollout yet.
      if (error instanceof AgentError && /rollout|no turns|not found|not materialized|before first user message/i.test(error.message)) {
        return { data: [] };
      }
      throw error;
    });
    const active = Array.isArray(history.data)
      ? history.data.map(fields).find((turn) => turn.status === "inProgress")
      : undefined;
    return { ...resumed, history, pending: rpc.pending(thread.native_id),
      turn_id: rpc.activeTurn(thread.native_id) ?? string(active?.id) };
  }

  async send(thread: AgentThread, input: AgentMessage) {
    if (input.interaction_mode === "policy-bounded") {
      throw new AgentError("Codex accepts interactive messages through this bridge.", 400, "UNSUPPORTED_INTERACTION_MODE");
    }
    const rpc = await this.connect();
    const resumed = await rpc.resume(thread.native_id);
    const nativeInput: OpenFields[] = input.text ? [{ type: "text", text: input.text, text_elements: [] }] : [];
    if (input.skill) {
      const cwd = string(resumed.cwd) ?? string(fields(resumed.thread).cwd);
      const roots = Array.isArray(resumed.runtimeWorkspaceRoots)
        ? resumed.runtimeWorkspaceRoots.filter((value): value is string => typeof value === "string") : [];
      const skills = await this.skills(rpc, [...new Set([...(cwd ? [cwd] : []), ...roots])]);
      const skill = skills.find((skill) => skill.name === input.skill || skill.path === input.skill);
      if (!skill || !string(skill.path)) throw new AgentError("Codex Skill not found in this workspace.", 404, "SKILL_NOT_FOUND");
      nativeInput.push({ type: "skill", name: skill.name, path: skill.path });
    }
    if (input.expected_turn_id) {
      const result = await rpc.call("turn/steer", { threadId: thread.native_id, expectedTurnId: input.expected_turn_id, input: nativeInput });
      return { run_id: string(result.turnId), turn_id: string(result.turnId), delivery: "steering", native: result };
    }
    const result = await rpc.call("turn/start", {
      threadId: thread.native_id, input: nativeInput, ...options({ ...thread.config, ...input }), effort: input.reasoning_effort ?? thread.config.reasoning_effort,
    });
    const id = string(fields(result.turn).id);
    return { run_id: id, turn_id: id, delivery: "started", native: result };
  }

  async watch(thread: AgentThread, signal: AbortSignal) {
    const rpc = await this.connect();
    await rpc.resume(thread.native_id);
    return rpc.watch(thread.native_id, signal);
  }

  async config(_thread: AgentThread, input: AgentConfig) {
    options(input);
    return { applies_on: "next_turn" };
  }

  async stop(thread: AgentThread, runId?: string) {
    const rpc = await this.connect();
    const turnId = runId ?? rpc.activeTurn(thread.native_id) ?? (await this.read(thread)).turn_id;
    if (!turnId) return { stopped: false };
    await rpc.call("turn/interrupt", { threadId: thread.native_id, turnId });
    return { stopped: true };
  }

  async respond(thread: AgentThread, requestId: RequestId, result: OpenFields) {
    if (!this.peer) {
      throw new AgentError("Codex is no longer waiting for this request.", 409, "REQUEST_CLOSED");
    }
    this.peer.respond(thread.native_id, requestId, result);
  }

  close(): void { this.peer?.close(); }
}
