// Writing without a word, with the ring: five groups of letters in a list, one tap for each letter, and a dictionary that finds
// the word. The glasses move the focus of a list by themselves, at once; the phone only hears the tap. Why it is laid out like
// this, with the numbers, stands in docs/GLASSES.md; test/silent/count.mjs counts them.

export type Row = { kind: 'letters'; letters: string } | { kind: 'other' | 'finish' | 'space' | 'erase' | 'send' | 'digits' | 'spell' | 'words' | 'english' } | { kind: 'sign'; sign: string };

/** The groups, and after which of them the space stands. */
const LATIN: [string[], number] = [['abcd', 'efghij', 'klmnop', 'qrstu', 'vwxyz'], 4];
export const GROUPS: Record<string, [string[], number]> = {
  ru: [['абвгдеёж', 'зийклм', 'нопрст', 'уфхцч', 'шщъыьэюя'], 3], uk: [['абвгґдеє', 'жзиіїйкл', 'мнопрст', 'уфхцч', 'шщьюя'], 3],
  ko: [['ㄱㄲㄴㄷㄸ', 'ㄹㅁㅂㅃㅅㅆ', 'ㅇㅈㅉㅊㅋㅌㅍㅎ', 'ㅏㅐㅑㅒㅓㅔㅕㅖ', 'ㅗㅛㅜㅠㅡㅣ'], 3],
};
export const groupsOf = (l: string): [string[], number] => GROUPS[l] ?? LATIN;

const FIRST = [...'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ'], MIDDLE = 'ㅏ ㅐ ㅑ ㅒ ㅓ ㅔ ㅕ ㅖ ㅗ ㅗㅏ ㅗㅐ ㅗㅣ ㅛ ㅜ ㅜㅓ ㅜㅔ ㅜㅣ ㅠ ㅡ ㅡㅣ ㅣ'.split(' '), LAST = ['', ...'ㄱ ㄲ ㄱㅅ ㄴ ㄴㅈ ㄴㅎ ㄷ ㄹ ㄹㄱ ㄹㅁ ㄹㅂ ㄹㅅ ㄹㅌ ㄹㅍ ㄹㅎ ㅁ ㅂ ㅂㅅ ㅅ ㅆ ㅇ ㅈ ㅊ ㅋ ㅌ ㅍ ㅎ'.split(' ')];
/** A word as the letters one would tap: without accents, Korean syllables in their parts. */
export function lettersOf(word: string, l: string): string {
  if (l === 'ko') return [...word].map((c) => { const n = c.charCodeAt(0) - 0xac00; return n < 0 || n > 11171 ? '' : FIRST[Math.floor(n / 588)] + MIDDLE[Math.floor((n % 588) / 28)] + LAST[n % 28]; }).join('');
  const w = word.toLowerCase();
  if (l === 'ru' || l === 'uk') return w.replace(/[^а-яёґєії]/g, '');
  return w.replace(/ß/g, 'ss').replace(/ł/g, 'l').replace(/ı/g, 'i').replace(/ø/g, 'o').replace(/æ/g, 'ae').replace(/œ/g, 'oe').normalize('NFD').replace(/[^a-z]/g, '');
}

