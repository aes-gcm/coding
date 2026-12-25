// The open sessions of this computer, as the background process sees them: it finds them in the registry, stays
// connected to each one's control channel, and keeps a copy of its state and newest items.
import { watch, type FSWatcher } from 'node:fs';
import { ensureDirs, paths } from '../config/paths.js';
import { listLive, type LiveRecord } from '../store/live.js';
import { ControlClient, type ClientMessage } from '../control/client.js';
import { readEndpoint } from '../control/endpoint.js';
import { applyMessage, type Mirror } from '../control/mirror.js';
import { PROTOCOL, SNAPSHOT_ITEMS, type Method, type Snapshot } from '../control/protocol.js';
import type { SessionSummary } from './api.js';

const POLL_MS = 1500;
/** Items kept per session; older ones are asked from the session itself. */
const KEEP = 200;

interface Entry {
  rec: LiveRecord;
  client: ControlClient | null;
  connecting: boolean;
  mirror: Mirror | null;
}

/** Something the user may want to know while not looking. */
export type Attention =
  | { kind: 'ask'; sid: string; title: string; what: 'permission' | 'question' | 'plan'; text: string }
  | { kind: 'done' | 'failed'; sid: string; title: string; text: string; ms: number };

export interface HubEvents {
  /** The list changed. */
  onSessions(): void;
  onMessage(sid: string, m: ClientMessage): void;
  onGone(sid: string): void;
  onAttention(a: Attention): void;
}

export class Hub {
  private open = new Map<string, Entry>();
  private timer?: NodeJS.Timeout;
  private watcher?: FSWatcher;
  private soon?: NodeJS.Timeout;
  private lastPoll = Date.now();
  private notBefore = 0;
  private stopped = false;

  constructor(private on: HubEvents) {}

  start(): void {
    ensureDirs();
    this.poll();
    this.timer = setInterval(() => this.poll(), POLL_MS);
    try {
      this.watcher = watch(paths.live, () => {
        this.soon ??= setTimeout(() => {
          this.soon = undefined;
          this.poll();
        }, 100);
      });
      this.watcher.on('error', () => { /* polling covers it */ });
    } catch { /* polling covers it */ }
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
    clearTimeout(this.soon);
    this.watcher?.close();
    for (const e of this.open.values()) e.client?.close();
    this.open.clear();
  }

  private poll(): void {
    if (this.stopped) return;
    const now = Date.now();
    // After the computer slept, every session's last sign of life is old, and reading the registry would remove
    // them all. They report every 20 s.
    if (now - this.lastPoll > 30_000) this.notBefore = now + 25_000;
    this.lastPoll = now;
    if (now < this.notBefore) return;
    const recs = new Map(listLive().map((r) => [r.id, r]));
    let changed = false;
    for (const [id, rec] of recs) {
      const e = this.open.get(id);
      if (!e) {
        this.open.set(id, { rec, client: null, connecting: false, mirror: null });
        changed = true;
      } else {
        if (!e.client && (e.rec.busy !== rec.busy || e.rec.title !== rec.title || e.rec.chatId !== rec.chatId)) changed = true;
        e.rec = rec;
      }
    }
    for (const [id, e] of this.open) {
      if (!recs.has(id) && !e.client) {
        this.open.delete(id);
        this.on.onGone(id);
        changed = true;
      } else if (!e.client && !e.connecting && readEndpoint(id)) void this.connect(id, e);
    }
    if (changed) this.on.onSessions();
  }

  private async connect(id: string, e: Entry): Promise<void> {
    e.connecting = true;
    try {
      e.client = await ControlClient.connect(id, {
        onMessage: (m) => this.message(id, e, m),
        onClose: () => {
          e.client = null;
          e.mirror = null;
          if (this.stopped) return;
          this.poll();
          this.on.onSessions();
        },
      });
      if (this.stopped) e.client.close();
    } catch { /* tried again at the next poll */ }
    e.connecting = false;
  }

