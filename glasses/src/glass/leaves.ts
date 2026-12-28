// A chat as leaves that one turns: questions, pages of answers, pictures. Turning back goes into what was said before.
import type { Chat, Entry, Picture, Said } from '../core/chats.ts';
import type { Gray } from './gray.ts';
import { LINES, SIDE, UNDER, WIDE, numberSign } from './page.ts';
import { needsDrawing, plain, sheets } from './plain.ts';
import { clean, wrap } from './type.ts';

export type Leaf =
  | { kind: 'question'; entry: number; text: string; photo?: string }
  | { kind: 'text'; entry: number; text: string; from: number; side?: string; number?: string }
  | { kind: 'picture'; entry: number; id: string; drawn: boolean; about: string }
  | { kind: 'written'; entry: number; text: string; page: number };

const first = (p: readonly Picture[] | undefined, kind: (p: Picture) => boolean): Picture | undefined => p?.filter(kind).pop();

/** `whole`: how many pages of drawn writing a text has (Arabic, Hindi …); only the phone can say it. */
export function leavesOf(e: Entry, entry: number, written: (text: string) => number): Leaf[] {
  if (e.who === 'user') return [{ kind: 'question', entry, text: wrap(clean(e.text), WIDE).slice(0, LINES).join('\n'), photo: e.pictures?.[0]?.id }];
  return answerLeaves(e, entry, written);
}
function answerLeaves(e: Said, entry: number, written: (text: string) => number): Leaf[] {
  const out: Leaf[] = [], drawing = first(e.pictures, (p) => p.kind === 'drawn'), other = first(e.pictures, (p) => p.kind !== 'drawn'), early = (p?: Picture) => !!p && !p.after;
  const source = [e.text, e.error].filter(Boolean).join('\n\n'), number = e.number && numberSign(clean(e.number.value)) ? clean(e.number.value) : undefined;
  // What was drawn is made for the whole screen: it comes first. A photo stands beside the words, and large behind them.
  const large = (p: Picture): Leaf => ({ kind: 'picture', entry, id: p.id, drawn: p.kind === 'drawn', about: p.about });
  if (drawing && early(drawing)) out.push(large(drawing));
  if (needsDrawing(source)) { for (let i = 0; i < written(source); i++) out.push({ kind: 'written', entry, text: source, page: i }); }
  else {
    const about = e.number && !number ? `${e.number.value}: ${e.number.about}\n\n` : number ? `${e.number!.about}\n` : '', side = number || !early(other) ? undefined : other?.id;
    const text = plain(about + source), l = sheets(text, { narrow: !!side, from: number ? UNDER : 0 });
    l.forEach((s, i) => out.push({ kind: 'text', entry, text: s.text, from: s.from, ...(i === 0 && side ? { side } : {}), ...(i === 0 && number ? { number } : {}) }));
  }
  if (drawing && !early(drawing)) out.push(large(drawing));
  if (other) out.push(large(other));
  return out;
}

export class Leaves {
  #had = new Map<number, { of: Entry; count: string; leaves: Leaf[] }>();
  #chat = '';
  /** Entries that have not changed keep their leaves. */
  all(chat: Chat, live: Said | null, written: (text: string) => number): Leaf[] {
    if (chat.id !== this.#chat) { this.#had.clear(); this.#chat = chat.id; }
    const out: Leaf[] = [];
    [...chat.entries, ...(live ? [live] : [])].forEach((e, i) => {
      const count = `${e.text.length} ${e.pictures?.length ?? 0} ${e.who === 'model' ? `${e.number?.value ?? ''} ${e.error ?? ''}` : ''} ${needsDrawing(e.text) ? written(e.text) : ''}`, h = this.#had.get(i);
      if (h && h.of === e && h.count === count) { out.push(...h.leaves); return; }
      const leaves = leavesOf(e, i, written);
      this.#had.set(i, { of: e, count, leaves });
      out.push(...leaves);
    });
    return out;
  }
}
export type Shown = Map<string, Gray>;
export const SIDE_SIZE = { w: SIDE.w - 12, h: SIDE.h - 12 } as const;
