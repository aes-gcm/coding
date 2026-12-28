// Listening without an end, for the prompter. The sound is cut where somebody pauses, and each piece is a recording of its own, so
// every service that writes down speech can do it. While nobody speaks nothing is sent, and nothing is paid.
import type { Settings } from '../core/settings.ts';
import { Ear, RATE, join } from './ear.ts';
import type { Microphone } from './listening.ts';
import { type Scribe, scribe } from './scribes.ts';

export type Who = 'me' | 'them' | '';
/** What came shortly before a voice belongs to it; a pause this long may be the end of a sentence, and this long is one; and nobody
 *  waits longer than this for the first words of a speech. In ms. */
const BEFORE = 500, PAUSE = 350, END = 800, LONG = 14_000, LONGEST = 25_000, TURN = 300;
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
  #before: Uint8Array[] = []; #now: { scribe: Scribe; parts: Uint8Array[]; bytes: number; me: number; them: number; words: string; paused: string; piece: number; side: Who; /** The last pieces of sound that came from the other side. */ turned: number } | null = null;
  /** Which piece is spoken now, or was the last. */
  piece = 0;
  #order: Promise<void> = Promise.resolve(); #last = Date.now(); #watch = 0; #over = false;

  constructor(mic: Microphone, settings: () => Settings) { [this.#mic, this.#settings] = [mic, settings]; }
  start(): void {
    const open = () => this.#mic.start(this.#settings().voice.mic, (pcm, who) => this.#take(pcm, who));
    void open();
    // The microphone can go off without a word: after a lock, or when the glasses were away.
    this.#watch = setInterval(() => { if (Date.now() - this.#last > 4000) { this.#last = Date.now(); void this.#mic.again(); } }, 1000) as unknown as number;
  }
  stop(): void { this.#over = true; clearInterval(this.#watch); void this.#mic.stop(); this.#now?.scribe.cancel(); this.#now = null; }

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
    n.scribe.take(pcm);
    const ms = msOf(n.bytes);
    if (quiet >= END || (ms > LONG && quiet >= 200) || ms > LONGEST) { this.#end(); return; }
    if (quiet >= PAUSE && n.words && n.paused !== n.words) { n.paused = n.words; this.onPause(n.words, speaker(n), n.piece); }
  }
  #begin(who: Who): void {
    let s: Scribe;
    try { s = scribe(this.#settings(), (w) => { if (this.#now !== n) return; n.words = this.words = w; this.onWords(); }); } catch (e) { this.stop(); this.onTrouble(e as Error); return; }
    const n = (this.#now = { scribe: s, parts: this.#before, bytes: this.#before.reduce((k, p) => k + p.length, 0), me: who === 'me' ? 1 : 0, them: who === 'them' ? 1 : 0, words: '', paused: '', piece: ++this.piece, side: who, turned: 0 });
    this.#before = [];
    for (const p of n.parts) s.take(p);
    s.begin();
  }
  #end(): void {
    const n = this.#now!;
    this.#now = null;
    const text = n.scribe.finish(join(n.parts)), who = speaker(n);
    // In the order in which it was said, however long each of them takes.
    this.#order = this.#order.then(() => text).then((w) => { if (this.#over) return; this.onTrouble(null); if (!this.#now?.words) this.words = ''; if (w) this.onSaid(w, who, n.piece); }, (e: Error) => { if (!this.#over) this.onTrouble(e); });
  }
}
/** The Even app says for each piece of sound who it came from, as far as it can tell. */
const speaker = (n: { me: number; them: number }): Who => (n.me > n.them * 1.5 ? 'me' : n.them > n.me * 1.5 ? 'them' : '');
