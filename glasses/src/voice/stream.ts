// Listening without an end, for the prompter. The sound is cut where somebody pauses, and each piece is a recording of its own, so
// every service that writes down speech can do it. While nobody speaks nothing is sent, and nothing is paid.
//
// `lazy`: nothing is sent at all until it is wanted. The phone remembers the last minute and a half of speech, and catchUp() has it
// written down in one go: so a question that was missed need not be asked again, and hours of listening cost nothing.
import type { Settings } from '../core/settings.ts';
import { Ear, RATE, join } from './ear.ts';
import type { Microphone } from './listening.ts';
import { invented } from './meant.ts';
import { type Scribe, scribe } from './scribes.ts';

export type Who = 'me' | 'them' | '';
/** What came shortly before a voice belongs to it; a pause this long may be the end of a sentence, and this long is one; and nobody
 *  waits longer than this for the first words of a speech. In ms. */
const BEFORE = 500, PAUSE = 350, END = 800, LONG = 14_000, LONGEST = 25_000, TURN = 300, REMEMBERS = 90_000, OLD = 240_000;
const msOf = (bytes: number): number => (bytes / (RATE * 2)) * 1000;

export class Stream {
  readonly ear = new Ear();
  /** What is being said right now. */
  words = '';
  onWords: () => void = () => {};
  /** Perhaps the end of a sentence: what was heard of it up to now. */
  onPause: (words: string, who: Who, piece: number) => void = () => {};
  onSaid: (words: string, who: Who, piece: number) => void = () => {};
  onTrouble: (e: Error | null) => void = () => {};
  #mic: Microphone; #settings: () => Settings;
  #before: Uint8Array[] = []; #now: { scribe: Scribe | null; parts: Uint8Array[]; bytes: number; me: number; them: number; words: string; paused: string; piece: number; side: Who; /** The last pieces of sound that came from the other side. */ turned: number } | null = null;
  /** Which piece is spoken now, or was the last. */
  piece = 0;
  #order: Promise<void> = Promise.resolve(); #last = Date.now(); #watch = 0; #over = false;

  readonly lazy: boolean;
  #kept: { pcm: Uint8Array; who: Who; piece: number; at: number }[] = [];
  /** Seconds of sound that went to the service up to now. */
  sent = 0;

