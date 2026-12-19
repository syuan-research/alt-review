import { createServer, type Server } from "node:http";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { importPathIntoStore } from "@alt-review/adapters";
import { resolveDefaultIndexPath, WorkspaceStore } from "@alt-review/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentBridgeOptions } from "../agent-bridge/router.js";
import { createAltReviewServer } from "../server.js";

const mockCodex = fileURLToPath(new URL("./fixtures/mock-codex-app-server.mjs", import.meta.url));
const projectRoute = "/api/projects/study/agent/threads";
let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "alt-review-f5-"));
  vi.stubEnv("CODEX_HOME", path.join(root, "codex-home"));
  for (const key of Object.keys(process.env)) {
    if (/^(onedrive|alt_review_)/i.test(key)) vi.stubEnv(key, undefined);
  }
  for (const key of ["HOME", "USERPROFILE", "LOCALAPPDATA", "XDG_CACHE_HOME"]) {
    vi.stubEnv(key, path.join(root, "local-profile"));
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

async function listen(server: Server) {
  await new Promise<void>((ready, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", ready);
  });
  return (server.address() as AddressInfo).port;
}

async function open(store: WorkspaceStore, options: AgentBridgeOptions) {
  const server = createAltReviewServer(store, undefined, options);
  const base = "http://127.0.0.1:" + await listen(server);
  const call = (route: string, input?: unknown, method = "POST", stream = false) => fetch(base + route, {
    method: input === undefined ? "GET" : method,
    headers: { ...(input === undefined ? {} : { "Content-Type": "application/json" }),
      ...(stream ? { Accept: "text/event-stream" } : {}) },
    body: input === undefined ? undefined : JSON.stringify(input),
    signal: AbortSignal.timeout(6_000),
  });
  const close = () => new Promise<void>((done) => {
    server.close(() => done());
    server.closeAllConnections();
  });
  return { call, close };
}

async function mockAltTheory() {
  let wantedToken = "fixture-token";
  let run = 0;
  let closed = 0;
  let visibility = "visible";
  let origin: Record<string, unknown> = {};
  const received: Array<{ route: string; body: any; authorization: string | undefined }> = [];
  const subscribers = new Set<import("node:http").ServerResponse>();
  const emit = (type: string, data: unknown) => {
    for (const res of subscribers) {
      res.write("event: " + type + "\r\n");
      res.write("data: " + JSON.stringify(data) + "\r\n\r\n");
    }
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://localhost");
    const route = url.pathname.replace("/api/external/v1", "");
    const authorization = req.headers.authorization;
    const send = (code: number, value: unknown) => res.writeHead(code, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    if (authorization !== "Bearer " + wantedToken) return send(401, { error: "fixture auth error" });
    let raw = "";
    for await (const chunk of req) raw += String(chunk);
    const body = raw ? JSON.parse(raw) : {};
    received.push({ route, body, authorization });
    if (route === "/describe") return send(200, {
      capabilities: { namedProjects: true },
      models: [{ provider: "fixture", id: "synthetic", thinkingLevels: ["high"] }],
      skills: [{ name: "reading" }],
      projects: [{ projectId: "named-research", name: "Research", primaryDir: path.join(root, "research"),
        secondaryDirs: [path.join(root, "vault")] }],
    });
    if (route === "/sessions" && req.method === "POST") {
      origin = body.externalOrigin;
      return send(201, { sessionId: "alt:1" });
    }
    if (route === "/sessions" && req.method === "GET") {
      expect(url.searchParams.get("externalRef")).toBe(origin.externalRef);
      return send(200, { sessions: [{ sessionId: "alt:1", externalOrigin: { ...origin, listVisibility: visibility }, alias: "Native title" }] });
    }
    if (route.endsWith("/events")) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      subscribers.add(res);
      res.once("close", () => { subscribers.delete(res); closed++; });
      res.write("event: session\ndata: {\"snapshot\":{}}\n\n");
      return;
    }
    if (route.endsWith("/config")) {
      if (body.kind === "visibility") visibility = body.listVisibility;
      return send(200, { snapshot: { listVisibility: visibility, currentModel: { provider: "fixture", modelId: "synthetic" } } });
    }
    if (route.endsWith("/prompts")) {
      const runId = "alt-run-" + ++run;
      send(202, { runId, turnId: "turn-" + run, delivery: "started" });
      if (body.interactionMode === "policy-bounded") {
        emit("needs_human_input", { runId, status: "needs_human_input" });
        emit("run_interrupted", { run: { runId } });
      } else if (run === 1) {
        emit("approval_required", { approvalId: "alt-approval", kind: "select", options: ["Allow once", "Deny"] });
      }
      return;
    }
    if (route.endsWith("/requests/alt-approval/respond")) {
      res.writeHead(204).end();
      emit("assistant_delta", { text: "Checked." });
      emit("run_completed", { run: { runId: "alt-run-1" } });
      return;
    }
    if (route.endsWith("/runs/alt-run-2")) return send(200, { runId: "alt-run-2", status: "needs_human_input", completedAt: "2026-01-01" });
    if (route.endsWith("/interrupt")) return send(200, { stopped: true });
    if (decodeURIComponent(route) === "/sessions/alt:1") return send(200, {
      snapshot: { currentModel: { provider: "fixture", modelId: "synthetic" } }, run: { runId: "alt-run-" + run },
    });
    return send(404, { error: "Unknown fixture route" });
  });
  return {
    port: await listen(server), received, closed: () => closed, token: (token: string) => { wantedToken = token; },
    close: () => new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections(); }),
  };
}

