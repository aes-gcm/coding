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
}

export type Method = keyof Requests;
