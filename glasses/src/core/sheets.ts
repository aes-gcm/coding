// What the prompter leans on: a text that the user has put in on the phone, for one meeting or talk. Only what fits the moment goes
// to the model when the text is long: a short request is a quick one.
import type { Store } from './store.ts';
import { newId } from './chats.ts';

export interface Sheet { id: string; name: string; /** Who takes part, and what help is wanted. */ how: string; text: string; /** By itself, or only when asked. */ auto: boolean }
/** More than this no phone likes to keep under one name. */
export const MOST = 400_000;

export class Sheets {
  #store: Store;
  list: Sheet[] = [];
  constructor(store: Store) { this.#store = store; }
  async load(): Promise<void> {
    const ids = await this.#store.read<string[]>('sheets'), out: Sheet[] = [];
    for (const id of Array.isArray(ids) ? ids : []) { const s = await this.#store.read<Sheet>(`sheet.${id}`); if (s) out.push({ id: String(id), name: String(s.name ?? ''), how: String(s.how ?? ''), text: String(s.text ?? ''), auto: s.auto !== false }); }
    this.list = out;
  }
  add(): Sheet { const s: Sheet = { id: newId(), name: '', how: '', text: '', auto: true }; this.list.push(s); return s; }
  save(s: Sheet): void { s.text = s.text.slice(0, MOST); void this.#store.write(`sheet.${s.id}`, s); void this.#store.write('sheets', this.list.map((x) => x.id)); }
  remove(id: string): void { this.list = this.list.filter((x) => x.id !== id); void this.#store.write('sheets', this.list.map((x) => x.id)); void this.#store.remove(`sheet.${id}`); }
}

/** The beginnings of words: "delivery" finds "deliveries", "доставка" finds "доставку". */
const stems = (s: string): string[] => (s.toLowerCase().replace(/ё/g, 'е').match(/[\p{L}\p{N}]+/gu) ?? []).flatMap((w) => (/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(w) ? (w.length < 3 ? [w] : Array.from({ length: w.length - 1 }, (_, i) => w.slice(i, i + 2))) : w.length > 2 || /\d/.test(w) ? [w.slice(0, 5)] : []));

/** Finds the places of a long text that belong to what is being said. */
export class Finder {
  #parts: { text: string; has: Map<string, number> }[] = []; #in = new Map<string, number>();
  constructor(text: string, size = 700) {
    let now = '';
    const push = () => { if (now.trim()) { const has = new Map<string, number>(); for (const w of stems(now)) has.set(w, (has.get(w) ?? 0) + 1); for (const w of has.keys()) this.#in.set(w, (this.#in.get(w) ?? 0) + 1); this.#parts.push({ text: now.trim(), has }); } now = ''; };
    for (const p of text.split(/\n+/)) for (const s of p.length > size ? p.match(/[^.!?。！？]+[.!?。！？]*\s*/g) ?? [p] : [`${p}\n`]) { if (now.length + s.length > size) push(); now += s; }
    push();
  }
  /** `query`: what was said, the latest last; it counts most. Comes back in the order of the text. */
  find(query: string, most = 9000): string {
    const words = stems(query), weigh = new Map<string, number>();
    words.forEach((w, i) => weigh.set(w, Math.max(weigh.get(w) ?? 0, 0.3 + (0.7 * (i + 1)) / words.length)));
    const n = this.#parts.length, score = this.#parts.map((p, i) => { let s = 0; for (const [w, k] of weigh) { const f = p.has.get(w); if (f) s += k * Math.log(1 + n / this.#in.get(w)!) * (f / (f + 1.2)); } return { i, s }; }).filter((x) => x.s > 0).sort((a, b) => b.s - a.s);
    const take = new Set<number>();
    let size = 0;
    for (const { i } of score) { if (size + this.#parts[i]!.text.length > most) break; take.add(i); size += this.#parts[i]!.text.length; }
    return [...take].sort((a, b) => a - b).map((i) => this.#parts[i]!.text).join('\n…\n');
  }
}
