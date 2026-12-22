// Dictation: the phone's microphone, written down by the computer (src/remote/dictation.ts) with its own speech-to-text.
// Everything heard is kept until the end, so that nothing said is lost when the connection breaks in between.
import { toB64u } from '../../src/remote/bytes.js';
import type { Host } from './host.js';
import { loudness, Resampler } from './logic.js';

/** Sent about five times a second. */
const PIECE = 3200;
/** Audio in one message when all of it is sent again. */
const BULK = 1_500_000;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The browser refused the microphone; possibly only because there was no tap yet. */
export class NotAllowed extends Error {}

class Microphone {
  private stream?: MediaStream;
  private ctx?: AudioContext;
  private closed = false;

  constructor(private onPiece: (pcm: Int16Array, level: number) => void, private onEnd: () => void) {}

  async open(): Promise<void> {
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) {
      const name = (e as Error).name;
      if (name === 'NotAllowedError') throw new NotAllowed('The microphone is not allowed. Allow it for coding in the settings of this phone.');
      throw new Error(name === 'NotFoundError' ? 'No microphone was found.' : 'The microphone cannot be used right now.');
    }
    if (this.closed) return this.close();
    // A call, or another app that takes the microphone.
    this.stream.getAudioTracks()[0]?.addEventListener('ended', () => !this.closed && this.onEnd());
    const ctx = (this.ctx = new AudioContext());
    await Promise.race([ctx.resume(), wait(1000)]);
    await ctx.audioWorklet.addModule('take.js');
    if (this.closed) return this.close();
    const take = new AudioWorkletNode(ctx, 'take');
    const resampler = new Resampler(ctx.sampleRate);
    take.port.onmessage = (e: MessageEvent<Float32Array>) => this.closed || this.onPiece(resampler.push(e.data), loudness(e.data));
    ctx.createMediaStreamSource(this.stream).connect(take);
    // It gives out only silence, but a node that leads nowhere is not run by every browser.
    take.connect(ctx.destination);
  }

  /** After a tap: some browsers start no sound before one. */
  wake(): void {
    if (this.ctx?.state === 'suspended') void this.ctx.resume().catch(() => {});
  }

  close(): void {
    this.closed = true;
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    if (this.ctx && this.ctx.state !== 'closed') void this.ctx.close().catch(() => {});
  }
}

/** base64 as other programs write it. */
const base64 = (b: Uint8Array): string => toB64u(b as Uint8Array<ArrayBuffer>).replace(/-/g, '+').replace(/_/g, '/');

export class Dictation {
  state: 'starting' | 'listening' | 'finishing' = 'starting';
  /** Everything said so far. */
  text = '';
  private mic: Microphone;
  private heard: Uint8Array[] = [];
  private bytes = 0;
  /** How much of it the computer has. */
  private sent = 0;
  private host?: Host;
  private id = 0;
  private opening?: Promise<void>;
  private over = false;
  private ending?: Promise<string>;

  /**
   * @param hosts the computers to try, the one in front of the user first: another one may do it when that cannot
   * @param on.end it has to end now: the microphone was taken away, or the recording is as long as it may be
   */
  constructor(private hosts: Host[], private on: { change: () => void; level: (l: number) => void; end: () => void }) {
    this.mic = new Microphone((pcm, level) => this.take(pcm, level), () => this.on.end());
  }

  /** Throws with the reason when it cannot begin. */
  async start(): Promise<void> {
    this.opening = this.begin(true);
    this.opening.catch(() => {});
    try {
      await this.mic.open();
      await this.opening;
    } catch (e) {
      this.cancel();
      throw e;
    }
  }

  wake(): void {
    this.mic.wake();
  }

  private async begin(live: boolean): Promise<void> {
    let first: Error | undefined;
    for (const h of this.host ? [this.host] : this.hosts) {
      try {
        const { id } = await h.request('voiceStart', { live });
        if (this.over) return void h.request('voiceCancel', { id }).catch(() => {});
        [this.host, this.id, this.sent] = [h, id, 0];
        h.onVoice = (m) => {
          if (m.id !== this.id || this.ending) return;
          this.text = m.text;
          this.on.change();
          if (m.done) this.on.end();
        };
        return this.send(false);
      } catch (e) {
        first ??= /^Unknown request/.test((e as Error).message) ? new Error(`coding on ${h.name} is too old for voice input. Update it first.`) : (e as Error);
      }
    }
    throw first ?? new Error('Not connected right now.');
  }

  private take(pcm: Int16Array, level: number): void {
    if (this.over || this.ending || !pcm.length) return;
    this.heard.push(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength));
    this.bytes += pcm.byteLength;
    if (this.state === 'starting') {
      this.state = 'listening';
      this.on.change();
    }
    this.on.level(level);
    this.send(false);
  }

  /** Send what the computer does not have yet, in pieces worth a message. */
  private send(all: boolean): void {
    while (this.id && this.host && this.bytes - this.sent >= (all ? 1 : PIECE * 2)) {
      const piece = this.part(this.sent, Math.min(this.bytes, this.sent + BULK));
      this.sent += piece.length;
      const id = this.id;
      // Lost with the connection: the end sends everything once more.
      this.host.request('voiceAudio', { id, pcm: base64(piece) }).catch(() => { if (this.id === id) this.id = 0; });
    }
  }

  private part(from: number, to: number): Uint8Array {
    const out = new Uint8Array(to - from);
    let at = 0;
    for (const h of this.heard) {
      const [a, b] = [Math.max(from, at), Math.min(to, at + h.length)];
      if (a < b) out.set(h.subarray(a - at, b - at), a - from);
      at += h.length;
      if (at >= to) break;
    }
    return out;
  }

  /** Stop listening; the whole text. Throws when nothing could be written down; `text` is what was shown. */
  finish(): Promise<string> {
    return (this.ending ??= this.end());
  }

  private async end(): Promise<string> {
    this.mic.close();
    this.state = 'finishing';
    this.on.change();
    try {
      await this.opening?.catch(() => {});
      if (!this.bytes || this.over) return '';
      try {
        if (!this.id) throw new Error('lost');
        this.send(true);
        return (await this.host!.request('voiceStop', { id: this.id })).text;
      } catch (e) {
        // The computer said why: once more would not help. Unless the dictation went with the connection.
        if (this.id && this.host?.phase === 'ready' && !/is over|did not answer|connection was lost/i.test((e as Error).message)) throw e;
      }
      for (let i = 0; i < 100 && !this.over && this.host?.phase !== 'ready' && this.host?.known; i++) await wait(200);
      if (this.over) return '';
      this.id = 0;
      await this.begin(false);
      this.send(true);
      return (await this.host!.request('voiceStop', { id: this.id })).text;
    } finally {
      this.gone();
    }
  }

  /** Forget everything said. */
  cancel(): void {
    if (this.over) return;
    const { host, id } = this;
    this.gone();
    this.text = '';
    if (host && id) void host.request('voiceCancel', { id }).catch(() => {});
  }

  private gone(): void {
    this.over = true;
    this.mic.close();
    this.heard = [];
    this.bytes = 0;
    if (this.host) this.host.onVoice = undefined;
  }
}
