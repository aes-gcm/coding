// The connection to one computer: the socket to the relay, the encrypted connection inside it, and what the computer
// has told us. It reconnects by itself, and needs Face ID again only when the computer says so.
import { DeviceConnection } from '../../src/remote/device.js';
import { fromB64u, type Bytes } from '../../src/remote/bytes.js';
import type { KeyPair } from '../../src/remote/noise.js';
import type { ChatSummary, HostInfo, HostMessage, HostMethod, HostRequests, LinkRequest, SessionSummary } from '../../src/remote/api.js';
import type { Assertion } from '../../src/remote/passkey.js';
import type { Method, Requests } from '../../src/control/protocol.js';
import { applyMessage, type Mirror } from '../../src/control/mirror.js';
import type { SavedHost } from './db.js';
import { extended, refreshed } from './logic.js';

/** Chats asked for at a time; the computer gives 100 at most. */
const PAGE = 40;
/** A connection lost for less than this is not worth a word. */
const SLOW_MS = 900;

export type Phase =
  | 'connecting'
  /** The relay answers, the computer is off or asleep. */
  | 'off'
  | 'locked'
  | 'ready'
  /** No way to the relay: no network, or an address that is not on the list. */
  | 'offline'
  | 'blocked'
  /** The computer no longer knows this device, or the link was used. */
  | 'refused';

export class Host {
  phase: Phase = 'connecting';
  error = '';
  info?: HostInfo;
  device?: { id: string; name: string; notify: boolean };
  pushKey = '';
  /** Unlocked, and nothing of it forgotten yet: what follows can be shown, also while it connects again. */
  known = false;
  /** How often it has been forgotten. */
  clears = 0;
  /** Not connected for longer than a moment. */
  slow = false;
  sessions: SessionSummary[] = [];
  mirrors = new Map<string, Mirror>();
  chats: ChatSummary[] | null = null;
  chatsTotal = 0;
  /** Deleted from here. An answer that was on its way may still name them. */
  removed = new Set<string>();
  folders: HostRequests['folders']['r'] | null = null;
  models: HostRequests['models']['r'] | null = null;
  /** Hears what the computer has written down of a dictation. */
  onVoice?: (m: Extract<HostMessage, { t: 'voice' }>) => void;
  private ws: WebSocket | null = null;
  private conn: DeviceConnection | null = null;
  private ticket = '';
  private tries = 0;
  private retry = 0;
  private pong = 0;
  private watched = new Set<string>();
  private stopped = false;
  private slowly = 0;
  private asking = false;
  private askAgain = false;
  private waiters: Array<(ok: boolean) => void> = [];

  constructor(readonly saved: SavedHost, private key: KeyPair, private changed: () => void, private secret?: Bytes) {}

  get name(): string {
    return this.saved.label || (this.info?.name ?? this.saved.name);
  }
  get binding(): Bytes | null {
    return this.conn?.binding ?? null;
  }

  private set(p: Phase, error = ''): void {
    this.phase = p;
    this.error = error;
    if (p === 'ready' || p === 'locked') {
      clearTimeout(this.slowly);
      this.slowly = 0;
      this.slow = false;
    } else if (!this.slow) {
      this.slowly ||= window.setTimeout(() => {
        this.slowly = 0;
        this.slow = true;
        this.changed();
      }, SLOW_MS);
    }
    if (p !== 'connecting') for (const w of this.waiters.splice(0)) w(p === 'ready');
    this.changed();
  }

  /** Once the connection has got somewhere, or after a while. */
  settled(ms: number): Promise<void> {
    if (this.phase !== 'connecting') return Promise.resolve();
    return new Promise((r) => {
      const t = setTimeout(r, ms);
      this.waiters.push(() => {
        clearTimeout(t);
        r();
      });
    });
  }

