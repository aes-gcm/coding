// One connection of a device. It goes through three stages, and only the last one can see or do anything:
//   1. the handshake: only a linked device's key, or the secret of an open link, gets past it
//   2. locked: the device must show a passkey signature for this very connection, or the ticket of a recent one
//   3. ready: requests are answered, until the device has been idle for too long or is removed
import { Handshake } from './noise.js';
import { SecureChannel } from './channel.js';
import { concat, equal, fromB64u, fromUtf8, sha256, toB64u, type Bytes } from './bytes.js';
import { FRAME, LINK_VERSION, challengeCovers, linkKeys, parseFirstFrame, prologue, type Refusal } from './link.js';
import { passkeyKey, verifyAssertion } from './passkey.js';
import { findLink, getDevice, listDevices, log, printable, putDevice, takeLink, updateDevice, type Device } from './store.js';
import { idOfDevice } from './device.js';
import type { DeviceMessage, HostMessage, LinkRequest } from './api.js';
import type { Dictation } from './dictation.js';
import type { RemoteHost } from './host.js';

const HANDSHAKE_MS = 15_000;
const UNLOCK_MS = 5 * 60_000;
/** Longest message before and after the unlock. */
const LOCKED_LIMIT = 32 * 1024;
const READY_LIMIT = 24 * 1024 * 1024;
const MAX_TRIES = 5;

export class Peer {
  private channel: SecureChannel | null = null;
  private device: Device | null = null;
  private linking = false;
  /** The device that made the link this connection came with. */
  private linkedBy?: string;
  /** Locked for good: whatever still comes in is not looked at. */
  private over = false;
  ready = false;
  private started = false;
  private closed = false;
  private tries = 0;
  private ticket = '';
  private timer?: NodeJS.Timeout;
  readonly watched = new Set<string>();
  /** What its user is saying right now. */
  dictation?: Dictation;
  visible = false;
  /** The session on its screen. */
  looking?: string;

  constructor(private host: RemoteHost, readonly c: number) {
    this.deadline(HANDSHAKE_MS);
  }

  get deviceId(): string | undefined {
    return this.device?.id;
  }

