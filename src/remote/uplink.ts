// This computer's connection to the relay: one outgoing WebSocket, opened again whenever it is lost. No port is
// opened here and nothing can connect in.
import { WebSocket } from 'undici';
import { getDispatcher } from '../net/http.js';
import { concat, type Bytes } from './bytes.js';
import { hostToken, type RemoteConfig } from './store.js';

export interface UplinkEvents {
  /** The connection to the relay is up or down; every phone's connection starts anew with it. */
  onState(connected: boolean, error?: string): void;
  onOpen(c: number): void;
  onClose(c: number): void;
  onFrame(c: number, data: Bytes): void;
}

const PING_MS = 25_000;
const PONG_MS = 10_000;

export class Uplink {
  private ws: WebSocket | null = null;
  private up = false;
  private stopped = false;
  private tries = 0;
  private retry?: NodeJS.Timeout;
  private beat?: NodeJS.Timeout;
  private lastHeard = 0;
  private lastBeat = 0;

  constructor(private c: Pick<RemoteConfig, 'site' | 'hostId' | 'relayKey'>, private on: UplinkEvents, private o: { proxy?: string; retryMs?: number } = {}) {}

  start(): void {
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.retry);
    this.drop();
  }

  private connect(): void {
    if (this.stopped) return;
    const url = `${this.c.site.replace(/^http/, 'ws')}host/${this.c.hostId}`;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url, { headers: { authorization: `Bearer ${hostToken(this.c)}` }, dispatcher: getDispatcher(undefined, this.o.proxy) });
    } catch (e) {
      return this.again((e as Error).message);
    }
    this.ws = ws;
    ws.binaryType = 'arraybuffer';
    const slow = setTimeout(() => this.lost(ws, 'The relay did not answer.'), 20_000);
    let error = '';
    ws.addEventListener('open', () => {
      clearTimeout(slow);
      if (this.ws !== ws) return;
      this.up = true;
      this.tries = 0;
      this.lastHeard = this.lastBeat = Date.now();
      this.beat = setInterval(() => this.heartbeat(ws), 5000);
      this.on.onState(true);
    });
    ws.addEventListener('message', (e) => {
      if (this.ws !== ws) return;
      this.lastHeard = Date.now();
      if (typeof e.data !== 'string') {
        const b = new Uint8Array(e.data as ArrayBuffer);
        if (b.length >= 4) this.on.onFrame(new DataView(b.buffer).getUint32(0), b.slice(4));
        return;
      }
      if (e.data === 'pong') return;
      let m: { t?: unknown; c?: unknown } | null;
      try {
        m = JSON.parse(e.data) as typeof m;
      } catch {
        return;
      }
      const c = typeof m?.c === 'number' && Number.isInteger(m.c) ? m.c : 0;
      if (m?.t === 'open' && c) this.on.onOpen(c);
      else if (m?.t === 'close' && c) this.on.onClose(c);
      else if (m?.t === 'replaced') {
        // Another process took this computer's place; do not fight over it.
        this.tries = 6;
        this.lost(ws, 'Another connection of this computer took over.');
      }
    });
    ws.addEventListener('error', (e) => (error = String((e as { error?: Error; message?: string }).error?.message ?? (e as { message?: string }).message ?? '')));
    ws.addEventListener('close', () => {
      clearTimeout(slow);
      this.lost(ws, error || 'The connection to the relay was closed.');
    });
  }

  private heartbeat(ws: WebSocket): void {
    const now = Date.now();
    // The computer slept: the connection is most likely dead, and finding out by a timeout takes long.
    const slept = now - this.lastBeat > 30_000;
    this.lastBeat = now;
    if (slept || now - this.lastHeard > PING_MS + PONG_MS) return this.lost(ws, 'The connection to the relay was lost.');
    if (now - this.lastHeard >= PING_MS) ws.send('ping');
  }

  private lost(ws: WebSocket, why: string): void {
    if (this.ws !== ws) return;
    this.drop();
    this.again(why);
  }

  private drop(): void {
    const ws = this.ws;
    this.ws = null;
    this.up = false;
    clearInterval(this.beat);
    try { ws?.close(); } catch { /* not open yet */ }
  }

  private again(why: string): void {
    this.on.onState(false, why);
    if (this.stopped) return;
    const base = this.o.retryMs ?? 1000;
    const wait = Math.min(base * 2 ** this.tries++, 60_000);
    clearTimeout(this.retry);
    this.retry = setTimeout(() => this.connect(), wait * (0.7 + Math.random() * 0.6));
  }

  send(c: number, data: Bytes): void {
    if (!this.up) return;
    const head = new Uint8Array(4);
    new DataView(head.buffer).setUint32(0, c);
    this.ws!.send(concat(head, data));
  }

  /** End a phone's connection. */
  kick(c: number): void {
    if (this.up) this.ws!.send(JSON.stringify({ t: 'kick', c }));
  }
}
