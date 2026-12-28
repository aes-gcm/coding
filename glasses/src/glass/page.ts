// The pages of the glasses. A page is up to four pictures and eight texts or lists at fixed places; making another page flickers,
// changing a text or a picture on the one that is there does not. So one page, "talk", carries nearly everything: being ready,
// listening, thinking, the answer, a picture beside it. Lists and pictures over the whole screen have pages of their own.
import { type Gray, cut, fill, gray, paste, stamp } from './gray.ts';
import { type Face, KEY, PROMPT, clock, large, largeWidth, mark, wave } from './pixels.ts';
import { LINE, apart, fit, fitBytes, width } from './type.ts';

export interface TextBox { kind: 'text'; id: number; name: string; x: number; y: number; w: number; h: number; z?: number; text: string; bright?: number; border?: number; borderColor?: number; radius?: number; pad?: number; capture?: boolean }
export interface ListBox { kind: 'list'; id: number; name: string; x: number; y: number; w: number; h: number; z?: number; items: string[]; itemWidth: number; capture: true }
export interface ImageBox { kind: 'image'; id: number; name: string; x: number; y: number; w: number; h: number; z?: number; image?: Gray }
export type Box = TextBox | ListBox | ImageBox;
export type Menu = { id: number; name: string }[];
/** `layout`: two pages with the same one differ only in texts and pictures. */
export interface Page { layout: string; boxes: Box[]; menu?: Menu }

export const SCREEN = { w: 576, h: 288 } as const;
/** The text begins here, and is this wide. Its box is a little wider: the glasses may measure a hair differently. */
export const LEFT = 12, WIDE = 536, LINES = 10;
/** Beside a picture. */
export const NARROW = 260;

/** Ten lines of Cyrillic are more bytes than one text may have: they are in two, five lines each. */
const TOP = 4, HALF = 5, STATUS = TOP + (LINES - 1) * LINE;
/** Where the four pictures of the page lie. What is drawn outside of them does not show. */
const PLACES = [
  { id: 1, name: 'right-top', x: 288, y: 0, w: 288, h: 144 },
  { id: 2, name: 'right-end', x: 288, y: 144, w: 288, h: 100 },
  { id: 3, name: 'left', x: 0, y: 36, w: 288, h: 144 },
  { id: 4, name: 'bar', x: 0, y: 244, w: 288, h: 36 },
] as const;
/** For a picture beside the text. */
export const SIDE = { x: 288, y: 0, w: 288, h: 244 } as const;

/** What stands at the left of the last line. */
export type Bar = { kind: 'face'; face: Face } | { kind: 'voice'; levels: readonly number[]; seconds: number } | { kind: 'time'; seconds: number } | { kind: 'none' };

export interface Talk {
  /** Lines that are broken already: ten, or nine when there is something in the last one. */
  text: string;
  /** Is there more above and below? */
  up?: boolean;
  down?: boolean;
  bright?: number;
  bar?: Bar;
  /** The last line: beside the bar, and at its right end. */
  status?: string;
  right?: string;
  /** Whatever else is drawn, on the whole screen. */
  art?: (g: Gray) => void;
  menu?: Menu;
}

const CELL = 4;
const barWide = (b: Bar): number => (b.kind === 'voice' ? 272 : b.kind === 'face' ? 12 * CELL + 16 : b.kind === 'time' ? 84 : 0);

export function talk(t: Talk): Page {
  const b = t.bar ?? { kind: 'none' }, from = barWide(b), pad = Math.round(from / width(' ')), line = apart(t.status ?? '', t.right ?? '', WIDE - pad * width(' '));
  const g = gray(SCREEN.w, SCREEN.h), all = t.text.split('\n').slice(0, LINES);
  t.art?.(g);
  if (b.kind === 'face') mark(g, LEFT, 246, CELL, b.face);
  if (b.kind === 'voice') { wave(g, b.levels, LEFT, 245, 176, 34, 2, 2); large(g, clock(b.seconds), LEFT + 188, 252, 3); }
  if (b.kind === 'time') large(g, clock(b.seconds), LEFT, 252, 3);
  return {
    layout: 'talk',
    menu: t.menu,
    boxes: [
      ...PLACES.map((p): ImageBox => ({ kind: 'image', ...p, z: p.id, image: cut(g, p.x, p.y, p.w, p.h) })),
      { kind: 'text', id: 5, name: 'main', x: LEFT, y: TOP, w: WIDE + 4, h: HALF * LINE + 4, z: 5, text: all.slice(0, HALF).join('\n') || ' ', bright: t.bright ?? 4, capture: true },
      { kind: 'text', id: 8, name: 'more', x: LEFT, y: TOP + HALF * LINE, w: WIDE + 4, h: HALF * LINE + 4, z: 7, text: all.slice(HALF).join('\n') || ' ', bright: t.bright ?? 4 },
      { kind: 'text', id: 9, name: 'edge', x: LEFT + WIDE + 6, y: TOP, w: SCREEN.w - LEFT - WIDE - 6, h: LINES * LINE + 4, z: 8, text: t.up || t.down ? `${t.up ? '↑' : ' '}${'\n'.repeat(LINES - 1)}${t.down ? '↓' : ' '}` : ' ', bright: 2 },
      { kind: 'text', id: 6, name: 'status', x: LEFT, y: STATUS, w: WIDE + 4, h: LINE + 4, z: 6, text: line ? ' '.repeat(pad) + line : ' ', bright: 2 },
    ],
  };
}

