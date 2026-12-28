// A picture in colour becomes light on nothing. The display adds light to what one sees: black is transparent, white dazzles, and
// its 16 levels are even steps of light, not of what the eye takes for even. So: linear light, dark grounds, and noise in place of
// the steps that are missing.
import { type Gray, gray } from './gray.ts';

export interface Pixels { width: number; height: number; data: Uint8ClampedArray | Uint8Array }

const LINEAR = Float32Array.from({ length: 256 }, (_, i) => { const v = i / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });

/** As bright as the eye finds it, 0 to 1, over a black ground. */
export function lightness(p: Pixels): Float32Array {
  const out = new Float32Array(p.width * p.height), d = p.data;
  for (let i = 0, o = 0; o < out.length; i += 4, o++) out[o] = Math.cbrt(0.2126 * LINEAR[d[i]] + 0.7152 * LINEAR[d[i + 1]] + 0.0722 * LINEAR[d[i + 2]]) * (d[i + 3] / 255);
  return out;
}

/** Drawings and pages of text: much of it is one bright ground. */
export function isOnWhite(l: Float32Array, w: number, h: number): boolean {
  let bright = 0, edge = 0, edgeBright = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = l[y * w + x] > 0.88;
    if (v) bright++;
    if (x < 3 || y < 3 || x >= w - 3 || y >= h - 3) { edge++; if (v) edgeBright++; }
  }
  return bright / l.length > 0.42 && edgeBright / edge > 0.6;
}

const percentile = (l: Float32Array, p: number): number => {
  const bins = new Uint32Array(256);
  for (const v of l) bins[Math.min(255, Math.max(0, Math.round(v * 255)))]++;
  let n = 0;
  for (let i = 0; i < 256; i++) { n += bins[i]; if (n >= l.length * p) return i / 255; }
  return 1;
};

/** A little more edge: small pictures lose it. */
function sharpen(l: Float32Array, w: number, h: number, much: number): Float32Array {
  const out = new Float32Array(l.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, a = l[y * w + Math.max(0, x - 1)], b = l[y * w + Math.min(w - 1, x + 1)], c = l[Math.max(0, y - 1) * w + x], d = l[Math.min(h - 1, y + 1) * w + x];
    out[i] = Math.min(1, Math.max(0, l[i] + much * (l[i] - (a + b + c + d) / 4)));
  }
  return out;
}

export type Kind = 'photo' | 'drawing';

/** `drawing`: lines and text, which stay as sharp as they are. Without `kind` it is found out. */
export function toGray(p: Pixels, kind?: Kind): Gray {
  const { width: w, height: h } = p, out = gray(w, h);
  let l = lightness(p);
  const white = isOnWhite(l, w, h);
  if (white) l = l.map((v) => 1 - v);
  if (kind === 'drawing' || white) {
    const top = Math.max(0.35, percentile(l, 0.995));
    // No noise here: it would eat the thin lines.
    for (let i = 0; i < l.length; i++) { const v = Math.min(1, l[i] / top); out.px[i] = v < 0.12 ? 0 : Math.max(2, Math.round(15 * v ** 1.7)); }
    return out;
  }
  const low = percentile(l, 0.02), high = Math.max(low + 0.2, percentile(l, 0.99));
  l = sharpen(l.map((v) => Math.min(1, Math.max(0, (v - low) / (high - low)))), w, h, 0.55);
  // Bright pictures are held down, dark ones lifted: about a third of the light is enough.
  let mean = 0;
  for (const v of l) mean += v;
  mean /= l.length;
  const power = Math.min(3.4, Math.max(1.6, 2.4 * (Math.log(0.42) / Math.log(Math.min(0.9, Math.max(0.1, mean)))))), most = 12;
  // Floyd and Steinberg, there and back.
  const v = Float32Array.from(l, (x) => most * x ** power);
  for (let y = 0; y < h; y++) {
    const back = y & 1, dir = back ? -1 : 1;
    for (let k = 0; k < w; k++) {
      const x = back ? w - 1 - k : k, i = y * w + x, want = v[i], q = Math.min(15, Math.max(0, Math.round(want))), e = want - q;
      out.px[i] = q;
      if (x + dir >= 0 && x + dir < w) v[i + dir] += (e * 7) / 16;
      if (y + 1 < h) { if (x - dir >= 0 && x - dir < w) v[i + w - dir] += (e * 3) / 16; v[i + w] += (e * 5) / 16; if (x + dir >= 0 && x + dir < w) v[i + w + dir] += e / 16; }
    }
  }
  return out;
}

/** The largest size with these proportions in this room; a photo may lose a little at its edges to fill it. */
export function place(w: number, h: number, W: number, H: number, crop = 0.18): { w: number; h: number; sx: number; sy: number; sw: number; sh: number } {
  const want = W / H, is = w / h;
  if (crop && Math.min(want / is, is / want) >= 1 - crop) { const sw = is > want ? h * want : w, sh = is > want ? h : w / want; return { w: W, h: H, sx: (w - sw) / 2, sy: (h - sh) / 2, sw, sh }; }
  const k = Math.min(W / w, H / h);
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)), sx: 0, sy: 0, sw: w, sh: h };
}
