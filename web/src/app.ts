// The page's state: linked computers, where the user is, and the way in (linking, Face ID).
import { createContext } from 'preact';
import { useContext, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { toB64u } from '../../src/remote/bytes.js';
import { parseLink, type Link } from '../../src/remote/link.js';
import type { KeyPair } from '../../src/remote/noise.js';
import { cancelled, createPasskey, signIn } from './passkey.js';
import { Host, type Phase } from './host.js';
import { deviceKey, load, newDeviceKey, save, type SavedHost } from './db.js';
import { chosenOf } from './logic.js';

export type View =
  | { v: 'home' }
  /** `chat`: its chat, to offer when the session turns out to be closed. */
  | { v: 'session'; host: string; sid: string; chat?: string }
  | { v: 'chat'; host: string; id: string }
  | { v: 'new' }
  | { v: 'settings' }
  | { v: 'computer'; host: string }
  | { v: 'link' };

/** A screen of the stack. */
export interface Entry {
  key: number;
  view: View;
}
/** What the browser's history keeps: how deep, and which screen. Only ids, nothing that a chat says. */
interface Kept {
  depth: number;
  view: View;
}

/** As on the computer (idleMinutes in src/remote/store.ts). */
const IDLE_MS = 15 * 60_000;

const digest = async (l: Link): Promise<string> => toB64u(new Uint8Array(await crypto.subtle.digest('SHA-256', l.secret)));

class App {
  hosts: Host[] = [];
  /** The screens on top of each other; the last one is seen. */
  stack: Entry[] = [{ key: 0, view: { v: 'home' } }];
  /** A screen that is on its way out. */
  leaving: Entry | null = null;
  /** Screens are moving: nothing else is redrawn until they are done. */
  move: { kind: 'push' | 'pop'; id: number } | null = null;
  /** The computer whose sessions and chats are shown. */
  chosen = '';
  loaded = false;
  /** Nothing is linked yet. */
  fresh = false;
  /** A link found in the address this page was opened with. */
  offered: Link | null = null;
  unlocking = false;
  error = '';
  toast = '';
  /** Goes up whenever the page is drawn again. */
  version = 0;
  private subs = new Set<(all: boolean) => void>();
  private cleared = 0;
  private gone = 0;
  private queued = false;
  private toastTimer = 0;
  /** Last time the user had the page in front of them with a computer connected. */
  private lastSeen = Date.now();
  private keys = 0;
  private moves = 0;
  /** The next step back was asked for here, and not made with a finger on the edge of the screen. */
  private asked = false;

  /** Redraw, once per frame however many messages came. */
  changed = (): void => {
    // A lock is never put off.
    if (this.move && this.clears() !== this.cleared) this.move = this.leaving = null;
    if (this.queued || this.move) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      if (!this.move) this.draw();
    });
  };

  private draw(): void {
    this.version++;
    const n = this.clears();
    const all = n !== this.cleared;
    this.cleared = n;
    for (const s of this.subs) s(all);
  }

  /** Grows whenever a computer was locked or left. */
  private clears(): number {
    return this.gone + this.hosts.reduce((n, h) => n + h.clears, 0);
  }

  /** `all`: something was forgotten, so screens under others have to be drawn again too. */
  subscribe(f: (all: boolean) => void): () => void {
    this.subs.add(f);
    return () => this.subs.delete(f);
  }

  say(text: string): void {
    this.toast = text;
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toast = '';
      this.changed();
    }, Math.max(2200, text.length * 60));
    this.changed();
  }

  /** Run something the user asked for; a failure is shown. */
  async try<T>(p: Promise<T>): Promise<T | undefined> {
    try {
      return await p;
    } catch (e) {
      this.say((e as Error).message);
      return undefined;
    }
  }

  host(id: string): Host | undefined {
    return this.hosts.find((h) => h.saved.id === id);
  }
  /** Something was unlocked and may be shown. Otherwise there is only the way in. */
  get open(): boolean {
    return !this.fresh && this.hosts.some((h) => h.known);
  }
  get ready(): Host[] {
    return this.hosts.filter((h) => h.phase === 'ready');
  }

  // ---- where the user is ------------------------------------------------------------

  get view(): View {
    return this.stack.at(-1)!.view;
  }

  go(view: View, replace = false): void {
    this.arrived();
    const e = { key: ++this.keys, view };
    if (replace) this.stack = [...this.stack.slice(0, -1), e];
    else {
      this.stack = [...this.stack, e];
      if (this.open) this.move = { kind: 'push', id: ++this.moves };
    }
    const kept: Kept = { depth: this.stack.length - 1, view };
    if (replace) history.replaceState(kept, '', location.pathname);
    else history.pushState(kept, '', location.pathname);
    this.tellActive();
    this.draw();
  }

  back(): void {
    this.up(1);
  }

  /** Back to the first screen. */
  home(): void {
    this.up(this.stack.length - 1);
  }

  private up(n: number): void {
    if (n < 1 || this.stack.length <= n) return;
    this.asked = true;
    history.go(-n);
  }

  /** The browser went to another entry of its history: a step back asked for here, or a swipe from the edge. */
  private onPop(e: PopStateEvent & { hasUAVisualTransition?: boolean }): void {
    const kept = (e.state as Kept | null) ?? { depth: 0, view: { v: 'home' } };
    // iOS has moved the screens itself when they were swiped.
    const animated = this.asked && !e.hasUAVisualTransition && this.open;
    this.asked = false;
    this.arrived();
    const top = this.stack.length - 1;
    if (kept.depth < top) {
      this.leaving = animated ? this.stack[top]! : null;
      this.stack = this.stack.slice(0, kept.depth + 1);
      if (animated) this.move = { kind: 'pop', id: ++this.moves };
    } else if (kept.depth > top) this.stack = [...this.stack, { key: ++this.keys, view: kept.view }];
    this.tellActive();
    this.draw();
  }

  /** The screens have come to rest. */
  arrived(): void {
    if (!this.move && !this.leaving) return;
    this.move = null;
    this.leaving = null;
    this.draw();
  }

  /** Show this computer, now and the next time. */
  choose(id: string): void {
    if (this.chosen === id || !this.host(id)) return;
    this.chosen = id;
    void save('chosen', id);
    this.draw();
  }

  /** From a notification: #s=<computer>.<session> */
  openHash(hash: string): boolean {
    const m = /^#s=([\w-]+)\.([\w-]+)$/.exec(hash);
    if (!m || !this.host(m[1]!)) return false;
    this.choose(m[1]!);
    if (this.view.v !== 'session' || this.view.sid !== m[2]) this.go({ v: 'session', host: m[1]!, sid: m[2]! }, this.view.v === 'session');
    return true;
  }

  tellActive = (): void => {
    const visible = document.visibilityState === 'visible';
    for (const h of this.hosts) h.active(visible, this.view.v === 'session' && this.view.host === h.saved.id ? this.view.sid : undefined);
  };

  /**
   * Lock what the computer cannot lock itself: a page that was away, or cut off, for as long as the computer allows
   * a device to be idle. iOS freezes a page in the background, so this has to happen before it is drawn again.
   */
  private lockIfLeft(): boolean {
    const now = Date.now();
    const left = now - this.lastSeen > IDLE_MS;
    if (left) for (const h of this.hosts) h.lock();
    if (left || (document.visibilityState === 'visible' && this.ready.length)) this.lastSeen = now;
    return left;
  }

  // ---- start --------------------------------------------------------------------------

  async start(): Promise<void> {
    void navigator.storage?.persist?.().catch(() => {});
    const hash = location.hash;
    this.offered = parseLink(hash);
    const saved = (await load('hosts')) ?? [];
    // An icon on the Home Screen opens the address it was made with, for ever: the code in it is good only once.
    if (this.offered && isInstalled && (saved.length || (await load('credential')) || (await load('spent')) === (await digest(this.offered)))) this.offered = null;
    const device = await deviceKey();
    if (device) for (const h of saved) this.add(h, device);
    this.chosen = chosenOf(saved.map((h) => h.id), await load('chosen')) ?? '';
    this.fresh = !this.hosts.length;
    this.loaded = true;
    history.replaceState({ depth: 0, view: this.view } satisfies Kept, '', this.fresh ? undefined : location.pathname);
    if (!this.fresh) this.openHash(hash);
    window.addEventListener('popstate', (e) => this.onPop(e));
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        if (this.lockIfLeft()) void this.unlock(true);
        else for (const h of this.hosts) h.wake();
      } else this.lockIfLeft();
      this.tellActive();
    });
    window.addEventListener('online', () => this.hosts.forEach((h) => h.wake()));
    window.addEventListener('hashchange', () => this.openHash(location.hash));
    navigator.serviceWorker?.addEventListener('message', (e: MessageEvent<{ open?: string }>) => e.data?.open && this.openHash(e.data.open));
    setInterval(this.tellActive, 60_000);
    setInterval(() => this.lockIfLeft(), 10_000);
    this.changed();
    if (!this.fresh) await this.unlock(true);
  }

  private add(saved: SavedHost, device: KeyPair, secret?: Link['secret']): Host {
    const h = new Host(saved, device, this.changed, secret);
    this.hosts.push(h);
    h.connect();
    return h;
  }

  // ---- Face ID --------------------------------------------------------------------------

  /** Unlock every computer that is waiting, with one Face ID. `auto`: nobody tapped, so a refusal is not shown. */
  async unlock(auto = false): Promise<void> {
    if (this.unlocking) return;
    this.unlocking = true;
    this.error = '';
    this.changed();
    try {
      await Promise.all(this.hosts.map((h) => h.settled(2500)));
      const cred = await load('credential');
      const waiting = this.hosts.filter((h) => h.phase === 'locked' && h.binding);
      if (cred && waiting.length) {
        const a = await signIn(cred.id, waiting.map((h) => h.binding!));
        // Connections made again while the sheet was open are not covered; the computer tells them apart.
        for (const h of waiting) h.unlock(a);
      }
    } catch (e) {
      if (!cancelled(e) || !auto) this.error = cancelled(e) ? '' : (e as Error).message;
    }
    this.unlocking = false;
    this.changed();
  }

  // ---- linking ----------------------------------------------------------------------------

  /** Link this device to the computer that made `link`. Must follow a tap: it asks for Face ID. */
  async link(link: Link): Promise<boolean> {
    this.error = '';
    let device = await deviceKey();
    if (!device) {
      try {
        device = await newDeviceKey();
      } catch {
        this.error = 'This browser is too old. iOS 17 or newer is needed.';
        this.changed();
        return false;
      }
    }
    const id = toB64u(link.host);
    const label = this.host(id)?.saved.label;
    for (const old of this.hosts.filter((h) => h.saved.id === id)) {
      old.stop();
      this.gone += old.clears + 1;
    }
    this.hosts = this.hosts.filter((h) => h.saved.id !== id);
    const h = this.add({ id, key: toB64u(link.key), name: 'Computer', ...(label ? { label } : {}) }, device, link.secret);
    const fail = (why: string) => {
      h.stop();
      this.hosts = this.hosts.filter((x) => x !== h);
      this.error = why;
      this.changed();
      return false;
    };
    await h.settled(10_000);
    // The computer took the code or knows it no more; either way it is of no use again.
    if (h.phase === 'locked' || h.phase === 'refused') await save('spent', await digest(link));
    if (h.phase !== 'locked') return fail(h.error || (h.phase === 'off' ? 'The computer is not connected. Run on it: coding remote' : 'The computer cannot be reached.'));
    try {
      const cred = await load('credential');
      const name = deviceName();
      if (cred) h.link({ name, credentialId: cred.id, passkey: cred.passkey, assertion: await signIn(cred.id, [h.binding!]) });
      else {
        const made = await createPasskey(h.binding!);
        await save('credential', { id: made.credentialId, passkey: made.passkey });
        h.link({ name, ...made });
      }
    } catch (e) {
      // The code was used up by connecting, so it cannot be tried again.
      return fail(cancelled(e) ? 'Face ID was cancelled. Make a new code on the computer: coding remote link' : (e as Error).message);
    }
    for (let i = 0; i < 100 && h.phase === 'locked' && !h.error; i++) await new Promise((r) => setTimeout(r, 100));
    if ((h.phase as Phase) !== 'ready') return fail(h.error || 'The computer did not accept this device.');
    h.saved.name = h.info?.name ?? h.name;
    await save('hosts', this.hosts.map((x) => x.saved));
    this.fresh = false;
    this.offered = null;
    this.choose(id);
    this.home();
    this.say(`Linked to ${h.name}`);
    return true;
  }

  async forget(h: Host): Promise<void> {
    h.stop();
    this.gone += h.clears + 1;
    this.hosts = this.hosts.filter((x) => x !== h);
    await save('hosts', this.hosts.map((x) => x.saved));
    this.fresh = !this.hosts.length;
    this.chosen = chosenOf(this.hosts.map((x) => x.saved.id), this.chosen) ?? '';
    this.home();
    this.changed();
  }

  /** Call a computer something else on this phone. */
  async rename(h: Host, label: string): Promise<void> {
    if (label.trim()) h.saved.label = label.trim().slice(0, 40);
    else delete h.saved.label;
    this.changed();
    await save('hosts', this.hosts.map((x) => x.saved));
  }

  /** The code as text, to carry it from Safari to the app on the Home Screen. */
  get offeredCode(): string {
    return this.offered ? (/[#&]p=([\w-]+)/.exec(location.hash)?.[1] ?? '') : '';
  }
}

export const app = new App();

/** False on a screen that lies under another one: it is drawn again when it comes back. */
export const Live = createContext(true);

export function useApp(): App {
  const live = useContext(Live);
  const seen = useRef(live);
  seen.current = live;
  const [, draw] = useState(0);
  const { version } = app;
  useLayoutEffect(() => {
    const off = app.subscribe((all) => (all || seen.current) && draw((n) => n + 1));
    // Something may have changed between drawing and subscribing: at the start everything loads that fast.
    if (app.version !== version) draw((n) => n + 1);
    return off;
  }, []);
  return app;
}

export const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isInstalled = matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;

function deviceName(): string {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (isIos) return 'iPad';
  if (/Android/.test(ua)) return 'Android phone';
  const os = /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'Linux';
  const b = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : 'Safari';
  return `${b} on ${os}`;
}