  constructor(mic: Microphone, settings: () => Settings, lazy = false) { [this.#mic, this.#settings, this.lazy] = [mic, settings, lazy]; }
  /** What is remembered and not written down yet, in seconds. */
  get waits(): number { return msOf(this.#kept.reduce((k, p) => k + p.pcm.length, 0) + (this.lazy ? (this.#now?.bytes ?? 0) : 0)) / 1000; }
  /** Writes down what is remembered, up to this moment. */
  async catchUp(): Promise<void> {
    if (this.#now) this.#end();
    this.#forget();
    const l = this.#kept.splice(0);
    if (!l.length) return;
    const gap = new Uint8Array((RATE * 2) / 5), pcm = join(l.flatMap((p) => [p.pcm, gap])), last = l[l.length - 1]!;
    try {
      const text = await scribe(this.#settings(), () => {}).whole(pcm);
      this.sent += msOf(pcm.length) / 1000;
      if (this.#over) return;
      this.onTrouble(null);
      if (text && !invented(text)) this.onSaid(text, l.every((p) => p.who === last.who) ? last.who : '', last.piece);
    } catch (e) { if (this.#over) return; this.#kept.unshift(...l); this.onTrouble(e as Error); }
  }
  #forget(): void { const now = Date.now(); while (this.#kept.length && (now - this.#kept[0]!.at > OLD || (this.#kept.length > 1 && msOf(this.#kept.reduce((k, p) => k + p.pcm.length, 0)) > REMEMBERS))) this.#kept.shift(); }
  start(): void {
    const open = () => this.#mic.start(this.#settings().voice.mic, (pcm, who) => this.#take(pcm, who));
    void open();
    // The microphone can go off without a word: after a lock, or when the glasses were away.
    this.#watch = setInterval(() => { if (Date.now() - this.#last > 4000) { this.#last = Date.now(); void this.#mic.again(); } }, 1000) as unknown as number;
  }
  stop(): void { this.#over = true; clearInterval(this.#watch); void this.#mic.stop(); this.#now?.scribe?.cancel(); this.#now = null; this.#kept = []; }

  #take(pcm: Uint8Array, who: Who): void {
    if (this.#over || !pcm.length) return;
    this.#last = Date.now();
    this.ear.take(pcm);
    const quiet = this.ear.heard ? this.ear.quiet : Infinity, n = this.#now;
    if (!n) {
      this.#before.push(pcm);
      let size = this.#before.reduce((k, p) => k + p.length, 0);
      while (this.#before.length > 1 && size - this.#before[0]!.length > (BEFORE * RATE * 2) / 1000) size -= this.#before.shift()!.length;
      if (quiet < 100) this.#begin(who);
      return;
    }
    n.parts.push(pcm);
    n.bytes += pcm.length;
    if (who === 'me') n.me++; else if (who === 'them') n.them++;
    n.side ||= who;
    n.turned = who && who !== n.side ? n.turned + 1 : who ? 0 : n.turned && n.turned + 1;
    // Somebody else has begun to speak, without a pause: that is a piece of its own.
    if (n.turned && msOf(n.parts.slice(-n.turned).reduce((k, p) => k + p.length, 0)) >= TURN) {
      this.#before = n.parts.splice(-n.turned);
      if (who === 'me') n.me -= n.turned; else n.them -= n.turned;
      this.#end();
      this.#begin(who);
      return;
    }
    n.scribe?.take(pcm);
    const ms = msOf(n.bytes);
    if (quiet >= END || (ms > LONG && quiet >= 200) || ms > LONGEST) { this.#end(); return; }
    if (quiet >= PAUSE && n.words && n.paused !== n.words) { n.paused = n.words; this.onPause(n.words, speaker(n), n.piece); }
  }
  #begin(who: Who): void {
    let s: Scribe | null = null;
    if (!this.lazy) try { s = scribe(this.#settings(), (w) => { if (this.#now !== n) return; n.words = this.words = w; this.onWords(); }); } catch (e) { this.stop(); this.onTrouble(e as Error); return; }
    const n = (this.#now = { scribe: s, parts: this.#before, bytes: this.#before.reduce((k, p) => k + p.length, 0), me: who === 'me' ? 1 : 0, them: who === 'them' ? 1 : 0, words: '', paused: '', piece: ++this.piece, side: who, turned: 0 });
    this.#before = [];
    if (!s) return;
    for (const p of n.parts) s.take(p);
    s.begin();
  }
  #end(): void {
    const n = this.#now!;
    this.#now = null;
    if (!n.scribe) { const all = join(n.parts), idle = Math.max(0, Math.min(this.ear.quiet, END) - 200) * (RATE / 1000) * 2; this.#kept.push({ pcm: all.subarray(0, Math.max(3200, all.length - idle)), who: speaker(n), piece: n.piece, at: Date.now() }); this.#forget(); this.onWords(); return; }
    this.sent += msOf(n.bytes) / 1000;
    const text = n.scribe.finish(join(n.parts)), who = speaker(n);
    // In the order in which it was said, however long each of them takes.
    this.#order = this.#order.then(() => text).then((w) => { if (this.#over) return; this.onTrouble(null); if (!this.#now?.words) this.words = ''; if (w && !invented(w)) this.onSaid(w, who, n.piece); }, (e: Error) => { if (!this.#over) this.onTrouble(e); });
  }
}
/** The Even app says for each piece of sound who it came from, as far as it can tell. */
const speaker = (n: { me: number; them: number }): Who => (n.me > n.them * 1.5 ? 'me' : n.them > n.me * 1.5 ? 'them' : '');