export class Dictionary {
  readonly language: string;
  #words: { word: string; key: string }[] = [];
  #exact = new Map<string, string[]>();
  /** One word on a line, the frequent ones first; for Chinese and Japanese with its sound behind it. */
  constructor(language: string, source: string) {
    this.language = language;
    const of = new Map<string, number>();
    groupsOf(language)[0].forEach((g, i) => { for (const c of g) of.set(c, i); });
    for (const line of source.split('\n')) {
      const [word, sound] = line.split(' '), l = sound ?? lettersOf(word, language), key = [...l].map((c) => of.get(c) ?? '').join('');
      if (!key) continue;
      this.#words.push({ word, key });
      const e = this.#exact.get(key);
      if (!e) this.#exact.set(key, [word]); else if (!e.includes(word)) e.push(word);
    }
  }
  exact(key: string): readonly string[] { return this.#exact.get(key) ?? []; }
  /** Longer words that begin like this. */
  longer(key: string, most: number): string[] {
    const out: string[] = [];
    if (key) for (const w of this.#words) if (w.key.length > key.length && w.key.startsWith(key) && !out.includes(w.word) && out.push(w.word) === most) break;
    return out;
  }
}

interface Written { text: string; /** What else the same taps could mean. */ others: string[]; glued?: boolean }
export type Mode = 'words' | 'digits' | 'spell' | 'letter';

export class Board {
  mode: Mode = 'words';
  #d: Dictionary; #written: Written[] = []; #key = ''; #pick = 0; #spelled = ''; #open = '';
  constructor(d: Dictionary) { this.#d = d; }
  /** Chinese and Japanese have no spaces between words. */
  get #joined(): boolean { return this.#d.language === 'zh' || this.#d.language === 'ja'; }

  rows(): Row[] {
    const [groups, at] = groupsOf(this.#d.language), l = groups.map((letters): Row => ({ kind: 'letters', letters }));
    switch (this.mode) {
      case 'words': return [{ kind: 'other' }, { kind: 'finish' }, ...l.slice(0, at), { kind: 'space' }, ...l.slice(at), { kind: 'erase' }, { kind: 'send' }, { kind: 'digits' }, { kind: 'spell' }];
      case 'digits': return [...['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '?', '.', ',', '-'].map((sign): Row => ({ kind: 'sign', sign })), { kind: 'space' }, { kind: 'erase' }, { kind: 'words' }, { kind: 'send' }, { kind: 'english' }];
      case 'spell': return [...l.slice(0, at), { kind: 'space' }, ...l.slice(at), { kind: 'erase' }, { kind: 'words' }, { kind: 'send' }];
      case 'letter': return [...this.#open].map((sign): Row => ({ kind: 'sign', sign }));
    }
  }
  #guesses(): string[] { return this.#key ? [...this.#d.exact(this.#key), ...this.#d.longer(this.#key, 6)] : []; }
  #commit(word: string, others: string[]): void { this.#written.push({ text: word, others }); [this.#key, this.#pick] = ['', 0]; }

  /** True when the rows are others now. 'send' and 'english' are for whoever holds the board. */
  tap(r: Row): boolean {
    const mode = this.mode, g = this.#guesses(), now = g[this.#pick % Math.max(1, g.length)];
    switch (r.kind) {
      case 'letters':
        if (mode === 'spell') { this.#open = r.letters; this.mode = 'letter'; return true; }
        this.#key += String(groupsOf(this.#d.language)[0].indexOf(r.letters));
        this.#pick = 0;
        break;
      case 'sign':
        if (mode === 'letter') { this.#spelled += r.sign; this.mode = 'spell'; return true; }
        this.#settle();
        { const last = this.#written[this.#written.length - 1]; if (last && (/^\d+$/.test(last.text) && /[\d.,-]/.test(r.sign) || /[?.,]/.test(r.sign))) { last.text += r.sign; last.others = []; } else this.#written.push({ text: r.sign, others: [] }); }
        break;
      case 'other': if (g.length > 1) this.#pick = (this.#pick + 1) % g.length; else this.#change(); break;
      case 'finish': { const l = this.#d.longer(this.#key, 1)[0]; if (l) this.#commit(l, this.#d.longer(this.#key, 4).filter((w) => w !== l)); else if (now) this.#commit(now, g.filter((w) => w !== now).slice(0, 4)); break; }
      case 'space': this.#settle(); if (mode === 'digits') { const last = this.#written[this.#written.length - 1]; if (last && /\d$/.test(last.text)) this.#written.push({ text: '', others: [], glued: true }); } break;
      case 'erase':
        if (this.#spelled) this.#spelled = this.#spelled.slice(0, -1); else if (this.#key) [this.#key, this.#pick] = [this.#key.slice(0, -1), 0]; else { while (this.#written.length && !this.#written[this.#written.length - 1].text) this.#written.pop(); const last = this.#written[this.#written.length - 1]; if (last && /^[\d?.,-]+$/.test(last.text) && last.text.length > 1) last.text = last.text.slice(0, -1); else this.#written.pop(); }
        break;
      case 'digits': this.#settle(); this.mode = 'digits'; break;
      case 'spell': this.#settle(); this.mode = 'spell'; break;
      case 'words': this.#settle(); this.mode = 'words'; break;
      default:
    }
    return this.mode !== mode;
  }
  /** What is being written becomes a word. */
  #settle(): void {
    if (this.#spelled) { this.#written.push({ text: this.#spelled, others: [] }); this.#spelled = ''; return; }
    const g = this.#guesses(), now = g[this.#pick % Math.max(1, g.length)];
    if (now) this.#commit(now, g.filter((w) => w !== now).slice(0, 4)); else [this.#key, this.#pick] = ['', 0];
  }
  /** The last word can still become another one. */
  #change(): void { const w = this.#written[this.#written.length - 1]; if (w?.others.length) { const n = w.others.shift()!; w.others.push(w.text); w.text = n; } }

  #join(w: readonly Written[]): string {
    let s = '';
    for (const x of w) { if (!x.text) continue; const space = s && !/['’]$/.test(s) && !(this.#joined && !/\d$/.test(s) && !/^\d/.test(x.text)); s += (space ? ' ' : '') + x.text; }
    return s;
  }
  get text(): string { return this.#join(this.#written); }
  /** With the word that is being written; `other` and `longer`: what those two rows would make of it. */
  now(): { text: string; open: string; other: string; longer: string } {
    const g = this.#guesses(), at = this.#pick % Math.max(1, g.length), open = this.#spelled || g[at] || (this.#key ? '…' : ''), long = this.#d.longer(this.#key, 2).find((w) => w !== open) ?? '';
    return { text: this.text, open, other: g.length > 1 ? g[(at + 1) % g.length] : !this.#key && !this.#spelled ? (this.#written[this.#written.length - 1]?.others[0] ?? '') : '', longer: long };
  }
  /** Everything, and what the model should know about it. */
  done(): { text: string; hint: string } {
    this.#settle();
    const unsure = this.#written.filter((w) => w.others.length).map((w) => `${w.text} (${w.others.slice(0, 3).join(', ')})`);
    return { text: this.text, hint: unsure.length ? `(Typed with few keys: a dictionary guessed the words. What the same keys could mean as well: ${unsure.slice(0, 12).join('; ')}.)` : '' };
  }
}

const LISTS = import.meta.glob<string>('./words/*.txt', { query: '?raw', import: 'default' });
const loaded = new Map<string, Promise<Dictionary>>();
export function dictionary(l: string): Promise<Dictionary> {
  const id = LISTS[`./words/${l}.txt`] ? l : 'en';
  let d = loaded.get(id);
  if (!d) loaded.set(id, (d = LISTS[`./words/${id}.txt`]().then((s) => new Dictionary(id, s))));
  return d;
}