async function events(response: Response) {
  expect(response.status, await (response.ok ? Promise.resolve("") : response.clone().text())).toBe(200);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  return {
    async until(name: string) {
      for (;;) {
        const boundary = buffered.indexOf("\n\n");
        if (boundary < 0) {
          const value = await reader.read();
          if (value.done) throw new Error("SSE ended before " + name);
          buffered += decoder.decode(value.value, { stream: true });
          continue;
        }
        const frame = buffered.slice(0, boundary);
        buffered = buffered.slice(boundary + 2);
        const [line, data] = frame.split("\n");
        if (line === "event: " + name) return JSON.parse(data.slice(6));
      }
    },
    cancel: () => reader.cancel(),
  };
}

it("bridges Alt Theory discovery, approval, stopped-run reply, visibility and reconnect in one project", async () => {
  const mock = await mockAltTheory();
  const discovery = path.join(root, "instance.json");
  const store = new WorkspaceStore({ dataRoot: path.join(root, "OneDrive", "data"), indexPath: path.join(root, "cache", "index.sqlite") });
  const app = await open(store, { altTheoryInstancePath: discovery, codexCommand: { command: path.join(root, "missing-codex"), args: [] } });
  const writeDiscovery = (port: number, token: string) => fs.writeFileSync(discovery, JSON.stringify({ host: "127.0.0.1", port, token, pid: process.pid }));
  const info = async () => (await (await app.call("/api/agent/providers")).json()).providers;
  try {
    await store.initProject("Study");
    await store.initProject("Other");
    const note = path.join(root, "evidence.md");
    fs.writeFileSync(note, "# Study evidence\n\nA synthetic observation.");
    const { meta } = await importPathIntoStore(store, note, { project_slug: "study", adapter: "markdown" });
    expect(await info()).toMatchObject([{ status: "not_running" }, { status: "not_running" }]);
    const other = createServer();
    const unavailable = await listen(other);
    await new Promise<void>((done) => other.close(() => done()));
    writeDiscovery(unavailable, "fixture-token");
    expect((await info())[0]).toMatchObject({ status: "unreachable" });
    writeDiscovery(mock.port, "wrong-token");
    expect((await info())[0]).toMatchObject({ status: "auth_error" });
    writeDiscovery(mock.port, "fixture-token");
    expect((await info())[0]).toMatchObject({ status: "ready", capabilities: {
      models: [{ id: "synthetic", label: "fixture/synthetic" }],
      projects: [{ id: "named-research", name: "Research", primary_dir: path.join(root, "research"),
        additional_dirs: [path.join(root, "vault")] }],
    } });
    const original = await app.call(projectRoute, { provider: "alt-theory" });
    expect(original.status).toBe(201);
    expect(mock.received.at(-1)?.body.settings).toEqual({});
    const binding = { project_id: "named-research" };
    const saved = await app.call("/api/projects/study/agent/workspace", { provider: "alt-theory", workspace: binding }, "PATCH");
    expect(saved.status).toBe(200);
    expect(store.getProject("study").fields["agent_workspace_alt-theory"]).toEqual(binding);
    const { quotation } = await store.upsertCoding("study", {
      source_id: meta.source_id, target: { kind: "whole_source" }, code_ids: [], memo: "Hidden assessment",
    });

    const create = await app.call(projectRoute, { provider: "alt-theory", evidence_refs: [{
      source_id: meta.source_id, quotation_id: quotation.quotation_id, blind: true,
    }] });
    expect(mock.received.at(-1)?.body.settings).toEqual({ projectId: "named-research" });
    expect(create.status).toBe(201);
    const { thread } = await create.json();
    const route = projectRoute + "/" + thread.thread_id;
    expect(thread).toMatchObject({ native_id: "alt:1", project_slug: "study" });
    expect((await app.call(route.replace("/study/", "/other/"))).status).toBe(404);
    const stream = await events(await app.call(route + "/messages", {
      text: "Check this", model: "fixture/synthetic", reasoning_effort: "high",
      evidence_refs: [{ source_id: meta.source_id, quotation_id: quotation.quotation_id, blind: true }],
    }, "POST", true));
    expect((await stream.until("accepted")).data.run_id).toBe("alt-run-1");
    const { data } = await stream.until("approval_required");
    expect((await app.call(route + "/respond", { request_id: data.approvalId, response: { choice: "Allow once" } })).status).toBe(204);
    expect((await stream.until("assistant_delta")).data.text).toBe("Checked.");
    await stream.until("run_completed");
    expect(mock.received).toContainEqual(expect.objectContaining({ route: expect.stringMatching(/prompts$/),
      body: expect.objectContaining({ text: expect.stringContaining(
        "quotation=" + quotation.quotation_id + " (blind: use alt-review quotation show " + quotation.quotation_id + " --project study --blind)",
      ) }) }));
    const prompt = mock.received.find((entry) => entry.route.endsWith("/prompts"))?.body.text;
    expect(prompt).not.toContain("Hidden assessment");
    expect(prompt).not.toContain("A synthetic observation.");
    expect(mock.received).toContainEqual(expect.objectContaining({ route: expect.stringMatching(/config$/),
      body: { kind: "model", modelOverride: { provider: "fixture", modelId: "synthetic", thinkingLevel: "high" } } }));

    const beforeEffort = mock.received.length;
    const effort = await app.call(route + "/config", { reasoning_effort: "high" }, "PATCH");
    expect(effort.status).toBe(200);
    expect(mock.received.slice(beforeEffort)).toEqual([expect.objectContaining({
      route: expect.stringMatching(/config$/), body: { kind: "thinking", thinkingLevel: "high" },
    })]);

    mock.token("rotated");
    writeDiscovery(mock.port, "rotated");
    const patched = await (await app.call(route + "/config", { visibility: "background" }, "PATCH")).json();
    expect(patched.thread.visibility).toBe("background");
    expect((await (await app.call(projectRoute + "?discover=1")).json()).threads).toMatchObject([
      { thread_id: thread.thread_id, title: "Native title", visibility: "background" },
    ]);

    const bounded = await events(await app.call(route + "/messages", { text: "Run without waiting", interaction_mode: "policy-bounded" }, "POST", true));
    const interrupted = (await bounded.until("needs_human_input")).data;
    await bounded.until("run_interrupted");
    const answered = await app.call(route + "/respond", { run_id: interrupted.runId, text: "Use the second extract." });
    expect(answered.status).toBe(202);
    expect(mock.received.at(-1)).toMatchObject({ body: { text: "Use the second extract.", interactionMode: "interactive" } });
    expect((await (await app.call(route + "/stop", { run_id: "alt-run-3" })).json()).stopped).toBe(true);
    const previousClosed = mock.closed();
    const watch = await events(await app.call(route + "/events"));
    await watch.until("session");
    await watch.cancel();
    await expect.poll(mock.closed).toBeGreaterThan(previousClosed);
    expect(fs.readdirSync(path.join(root, "OneDrive", "data"))).toEqual(["projects"]);
    expect(fs.readdirSync(path.join(root, "cache")).some((name) => name.startsWith("agent-threads-"))).toBe(true);
  } finally {
    await app.close();
    await mock.close();
    store.close();
  }
}, 25_000);

