// The background process of remote control (`coding remote run`): keeps the connection to the relay, serves linked
// devices, follows the open sessions, and sends notifications when nobody is looking.
import { platform } from 'node:os';
import { Hub, type Attention } from './hub.js';
import { Actions, type AskApp, type OpenWindow } from './actions.js';
import { Peer } from './peer.js';
import { Tickets } from './tickets.js';
import { Uplink, type UplinkEvents } from './uplink.js';
import { sendPush, validSubscription, type Notification } from './push.js';
import { getDevice, hostKey, listDevices, log, openLink, removeDevice, saveStatus, takeLink, updateDevice, type RemoteConfig } from './store.js';
import { Dictation } from './dictation.js';
import type { Bytes } from './bytes.js';
import type { KeyPair } from './noise.js';
import type { HostInfo, HostMessage, HostMethod, HostRequests } from './api.js';
import type { Method } from '../control/protocol.js';
import type { ClientMessage } from '../control/client.js';

/** What a device may ask of a session: all of its control channel's requests. */
const SESSION_METHODS: ReadonlySet<string> = new Set<Method>(['submit', 'interrupt', 'unqueue', 'answer', 'mode', 'model', 'effort', 'rename', 'compact', 'models', 'commands', 'history', 'detail', 'stopAgent']);

const text = (p: Record<string, unknown>, k: string): string => {
  if (typeof p[k] !== 'string') throw new Error(`${k} is missing.`);
  return p[k];
};

const dictationOf = (peer: Peer, p: Record<string, unknown>): Dictation => {
  if (!peer.dictation || peer.dictation.id !== p.id) throw new Error('This dictation is over.');
  return peer.dictation;
};

export class RemoteHost {
  readonly hub: Hub;
  readonly tickets: Tickets;
  readonly origin: string;
  readonly info: HostInfo;
  key!: KeyPair;
  private actions: Actions;
  private uplink: Pick<Uplink, 'start' | 'stop' | 'send' | 'kick'>;
  private peers = new Map<number, Peer>();
  private started = Date.now();
  private connected = false;
  private since = Date.now();
  private error?: string;
  private timer?: NodeJS.Timeout;
  private sessionsSoon?: NodeJS.Timeout;
  private failedLinks = new Map<string, number>();

  constructor(readonly config: RemoteConfig, private o: { version: string; proxy?: string; openWindow?: OpenWindow; /** Tests: another way to ask the macOS app. */ app?: AskApp; retryMs?: number; push?: typeof sendPush; now?: () => number; /** Tests: another way to reach devices than the relay. */ uplink?: (on: UplinkEvents) => Pick<Uplink, 'start' | 'stop' | 'send' | 'kick'> }) {
    this.origin = new URL(config.site).origin;
    this.info = { name: config.name, platform: platform(), version: o.version };
    this.tickets = new Tickets(() => config, o.now);
    this.hub = new Hub({
      onSessions: () => this.sessionsChanged(),
      onMessage: (sid, m) => this.toWatchers(sid, { t: 's', sid, m }),
      onGone: (sid) => {
        this.toWatchers(sid, { t: 'gone', sid });
        for (const p of this.peers.values()) p.watched.delete(sid);
      },
      onAttention: (a) => this.attention(a),
    });
    this.actions = new Actions(this.hub, o.openWindow, o.app);
    const on: UplinkEvents = {
      onState: (up, error) => {
        this.connected = up;
        this.error = up ? undefined : error;
        this.since = Date.now();
        for (const p of this.peers.values()) p.dispose();
        this.peers.clear();
        this.status();
      },
      onOpen: (c) => void this.peer(c),
      onClose: (c) => {
        this.peers.get(c)?.dispose();
        this.peers.delete(c);
        this.status();
      },
      onFrame: (c, data) => this.peer(c).frame(data),
    };
    this.uplink = o.uplink ? o.uplink(on) : new Uplink(config, on, { proxy: o.proxy, retryMs: o.retryMs });
  }

  async start(): Promise<void> {
    this.key = await hostKey(this.config);
    this.hub.start();
    this.uplink.start();
    this.timer = setInterval(() => this.check(), 15_000);
    this.status();
  }

