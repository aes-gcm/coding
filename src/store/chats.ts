// Chat persistence without a database. Each chat is a directory:
//   meta.json     small summary, rewritten atomically (temp file + rename)
//   events.jsonl  append-only log of everything that happened (messages, compactions, rewinds, usage)
// A chat has exactly one writer (the process that has it open), so nothing ever needs a lock,
// and appends stay O(1) no matter how long the conversation gets.
import { join } from 'node:path';
import { readdirSync, existsSync, rmSync, mkdirSync, cpSync, statSync } from 'node:fs';
import { paths, ensureDirs } from '../config/paths.js';
import { atomicWriteJson, readJson, readJsonl, appendLineDurable, newId } from '../util/fsx.js';
import { addUsage, emptyUsage, type Message, type Usage } from '../core/types.js';
import { stripThinkingReplay } from '../agent/compact.js';

export interface ChatMeta {
  id: string;
  title: string;
  /** User renamed the chat: automatic titles never overwrite it. */
  titleLocked: boolean;
  cwd: string;
  created: number;
  updated: number;
  model?: string;
  /** Number of user prompts. */
  prompts: number;
  usage: Usage;
  /** Wall-clock time the agent spent working, ms. */
  workMs: number;
  firstPrompt?: string;
  lastPrompt?: string;
  parent?: string;
  branch?: string;
}

export interface Todo {
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
  activeForm?: string;
}

export type ChatEvent =
  | { t: 'msg'; m: Message }
  | { t: 'compact'; ts: number; summary: Message; before: number; kind: 'summarize' | 'truncate' }
  | { t: 'truncate'; ts: number; keepFrom: string; before: number; note?: Message }
  | { t: 'rewind'; ts: number; to: string }
  | { t: 'usage'; ts: number; model: string; usage: Usage; kind: string }
  | { t: 'todos'; ts: number; todos: Todo[] }
  | { t: 'checkpoint'; ts: number; msgId: string; file: string; backup: string | null }
  | { t: 'note'; ts: number; text: string };

export function chatDir(id: string): string {
  return join(paths.chats, id);
}

export function newChatMeta(cwd: string, model?: string): ChatMeta {
  const now = Date.now();
  return {
    id: newId(),
    title: 'New chat',
    titleLocked: false,
    cwd,
    created: now,
    updated: now,
    model,
    prompts: 0,
    usage: emptyUsage(),
    workMs: 0,
  };
}

export class ChatStore {
  readonly dir: string;
  private eventsFile: string;
  private created = false;

  constructor(public meta: ChatMeta) {
    ensureDirs();
    this.dir = chatDir(meta.id);
    this.eventsFile = join(this.dir, 'events.jsonl');
    this.created = existsSync(this.eventsFile);
  }

  /** Chats are materialized lazily: an empty chat leaves nothing on disk. */
  private ensure(): void {
    if (this.created) return;
    mkdirSync(this.dir, { recursive: true });
    this.created = true;
    this.saveMeta();
  }

  get exists(): boolean {
    return this.created;
  }

  append(ev: ChatEvent): void {
    this.ensure();
    appendLineDurable(this.eventsFile, ev);
  }

  saveMeta(): void {
    if (!this.created) return;
    this.meta.updated = Date.now();
    atomicWriteJson(join(this.dir, 'meta.json'), this.meta);
  }

  addUsage(u: Usage): void {
    this.meta.usage = addUsage(this.meta.usage, u);
  }

  events(): ChatEvent[] {
    return readJsonl<ChatEvent>(this.eventsFile);
  }

  /** Directory for file snapshots used by rewind. */
  get backupsDir(): string {
    const d = join(this.dir, 'backups');
    mkdirSync(d, { recursive: true });
    return d;
  }

  static open(id: string): ChatStore | undefined {
    const meta = readJson<ChatMeta | null>(join(chatDir(id), 'meta.json'), null);
    if (!meta) return undefined;
    return new ChatStore(normalizeMeta(meta));
  }
}

function normalizeMeta(m: ChatMeta): ChatMeta {
  return { ...m, usage: { ...emptyUsage(), ...(m.usage ?? {}) }, workMs: m.workMs ?? 0, prompts: m.prompts ?? 0, titleLocked: !!m.titleLocked };
}

export interface ReplayedChat {
  /** Messages currently sent to the model. */
  context: Message[];
  /** Everything the user saw, including compacted-away messages (for the transcript view). */
  display: Message[];
  todos: Todo[];
  /** Index in `display` where each compaction happened. */
  compactions: Array<{ at: number; kind: string; before: number }>;
}

export function replay(events: ChatEvent[]): ReplayedChat {
  // A rewind cuts the log back to just before the message it names, so compactions and truncations
  // made after that point are undone too and the context is exactly what it was then.
  let evs: ChatEvent[] = [];
  for (const ev of events) {
    if (ev.t === 'rewind') {
      const i = evs.findIndex((e) => e.t === 'msg' && e.m.id === ev.to);
      if (i >= 0) evs = evs.slice(0, i);
      continue;
    }
    evs.push(ev);
  }
  let context: Message[] = [];
  let display: Message[] = [];
  let todos: Todo[] = [];
  const compactions: ReplayedChat['compactions'] = [];
  for (const ev of evs) {
    switch (ev.t) {
      case 'msg':
        context.push(ev.m);
        display.push(ev.m);
        break;
      case 'compact':
        context = [ev.summary];
        compactions.push({ at: display.length, kind: ev.kind, before: ev.before });
        break;
      case 'truncate': {
        const i = context.findIndex((m) => m.id === ev.keepFrom);
        if (i > 0) context = stripThinkingReplay(ev.note ? [ev.note, ...context.slice(i)] : context.slice(i));
        compactions.push({ at: display.length, kind: 'truncate', before: ev.before });
        break;
      }
      case 'todos':
        todos = ev.todos;
        break;
      default:
        break;
    }
  }
  return { context, display, todos, compactions };
}

export function listChats(opts: { cwd?: string } = {}): ChatMeta[] {
  ensureDirs();
  let ids: string[];
  try {
    ids = readdirSync(paths.chats);
  } catch {
    return [];
  }
  const out: ChatMeta[] = [];
  for (const id of ids) {
    if (id.startsWith('.')) continue;
    const meta = readJson<ChatMeta | null>(join(paths.chats, id, 'meta.json'), null);
    if (!meta || !meta.id) continue;
    if (opts.cwd && meta.cwd !== opts.cwd) continue;
    out.push(normalizeMeta(meta));
  }
  out.sort((a, b) => b.updated - a.updated);
  return out;
}

export function deleteChat(id: string): void {
  rmSync(chatDir(id), { recursive: true, force: true });
}

/** Copy a chat (used when a chat is already open in another terminal, and for /fork). */
export function forkChat(id: string, title?: string): ChatStore | undefined {
  const src = ChatStore.open(id);
  if (!src) return undefined;
  const meta: ChatMeta = { ...src.meta, id: newId(), parent: id, title: title ?? `${src.meta.title} (fork)`, created: Date.now(), updated: Date.now() };
  const dir = chatDir(meta.id);
  mkdirSync(dir, { recursive: true });
  if (existsSync(join(src.dir, 'events.jsonl'))) cpSync(join(src.dir, 'events.jsonl'), join(dir, 'events.jsonl'));
  atomicWriteJson(join(dir, 'meta.json'), meta);
  return new ChatStore(meta);
}

export function chatSize(id: string): number {
  try {
    return statSync(join(chatDir(id), 'events.jsonl')).size;
  } catch {
    return 0;
  }
}
