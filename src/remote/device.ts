// The device's side of a connection, for the page (and tests): the handshake, the unlock, requests. It is given
// frames and gives frames; the WebSocket around it is the page's business.
import { SecureChannel } from './channel.js';
import { fromUtf8, sha256, toB64u, utf8, type Bytes } from './bytes.js';
import { DEVICE_ID_LEN, FRAME, firstFrame, linkKeys, prologue, type Refusal } from './link.js';
import { Handshake, type KeyPair } from './noise.js';
import type { DeviceMessage, HostMessage, HostMethod, HostRequests } from './api.js';

export interface DeviceEvents {
  transmit(frame: Bytes): void;
  onMessage(m: Exclude<HostMessage, { t: 'res' }>): void;
  /** The connection is over: refused by the computer, or not to be trusted. */
  onEnd(why: Refusal | 'broken'): void;
}

/** A device's id follows from its key, so two devices never share one. */
export async function idOfDevice(key: Bytes): Promise<Bytes> {
  return (await sha256(utf8('coding-remote device'), key)).slice(0, DEVICE_ID_LEN);
}

export class DeviceConnection {
  private hs: Handshake | null = null;
  private channel: SecureChannel | null = null;
  private early: Bytes[] = [];
  private accepting = false;
  private ended = false;
  private next = 1;
  private waiting = new Map<number, { resolve: (r: unknown) => void; reject: (e: Error) => void }>();

  constructor(private on: DeviceEvents) {}

  /** Identifies this connection; what the passkey signs (see unlockChallenge). */
  get binding(): Bytes | null {
    return this.channel?.binding ?? null;
  }

  /** Connect as a linked device, or with a link's secret. */
  async start(o: { host: Bytes; hostKey: Bytes; key: KeyPair; secret?: Bytes }): Promise<void> {
    const link = o.secret ? await linkKeys(o.secret) : null;
    const kind = link ? 'link' : 'connect';
    const id = link?.id ?? (await idOfDevice(o.key.publicKey));
    this.hs = await Handshake.create({ pattern: link ? 'IKpsk1' : 'KK', initiator: true, prologue: prologue(kind, o.host, id), s: o.key, rs: o.hostKey, ...(link ? { psk: link.psk } : {}) });
    const m = await this.hs.write();
    if (!this.ended) this.on.transmit(firstFrame(kind, id, m));
  }

  receive(frame: Bytes): void {
    if (this.ended) return;
    if (this.channel) return this.channel.receive(frame);
    // The computer speaks right after it accepts: what comes while the handshake is being finished waits.
    if (this.accepting) return void this.early.push(frame);
    if (frame[0] === FRAME.refuse) {
      let why = '';
      try {
        why = fromUtf8(frame.subarray(1));
      } catch { /* not text */ }
      return this.end((['unknown-device', 'unknown-link', 'version', 'busy'].includes(why) ? why : 'bad-handshake') as Refusal);
    }
    if (frame[0] !== FRAME.accept || !this.hs) return this.end('broken');
    this.accepting = true;
    void this.accept(frame.slice(1)).catch(() => this.end('broken'));
  }

  private async accept(m: Bytes): Promise<void> {
    await this.hs!.read(m);
    const est = await this.hs!.finish();
    if (this.ended) return;
    this.channel = new SecureChannel(est, { transmit: this.on.transmit, onMessage: (x) => this.message(x as HostMessage), onFail: () => this.end('broken'), limit: () => 64 * 1024 * 1024 });
    for (const f of this.early.splice(0)) this.channel.receive(f);
  }

  private message(m: HostMessage): void {
    if (m.t !== 'res') return this.on.onMessage(m);
    const w = this.waiting.get(m.id);
    if (!w) return;
    this.waiting.delete(m.id);
    if (m.ok) w.resolve(m.r);
    else w.reject(new Error(m.error));
  }

  send(m: DeviceMessage): void {
    this.channel?.send(m);
  }

  request<M extends HostMethod>(m: M, p: HostRequests[M]['p'], timeoutMs = 60_000): Promise<HostRequests[M]['r']> {
    if (!this.channel || this.ended) return Promise.reject(new Error('Not connected.'));
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        if (this.waiting.delete(id)) reject(new Error('The computer did not answer.'));
      }, timeoutMs);
      const done = <T>(f: (x: T) => void) => (x: T) => {
        clearTimeout(t);
        f(x);
      };
      this.waiting.set(id, { resolve: done(resolve as (r: unknown) => void), reject: done(reject) });
      this.send({ t: 'req', id, m, p });
    });
  }

  /** The connection is gone, or no longer wanted. */
  close(): void {
    if (this.ended) return;
    this.ended = true;
    this.channel?.close();
    for (const w of this.waiting.values()) w.reject(new Error('The connection was lost.'));
    this.waiting.clear();
  }

  private end(why: Refusal | 'broken'): void {
    if (this.ended) return;
    this.close();
    this.on.onEnd(why);
  }

  /** Names this connection in lists of bindings. */
  get bindingText(): string {
    return this.binding ? toB64u(this.binding) : '';
  }
}