  private deadline(ms: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.end(), ms);
    this.timer.unref();
  }

  /** Forget the connection (it is gone). */
  dispose(): void {
    this.closed = true;
    this.ready = false;
    clearTimeout(this.timer);
    this.channel?.close();
    this.watched.clear();
    this.dictation?.cancel();
  }

  /** Close the connection. */
  end(): void {
    if (this.closed) return;
    this.dispose();
    this.host.drop(this);
  }

  send(m: HostMessage): void {
    this.channel?.send(m);
  }

  frame(data: Bytes): void {
    if (this.closed) return;
    if (this.channel) return this.channel.receive(data);
    if (this.started) return this.end();
    this.started = true;
    this.handshake(data).catch(() => this.refuse('bad-handshake'));
  }

  private refuse(why: Refusal): void {
    if (this.closed) return;
    this.host.transmit(this.c, concat(Uint8Array.of(FRAME.refuse), new TextEncoder().encode(why)));
    this.end();
  }

  private async handshake(data: Bytes): Promise<void> {
    const f = parseFirstFrame(data);
    if (!f) return this.end();
    if (f.version !== LINK_VERSION) return this.refuse('version');
    const id = toB64u(f.id);
    const common = { initiator: false, s: this.host.key, prologue: prologue(f.kind, fromB64u(this.host.config.hostId), f.id) };
    let hs: Handshake;
    if (f.kind === 'connect') {
      const d = getDevice(id);
      if (!d) return this.refuse('unknown-device');
      hs = await Handshake.create({ ...common, pattern: 'KK', rs: fromB64u(d.key) });
      await hs.read(f.message);
      this.device = d;
    } else {
      const l = findLink(id);
      if (!l) return this.refuse('unknown-link');
      hs = await Handshake.create({ ...common, pattern: 'IKpsk1', psk: (await linkKeys(fromB64u(l.secret))).psk });
      try {
        await hs.read(f.message);
      } catch (e) {
        this.host.linkFailed(id);
        throw e;
      }
      // It has the secret. The link works once, whatever comes next.
      if (!takeLink(id)) return this.refuse('unknown-link');
      this.linking = true;
      this.linkedBy = l.by;
      log(l.kind === 'recovery' ? 'The recovery code was used' : 'A link was opened');
      if (l.kind === 'recovery') this.host.notifyAll({ title: 'Recovery code used', body: `Someone is linking a new device to ${this.host.config.name} with the recovery code.` });
    }
    const reply = await hs.write();
    const est = await hs.finish();
    if (this.closed) return;
    this.channel = new SecureChannel(est, {
      transmit: (b) => this.host.transmit(this.c, b),
      onMessage: (m) => this.message(m as DeviceMessage, est.remote),
      onFail: () => this.end(),
      limit: () => (this.ready ? READY_LIMIT : LOCKED_LIMIT),
    });
    this.host.transmit(this.c, concat(Uint8Array.of(FRAME.accept), reply));
    this.send({ t: 'locked', host: this.host.info });
    this.deadline(UNLOCK_MS);
  }

  private message(m: DeviceMessage, remote: Bytes): void {
    if (this.closed || this.over || !m || typeof m !== 'object') return;
    if (this.ready) {
      this.checkIdle();
      if (!this.ready) return;
      if (m.t === 'req' && typeof m.id === 'number') void this.request(m.id, String(m.m), m.p);
      else if (m.t === 'active') {
        this.visible = m.visible === true;
        this.looking = typeof m.sid === 'string' ? m.sid : undefined;
        if (this.visible) this.host.tickets.use(this.ticket);
      }
      return;
    }
    const step = m.t === 'link' ? this.link(m, remote) : m.t === 'unlock' ? this.unlock(m) : m.t === 'resume' ? this.resume(m) : null;
    step?.catch((e) => {
      log(`Unlock refused: ${(e as Error).message}`, this.device?.name);
      this.send({ t: 'locked', host: this.host.info, why: (e as Error).message });
      if (++this.tries >= MAX_TRIES || this.linking) this.finish();
    });
  }

  private async unlock(m: Extract<DeviceMessage, { t: 'unlock' }>): Promise<void> {
    const d = this.device;
    if (!d) throw new Error('This connection is for linking a device.');
    await verifyAssertion(m.assertion, { credentialId: d.credentialId, publicKey: d.passkey, origin: this.host.origin, binding: this.channel!.binding });
    log('Unlocked', d.name);
    this.open(d, this.host.tickets.issue(d.id));
  }

  private async resume(m: Extract<DeviceMessage, { t: 'resume' }>): Promise<void> {
    const d = this.device;
    if (!d || typeof m.ticket !== 'string' || !this.host.tickets.valid(m.ticket, d.id)) throw new Error('locked');
    this.host.tickets.use(m.ticket);
    this.open(d, m.ticket);
  }

  private async link(m: LinkRequest, remote: Bytes): Promise<void> {
    if (!this.linking) throw new Error('This device is linked already.');
    const binding = this.channel!.binding;
    if (typeof m.passkey !== 'string' || typeof m.credentialId !== 'string' || m.credentialId.length > 2000) throw new Error('Incomplete request.');
    passkeyKey(m.passkey);
    if (m.assertion) await verifyAssertion(m.assertion, { credentialId: m.credentialId, publicKey: m.passkey, origin: this.host.origin, binding });
    else if (m.created) await checkCreated(m.created, this.host.origin, binding);
    else throw new Error('Incomplete request.');
    const key = toB64u(remote);
    const id = toB64u(await idOfDevice(remote));
    const taken = new Set(listDevices().filter((x) => x.id !== id).map((x) => x.name.toLowerCase()));
    const base = (typeof m.name === 'string' ? printable(m.name).trim().slice(0, 40) : '') || 'Device';
    let name = base;
    for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${base} ${i}`;
    const d: Device = { id, name, key, credentialId: m.credentialId, passkey: m.passkey, added: Date.now(), seen: Date.now() };
    // Nothing is awaited from here to the write: a device removed meanwhile cannot let another one in.
    if (this.over || this.closed) return;
    if (this.linkedBy !== undefined && !getDevice(this.linkedBy)) throw new Error('The device that made this link was removed.');
    putDevice(d);
    this.device = d;
    this.linking = false;
    log('Linked', name);
    this.host.notifyAll({ title: 'New device linked', body: `${name} can now control ${this.host.config.name}. If this was not you, run: coding remote off` }, id);
    this.open(d, this.host.tickets.issue(id));
  }

  private open(d: Device, ticket: string): void {
    // Removed while it was unlocking.
    if (this.over || this.closed || !getDevice(d.id)) return this.end();
    clearTimeout(this.timer);
    this.ticket = ticket;
    this.ready = true;
    this.tries = 0;
    this.visible = true;
    updateDevice(d.id, { seen: Date.now() });
    this.send({ t: 'ready', ticket, host: this.host.info, device: { id: d.id, name: d.name, notify: !!d.push }, push: this.host.config.push.public, sessions: this.host.hub.sessions() });
  }

  /**
   * Ends the connection when the ticket has run out. The device connects again and is locked; on this connection its
   * old passkey signature would still be good.
   */
  checkIdle(): void {
    if (!this.ready || this.host.tickets.valid(this.ticket, this.device!.id)) return;
    this.ready = false;
    this.visible = false;
    this.watched.clear();
    this.dictation?.cancel();
    this.send({ t: 'locked', host: this.host.info, why: 'idle' });
    this.finish();
  }

  /** Take nothing more; close once what was said last is on its way. */
  private finish(): void {
    this.over = true;
    setTimeout(() => this.end(), 200).unref();
  }

  private async request(id: number, m: string, p: unknown): Promise<void> {
    this.host.tickets.use(this.ticket);
    let res: HostMessage;
    try {
      const r = await this.host.handle(this, m, (p && typeof p === 'object' ? p : {}) as Record<string, unknown>);
      res = { t: 'res', id, ok: true, r: r ?? null };
    } catch (e) {
      res = { t: 'res', id, ok: false, error: (e as Error).message || String(e) };
    }
    // An answer that took long must not reach a device that was locked meanwhile.
    if (this.ready) this.send(res);
  }
}

/** A passkey just made for this connection (WebAuthn registration without attestation). */
async function checkCreated(c: NonNullable<LinkRequest['created']>, origin: string, binding: Bytes): Promise<void> {
  if (typeof c.clientDataJSON !== 'string' || typeof c.authenticatorData !== 'string') throw new Error('Incomplete request.');
  const j = JSON.parse(fromUtf8(fromB64u(c.clientDataJSON))) as { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown };
  if (j.type !== 'webauthn.create' || j.origin !== origin || j.crossOrigin === true) throw new Error('The passkey was made on another site.');
  if (typeof j.challenge !== 'string' || !(await challengeCovers(fromB64u(j.challenge), [binding], binding))) throw new Error('The passkey was made for another connection.');
  const data = fromB64u(c.authenticatorData);
  if (data.length < 37 || !equal(data.subarray(0, 32), await sha256(new TextEncoder().encode(new URL(origin).hostname)))) throw new Error('The passkey was made on another site.');
  if ((data[32]! & 5) !== 5) throw new Error('Face ID, Touch ID or the device code is required.');
}
