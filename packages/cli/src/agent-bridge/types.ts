import type { OpenFields } from "@tracecraft/core";

export type Provider = "alt-theory" | "codex";
export type Visibility = "visible" | "background";
export type ProviderStatus = "ready" | "not_running" | "auth_error" | "unreachable";

export type AgentWorkspace = { project_id: string } | { cwd: string };

export interface AgentProject {
  id: string;
  name: string;
  primary_dir: string;
  additional_dirs: string[];
}

export interface ProviderInfo {
  provider: Provider;
  status: ProviderStatus;
  capabilities?: unknown;
  workspace?: AgentWorkspace;
  detail?: string;
}

export interface EvidenceRef {
  source_id: string;
  turn_idx?: number;
  quotation_id?: string;
  blind?: boolean;
}

export interface AgentConfig {
  model?: string | { provider: string; id: string };
  reasoning_effort?: string;
  approval_mode?: string;
  visibility?: Visibility;
}

export interface ThreadCreate extends AgentConfig {
  cwd?: string;
  project_id?: string;
  title?: string;
  settings?: OpenFields;
}

export interface AgentMessage extends AgentConfig {
  text: string;
  skill?: string;
  interaction_mode?: "interactive" | "policy-bounded";
  expected_turn_id?: string;
}

export interface AgentThread {
  thread_id: string;
  project_slug: string;
  provider: Provider;
  native_id: string;
  title: string;
  visibility: Visibility;
  updated_at: string;
  evidence_refs: EvidenceRef[];
  config: AgentConfig;
}

export interface AgentEvent {
  type: string;
  data: unknown;
}

export interface StartedRun {
  run_id?: string;
  turn_id?: string;
  delivery: string;
  native: unknown;
}

export interface EventSource {
  events: AsyncIterable<AgentEvent>;
  close(): void;
}

export interface Connector {
  describe(workspace?: AgentWorkspace): Promise<ProviderInfo>;
  create(input: ThreadCreate, externalRef: string): Promise<{ id: string; title?: string }>;
  read(thread: AgentThread): Promise<unknown>;
  send(thread: AgentThread, input: AgentMessage): Promise<StartedRun>;
  watch(thread: AgentThread, signal: AbortSignal): Promise<EventSource>;
  config(thread: AgentThread, input: AgentConfig): Promise<unknown>;
  stop(thread: AgentThread, runId?: string): Promise<unknown>;
  respond(thread: AgentThread, requestId: string | number, response: OpenFields): Promise<void>;
}

export class AgentError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) {
    super(message);
  }
}

export function fields(value: unknown): OpenFields {
  return value && typeof value === "object" && !Array.isArray(value) ? value as OpenFields : {};
}

export function string(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}