  stop(): void {
    clearInterval(this.timer);
    clearTimeout(this.sessionsSoon);
    for (const p of this.peers.values()) p.end();
    this.peers.clear();
    this.uplink.stop();
    this.hub.stop();
  }

  /** Lock idle devices, and end the connections of removed ones. */
  check(): void {
    for (const p of [...this.peers.values()]) {
      if (p.deviceId && !getDevice(p.deviceId)) {
        this.tickets.revoke(p.deviceId);
        p.end();
      } else p.checkIdle();
    }
  }

  /** Whoever relays the messages can see a link's id, but not its secret: after ten wrong tries the link is closed. */
  linkFailed(id: string): void {
    const n = (this.failedLinks.get(id) ?? 0) + 1;
    if (n < 10) return void this.failedLinks.set(id, n);
    this.failedLinks.delete(id);
    takeLink(id);
    log('A link was closed after ten wrong tries');
  }

  get idle(): boolean {
    return ![...this.peers.values()].some((p) => p.ready);
  }

  private peer(c: number): Peer {
    let p = this.peers.get(c);
    if (!p) {
      p = new Peer(this, c);
      this.peers.set(c, p);
      this.status();
    }
    return p;
  }

  drop(p: Peer): void {
    if (this.peers.get(p.c) === p) this.peers.delete(p.c);
    this.uplink.kick(p.c);
    this.status();
  }

  transmit(c: number, data: Bytes): void {
    this.uplink.send(c, data);
  }

  private status(): void {
    try {
      saveStatus({ pid: process.pid, version: this.info.version, started: this.started, connected: this.connected, since: this.since, phones: this.peers.size, ...(this.error ? { error: this.error } : {}) });
    } catch { /* only for show */ }
  }

  private toWatchers(sid: string, m: HostMessage): void {
    for (const p of this.peers.values()) if (p.ready && p.watched.has(sid)) p.send(m);
  }

  private sessionsChanged(): void {
    this.sessionsSoon ??= setTimeout(() => {
      this.sessionsSoon = undefined;
      const ready = [...this.peers.values()].filter((p) => p.ready);
      if (!ready.length) return;
      const sessions = this.hub.sessions();
      for (const p of ready) p.send({ t: 'sessions', sessions });
    }, 120);
  }

  // ---- notifications -----------------------------------------------------------------