  connect(): void {
    if (this.stopped || this.ws) return;
    clearTimeout(this.retry);
    const base = new URL('.', location.href);
    const ws = new WebSocket(`${base.href.replace(/^http/, 'ws')}to/${this.saved.id}`);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    let opened = false;
    ws.onopen = () => (opened = true);
    ws.onmessage = (e: MessageEvent<string | ArrayBuffer>) => {
      if (this.ws !== ws) return;
      clearTimeout(this.pong);
      this.pong = 0;
      if (typeof e.data !== 'string') return this.conn?.receive(new Uint8Array(e.data));
      if (e.data === 'pong') return;
      const m = JSON.parse(e.data) as { t: string; on?: boolean };
      if (m.t !== 'host') return;
      this.conn?.close();
      this.conn = null;
      if (m.on) void this.handshake(ws);
      else this.set('off');
    };
    ws.onclose = () => {
      if (this.ws === ws) void this.lost(opened);
    };
  }

  private async handshake(ws: WebSocket): Promise<void> {
    this.tries = 0;
    if (this.phase !== 'ready') this.set('connecting');
    const conn = new DeviceConnection({
      transmit: (f) => ws.readyState === WebSocket.OPEN && ws.send(f),
      onMessage: (m) => this.message(m),
      onEnd: (why) => {
        if (this.conn !== conn) return;
        if (why === 'broken' || why === 'busy') return this.drop();
        this.stopped = true;
        this.close();
        this.set('refused', why === 'unknown-link' ? 'This code was used already or has run out. Make a new one on the computer: coding remote link' : why === 'version' ? 'The computer runs another version of coding. Update it, then run: coding remote update' : why === 'unknown-device' ? 'This device was removed on the computer.' : 'The computer refused the connection.');
      },
    });
    this.conn = conn;
    await conn.start({ host: fromB64u(this.saved.id), hostKey: fromB64u(this.saved.key), key: this.key, ...(this.secret ? { secret: this.secret } : {}) });
  }

  private message(m: Exclude<HostMessage, { t: 'res' }>): void {
    switch (m.t) {
      case 'locked':
        this.info = m.host;
        // A break was short enough: the computer still takes the ticket.
        if (this.ticket) {
          const ticket = this.ticket;
          this.ticket = '';
          if (m.why === undefined) return this.conn!.send({ t: 'resume', ticket });
        }
        this.clear();
        this.set('locked', m.why && !['locked', 'idle'].includes(m.why) ? m.why : '');
        break;
      case 'ready':
        this.ticket = m.ticket;
        this.info = m.host;
        this.device = m.device;
        this.pushKey = m.push;
        this.sessions = m.sessions;
        this.secret = undefined;
        this.known = true;
        this.set('ready');
        // What was being watched may have gone on without us.
        for (const sid of this.watched) void this.request('watch', { sid }).catch(() => {});
        break;
      case 'sessions':
        this.sessions = m.sessions;
        this.changed();
        break;
      case 's': {
        const next = applyMessage(this.mirrors.get(m.sid) ?? null, m.m);
        if (next) this.mirrors.set(m.sid, next);
        else if (this.watched.has(m.sid)) void this.request('watch', { sid: m.sid }).catch(() => {});
        this.changed();
        break;
      }
      case 'voice':
        this.onVoice?.(m);
        break;
      case 'gone':
        this.watched.delete(m.sid);
        this.sessions = this.sessions.filter((s) => s.sid !== m.sid);
        this.changed();
        break;
    }
  }

  unlock(assertion: Assertion): void {
    this.conn?.send({ t: 'unlock', assertion });
  }

  link(r: Omit<LinkRequest, 't'>): void {
    this.conn?.send({ t: 'link', ...r });
  }

  private drop(): void {
    const ws = this.ws;
    this.close();
    ws?.close();
    void this.lost(true);
  }

  private async lost(opened: boolean): Promise<void> {
    this.close();
    if (this.stopped) return;
    const wait = Math.min(500 * 2 ** this.tries++, 20_000);
    this.retry = window.setTimeout(() => this.connect(), wait);
    // The relay does not say why it refuses. The page itself tells an address that is not allowed from no network.
    let why: Phase = 'connecting';
    if (!opened) {
      try {
        why = (await fetch('manifest.webmanifest', { cache: 'no-store' })).ok ? 'connecting' : 'blocked';
      } catch {
        why = 'offline';
      }
    }
    if (!this.ws) this.set(why);
  }

  private close(): void {
    clearTimeout(this.pong);
    this.pong = 0;
    this.conn?.close();
    this.conn = null;
    this.ws = null;
  }