  private message(id: string, e: Entry, m: ClientMessage): void {
    const prev = e.mirror;
    const next = applyMessage(prev, m);
    if (!next) {
      // Something was missed: a new connection starts with everything.
      e.client?.close();
      return;
    }
    if (next.items.length > KEEP * 2) {
      const cut = next.items.length - KEEP;
      next.items = next.items.slice(cut);
      next.start += cut;
    }
    e.mirror = next;
    this.on.onMessage(id, m);
    if (m.t !== 'view' && summaryKey(prev) !== summaryKey(next)) this.on.onSessions();
    if (prev && prev.epoch === next.epoch) this.attention(id, prev, next);
  }

  private attention(sid: string, prev: Mirror, next: Mirror): void {
    const title = next.state.title;
    const had = new Set(prev.state.asks.map((a) => a.id));
    for (const a of next.state.asks) {
      if (had.has(a.id)) continue;
      const text = a.kind === 'question' ? a.questions.map((q) => q.question).join(' ') : a.kind === 'plan' ? 'The plan is ready for you to approve.' : a.description ? `${a.description}: ${a.command ?? a.title}` : (a.command ?? a.title);
      this.on.onAttention({ kind: 'ask', sid, title, what: a.kind, text });
    }
    if (prev.state.busy && !next.state.busy) {
      const turn = next.items.findLast((x) => x.k === 'turn');
      if (!turn || turn.k !== 'turn' || turn.interrupted || Date.now() - turn.ts > 10_000) return;
      const said = next.items.findLast((x) => x.k === 'assistant');
      this.on.onAttention({ kind: turn.error ? 'failed' : 'done', sid, title, text: turn.error ?? (said?.k === 'assistant' ? said.text : ''), ms: turn.ms });
    }
  }

  sessions(): SessionSummary[] {
    return [...this.open.entries()]
      .map(([sid, e]) => {
        const s = e.mirror?.state;
        const chatId = s?.chatId ?? e.rec.chatId;
        return {
          sid,
          name: e.rec.name,
          title: s?.title ?? e.rec.title ?? 'New chat',
          cwd: s?.cwd ?? e.rec.cwd,
          ...((s?.model.title ?? e.rec.model) ? { model: s?.model.title ?? e.rec.model } : {}),
          busy: s?.busy ?? e.rec.busy,
          ...(s?.since ? { since: s.since } : {}),
          ...(s?.phase ? { phase: s.phase } : {}),
          asks: s?.asks.map((a) => a.kind) ?? [],
          started: e.rec.started,
          ...(chatId ? { chatId } : {}),
          ...(e.rec.place ? { place: e.rec.place } : {}),
          // Being connected to counts: it may only just have started.
          control: !!e.client || e.connecting || !!readEndpoint(sid),
        };
      })
      .sort((a, b) => a.started - b.started);
  }

  snapshot(sid: string): Snapshot | null {
    const m = this.open.get(sid)?.mirror;
    if (!m) return null;
    const cut = Math.max(0, m.items.length - SNAPSHOT_ITEMS);
    return { t: 'snapshot', v: PROTOCOL, epoch: m.epoch, state: m.state, start: m.start + cut, items: m.items.slice(cut) };
  }

  request(sid: string, m: Method, p: never): Promise<unknown> {
    const e = this.open.get(sid);
    if (!e) return Promise.reject(new Error('This session has closed.'));
    if (!e.client) return Promise.reject(new Error(readEndpoint(sid) ? 'The session is still starting. Try again in a moment.' : 'This session runs an older version of coding. Restart it to control it from here.'));
    return e.client.request(m, p);
  }

  record(sid: string): LiveRecord | undefined {
    return this.open.get(sid)?.rec;
  }

  sidOfChat(chatId: string): string | undefined {
    return this.sessions().find((s) => s.chatId === chatId)?.sid;
  }

  /** The session a new window started, once it can be controlled. */
  async started(token: string, timeoutMs: number): Promise<string | null> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      this.poll();
      for (const [sid, e] of this.open) if (e.rec.spawn === token && e.mirror) return sid;
      if (this.stopped || Date.now() > end) return null;
      await new Promise((r) => setTimeout(r, 150));
    }
  }
}

function summaryKey(m: Mirror | null): string {
  const s = m?.state;
  return s ? JSON.stringify([s.title, s.cwd, s.model.title, s.busy, s.since, s.phase, s.chatId, s.asks.map((a) => a.id)]) : '';
}