  private attention(a: Attention): void {
    // Someone has it on the screen.
    for (const p of this.peers.values()) if (p.ready && p.visible && p.looking === a.sid) return;
    // A quick answer to someone typing at the computer needs no notification.
    if (a.kind === 'done' && a.ms < 15_000) return;
    const asks = { permission: 'Needs your permission', question: 'Has a question', plan: 'Has a plan to approve' };
    const what = a.kind === 'ask' ? asks[a.what] : a.kind === 'done' ? 'Finished' : 'Stopped with an error';
    const line = a.text.replace(/[*_`#>]+/g, '').replace(/\s+/g, ' ').trim();
    this.notifyAll({ title: a.title === 'New chat' ? `coding on ${this.config.name}` : a.title, body: line ? `${what}: ${line}` : what, sid: a.sid, tag: a.sid });
  }

  notifyAll(n: Notification, except?: string): void {
    for (const d of listDevices()) if (d.push && d.id !== except) void this.notify(d.id, n).catch(() => {});
  }

  private async notify(id: string, n: Notification): Promise<void> {
    const sub = getDevice(id)?.push;
    if (!sub) throw new Error('Notifications are off on this device.');
    const r = await (this.o.push ?? sendPush)(this.config, sub, n);
    if (r === 'gone') {
      if (getDevice(id)?.push?.endpoint === sub.endpoint) updateDevice(id, { push: undefined });
      throw new Error('This device no longer accepts notifications. Turn them on again.');
    }
    if (r !== 'sent') {
      log(`Notification not sent: ${r}`);
      throw new Error(r);
    }
  }

  // ---- requests ------------------------------------------------------------------------

  async handle(peer: Peer, m: string, p: Record<string, unknown>): Promise<unknown> {
    const h = Object.hasOwn(this.handlers, m) ? this.handlers[m as HostMethod] : undefined;
    if (!h) throw new Error(`Unknown request "${m}". The computer may need an update.`);
    return h(p, peer);
  }

  private who = (peer: Peer) => (peer.deviceId ? getDevice(peer.deviceId)?.name : undefined);

  private handlers: { [M in HostMethod]: (p: Record<string, unknown>, peer: Peer) => HostRequests[M]['r'] | Promise<HostRequests[M]['r']> } = {
    session: (p) => {
      const m = text(p, 'm');
      if (!SESSION_METHODS.has(m)) throw new Error(`Unknown request "${m}".`);
      return this.hub.request(text(p, 'sid'), m as Method, (p.p ?? {}) as never);
    },
    watch: (p, peer) => {
      const sid = text(p, 'sid');
      const snap = this.hub.snapshot(sid);
      if (!snap) throw new Error(this.hub.record(sid) ? 'This session cannot be shown yet.' : 'This session has closed.');
      peer.watched.add(sid);
      peer.send({ t: 's', sid, m: snap as ClientMessage });
      return null;
    },
    unwatch: (p, peer) => {
      peer.watched.delete(text(p, 'sid'));
      return null;
    },
    chats: (p) => this.actions.chats(p),
    chat: (p) => this.actions.chat(p as HostRequests['chat']['p']),
    chatDetail: (p) => this.actions.chatDetail(p as HostRequests['chatDetail']['p']),
    open: async (p, peer) => {
      const r = await this.actions.open(p as HostRequests['open']['p']);
      log(p.chat ? 'Opened a saved chat' : `Opened a session in ${this.hub.record(r.sid)?.cwd ?? '?'}`, this.who(peer));
      return r;
    },
    close: async (p, peer) => {
      const title = this.hub.sessions().find((s) => s.sid === p.sid)?.title;
      await this.actions.close(p as HostRequests['close']['p']);
      if (title) log(`Closed "${title}"`, this.who(peer));
      return null;
    },
    delete: (p, peer) => {
      const title = this.actions.delete({ chat: text(p, 'chat') });
      log(`Deleted the chat "${title}"`, this.who(peer));
      return null;
    },
    restart: (p) => this.actions.restart(p as HostRequests['restart']['p']),
    folders: () => this.actions.folders(),
    browse: (p) => this.actions.browse(p as HostRequests['browse']['p']),
    voiceStart: (p, peer) => {
      peer.dictation?.cancel();
      peer.dictation = undefined;
      peer.dictation = new Dictation(this.config.name, p.live === true, (id, t, done) => peer.dictation?.id === id && peer.send({ t: 'voice', id, text: t, ...(done ? { done } : {}) }));
      return { id: peer.dictation.id };
    },
    voiceAudio: (p, peer) => {
      dictationOf(peer, p).audio(p.pcm);
      return null;
    },
    voiceStop: async (p, peer) => {
      const d = dictationOf(peer, p);
      const said = await d.stop();
      if (peer.dictation === d) peer.dictation = undefined;
      return { text: said };
    },
    voiceCancel: (p, peer) => {
      if (peer.dictation?.id !== p.id) return null;
      peer.dictation?.cancel();
      peer.dictation = undefined;
      return null;
    },
    models: () => this.actions.models(),
    devices: (_p, peer) => listDevices().map((d) => ({ id: d.id, name: d.name, added: d.added, seen: d.seen, notify: !!d.push, me: d.id === peer.deviceId })),
    revoke: (p, peer) => {
      const id = text(p, 'id');
      const name = getDevice(id)?.name;
      if (!removeDevice(id)) throw new Error('This device is not linked.');
      log(`Removed ${name}`, this.who(peer));
      this.tickets.revoke(id);
      // The answer goes out before the device that removed itself is cut off.
      setTimeout(() => this.check(), 100).unref();
      return null;
    },
    link: async (_p, peer) => {
      const l = await openLink(this.config, 'link', peer.deviceId);
      log('Made a link for a new device', this.who(peer));
      return { url: l.url, expires: l.expires! };
    },
    push: (p, peer) => {
      const sub = p.subscription === null ? null : validSubscription(p.subscription);
      if (p.subscription !== null && !sub) throw new Error('Bad subscription.');
      updateDevice(peer.deviceId!, { push: sub ?? undefined });
      return null;
    },
    testPush: async (_p, peer) => {
      await this.notify(peer.deviceId!, { title: 'Notifications work', body: `${this.config.name} can reach this device.` });
      return null;
    },
  };
}
