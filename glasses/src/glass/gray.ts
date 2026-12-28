// Pictures for the glasses: one byte per pixel, 0 to 15. 0 is off, and one sees through it.

export interface Gray { w: number; h: number; px: Uint8Array }

export const gray = (w: number, h: number): Gray => ({ w, h, px: new Uint8Array(w * h) });

export function fill(g: Gray, x: number, y: number, w: number, h: number, level: number): void {
  const x0 = Math.max(0, Math.round(x)), x1 = Math.min(g.w, Math.round(x + w)), y1 = Math.min(g.h, Math.round(y + h));
  for (let r = Math.max(0, Math.round(y)); r < y1; r++) g.px.fill(level, r * g.w + x0, Math.max(r * g.w + x0, r * g.w + x1));
}

/** A drawing in rows of characters; anything but a dot or a space is lit. */
export function stamp(g: Gray, rows: readonly string[], x: number, y: number, cell: number, level: number, gap = 0): void {
  rows.forEach((row, r) => { for (let c = 0; c < row.length; c++) if (row[c] !== '.' && row[c] !== ' ') fill(g, x + c * cell, y + r * cell, cell - gap, cell - gap, level); });
}

export function paste(to: Gray, from: Gray, x: number, y: number): void {
  for (let r = 0; r < from.h; r++) for (let c = 0; c < from.w; c++) {
    const X = x + c, Y = y + r;
    if (X >= 0 && Y >= 0 && X < to.w && Y < to.h) to.px[Y * to.w + X] = from.px[r * from.w + c];
  }
}

export function cut(g: Gray, x: number, y: number, w: number, h: number): Gray {
  const out = gray(w, h);
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) if (x + c < g.w && y + r < g.h) out.px[r * w + c] = g.px[(y + r) * g.w + x + c];
  return out;
}

export const same = (a: Gray | undefined, b: Gray | undefined): boolean => a === b || (!!a && !!b && a.w === b.w && a.h === b.h && a.px.every((v, i) => v === b.px[i]));
