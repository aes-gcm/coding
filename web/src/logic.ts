// What the page decides without a browser: which computer is shown, what is said about it, how chats are grouped,
// and how much of the screen the keyboard takes. Pure code, tested in test/web-page.test.mjs.
import type { ChatSummary, SessionSummary } from '../../src/remote/api.js';
import type { Phase } from './host.js';

// ---- computers -------------------------------------------------------------------------

/** The computer to show: the one chosen last, as long as it is still linked. */
export const chosenOf = (ids: string[], saved: string | undefined): string | undefined => (saved !== undefined && ids.includes(saved) ? saved : ids[0]);

export interface ComputerState {
  phase: Phase;
  /** It has been unlocked, and what it told is still here. */
  known: boolean;
  /** Not connected for longer than a moment. */
  slow: boolean;
  sessions: Array<Pick<SessionSummary, 'busy' | 'asks'>>;
}

/** A few words about a computer, always of the same kind and place, so that nothing moves when they change. */
export function statusOf(h: ComputerState): { text: string; needs: number; on: boolean } {
  const say = (text: string) => ({ text, needs: 0, on: false });
  switch (h.phase) {
    case 'off':
      return say('Off or asleep');
    case 'locked':
      return say('Locked');
    case 'refused':
      return say('Not linked');
    case 'blocked':
      if (!h.known || h.slow) return say('No access');
      break;
    case 'offline':
      if (!h.known || h.slow) return say('No internet');
      break;
    case 'connecting':
      if (!h.known || h.slow) return say('Connecting');
      break;
    case 'ready':
      break;
  }
  const needs = h.sessions.filter((s) => s.asks.length).length;
  const busy = h.sessions.filter((s) => s.busy).length;
  const text = needs ? (needs === 1 ? 'Needs you' : `${needs} need you`) : busy ? `${busy} working` : h.sessions.length ? `${h.sessions.length} open` : 'On';
  return { text, needs, on: true };
}

// ---- lists -----------------------------------------------------------------------------

/** Open sessions, newest first. Not by what they are doing: a row must not leave from under the finger. */
export const inOrder = <T extends Pick<SessionSummary, 'started'>>(sessions: T[]): T[] => [...sessions].sort((a, b) => b.started - a.started);

const midnight = (ts: number, days = 0): number => {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime();
};

export interface Group<T> {
  name: string;
  items: T[];
}

/** Chats by day: today, yesterday, the week before, then by month. They come newest first. */
export function byDay<T extends { updated: number }>(chats: T[], now: number): Array<Group<T>> {
  const [today, yesterday, week] = [midnight(now), midnight(now, -1), midnight(now, -7)];
  const out: Array<Group<T>> = [];
  for (const c of chats) {
    const d = new Date(c.updated);
    const name = c.updated >= today ? 'Today' : c.updated >= yesterday ? 'Yesterday' : c.updated >= week ? 'Previous 7 days'
      : d.toLocaleDateString('en-GB', { month: 'long', ...(d.getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }) });
    if (out.at(-1)?.name === name) out.at(-1)!.items.push(c);
    else out.push({ name, items: [c] });
  }
  return out;
}

