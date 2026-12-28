// What the glasses show, small, on the phone. The font is not theirs, but every line is as wide as theirs.
import type { Page } from '../glass/page.ts';
import { LINE, width } from '../glass/type.ts';

const BRIGHT = [0.45, 0.6, 0.68, 0.8, 1];

export function drawMirror(c: HTMLCanvasElement, page: Page | null): void {
  const wide = c.clientWidth || 340, k = (wide * (globalThis.devicePixelRatio || 2)) / 576;
  c.width = Math.round(576 * k);
  c.height = Math.round(288 * k);
  const x = c.getContext('2d');
  if (!x) return;
  x.fillStyle = '#000';
  x.fillRect(0, 0, c.width, c.height);
  x.scale(k, k);
  x.imageSmoothingEnabled = false;
  if (!page) return;
  const write = (s: string, left: number, top: number, light: number) => {
    x.font = '400 19px ui-sans-serif, -apple-system, system-ui, Roboto, sans-serif';
    x.fillStyle = `rgba(255,255,255,${light})`;
    const should = width(s.trimEnd()), lead = /^ */.exec(s)![0], body = s.trim(), at = width(lead), is = x.measureText(body).width || 1;
    x.save();
    x.translate(left + at, top + 20);
    x.scale(Math.min(1.25, (should - at) / is), 1);
    x.fillText(body, 0, 0);
    x.restore();
  };
  for (const b of [...page.boxes].sort((p, q) => (p.z ?? 0) - (q.z ?? 0))) {
    if (b.kind === 'image' && b.image) {
      const g = b.image, d = new ImageData(g.w, g.h), t = document.createElement('canvas');
      if (!g.px.some((v) => v)) continue;
      g.px.forEach((v, i) => { d.data[i * 4] = d.data[i * 4 + 1] = d.data[i * 4 + 2] = 255; d.data[i * 4 + 3] = v ? Math.round(255 * (v / 15) ** (1 / 2.2)) : 0; });
      t.width = g.w; t.height = g.h;
      t.getContext('2d')!.putImageData(d, 0, 0);
      x.drawImage(t, b.x, b.y);
    } else if (b.kind === 'text') b.text.split('\n').forEach((s, i) => { if (s.trim()) write(s, b.x, b.y + i * LINE, BRIGHT[b.bright ?? 4]); });
    else if (b.kind === 'list') b.items.slice(0, Math.floor(b.h / 40)).forEach((s, i) => {
      write(s, b.x + 12, b.y + i * 40 + 7, i ? 0.5 : 1);
      if (!i) { x.strokeStyle = '#fff'; x.lineWidth = 1; x.beginPath(); x.roundRect(b.x + 0.5, b.y + 0.5, width(s) + 26, 39, 9); x.stroke(); }
    });
  }
}
