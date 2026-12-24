// Dictation from a device: it sends what its microphone hears, and this computer writes it down with the same
// speech-to-text, key and proxy as voice input in the terminal. The key never leaves the computer.
import { loadConfig } from '../config/config.js';
import { paths } from '../config/paths.js';
import { resolveVoiceKey, resolveVoiceProxy, startVoice, type Recorder, type RecorderOptions, type VoiceSession } from '../voice/index.js';
import { voiceTerms } from '../voice/terms.js';

/** A device that sends nothing for this long is gone. */
const QUIET_MS = 30_000;
/** Longest piece of audio in one message, as base64: about a minute. */
const MAX_PIECE = 3 * 1024 * 1024;
/** A whole recording sent after a lost connection takes longer to write down than the end of a live one. */
const STOP_MS = 40_000;

/** The microphone of a device, as the recorder that voice input expects. */
class Source implements Recorder {
  readonly label = 'the microphone of the device';
  capturedBytes = 0;
  sawSignal = false;
  constructor(private on: RecorderOptions) {}
  take(pcm: Buffer): void {
    if (!this.capturedBytes) this.on.onStart?.(this.label);
    this.capturedBytes += pcm.length;
    this.sawSignal ||= pcm.some((b) => b !== 0);
    this.on.onData?.(pcm);
  }
  async stop(): Promise<void> {}
  kill(): void {}
}

export class Dictation {
  private static last = 0;
  readonly id = ++Dictation.last;
  private source: Source | null = null;
  /** What came before the session was ready for it. */
  private early: Buffer[] = [];
  private session: VoiceSession;
  private error: Error | null = null;
  private stopped = false;
  private quiet: NodeJS.Timeout;

  /**
   * @param live write down while it is spoken; otherwise in one piece at the end
   * @param onText everything said so far; `done`: it ended by itself, at the longest a recording may be
   */
  constructor(computer: string, live: boolean, onText: (id: number, text: string, done: boolean) => void) {
    // The user's own settings only, as everywhere in the background process.
    const cfg = loadConfig(paths.home).config;
    const { proxy, error } = resolveVoiceProxy(cfg.voice);
    if (!resolveVoiceKey(cfg.voice)) throw new Error(`Voice input is not set up on ${computer}. Run /voice in coding there.`);
    if (error) throw new Error(`${error}. Fix it in /voice on ${computer}.`);
    this.session = startVoice({ ...cfg.voice, terms: voiceTerms(cfg), realtime: live && cfg.voice.realtime, proxy: proxy ?? cfg.proxy }, {
      stopMs: STOP_MS,
      source: (on) => {
        this.source = new Source(on);
        for (const b of this.early.splice(0)) this.source.take(b);
        return this.source;
      },
    });
    // The end that was asked for is the answer to that request.
    this.session.on('text', (t, final) => { if (!final || !this.stopped) onText(this.id, t, final); });
    this.session.on('error', (e) => (this.error = e));
    this.quiet = setTimeout(() => this.cancel(), QUIET_MS);
  }

  audio(pcm: unknown): void {
    if (typeof pcm !== 'string' || pcm.length > MAX_PIECE) throw new Error('Bad audio.');
    if (this.stopped) return;
    this.quiet.refresh();
    const b = Buffer.from(pcm, 'base64');
    const whole = b.subarray(0, b.length & ~1);
    if (!whole.length) return;
    if (this.source) this.source.take(whole);
    else this.early.push(whole);
  }

  /** The whole text; an error when there is none because something failed. */
  async stop(): Promise<string> {
    this.stopped = true;
    clearTimeout(this.quiet);
    // The session begins on the next turn; what was sent at once with the end must not be lost.
    if (!this.source) await new Promise((r) => setImmediate(r));
    const text = await this.session.stop();
    if (!text && this.error) throw this.error;
    return text;
  }

  cancel(): void {
    this.stopped = true;
    clearTimeout(this.quiet);
    this.session.cancel();
  }
}
