// The microphone, and one time of speaking into it. It is open only between begin and end: what is wanted and what is so are
// compared until they are the same, whatever the phone answers in between.
import { AudioInputSource, type EvenAppBridge } from '@evenrealities/even_hub_sdk';
import { Failure } from '../core/http.ts';
import type { Settings } from '../core/settings.ts';
import { t } from '../words/index.ts';
import { Ear, RATE, join } from './ear.ts';
import { type Scribe, scribe } from './scribes.ts';

export class Microphone {
  #bridge: Pick<EvenAppBridge, 'audioControl'>;
  #want: 'glasses' | 'phone' | null = null; #is: 'glasses' | 'phone' | null = null; #busy: Promise<void> | null = null;
  #to: ((pcm: Uint8Array, who: 'me' | 'them' | '') => void) | null = null;
  constructor(b: Pick<EvenAppBridge, 'audioControl'>) { this.#bridge = b; }
  get on(): boolean { return this.#is !== null || this.#want !== null; }
  start(source: 'glasses' | 'phone', to: (pcm: Uint8Array, who: 'me' | 'them' | '') => void): Promise<void> { [this.#want, this.#to] = [source, to]; return this.#settle(); }
  stop(): Promise<void> { [this.#want, this.#to] = [null, null]; return this.#settle(); }
  /** `role`: who spoke, as the Even app takes it. */
  hear(pcm: Uint8Array, role = ''): void {
    if (this.#to) this.#to(pcm, role === 'self' ? 'me' : role === 'other' ? 'them' : '');
    // Sound that nobody asked for: it was left open, by an earlier page perhaps.
    else if (!this.#want && !this.#busy) { this.#is ??= 'glasses'; void this.#settle(); }
  }
  /** Once more, when nothing is heard. */
  again(): Promise<void> { this.#is = null; return this.#settle(); }
  #settle(): Promise<void> {
    return (this.#busy ??= (async () => {
      // Without this a run that has nothing to do would end before it is noted, and be noted for ever.
      await Promise.resolve();
      try {
        for (let i = 0; this.#want !== this.#is && i < 6; i++) {
          const w = this.#want;
          let ok = false;
          try { ok = w ? await this.#bridge.audioControl(true, w === 'phone' ? AudioInputSource.Phone : AudioInputSource.Glasses) : await this.#bridge.audioControl(false); } catch { ok = false; }
          if (ok) this.#is = w; else if (!w && i >= 2) { this.#is = null; break; } else await new Promise((r) => setTimeout(r, 120));
        }
      } finally { this.#busy = null; }
    })());
  }
}

/** Longer than this nobody speaks a question; and this long nobody waits for the first word. */
const LONGEST = 300_000, NOTHING = 8_000, LOST_RELEASE = 12_000;

export class Listening {
  readonly ear = new Ear();
  readonly tap: boolean;
  words = '';
  #mic: Microphone; #scribe: Scribe; #parts: Uint8Array[] = []; #bytes = 0; #s: Settings; #watch = 0; #began = Date.now(); #over = false;
  /** It ends by itself: 'silence' after a word, 'nothing' without one, 'mic' when no sound comes at all. */
  onEnd: (why: 'silence' | 'nothing' | 'mic') => void = () => {};
  onChange: () => void = () => {};

  /** `sure`: it is no tap that can still turn out to be something else. */
  constructor(mic: Microphone, s: Settings, tap: boolean, sure = true) {
    [this.#mic, this.#s, this.tap] = [mic, s, tap];
    this.#scribe = scribe(s, (w) => { this.words = w; this.onChange(); });
    if (sure) this.#scribe.begin();
    void mic.start(s.voice.mic, (pcm) => this.#take(pcm));
    this.#watch = setInterval(() => this.#look(), 100) as unknown as number;
  }
  sure(): void { this.#scribe.begin(); }
  get live(): boolean { return this.#scribe.live; }
  get seconds(): number { return this.#bytes / (RATE * 2); }
  #take(pcm: Uint8Array): void {
    if (this.#over || !pcm.length) return;
    this.#parts.push(pcm);
    this.#bytes += pcm.length;
    this.ear.take(pcm);
    this.#scribe.take(pcm);
    this.onChange();
  }
  #tried = false;
  #look(): void {
    const age = Date.now() - this.#began, ms = this.seconds * 1000;
    if (!this.#bytes) { if (age > 1500 && !this.#tried) { this.#tried = true; void this.#mic.again(); } if (age > 4500) this.#end('mic'); return; }
    if (ms > LONGEST) return this.#end('silence');
    if (this.tap) { if (this.ear.heard ? this.ear.quiet >= this.#s.voice.pause * 1000 : ms > NOTHING) this.#end(this.ear.heard ? 'silence' : 'nothing'); }
    // Held, and the release was lost on its way.
    else if (this.ear.quiet > LOST_RELEASE) this.#end(this.ear.heard ? 'silence' : 'nothing');
  }
  #end(why: 'silence' | 'nothing' | 'mic'): void { clearInterval(this.#watch); if (!this.#over) this.onEnd(why); }

  /** The words, all of them. */
  async finish(): Promise<string> {
    this.#over = true;
    clearInterval(this.#watch);
    void this.#mic.stop();
    // Too short for a word, or nobody spoke: nothing is sent, and nothing is paid.
    if (this.seconds < 0.25 || (!this.ear.heard && !this.words)) { this.#scribe.cancel(); return ''; }
    return this.#scribe.finish(join(this.#parts));
  }
  /** The same recording, whole. */
  again(): Promise<string> { return this.#scribe.whole(join(this.#parts)); }
  cancel(): void { this.#over = true; clearInterval(this.#watch); void this.#mic.stop(); this.#scribe.cancel(); }
}
export const noMic = (): Failure => new Failure('refused', t('noMic'));
