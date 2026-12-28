// PNG, as little of it as the tests need: 8 bits, without interlacing.
import { deflateSync, inflateSync } from 'node:zlib';

export function readPng(buf) {
  let at = 8, head, parts = [], palette;
  while (at < buf.length) {
    const n = buf.readUInt32BE(at), type = buf.toString('latin1', at + 4, at + 8), d = buf.subarray(at + 8, at + 8 + n);
    if (type === 'IHDR') head = { width: d.readUInt32BE(0), height: d.readUInt32BE(4), depth: d[8], colour: d[9] };
    if (type === 'PLTE') palette = d;
    if (type === 'IDAT') parts.push(d);
    at += 12 + n;
  }
  const { width, height, depth, colour } = head, ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colour];
  const raw = inflateSync(Buffer.concat(parts)), step = Math.ceil((width * ch * depth) / 8), bpp = Math.max(1, (ch * depth) >> 3), rows = Buffer.alloc(step * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (step + 1)];
    for (let i = 0; i < step; i++) {
      const v = raw[y * (step + 1) + 1 + i], a = i >= bpp ? rows[y * step + i - bpp] : 0, b = y ? rows[(y - 1) * step + i] : 0, c = y && i >= bpp ? rows[(y - 1) * step + i - bpp] : 0;
      let p = 0;
      if (f === 1) p = a; else if (f === 2) p = b; else if (f === 3) p = (a + b) >> 1;
      else if (f === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      rows[y * step + i] = v + p;
    }
  }
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const o = (y * width + x) * 4, i = y * step + x * ch;
    const v = depth === 8 ? null : (rows[y * step + ((x * depth) >> 3)] >> (8 - depth - ((x * depth) % 8))) & ((1 << depth) - 1);
    if (colour === 3) { const k = (v ?? rows[i]) * 3; data.set([palette[k], palette[k + 1], palette[k + 2], 255], o); }
    else if (colour === 0) { const g = v === null ? rows[i] : Math.round((v * 255) / ((1 << depth) - 1)); data.set([g, g, g, 255], o); }
    else if (colour === 4) data.set([rows[i], rows[i], rows[i], rows[i + 1]], o);
    else data.set([rows[i], rows[i + 1], rows[i + 2], colour === 6 ? rows[i + 3] : 255], o);
  }
  return { width, height, data };
}

const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const v of b) c = table[(c ^ v) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

/** RGBA in, PNG out. */
export function writePng({ width, height, data }) {
  const chunk = (type, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length, 0); b.write(type, 4, 'latin1'); Buffer.from(d).copy(b, 8); b.writeUInt32BE(crc(b.subarray(4, 8 + d.length)), 8 + d.length); return b; };
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 6, 0, 0, 0], 8);
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) Buffer.from(data.buffer, data.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