/** When a chat was last used. Not "5m ago": that would change while being read. */
export function when(ts: number, now: number): string {
  if (ts >= midnight(now, -1)) return new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (ts >= midnight(now, -7)) return new Date(ts).toLocaleDateString('en-GB', { weekday: 'short' });
  return new Date(ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

/** The newest chats asked again, put in front of the older ones that were loaded before. */
export function refreshed(old: ChatSummary[], page: ChatSummary[], total: number): ChatSummary[] {
  const last = page.at(-1);
  if (!last || page.length >= total) return page;
  const have = new Set(page.map((c) => c.id));
  return [...page, ...old.filter((c) => !have.has(c.id) && c.updated <= last.updated)];
}

/** One more page of older chats at the end. */
export function extended(old: ChatSummary[], page: ChatSummary[]): ChatSummary[] {
  const have = new Set(old.map((c) => c.id));
  return [...old, ...page.filter((c) => !have.has(c.id))];
}

// ---- paths -----------------------------------------------------------------------------

/** The last two parts of a path; a user's own folder by name. */
export function shortPath(p: string): string {
  if (/^(\/(Users|home)\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)[\\/]?$/.test(p)) return 'Home folder';
  return p.split(/[\\/]/).filter(Boolean).slice(-2).join('/') || p;
}

/** A path as it fits a line: ~ for the home folder, and its end rather than its start. */
export function nicePath(p: string, home?: string): string {
  const s = home && (p === home || p.startsWith(home + '/') || p.startsWith(home + '\\')) ? `~${p.slice(home.length)}` : p;
  return s.length > 44 ? `…${s.slice(-43)}` : s;
}

/** The last part of a path, or the whole of a root such as / or C:\ */
export const folderName = (p: string, home?: string): string => (home !== undefined && p === home ? 'Home folder' : (p.split(/[\\/]/).filter(Boolean).at(-1) ?? p));

// ---- keyboard --------------------------------------------------------------------------

/**
 * How much of the page the keyboard covers. `page` is the page's own height: iOS lays it out over the whole screen and
 * leaves it so when the keyboard comes; only `visible` (the visual viewport) gets smaller. Small differences are bars,
 * not a keyboard, and a zoomed page says nothing about one.
 */
export function keyboardOf(page: number, visible: number, scale = 1): number {
  const covered = Math.round(page - visible);
  return Math.abs(scale - 1) < 0.01 && covered > 140 && covered < page ? covered : 0;
}

// ---- voice -----------------------------------------------------------------------------

/** What speech-to-text takes. */
export const VOICE_RATE = 16_000;

/**
 * Turns the sound of a microphone (44.1 or 48 kHz) into 16 kHz, 16 bit, piece by piece without seams. Frequencies that
 * 16 kHz cannot hold are taken out first (a windowed sinc); otherwise they would come back as noise in the speech.
 */
export class Resampler {
  private readonly step: number;
  private readonly reach: number;
  private readonly shape: Float32Array;
  private kept = new Float32Array(0);
  /** Where the next sample is taken, counted from the start of `kept`. */
  private at: number;

  constructor(rate: number) {
    this.step = rate / VOICE_RATE;
    const cut = Math.min(1, 0.92 / this.step);
    this.reach = Math.ceil(12 / cut);
    this.at = this.reach;
    this.kept = new Float32Array(this.reach);
    // The filter, 64 values for every sample of the microphone.
    this.shape = Float32Array.from({ length: this.reach * 64 + 2 }, (_, i) => {
      const x = i / 64;
      if (x >= this.reach) return 0;
      const w = 0.42 + 0.5 * Math.cos((Math.PI * x) / this.reach) + 0.08 * Math.cos((2 * Math.PI * x) / this.reach);
      return cut * (x ? Math.sin(Math.PI * cut * x) / (Math.PI * cut * x) : 1) * w;
    });
  }

  push(heard: Float32Array): Int16Array {
    const all = new Float32Array(this.kept.length + heard.length);
    all.set(this.kept);
    all.set(heard, this.kept.length);
    const out: number[] = [];
    for (; this.at + this.reach < all.length; this.at += this.step) {
      let sum = 0;
      for (let k = Math.ceil(this.at - this.reach); k <= this.at + this.reach; k++) sum += (all[k] ?? 0) * this.shape[Math.round(Math.abs(this.at - k) * 64)]!;
      out.push(Math.max(-32_768, Math.min(32_767, Math.round(sum * 32_767))));
    }
    const from = Math.max(0, Math.floor(this.at - this.reach));
    this.kept = all.slice(from);
    this.at -= from;
    return Int16Array.from(out);
  }
}

/** How loud a piece is, 0 to 1, as it is heard: -60 dB is silence. */
export function loudness(piece: Float32Array): number {
  let sum = 0;
  for (const x of piece) sum += x * x;
  const rms = Math.sqrt(sum / Math.max(1, piece.length));
  return rms > 0 ? Math.max(0, Math.min(1, (20 * Math.log10(Math.min(1, rms)) + 60) / 60)) : 0;
}

/** What was written and what is being said, as one text. */
export const joined = (written: string, said: string): string => (!said ? written : !written || /\s$/.test(written) ? written + said : `${written} ${said}`);
