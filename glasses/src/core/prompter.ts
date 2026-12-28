// The prompter: hears a conversation, and shows by itself what the user could say or needs to know. No question is typed or spoken,
// nothing is turned; a hint is made for one look. Speed counts more than anything: it asks the model at the first pause, before the
// sentence is surely over, without thoughts and tools, and takes the question back when more is said.
import { ask } from '../providers/ask.ts';
import { t } from '../words/index.ts';
import type { Microphone } from '../voice/listening.ts';
import { Stream, type Who } from '../voice/stream.ts';
import { isAbort } from './http.ts';
import { known } from './services.ts';
import { type Settings, keyOf } from './settings.ts';
import { Finder, type Sheet } from './sheets.ts';

/** A text up to this size goes along whole; services keep it, so it is quick from the second time on. */
const WHOLE = 24_000, HEARD = 2600;
/** As long a hint stays at least, unless one asks for another. */
const STAYS = 2500;
export interface Hint { text: string; /** How much had been said then. */ after: number }

export function system(s: Settings, sheet: Sheet): string {
  return [
    'You are a prompter in the user\'s smart glasses. You hear a conversation that is going on right now, written down by a machine: words may be wrong, and it is not always sure who spoke ([me] is the user, [them] somebody else, [?] unknown). The user reads what you write at a glance, while talking.',
    'Write exactly one of these two:\n1. A single "-" when no hint is needed: nothing was asked, it is small talk, the user is doing well, or what shows on the glasses still fits.\n2. The hint: what the user can say now, or the fact that is needed now. The first line is the heart of it, at most 8 words, ready to be said aloud. Then, only if it helps, up to 3 short lines with figures, names or arguments. At most 220 characters altogether.',
    'Take facts from the material first. What is not in it you may take from what you know; put "?" behind what you are not sure of, and never make up figures or names. The language is that of the conversation. No introduction, no Markdown, no quotation marks.',
    sheet.how.trim() ? `What it is about, from the user:\n${sheet.how.trim()}` : '',
    s.memory.length && !s.tools.off.includes('memory') ? `About the user:\n${s.memory.map((m) => `- ${m.text}`).join('\n')}` : '',
    sheet.text.trim() && sheet.text.length <= WHOLE ? `The material:\n${sheet.text.trim()}` : '',
  ].filter(Boolean).join('\n\n');
}
const plain = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
/** Has hardly anything come since? What is written down for good differs a little from what showed while one spoke. */
export function alike(a: string, b: string): boolean {
  const x = plain(a), y = plain(b), had = new Set(x), more = y.filter((w) => !had.has(w)).length;
  return x.length > 0 && more <= Math.max(0, Math.floor(y.length * 0.15)) && Math.abs(x.length - y.length) <= Math.max(1, y.length * 0.2);
}
const tidy = (s: string): string => s.replace(/\*\*|__|`/g, '').replace(/^\s*[-–—•]\s+/, '').replace(/\n\s*\n+/g, '\n').trim();
/** A dash, and nothing else. */
const nothing = (s: string): boolean => !/[\p{L}\p{N}]/u.test(s);

export class Prompter {
  readonly sheet: Sheet;
  heard: { who: Who; text: string }[] = [];
  hints: Hint[] = [];
  /** It is written right now, and shows already. */
  writing = '';
  thinking = false;
  #deaf = ''; #dumb = '';
  /** What does not work: hearing, or the model. */
  get trouble(): string { return this.#deaf || this.#dumb; }
  readonly #stream: Stream; readonly #settings: () => Settings; readonly #tell: () => void; readonly #finder: Finder | null;
  #run: AbortController | null = null; #asked = { piece: 0, text: '' }; #again: { piece: number; text: string } | null = null; #shown = -1e9; #over = false;

  constructor(mic: Microphone, settings: () => Settings, sheet: Sheet, tell: () => void) {
    [this.sheet, this.#settings, this.#tell] = [sheet, settings, tell];
    this.#finder = sheet.text.length > WHOLE ? new Finder(sheet.text) : null;
    const s = (this.#stream = new Stream(mic, settings, !sheet.auto));
    s.onWords = tell;
    s.onPause = (text, who, piece) => { if (who !== 'me') this.#consider(piece, text); };
    s.onSaid = (text, who, piece) => { const l = this.heard[this.heard.length - 1]; if (l && l.who === who && l.text.length < 400) l.text += ` ${text}`; else this.heard.push({ who, text }); if (who !== 'me') this.#consider(piece, text); tell(); };
    s.onTrouble = (e) => { this.#deaf = e?.message ?? ''; tell(); };
  }
  start(): void { this.#stream.start(); }
  stop(): void { this.#over = true; this.#stream.stop(); this.#run?.abort(); this.#run = null; }

  /** Everything up to this moment, the newest last. */
  get words(): string { return this.#stream.words; }
  #said(): string { const now = this.#stream.words; return [...this.heard.map((h) => `[${h.who || '?'}] ${h.text}`), ...(now ? [`[…] ${now}`] : [])].join('\n').slice(-HEARD); }
  /** The end of what was said, for the last line. */
  get tail(): string { return [this.heard[this.heard.length - 1]?.text ?? '', this.#stream.words].filter(Boolean).join(' ').slice(-160); }

  /** The user wants one now. */
  force(): void {
    if (!this.#stream.lazy) { this.#now(); return; }
    if (this.#catching) return;
    [this.#catching, this.thinking] = [true, true];
    this.#tell();
    void this.#stream.catchUp().then(() => { this.#catching = false; if (this.#over) return; if (this.#deaf) { this.thinking = false; this.#tell(); } else this.#now(); });
  }
  #catching = false;
  /** Nothing is written down until it is wanted. */
  get lazy(): boolean { return this.#stream.lazy; }
  /** Seconds of speech that are remembered, and that were sent. */
  get waits(): number { return this.#stream.waits; }
  get sent(): number { return this.#stream.sent; }
  #now(): void { this.#asked = { piece: this.#stream.piece, text: this.#stream.words }; this.#ask(true); }
  /** Something was said. Is it new enough to ask about? */
  #consider(piece: number, text: string): void {
    if (!this.sheet.auto || this.#over || (plain(text).length < 2 && !/[?？]/.test(text)) || (this.#asked.piece === piece && alike(this.#asked.text, text))) return;
    // What shows already is finished first. What does not show yet was about less than is known now.
    if (this.#run && this.writing) { this.#again = { piece, text }; return; }
    this.#asked = { piece, text };
    this.#ask(false);
  }
  #ask(now: boolean): void {
    const s = this.#settings(), c = s.chosen, k = c && known(c.service);
    if (this.#over || !c || !k) return;
    this.#run?.abort();
    const run = (this.#run = new AbortController()), said = this.#said(), after = this.heard.length, shows = this.hints[this.hints.length - 1]?.text ?? '';
    [this.#again, this.writing, this.thinking] = [null, '', true];
    const places = this.#finder?.find(`${said.slice(-900)}`);
    const text = [places ? `From the material:\n${places}` : '', `The conversation up to now:\n${said || '(nothing was said yet)'}`, shows ? `On the glasses now:\n${shows}` : '', now ? 'The user asks for a hint now: do not answer with "-".' : ''].filter(Boolean).join('\n\n');
    this.#tell();
    void (async () => {
      let full = '';
      const late = setTimeout(() => run.abort(new Error('late')), 15_000);
      try {
        for await (const p of ask({ service: k, key: keyOf(s, c.service), model: c.model, system: system(s, this.sheet), turns: [{ who: 'user', text }], goes: [], tools: [], effort: 'off', search: false, servers: [], careful: true, stable: true, signal: run.signal })) {
          if (p.kind !== 'text') continue;
          full += p.text;
          if (nothing(full)) continue;
          clearTimeout(late);
          // What is being read is not taken away at once.
          const rest = now || this.writing ? 0 : STAYS - (performance.now() - this.#shown);
          if (rest > 0) await new Promise((r) => setTimeout(r, rest));
          if (this.#run !== run) return;
          this.writing = tidy(full);
          this.#tell();
        }
        if (this.#run !== run) return;
        if (!nothing(full)) { this.hints.push({ text: tidy(full), after }); this.#shown = performance.now(); }
        this.#dumb = '';
      } catch (e) { if (this.#run !== run) return; if (!isAbort(e) || run.signal.reason instanceof Error) this.#dumb = isAbort(e) ? t('tooLong') : (e as Error).message; }
      finally {
        clearTimeout(late);
        if (this.#run === run) { this.#run = null; [this.writing, this.thinking] = ['', false]; this.#tell(); if (this.#again) this.#consider(this.#again.piece, this.#again.text); }
      }
    })();
  }
}