it("drives Codex over stdio, returns native approval replies, resumes and stops from the persisted thread", async () => {
  const audit = path.join(root, "rpc.jsonl");
  const options = {
    altTheoryInstancePath: path.join(root, "missing.json"),
    codexCommand: { command: process.execPath, args: [mockCodex, audit] },
  };
  vi.stubEnv("OneDrive", path.join(root, "synced-alias"));
  const store = new WorkspaceStore({ dataRoot: path.join(root, "workspace"),
    indexPath: path.join(root, "synced-alias", "index.sqlite") });
  let app = await open(store, options);
  const logged = () => fs.readFileSync(audit, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  try {
    await store.initProject("Study");
    const { providers } = await (await app.call("/api/agent/providers?project_slug=study")).json();
    expect(providers[1]).toMatchObject({ status: "ready", capabilities: {
      models: [{ id: "mock-model", label: "fixture-model-provider/mock-model" }, { id: "mock-second" }],
      skills: [{ name: "synthetic" }],
      projects: [{ id: "codex-study", name: "Codex Study", primary_dir: path.join(root, "research"), additional_dirs: [path.join(root, "vault")] }],
      permissions: ["untrusted", "on-request", "never"],
    } });
    expect((await app.call(projectRoute, { provider: "codex", approval_mode: "on-failure" })).status).toBe(400);
    const saved = await app.call("/api/projects/study/agent/workspace", {
      provider: "codex", workspace: { project_id: "codex-study" },
    }, "PATCH");
    expect(saved.status).toBe(200);
    const created = await app.call(projectRoute, {
      provider: "codex", title: "Codex example", approval_mode: "on-request",
      model: { provider: "fixture-model-provider", id: "mock-model" },
    });
    expect(created.status).toBe(201);
    const { thread } = await created.json();
    expect(logged().find((entry) => entry.method === "thread/start").params).toMatchObject({
      projectId: "codex-study", cwd: path.join(root, "research"),
      runtimeWorkspaceRoots: [path.join(root, "research"), path.join(root, "vault")],
      modelProvider: "fixture-model-provider", model: "mock-model",
    });
    const route = projectRoute + "/" + thread.thread_id;
    // Reading an unmaterialized Codex thread before first message must succeed with empty history.
    const initialRead = await app.call(route);
    expect(initialRead.status).toBe(200);
    expect((await initialRead.json()).state.history.data).toEqual([]);
    // ?discover=1 must still return persisted Codex threads when Alt Theory is not running.
    const discovered = await app.call(projectRoute + "?discover=1");
    expect(discovered.status).toBe(200);
    expect(await discovered.json()).toMatchObject({
      threads: [{ thread_id: thread.thread_id }],
      discovery_warning: expect.any(String),
    });
    const stream = await events(await app.call(route + "/messages", { text: "Check the evidence", skill: "synthetic", reasoning_effort: "high" }, "POST", true));
    await stream.until("accepted");
    const { data } = await stream.until("approval_required");
    expect(data.method).toBe("item/commandExecution/requestApproval");
    expect((await app.call(route + "/respond", { request_id: data.request_id, response: { decision: "accept" } })).status).toBe(204);
    await stream.until("turn/completed");
    const stopping = await events(await app.call(route + "/messages", { text: "A second turn" }, "POST", true));
    const { data: run } = await stopping.until("accepted");
    expect((await (await app.call(route)).json()).state.turn_id).toBe(run.turn_id);
    const steering = await events(await app.call(route + "/messages", { text: "Focus on the excerpt", expected_turn_id: run.turn_id }, "POST", true));
    expect((await steering.until("accepted")).data.delivery).toBe("steering");
    expect((await steering.until("item/agentMessage/delta")).data.delta).toBe("Steered.");
    expect((await (await app.call(route + "/stop", {})).json()).stopped).toBe(true);
    await stopping.until("turn/completed");
    await steering.until("turn/completed");
    expect(logged()).toContainEqual(expect.objectContaining({ method: "turn/start",
      params: expect.objectContaining({ approvalPolicy: "on-request", effort: "high",
        input: expect.arrayContaining([{ type: "skill", name: "synthetic", path: "/fixture/SKILL.md" }]) }) }));
    expect(logged()).toContainEqual(expect.objectContaining({ id: "approval-1", result: { decision: "accept" } }));

    await app.close();
    await expect.poll(() => logged().some((entry) => entry.closed)).toBe(true);
    expect(fs.readdirSync(path.join(root, "synced-alias")).some((name) => name.startsWith("agent-threads-"))).toBe(false);
    expect(fs.readdirSync(path.dirname(resolveDefaultIndexPath())).some((name) => name.startsWith("agent-threads-"))).toBe(true);
    app = await open(store, options);
    expect((await (await app.call(projectRoute)).json())).toMatchObject({ last_provider: "codex", threads: [{ thread_id: thread.thread_id }] });
    expect((await (await app.call(route)).json()).state.history.data).toMatchObject([{ id: "turn-1" }]);
    expect(logged()).toContainEqual(expect.objectContaining({ method: "thread/resume", params: { threadId: "codex-fixture", excludeTurns: true } }));
  } finally {
    await app.close();
    if (fs.existsSync(audit)) {
      await expect.poll(() => logged().filter((entry) => entry.started).length === logged().filter((entry) => entry.closed).length).toBe(true);
    }
    store.close();
  }
}, 25_000);

it("reads legacy Desktop projects and supports explicit and unbound Codex cwd fallbacks", async () => {
  const audit = path.join(root, "legacy.jsonl");
  const home = path.join(root, "codex-home");
  const main = path.join(root, "research");
  const extra = path.join(root, "vault");
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, ".codex-global-state.json"), JSON.stringify({
    "local-projects": { saved: { id: "saved", name: "Desktop project", rootPaths: [main, extra] } },
  }));
  const store = new WorkspaceStore({ dataRoot: path.join(root, "workspace"), indexPath: path.join(root, "index.sqlite") });
  const app = await open(store, {
    altTheoryInstancePath: path.join(root, "absent.json"),
    codexCommand: { command: process.execPath, args: [mockCodex, audit, "legacy"] },
  });
  try {
    await store.initProject("Study");
    const { providers } = await (await app.call("/api/agent/providers?project_slug=study")).json();
    expect(providers[1].capabilities.projects).toEqual([{ id: "saved", name: "Desktop project",
      primary_dir: main, additional_dirs: [extra] }]);
    for (const params of [{ project_id: "saved" }, { cwd: extra }, {}]) {
      expect((await app.call(projectRoute, { provider: "codex", ...params })).status).toBe(201);
    }
    const starts = fs.readFileSync(audit, "utf8").trim().split("\n").map((line) => JSON.parse(line))
      .filter((entry) => entry.method === "thread/start").map((entry) => entry.params);
    expect(starts).toEqual([{ cwd: main, runtimeWorkspaceRoots: [main, extra] }, { cwd: extra }, {}]);
  } finally {
    await app.close();
    store.close();
  }
});
