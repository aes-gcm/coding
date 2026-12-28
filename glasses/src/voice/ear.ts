// Is somebody speaking, and how loud? For the wave on the glasses, and to end by itself after a silence.

/** Mono, 16 kHz, 16 bit: a second is 32000 bytes. */
export const RATE = 16000;
const SLICE = RATE / 20; // 50 ms

export class Ear {
  /** 0 to 1, one for each 50 ms. */
  levels: number[] = [];
  heard = false;
  /** Milliseconds since the last voice; before the first one, since the beginning. */
  quiet = 0;
  /** Milliseconds of voice altogether: a knock on the glasses is short. */
  voiced = 0;
  #floor = 200; #rest: number[] = []; #loud = 0;

  take(pcm: Uint8Array): void {
    const v = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    for (let i = 0; i + 1 < pcm.length; i += 2) {
      this.#rest.push(v.getInt16(i, true));
      if (this.#rest.length < SLICE) continue;
      let sum = 0;
      for (const s of this.#rest) sum += s * s;
      this.#rest = [];
      this.#slice(Math.sqrt(sum / SLICE));
    }
  }
  #slice(rms: number): void {
    // The noise of the place: it falls at once and rises slowly.
    this.#floor = rms < this.#floor ? this.#floor * 0.6 + rms * 0.4 : Math.min(this.#floor * 1.012 + 0.4, 2600);
    const loud = rms > Math.max(120, this.#floor * 2.6);
    this.#loud = loud ? this.#loud + 1 : 0;
    // One knock is no voice.
    if (this.#loud >= 2) { this.heard = true; this.quiet = 0; this.voiced += this.#loud === 2 ? 100 : 50; } else if (!loud) this.quiet += 50;
    this.levels.push(Math.min(1, Math.max(0, Math.log10(Math.max(1, rms / Math.max(60, this.#floor))) / 1.5)));
    if (this.levels.length > 400) this.levels.splice(0, 200);
  }
}

export function join(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
export function wav(pcm: Uint8Array): Uint8Array {
  const out = new Uint8Array(44 + pcm.length), v = new DataView(out.buffer), s = (at: number, x: string) => { for (let i = 0; i < x.length; i++) out[at + i] = x.charCodeAt(i); };
  s(0, 'RIFF'); v.setUint32(4, 36 + pcm.length, true); s(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, RATE, true); v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, 'data'); v.setUint32(40, pcm.length, true);
  out.set(pcm, 44);
  return out;
}
/** 16 kHz to 24 kHz: three for every two. */
export function to24k(pcm: Uint8Array): Uint8Array {
  const n = pcm.length >> 1, from = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength), m = Math.floor((n * 3) / 2), out = new Uint8Array(m * 2), to = new DataView(out.buffer);
  for (let i = 0; i < m; i++) { const x = (i * 2) / 3, k = Math.floor(x), a = from.getInt16(k * 2, true), b = k + 1 < n ? from.getInt16(k * 2 + 2, true) : a; to.setInt16(i * 2, Math.round(a + (b - a) * (x - k)), true); }
  return out;
}
