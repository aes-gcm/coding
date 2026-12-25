// The control channel between a session and a client on the same computer (the remote-control process):
// one JSON object per line, both ways, over a unix socket or a named pipe.
//
//   client  {t:'hello', v, token}                        first, within 5 s; nothing is sent before it
//   session {t:'snapshot', v, epoch, state, start, items} the newest items; `start` is the index of the first
//   session {t:'view', epoch, put?, deltas?}             items added or replaced (by id), text added at the end
//   session {t:'state', state}                           the parts of the state that changed
//   client  {t:'req', id, m, p}                          a request (see Requests)
//   session {t:'res', id, ok:true, r} | {t:'res', id, ok:false, error}
//
// A new snapshot with another epoch replaces everything: the chat was rewound, or another one was started.
import type { Effort } from '../core/types.js';
import type { PermissionMode } from '../config/config.js';
import type { Todo } from '../store/chats.js';
import type { Ask } from '../agent/asks.js';
import type { Detail, ViewItem } from './view.js';

export const PROTOCOL = 1;

/** Longest line a client may send: a prompt with a few photos. */
export const MAX_LINE = 24 * 1024 * 1024;
export const SNAPSHOT_ITEMS = 60;

export interface SessionState {
  /** The session: its registry id, address, folder and process. */
  id: string;
  name: string;
  cwd: string;
  pid: number;
  chatId: string;
  title: string;
  prompts: number;
  model: { ref: string; title: string; vision: boolean };
  effort: Effort;
  efforts: Effort[];
  mode: PermissionMode;
  busy: boolean;
  /** When the running turn started. */
  since?: number;
  phase?: 'thinking' | 'responding' | 'preparing' | 'running' | 'retrying' | 'compacting';
  /** Messages waiting for the running turn. */
  queued: string[];
  todos: Todo[];
  asks: Ask[];
  /** Tokens in context, and the limit. */
  context: { used: number; limit: number };
  agents: Array<{ id: string; description: string; started: number; toolCalls: number }>;
  /** What the chat has cost so far, in USD; only when the prices of its model are known. */
  cost?: number;
  /** Commands that go on in the background. */
  shells?: number;
  /** The command that runs now can be moved to the background. */
  movable?: boolean;
  /** A command of the user's own runs (the request `shell`). */
  shell?: boolean;
}

/** Everything there is to say about a session: what /context, /cost, /status, /mcp, /agents and /bashes show. */
export interface SessionInfo {
  context: { used: number; limit: number; window: number; trigger: number; mode: string; system: number; tools: number; mcp: number; messages: number; messageCount: number };
  usage: { input: number; cacheRead: number; cacheWrite: number; output: number; reasoning: number; cost: number };
  /** Whether the prices of the model are known. */
  priced: boolean;
  byModel: Array<{ model: string; kind: string; input: number; cacheRead: number; output: number; cost: number }>;
  workMs: number;
  prompts: number;
  model: { name: string; id: string; group: string; provider: string; address: string; format: string };
  proxy: string;
  address: string;
  chatId: string;
  mcp: Array<{ name: string; state: string; error?: string; tools: number; log: string }>;
  shells: Array<{ id: string; command: string; description?: string; running: boolean; exitCode: number | null; started: number }>;
  /** Of this chat: those that run and those that are done, the newest first. */
  agents: Array<{ id: string; description: string; type: string; status: string; started: number; finished?: number; toolCalls: number }>;
  /** Kinds of agents it may start. */
  kinds: Array<{ name: string; description: string; source: string }>;
  settings: string[];
}

export interface Snapshot {
  t: 'snapshot';
  v: number;
  epoch: string;
  state: SessionState;
  start: number;
  items: ViewItem[];
}

export interface ViewUpdate {
  t: 'view';
  epoch: string;
  put?: ViewItem[];
  deltas?: Array<{ id: string; at: number; text: string }>;
}

export type ServerMessage =
  | Snapshot
  | ViewUpdate
  | { t: 'state'; state: Partial<SessionState> }
  | { t: 'res'; id: number; ok: true; r: unknown }
  | { t: 'res'; id: number; ok: false; error: string };

export interface WireImage {
  mediaType: string;
  data: string;
  name?: string;
}

/** Requests a client may make: parameters and result. */
export interface Requests {
  /** `key`: a random id, so that a request sent again after a lost connection is not run twice. */
  submit: { p: { text: string; images?: WireImage[]; key?: string }; r: { queued: boolean } };
  /** Stops the turn. Messages that were waiting are taken back and returned. */
  interrupt: { p: Record<string, never>; r: { queued: string[] } };
  unqueue: { p: Record<string, never>; r: { queued: string[] } };
  answer: { p: { id: string; value: unknown }; r: null };
  mode: { p: { mode: PermissionMode }; r: null };
  model: { p: { ref: string; effort?: Effort }; r: null };
  effort: { p: { effort: Effort }; r: { effort: Effort } };
  rename: { p: { title: string }; r: null };
  compact: { p: { instructions?: string }; r: null };
  models: { p: Record<string, never>; r: Array<{ ref: string; group: string; name: string }> };
  commands: { p: Record<string, never>; r: Array<{ name: string; description: string }> };
  history: { p: { epoch: string; before: number; limit?: number }; r: { start: number; items: ViewItem[] } };
  detail: { p: { id: string }; r: Detail };
  stopAgent: { p: { id: string }; r: null };

  // What only the terminal could do before, for a window on this computer. Devices that are linked over the network cannot
  // ask for these (SESSION_METHODS in remote/host.ts). A session of an older coding answers "Unknown request".
  /** `!command`; the answer comes when it has ended. */
  shell: { p: { command: string }; r: { code: number | null } };
  rewindPoints: { p: Record<string, never>; r: Array<{ id: string; text: string; ts: number; files: number }> };
  rewind: { p: { id: string; code: boolean; conversation: boolean }; r: { restored: string[]; prompt?: string } };
  newChat: { p: Record<string, never>; r: null };
  /** Go on in a copy of this chat. */
  fork: { p: Record<string, never>; r: { title: string } };
  info: { p: Record<string, never>; r: SessionInfo };
  /** The chat as Markdown, and a name for the file. */
  export: { p: Record<string, never>; r: { name: string; text: string } };
  /** The settings were changed; `mcp`: the servers too; `instructions`: a file with instructions. */
  reload: { p: { mcp?: boolean; instructions?: boolean }; r: null };
  mcpReconnect: { p: { name: string }; r: null };
  /** Move the running command to the background. */
  background: { p: Record<string, never>; r: { moved: boolean } };
  shellOutput: { p: { id: string }; r: { text: string; running: boolean; exitCode: number | null } };
  killShell: { p: { id: string }; r: null };
}

export type Method = keyof Requests;
