import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

const [audit, mode] = process.argv.slice(2);
const log = (entry) => fs.appendFileSync(audit, JSON.stringify(entry) + "\n");
const send = (entry) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...entry }) + "\n");
const lines = readline.createInterface({ input: process.stdin });
let initialized = false;
let turn = 0;
let active;
let unmaterialized = false;
log({ started: process.pid });

lines.on("line", (line) => {
  const message = JSON.parse(line);
  log(message);
  const reply = (result) => send({ id: message.id, result });
  const params = message.params ?? {};
  const threadId = params.threadId ?? "codex-fixture";
  if (message.method === "initialize") return reply({ userAgent: "fixture" });
  if (message.method === "initialized") { initialized = true; return; }
  if (!initialized) throw new Error("Missing initialize handshake");
  if (message.id === "approval-1" && message.result) {
    send({ method: "serverRequest/resolved", params: { threadId, requestId: message.id } });
    send({ method: "item/agentMessage/delta", params: { threadId, turnId: "turn-1", delta: "Evidence checked." } });
    active = undefined;
    return send({ method: "turn/completed", params: { threadId, turn: { id: "turn-1", status: "completed" } } });
  }
  switch (message.method) {
    case "account/read": return reply({ requiresOpenaiAuth: false, account: null });
    case "config/read": return reply({ config: { model_provider: "fixture-model-provider" } });
    case "project/list": {
      if (mode === "legacy") return send({ id: message.id, error: { code: -32601, message: "Unknown method" } });
      return reply({ data: [{ id: "codex-study", name: "Codex Study",
        roots: ["research", "vault"].map((dir) => ({ path: path.join(path.dirname(audit), dir) })) }], nextCursor: null });
    }
    case "model/list": return reply(params.cursor
      ? { data: [{ id: "mock-second" }], nextCursor: null }
      : { data: [{ id: "mock-model", supportedReasoningEfforts: [{ reasoningEffort: "high" }] }], nextCursor: "page-2" });
    case "skills/list": return reply({ data: [{ skills: [{ name: "synthetic", path: "/fixture/SKILL.md" }] }] });
    case "thread/start":
      unmaterialized = true;
      return reply({ thread: { id: threadId, cwd: params.cwd } });
    case "thread/resume":
      unmaterialized = false;
      return reply({ thread: { id: threadId, cwd: params.cwd } });
    case "thread/turns/list":
      if (unmaterialized && turn === 0) {
        return send({
          id: message.id,
          error: {
            code: -32600,
            message: "thread " + threadId + " is not materialized yet; thread/turns/list is unavailable before first user message",
          },
        });
      }
      return reply({
        data: active ? [{ id: active, status: "inProgress", items: [] }] : [{ id: "turn-1", status: "completed", items: [] }],
        nextCursor: null,
      });
    case "turn/steer": {
      reply({ turnId: params.expectedTurnId });
      send({ method: "item/agentMessage/delta", params: { threadId, turnId: params.expectedTurnId, delta: "Steered." } });
      return;
    }
    case "turn/start": {
      unmaterialized = false;
      const id = "turn-" + ++turn;
      active = id;
      reply({ turn: { id, status: "inProgress" } });
      if (turn === 1) {
        send({ method: "turn/started", params: { threadId, turn: { id, status: "inProgress" } } });
        send({ id: "approval-1", method: "item/commandExecution/requestApproval", params: {
          threadId, turnId: id, availableDecisions: ["accept", "decline"],
        } });
      }
      return;
    }
    case "turn/interrupt":
      if (params.turnId !== active) throw new Error("Expected the active native turn");
      active = undefined;
      reply({});
      return send({ method: "turn/completed", params: { threadId, turn: { id: params.turnId, status: "interrupted" } } });
    default: return send({ id: message.id, error: { code: -32601, message: "Unknown fixture method" } });
  }
});
lines.on("close", () => log({ closed: process.pid }));
