import type { ImagePart, TextPart, ToolSchema } from '../core/types.js';
import type { Config, PermissionMode } from '../config/config.js';
import type { Todo } from '../store/chats.js';

export type ToolKind = 'read' | 'edit' | 'exec' | 'network' | 'agent' | 'interactive' | 'mcp' | 'other';

export type ToolDisplay =
  | { kind: 'diff'; path: string; diff: string; added: number; removed: number; created: boolean }
  | { kind: 'output'; text: string; exitCode?: number | null; background?: boolean }
  | { kind: 'todos'; todos: Todo[] }
  | { kind: 'agent'; agentId: string; summary: string }
  | { kind: 'text'; text: string };

export interface ToolResult {
  content: Array<TextPart | ImagePart>;
  isError?: boolean;
  /** One-line summary for the collapsed UI view ("Read 120 lines"). */
  summary?: string;
  display?: ToolDisplay;
}

export interface Question {
  question: string;
  header?: string;
  options: Array<{ label: string; description?: string }>;
  multiSelect?: boolean;
}

export interface PlanDecision {
  approved: boolean;
  mode?: PermissionMode;
  feedback?: string;
}

export interface AgentSpawnRequest {
  description: string;
  prompt: string;
  type?: string;
  model?: string;
  background?: boolean;
}

export interface LiveSessionInfo {
  id: string;
  name: string;
  cwd: string;
  pid: number;
  busy: boolean;
  updated: number;
  /** Chat title. */
  title?: string;
}

export interface PeerInfo {
  name: string;
  agent: string;
  cwd: string;
  state: 'listening' | 'online' | 'offline';
  /** Its conversation can be read (Claude Code sessions). */
  canRead: boolean;
}

/** Everything a tool may need from the session that runs it. */
export interface ToolHost {
  readonly config: Config;
  /** Working directory for this agent; Bash `cd` persists here. */
  cwd: string;
  /** Absolute path → mtime when the agent last read it (guards against editing stale or unread files). */
  readonly readFiles: Map<string, number>;
  /** Snapshot a file before it is modified, for /rewind. */
  checkpoint(absPath: string): void;
  todos: Todo[];
  setTodos(todos: Todo[]): void;
  /** Nesting depth: 0 for the main agent. */
  readonly depth: number;
  readonly agentId?: string;
  mode(): PermissionMode;
  ask?(questions: Question[], signal: AbortSignal): Promise<Record<string, string> | null>;
  approvePlan?(plan: string, signal: AbortSignal): Promise<PlanDecision>;
  spawnAgent?(req: AgentSpawnRequest, signal: AbortSignal, callId: string): Promise<ToolResult>;
  /** Stop a running sub-agent (StopAgent). */
  stopAgent?(id?: string): { ok: boolean; text: string };
  listSessions?(): LiveSessionInfo[];
  /** This session in the registry: other sessions address it by this name or id. */
  selfSession?(): { id: string; name: string; title?: string };
  /** Name this chat (RenameSession): other sessions see the name next to this session's address. */
  nameSession?(name: string): { title: string; address?: string };
  /** Agents outside coding (Claude Code…) that talk to sessions through the coding command. */
  listPeers?(): PeerInfo[];
  /** Another session's or outside agent's recent conversation, as text. */
  readSession?(target: string, last?: number): { ok: true; text: string } | { ok: false; error: string };
  sendMessage?(to: string, text: string): { ok: boolean; error?: string; delivered?: string; note?: string };
  skills?(): Array<{ name: string; description: string; path: string }>;
  /** Run a small side query on the cheap model (used by WebFetch with a prompt). */
  sideQuery?(prompt: string, signal: AbortSignal): Promise<string>;
}

export interface ToolContext {
  host: ToolHost;
  signal: AbortSignal;
  callId: string;
  /** Live output for long-running tools (streamed into the UI). */
  progress(text: string): void;
}

export interface Tool<I = any> {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  kind: ToolKind;
  /** Pure reads can run concurrently and are allowed in plan mode. */
  readOnly: boolean | ((input: I) => boolean);
  /** Short label for the UI: Bash(npm test), Read(src/x.ts). */
  title(input: I, host: ToolHost): string;
  run(input: I, ctx: ToolContext): Promise<ToolResult>;
  /** Shown in the permission prompt before running (e.g. a diff). */
  preview?(input: I, host: ToolHost): Promise<ToolDisplay | undefined>;
  /** Hide from the model (e.g. tools that need a UI when running headless). */
  enabled?(host: ToolHost): boolean;
}

export function toolSchema(t: Tool): ToolSchema {
  return { name: t.name, description: t.description, parameters: t.parameters };
}

export function isReadOnly(t: Tool, input: Record<string, any>): boolean {
  return typeof t.readOnly === 'function' ? t.readOnly(input) : t.readOnly;
}

export function text(s: string): TextPart {
  return { type: 'text', text: s };
}

export function ok(s: string, extra: Partial<ToolResult> = {}): ToolResult {
  return { content: [text(s)], ...extra };
}

export function fail(s: string, extra: Partial<ToolResult> = {}): ToolResult {
  return { content: [text(s)], isError: true, summary: s.split('\n')[0]!.slice(0, 120), ...extra };
}
