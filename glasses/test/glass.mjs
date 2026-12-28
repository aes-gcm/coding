// Draws a page of containers as the official simulator draws it: with the glasses' own font when test/harvest.mjs has fetched it,
// and with boxes of the right width when not. Measured against the simulator: text, lists, borders, brightness.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { getTextWidth, getAdvW, measureTextWrap } from '@evenrealities/pretext';

const W = 576, H = 288, LINE = 27;
const file = join(dirname(fileURLToPath(import.meta.url)), '.font/glyphs.json.gz');
export const realFont = existsSync(file);
const font = realFont ? JSON.parse(gunzipSync(readFileSync(file))) : {};
/** textColor 0 to 4, as levels of light. */
const BRIGHT = [2, 4, 5, 7, 15];

const put = (px, x, y, v, clip) => { if (x >= clip[0] && y >= clip[1] && x < clip[2] && y < clip[3] && x >= 0 && y >= 0 && x < W && y < H && v) px[y * W + x] = v; };

function text(px, s, x, y, level, clip) {
  const cs = [...s];
  let at = x;
  cs.forEach((c, i) => {
    const cp = c.codePointAt(0), next = cs[i + 1] ?? '', adv = getTextWidth(c + next) - (next ? getTextWidth(next) : 0), g = font[cp];
    if (g) {
      const w = g[0] + 4, b = (g[2] ??= Buffer.from(g[1], 'base64'));
      for (let k = 0; k < w * LINE; k++) { const v = k & 1 ? b[k >> 1] & 15 : b[k >> 1] >> 4; if (v) put(px, at - 2 + (k % w), y + ((k / w) | 0), Math.max(1, Math.round((level * v) / 15)), clip); }
    } else if (cp > 32 && getAdvW(cp)) for (let r = 6; r < 21; r++) for (let q = 1; q < adv - 1; q++) if (r === 6 || r === 20 || q === 1 || q === adv - 2) put(px, at + q, y + r, level, clip);
    at += adv;
  });
}

function box(px, x, y, w, h, width, level, r, clip) {
  if (!width) return;
  for (let Y = 0; Y < h; Y++) for (let X = 0; X < w; X++) {
    const dx = Math.max(r - X - 0.5, X + 0.5 - (w - r), 0), dy = Math.max(r - Y - 0.5, Y + 0.5 - (h - r), 0), d = Math.hypot(dx, dy);
    const inX = Math.min(X, w - 1 - X), inY = Math.min(Y, h - 1 - Y);
    const corner = dx > 0 && dy > 0;
    if (corner ? d <= r + 0.3 && d > r - width - 0.3 : Math.min(inX, inY) < width) put(px, x + X, y + Y, level, clip);
  }
}

/** The lines the firmware makes of a text. */
export function lines(s, w) {
  const out = [];
  for (const part of s.split('\n')) {
    let rest = part;
    while (measureTextWrap(rest, w).lineCount > 1) {
      let n = 1;
      const cs = [...rest];
      while (n < cs.length && measureTextWrap(cs.slice(0, n + 1).join(''), w).lineCount === 1) n++;
      let cutAt = n;
      for (let i = n; i > 0; i--) if (cs[i] === ' ' || cs[i - 1] === ' ' || cs[i - 1] === '-' || /[\u2e80-\u9fff\uac00-\ud7af]/.test(cs[i - 1])) { cutAt = i; break; }
      out.push(cs.slice(0, cutAt).join(''));
      rest = cs.slice(cutAt).join('').replace(/^ +/, '');
    }
    out.push(rest);
  }
  return out;
}

/** `state`: what the glasses keep themselves: the focus of a list, how far a text is scrolled. */
export function draw(page, state = {}) {
  const px = new Uint8Array(W * H);
  if (!page) return px;
  const all = page.boxes.map((b, i) => [b.z ?? i, b]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  for (const b of all) {
    const bw = b.border ?? 0, pad = b.pad ?? 0, clip = [b.x + bw, b.y + bw, b.x + b.w - bw, b.y + b.h - bw];
    if (b.kind === 'image') { if (b.image) for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) { const X = b.x + x, Y = b.y + y; if (X < W && Y < H) px[Y * W + X] = b.image.px[y * b.image.w + x] ?? 0; } continue; }
    box(px, b.x, b.y, b.w, b.h, bw, Math.min(15, (b.borderColor ?? 0) * 1.5), b.radius ?? 0, [0, 0, W, H]);
    if (b.kind === 'text') {
      const inner = b.w - 2 * (bw + pad), rows = lines(b.text, inner), high = b.h - 2 * (bw + pad), over = rows.length * LINE > high, scroll = over && b.capture ? Math.min(state.scroll ?? 0, rows.length * LINE - high) : 0;
      rows.forEach((l, i) => text(px, l, b.x + bw + pad, b.y + bw + pad + i * LINE - scroll, BRIGHT[b.bright ?? 4], clip));
      if (over) { const t = Math.max(12, (high * high) / (rows.length * LINE)); for (let y = 0; y < t; y++) for (let x = 0; x < 4; x++) put(px, b.x + b.w - 8 + x, Math.round(b.y + 4 + y + (scroll / (rows.length * LINE - high)) * (high - t - 4)), 6, clip); }
    } else {
      const inner = b.h - 2 * (bw + pad), n = b.items.length, focus = state.focus ?? 0, first = n * 40 <= inner ? 0 : Math.max(0, Math.min(n * 40 - inner, Math.ceil(((Math.min(focus + 2, n)) * 40 - inner) / 40) * 40));
      const top = b.y + bw + pad + (n * 40 <= inner ? Math.floor((inner - n * 40) / 2) : 0);
      b.items.forEach((it, i) => {
        const y = top + i * 40 - first, x = b.x + bw + pad;
        if (y + 40 < b.y || y > b.y + b.h) return;
        text(px, it, x + (i === focus ? 13 : 12), y + 7, i === focus ? 15 : 2, clip);
        if (i === focus) box(px, x, y, b.itemWidth || getTextWidth(it) + 26, 40, 1, 15, 9, clip);
      });
    }
  }
  return px;
}

/** As the eye sees it: green light on black, and brighter in the middle greys than the numbers say. */
export function toRgba(px, { on = [92, 255, 122], scale = 1, back = null } = {}) {
  const w = W * scale, h = H * scale, data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = px[((y / scale) | 0) * W + ((x / scale) | 0)], a = Math.min(1, v / 14) ** (1 / 2.2), o = (y * w + x) * 4;
    if (back) data.set([on[0], on[1], on[2], Math.round(a * 255)], o);
    else data.set([on[0] * a, on[1] * a, on[2] * a, 255], o);
  }
  return { width: w, height: h, data };
}

/** Many screens on one sheet. */
export function sheet(list, cols, gap = 16, ground = [34, 34, 34]) {
  const rows = Math.ceil(list.length / cols), width = cols * (W + gap) + gap, height = rows * (H + gap) + gap, data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set([...ground, 255], i);
  list.forEach((px, i) => {
    const p = toRgba(px), X = gap + (i % cols) * (W + gap), Y = gap + Math.floor(i / cols) * (H + gap);
    for (let y = 0; y < H; y++) data.set(p.data.subarray(y * W * 4, (y + 1) * W * 4), ((Y + y) * width + X) * 4);
  });
  return { width, height, data };
}
