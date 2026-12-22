// JSON messages over an established Noise connection. A message is cut into pieces that fit a Noise message;
// each piece starts with a byte that says whether it is the last.
import type { Established } from './noise.js';
import { concat, fromUtf8, utf8, type Bytes } from './bytes.js';

const PIECE = 60_000;

export class SecureChannel {
  private parts: Bytes[] = [];
  private size = 0;
  private sending: Promise<void> = Promise.resolve();
  private reading: Promise<void> = Promise.resolve();
  private dead = false;

  /**
   * @param limit longest message accepted now, in bytes: small until the device has proved who holds it
   * @param onFail the connection is not to be trusted any more (changed, repeated or missing data): close it
   */
  constructor(
    private e: Established,
    private o: { transmit: (frame: Bytes) => void; onMessage: (m: unknown) => void; onFail: (e: Error) => void; limit: () => number },
  ) {}

  get binding(): Bytes {
    return this.e.binding;
  }

  close(): void {
    this.dead = true;
    this.parts = [];
  }

  private fail(e: unknown): void {
    if (this.dead) return;
    this.close();
    this.o.onFail(e as Error);
  }

  send(m: unknown): void {
    if (this.dead) return;
    const data = utf8(JSON.stringify(m));
    const frames: Array<Promise<Bytes>> = [];
    for (let at = 0; at === 0 || at < data.length; at += PIECE) {
      const last = at + PIECE >= data.length;
      frames.push(this.e.send.encrypt(concat(Uint8Array.of(last ? 1 : 0), data.subarray(at, at + PIECE))));
    }
    // Frames leave in the order of their counters.
    this.sending = this.sending
      .then(async () => {
        for (const f of frames) {
          const b = await f;
          if (!this.dead) this.o.transmit(b);
        }
      })
      .catch((e) => this.fail(e));
  }

  receive(frame: Bytes): void {
    if (this.dead) return;
    const plain = this.e.receive.decrypt(frame);
    // Failures are handled in order below.
    plain.catch(() => {});
    this.reading = this.reading
      .then(async () => {
        const p = await plain;
        if (this.dead) return;
        if (!p.length || p[0]! > 1) throw new Error('Bad frame.');
        // Also the first byte: empty pieces are kept too.
        this.size += p.length;
        if (this.size > this.o.limit()) throw new Error('Message too long.');
        this.parts.push(p.subarray(1));
        if (p[0] === 0) return;
        const m: unknown = JSON.parse(fromUtf8(concat(...this.parts)));
        this.parts = [];
        this.size = 0;
        this.o.onMessage(m);
      })
      .catch((e) => this.fail(e));
  }
}