  /** The page came back to the screen. iOS cuts connections in the background without saying so. */
  wake(): void {
    if (this.stopped) return;
    this.tries = 0;
    if (!this.ws) return this.connect();
    if (this.ws.readyState !== WebSocket.OPEN || this.pong) return;
    this.ws.send('ping');
    this.pong = window.setTimeout(() => this.drop(), 2500);
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.retry);
    clearTimeout(this.slowly);
    this.ticket = '';
    this.clear();
    const ws = this.ws;
    this.close();
    ws?.close();
  }

  /** Nothing of the computer stays in the page while it is locked. */
  private clear(): void {
    this.clears++;
    this.known = false;
    this.mirrors.clear();
    this.sessions = [];
    this.chats = null;
    this.chatsTotal = 0;
    this.removed.clear();
    this.folders = null;
    this.models = null;
  }

  /** Forget the unlock, here and now. */
  lock(): void {
    this.ticket = '';
    this.clear();
    if (this.phase === 'ready') this.phase = 'connecting';
    this.drop();
    this.changed();
  }

  request<M extends HostMethod>(m: M, p: HostRequests[M]['p'], timeoutMs?: number): Promise<HostRequests[M]['r']> {
    if (this.phase !== 'ready' || !this.conn) return Promise.reject(new Error(this.phase === 'off' ? `${this.name} is off or asleep.` : 'Not connected right now.'));
    return this.conn.request(m, p, timeoutMs);
  }

  session<M extends Method>(sid: string, m: M, p: Requests[M]['p']): Promise<Requests[M]['r']> {
    return this.request('session', { sid, m, p }) as Promise<Requests[M]['r']>;
  }

  async watch(sid: string): Promise<void> {
    if (this.watched.has(sid) && this.mirrors.has(sid)) return;
    this.watched.add(sid);
    if (this.phase === 'ready') await this.request('watch', { sid });
  }

  /** Ask for the newest chats again. What is shown stays until the answer is here. */
  async refreshChats(): Promise<void> {
    if (this.asking) return void (this.askAgain = true);
    this.asking = true;
    const r = await this.request('chats', { limit: PAGE }).catch(() => null);
    this.asking = false;
    if (r && this.known) {
      this.chats = refreshed(this.chats ?? [], r.chats, r.total);
      this.chatsTotal = r.total;
      this.changed();
    }
    if (this.askAgain) {
      this.askAgain = false;
      if (this.phase === 'ready') void this.refreshChats();
    }
  }

  async moreChats(): Promise<void> {
    if (this.asking || !this.chats || this.chats.length >= this.chatsTotal) return;
    this.asking = true;
    const r = await this.request('chats', { limit: PAGE, offset: this.chats.length }).catch(() => null);
    this.asking = false;
    if (!r || !this.chats) return;
    // Nothing new although there should be: the list has moved on; the next refresh sets it right.
    this.chatsTotal = r.chats.length ? r.total : this.chats.length;
    this.chats = extended(this.chats, r.chats);
    this.changed();
  }

  async deleteChat(id: string): Promise<true> {
    await this.request('delete', { chat: id }).catch((e: Error) => {
      throw /^Unknown request/.test(e.message) ? new Error(`coding on ${this.name} is too old for this. Update it first.`) : e;
    });
    this.removed.add(id);
    if (this.chats?.some((c) => c.id === id)) {
      this.chats = this.chats.filter((c) => c.id !== id);
      this.chatsTotal--;
    }
    this.changed();
    return true;
  }

  /** What a new session can be started with; asked ahead, so that the screen for it is complete when it opens. */
  async prepare(): Promise<void> {
    const [folders, models] = await Promise.all([this.request('folders', {}), this.request('models', {})]);
    if (!this.known) return;
    this.folders = folders;
    this.models = models;
    this.changed();
  }

  unwatch(sid: string): void {
    if (this.watched.delete(sid) && this.phase === 'ready') void this.request('unwatch', { sid }).catch(() => {});
  }

  active(visible: boolean, sid?: string): void {
    if (this.phase === 'ready') this.conn?.send({ t: 'active', visible, ...(sid ? { sid } : {}) });
  }
}