/** The prompt as a sign, and after it the cursor, or the voice. */
export const sign = (after: 'cursor' | 'nothing' | readonly number[]) => (g: Gray): void => {
  stamp(g, PROMPT, LEFT, 48, 20, 15, 2);
  if (after === 'cursor') stamp(g, ['###'], LEFT + 100, 128, 20, 15, 2);
  else if (after !== 'nothing') wave(g, after, LEFT + 92, 43, 172, 108, 6, 4);
};
export const keySign = (g: Gray): void => stamp(g, KEY, LEFT, 54, 16, 15, 2);

/** An answer that is a number, readable at a glance; the words stand under it. False when it is too long for that. */
export function numberSign(s: string): ((g: Gray) => void) | null {
  const cell = Math.min(16, Math.floor(WIDE / largeWidth(s)));
  // Wider than the left half, it reaches over both upper pictures: they share the lines from 36 to 144.
  return cell < 5 ? null : (g) => large(g, s, LEFT, 36, Math.min(cell, 15));
}
/** The line on which the words under a sign begin. */
export const UNDER = 6;

export const beside = (p: Gray) => (g: Gray): void => paste(g, p, SIDE.x + ((SIDE.w - p.w) >> 1), SIDE.y + ((SIDE.h - p.h) >> 1));

const ROW = 40;
/** A question or a name over a list. The glasses move the focus by themselves; a list cannot change without a new page. */
export function list(title: string, items: readonly string[], o: { bright?: number; lines?: number; menu?: Menu } = {}): Page {
  const head = title ? title.split('\n').slice(0, o.lines ?? 4) : [], y = head.length ? TOP + head.length * LINE + 11 : 4;
  const shown = items.slice(0, 20).map((s) => fitBytes(fit(s, WIDE - 24), 63));
  return {
    layout: `list ${head.length} ${shown.join('\n')}`,
    menu: o.menu,
    boxes: [
      ...(head.length ? [{ kind: 'text', id: 5, name: 'title', x: LEFT, y: TOP, w: SCREEN.w - LEFT - 6, h: head.length * LINE + 4, text: head.join('\n'), bright: o.bright ?? 2 } as TextBox] : []),
      { kind: 'list', id: 7, name: 'list', x: LEFT - 12, y, w: SCREEN.w - LEFT, h: Math.min(SCREEN.h - y, shown.length * ROW), items: shown, itemWidth: 0, capture: true },
    ],
  };
}

/** Writing with the ring: what is written at the left, the rows at the right, as many as the screen is high. */
export function keys(text: string, rows: readonly string[], menu?: Menu): Page {
  return {
    layout: `keys ${rows.join('\n')}`,
    menu,
    boxes: [
      { kind: 'text', id: 5, name: 'main', x: LEFT, y: TOP, w: 284, h: SCREEN.h - TOP - 2, text: text || ' ', bright: 4 },
      { kind: 'list', id: 7, name: 'list', x: 306, y: 4, w: 266, h: 280, items: rows.map((r) => fitBytes(r, 63)), itemWidth: 0, capture: true },
    ],
  };
}

/** A picture over the whole screen, in four parts. */
export function whole(from: Gray, menu?: Menu, right = ''): Page {
  const g = { ...from, px: from.px.slice() }, note = right ? apart('', right, WIDE) : ' ';
  // Where the page is told, the picture makes room: words on light cannot be read.
  if (right) { const w = width(right) + 22, x = LEFT + width(note) - w + 10, y = STATUS + 5, hole = round({ w, h: 30, px: new Uint8Array(w * 30).fill(1) }, 10); hole.px.forEach((v, i) => { if (v) g.px[(y + Math.floor(i / w)) * g.w + x + (i % w)] = 0; }); }
  const tile = (id: number, x: number, y: number): ImageBox => ({ kind: 'image', id, name: `part-${id}`, x, y, w: 288, h: 144, z: id + 1, image: cut(g, x, y, 288, 144) });
  return { layout: 'whole', menu, boxes: [{ kind: 'text', id: 5, name: 'main', x: 0, y: 0, w: 576, h: 288, z: 1, text: ' ', capture: true }, tile(1, 0, 0), tile(2, 288, 0), tile(3, 0, 144), tile(4, 288, 144), { kind: 'text', id: 6, name: 'status', x: LEFT, y: STATUS + 8, w: SCREEN.w - LEFT - 6, h: LINE + 4, z: 9, text: note, bright: 4 }] };
}

/** Corners as the apps have them, so that a photo is not a box. */
export function round(g: Gray, r = 14): Gray {
  for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) {
    const dx = Math.max(r - x - 0.5, x + 0.5 - (g.w - r), 0), dy = Math.max(r - y - 0.5, y + 0.5 - (g.h - r), 0);
    if (Math.hypot(dx, dy) > r) fill(g, x, y, 1, 1, 0);
  }
  return g;
}
