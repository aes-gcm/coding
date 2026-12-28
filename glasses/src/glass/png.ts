// A PNG as every phone reads it: 8 bits, red green blue alpha. By hand, because a canvas may refuse while the phone is locked.
import type { Gray } from './gray.ts';

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b: Uint8Array): number => { let c = 0xffffffff; for (const v of b) c = TABLE[(c ^ v) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

async function deflate(raw: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream !== 'undefined') return new Uint8Array(await new Response(new Blob([raw as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  // Without: in blocks that are not compressed.
  const parts: number[] = [0x78, 1];
  for (let i = 0; i < raw.length; i += 65535) { const p = raw.subarray(i, i + 65535), n = p.length; parts.push(i + 65535 >= raw.length ? 1 : 0, n & 255, n >> 8, ~n & 255, (~n >> 8) & 255, ...p); }
  let a = 1, b = 0;
  for (const v of raw) { a = (a + v) % 65521; b = (b + a) % 65521; }
  return Uint8Array.from([...parts, b >> 8, b & 255, a >> 8, a & 255]);
}

export async function png(g: Gray): Promise<Uint8Array> {
  const raw = new Uint8Array((g.w * 4 + 1) * g.h);
  for (let y = 0, i = 0, o = 0; y < g.h; y++) { o++; for (let x = 0; x < g.w; x++, i++) { const v = g.px[i] * 17; raw[o++] = v; raw[o++] = v; raw[o++] = v; raw[o++] = 255; } }
  const body = await deflate(raw), out = new Uint8Array(8 + 25 + 12 + body.length + 12), view = new DataView(out.buffer);
  out.set([137, 80, 78, 71, 13, 10, 26, 10]);
  let at = 8;
  const chunk = (type: string, d: Uint8Array) => { view.setUint32(at, d.length); out.set([...type].map((c) => c.charCodeAt(0)), at + 4); out.set(d, at + 8); view.setUint32(at + 8 + d.length, crc(out.subarray(at + 4, at + 8 + d.length))); at += 12 + d.length; };
  const head = new Uint8Array(13), h = new DataView(head.buffer);
  h.setUint32(0, g.w); h.setUint32(4, g.h); head.set([8, 6, 0, 0, 0], 8);
  chunk('IHDR', head); chunk('IDAT', body); chunk('IEND', new Uint8Array(0));
  return out;
}
export function base64(b: Uint8Array): string { let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); }
