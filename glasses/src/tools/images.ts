// Pictures in the page: loading them, making them smaller, and turning them into light for the glasses.
import type { Gray } from '../glass/gray.ts';
import { round } from '../glass/page.ts';
import { type Kind, place, toGray } from '../glass/tone.ts';

export async function load(src: string): Promise<HTMLImageElement> {
  const i = new Image();
  i.src = src;
  await new Promise<void>((ok, no) => { i.onload = () => ok(); i.onerror = () => no(new Error('This is no picture.')); });
  return i;
}
const canvas = (w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] => {
  const c = document.createElement('canvas');
  [c.width, c.height] = [Math.max(1, Math.round(w)), Math.max(1, Math.round(h))];
  const x = c.getContext('2d', { willReadFrequently: true })!;
  x.imageSmoothingEnabled = true;
  x.imageSmoothingQuality = 'high';
  return [c, x];
};

export interface Ready { data: string; w: number; h: number }
/** No side longer than `most`, as JPEG; drawings stay PNG. */
export async function smaller(src: string, most = 1280, drawing = false): Promise<Ready> {
  const i = await load(src), k = Math.min(1, most / Math.max(i.naturalWidth, i.naturalHeight)), [c, x] = canvas(i.naturalWidth * k, i.naturalHeight * k);
  if (!drawing) { x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); }
  x.drawImage(i, 0, 0, c.width, c.height);
  return { data: drawing ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.84), w: c.width, h: c.height };
}

export async function toGlasses(src: string, w: number, h: number, kind?: Kind): Promise<Gray> {
  const i = await load(src), p = place(i.naturalWidth || w, i.naturalHeight || h, w, h, kind === 'drawing' ? 0 : w > 400 ? 0.45 : 0.3);
  // In steps: a large picture that becomes small at once loses its lines.
  let from: CanvasImageSource = i, [sx, sy, sw, sh] = [p.sx, p.sy, p.sw, p.sh];
  while (sw > p.w * 2.2) { const [c, x] = canvas(sw / 2, sh / 2); x.drawImage(from, sx, sy, sw, sh, 0, 0, c.width, c.height); [from, sx, sy, sw, sh] = [c, 0, 0, c.width, c.height]; }
  const [, x] = canvas(p.w, p.h);
  x.drawImage(from, sx, sy, sw, sh, 0, 0, p.w, p.h);
  const g = toGray(x.getImageData(0, 0, p.w, p.h), kind);
  return kind === 'drawing' ? g : round(g);
}

export const dataUrl = (b: Blob): Promise<string> => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result as string); r.onerror = () => no(new Error('This cannot be read.')); r.readAsDataURL(b); });

/** Words in letters that the glasses' font lacks (Arabic, Hebrew, Hindi, Thai …), written by the phone as a picture, page by page. */
export function writtenOut(text: string, lines: number, w: number): Gray[] {
  const [c, x] = canvas(w, 27 * lines), font = '400 21px system-ui, sans-serif', right = /[\u0590-\u08ff\ufb1d-\ufefc]/.test(text), rows: string[] = [];
  x.font = font;
  for (const p of text.split('\n')) {
    let now = '';
    for (const word of p.split(/(?<=\s)/)) { if (x.measureText((now + word).trimEnd()).width > w - 4 && now) { rows.push(now.trimEnd()); now = ''; } now += word; }
    rows.push(now.trimEnd());
  }
  const out: Gray[] = [];
  for (let i = 0; i < rows.length; i += lines) {
    x.fillStyle = '#000';
    x.fillRect(0, 0, c.width, c.height);
    x.fillStyle = '#fff';
    x.font = font;
    x.textAlign = right ? 'right' : 'left';
    x.direction = right ? 'rtl' : 'ltr';
    rows.slice(i, i + lines).forEach((r, k) => x.fillText(r, right ? w - 2 : 2, k * 27 + 20));
    const d = x.getImageData(0, 0, c.width, c.height), px = new Uint8Array(c.width * c.height);
    for (let k = 0; k < px.length; k++) px[k] = Math.round(15 * (d.data[k * 4] / 255) ** 1.6);
    out.push({ w: c.width, h: c.height, px });
  }
  return out;
}
