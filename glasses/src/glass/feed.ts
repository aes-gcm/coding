// A chat as one long sheet, the way a terminal has it: a question after a ">", the answer under it, the next question under that,
// and no empty lines, for there are only ten. A swipe moves over it. What is no text (a drawing over the whole screen, a photo with
// words beside it, a large number) lies between the lines as a stop of its own.
import type { Chat, Entry, Picture, Said } from '../core/chats.ts';
import { t } from '../words/index.ts';
import { LINES, NARROW, SIDE, UNDER, WIDE, numberSign } from './page.ts';
import { needsDrawing, plain } from './plain.ts';
import { clean, wrap } from './type.ts';

export type Stop =
  | { kind: 'beside'; text: string; photo: string }
  | { kind: 'number'; text: string; value: string }
  | { kind: 'picture'; id: string; drawn: boolean; about: string }
  | { kind: 'written'; text: string; page: number };
export type Block = { kind: 'lines'; lines: string[] } | Stop;
/** `first`: where each entry begins; nothing when it has nothing to show yet. */
export interface Feed { blocks: Block[]; first: ({ block: number; line: number } | undefined)[] }
/** What one looks at: a block, and in lines the one at the top. */
export interface Spot { block: number; top: number }

/** Lines beside a photo: the last one belongs to the status. */
const BESIDE = LINES - 1;
const tight = (s: string): string => s.replace(/\n\s*\n+/g, '\n').trim();
const latest = (p: readonly Picture[] | undefined, kind: (p: Picture) => boolean): Picture | undefined => p?.filter(kind).pop();

export const asked = (text: string, photo = false): string[] => wrap(`> ${photo ? `[${clean(t('picture'))}] ` : ''}${needsDrawing(text) ? '…' : clean(text).replace(/\s*\n\s*/g, ' ').trim()}`, WIDE);

/** `written`: how many pages of drawn writing a text has (Arabic, Hindi …); only the phone can say it. */
export function blocksOf(e: Entry, written: (text: string) => number): Block[] {
  return e.who === 'user' ? [{ kind: 'lines', lines: asked(e.text, !!e.pictures?.length) }] : answered(e, written);
}
function answered(e: Said, written: (text: string) => number): Block[] {
  const out: Block[] = [], drawing = latest(e.pictures, (p) => p.kind === 'drawn'), other = latest(e.pictures, (p) => p.kind !== 'drawn'), early = (p?: Picture): p is Picture => !!p && !p.after;
  const large = (p: Picture): Block => ({ kind: 'picture', id: p.id, drawn: p.kind === 'drawn', about: p.about });
  const source = [e.text, e.error].filter(Boolean).join('\n\n'), number = e.number && numberSign(clean(e.number.value)) ? clean(e.number.value) : undefined;
  // What was drawn is made for the whole screen, and it was asked for: it comes first. What comes while one reads, comes behind.
  if (early(drawing)) out.push(large(drawing));
  if (needsDrawing(source)) for (let i = 0; i < written(source); i++) out.push({ kind: 'written', text: source, page: i });
  else {
    const text = tight(plain([e.number ? (number ? e.number.about : `${e.number.value}: ${e.number.about}`) : '', source].filter(Boolean).join('\n\n')));
    if (number) { const l = wrap(text, WIDE), n = LINES - UNDER - 1; out.push({ kind: 'number', value: number, text: l.slice(0, n).join('\n') }); if (l.length > n) out.push({ kind: 'lines', lines: l.slice(n) }); }
    else if (early(other)) { const l = wrap(text, (n) => (n < BESIDE ? NARROW : WIDE)); out.push({ kind: 'beside', photo: other.id, text: l.slice(0, BESIDE).join('\n') }); if (l.length > BESIDE) out.push({ kind: 'lines', lines: l.slice(BESIDE) }); }
    else if (text) out.push({ kind: 'lines', lines: wrap(text, WIDE) });
  }
  if (drawing && !early(drawing)) out.push(large(drawing));
  if (other) out.push(large(other));
  return out;
}

export class Feeds {
  #had = new Map<number, { of: Entry; count: string; blocks: Block[] }>();
  #chat = '';
  /** Entries that have not changed keep their blocks. */
  of(chat: Chat, live: Said | null, written: (text: string) => number): Feed {
    if (chat.id !== this.#chat) { this.#had.clear(); this.#chat = chat.id; }
    const f: Feed = { blocks: [], first: [] };
    [...chat.entries, ...(live ? [live] : [])].forEach((e, i) => {
      const count = `${e.text.length} ${e.pictures?.length ?? 0} ${t('picture')} ${e.who === 'model' ? `${e.number?.value ?? ''} ${e.error ?? ''}` : ''} ${needsDrawing(e.text) ? written(e.text) : ''}`;
      let h = this.#had.get(i);
      if (!h || h.of !== e || h.count !== count) this.#had.set(i, (h = { of: e, count, blocks: blocksOf(e, written) }));
      f.first.push(undefined);
      for (const b of h.blocks) {
        const last = f.blocks[f.blocks.length - 1];
        let line = 0;
        if (b.kind === 'lines' && last?.kind === 'lines') { line = last.lines.length; last.lines.push(...b.lines); } else f.blocks.push(b.kind === 'lines' ? { kind: 'lines', lines: [...b.lines] } : b);
        f.first[i] ??= { block: f.blocks.length - 1, line };
      }
    });
    return f;
  }
}

const end = (b: Block | undefined, see: number): number => (b?.kind === 'lines' ? Math.max(0, b.lines.length - see) : 0);
/** A swipe: nearly a whole screen, so that one line stays to go on from. Null: there is nothing more. `see`: how many lines show. */
export function next(f: Feed, s: Spot, see: number): Spot | null {
  const last = end(f.blocks[s.block], see);
  if (s.top < last) return { block: s.block, top: Math.min(last, s.top + see - 1) };
  return s.block + 1 < f.blocks.length ? { block: s.block + 1, top: 0 } : null;
}
export function previous(f: Feed, s: Spot, see: number): Spot | null {
  if (s.top > 0) return { block: s.block, top: Math.max(0, s.top - see + 1) };
  return s.block > 0 ? { block: s.block - 1, top: end(f.blocks[s.block - 1], see) } : null;
}

/** Where one looks as long as one has not turned: the last question with its answer, and above it whatever still fits. `was`: the
 *  top line up to now. While an answer is written the lines stay where they are; when it reaches the bottom, they make room in one
 *  go, until the question is at the top. From there one turns oneself. */
export function follow(f: Feed, question: number, see: number, runs: boolean, was?: number): Spot {
  const e = f.first[f.first.length - 1], q = f.first[question];
  if (e && question < f.first.length - 1 && f.blocks[e.block]!.kind !== 'lines') return { block: e.block, top: 0 };
  const at = q ?? { block: Math.max(0, f.blocks.length - 1), line: 0 }, b = f.blocks[at.block];
  if (b?.kind !== 'lines') return { block: at.block, top: 0 };
  const n = b.lines.length, fits = Math.max(0, n - see);
  if (was === undefined) return { block: at.block, top: Math.min(at.line, runs ? Math.max(0, n + 3 - see) : fits) };
  return { block: at.block, top: Math.min(at.line, was < fits ? Math.max(was + 4, fits) : was) };
}
export const SIDE_SIZE = { w: SIDE.w - 12, h: SIDE.h - 12 } as const;
