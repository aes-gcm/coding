// ANSI styling and width-aware text utilities. Every renderer works in "visible columns",
// so wide characters (CJK, emoji) and escape sequences never break the layout.
import stringWidth from 'string-width';

export const ESC = '\x1b';
export const CSI = '\x1b[';

const ANSI_RE = /\x1b\[[0-9;:?]*[ -\/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

export function stripAnsi(s: string): string {
  return s.replace(ANSI_RE, '');
}

const widthCache = new Map<string, number>();
/** Visible width in terminal columns. */
export function width(s: string): number {
  if (!s) return 0;
  // Fast path: printable ASCII without escapes.
  if (/^[\x20-\x7e]*$/.test(s)) return s.length;
  const cached = widthCache.get(s);
  if (cached !== undefined) return cached;
  const w = stringWidth(s);
  if (widthCache.size > 5000) widthCache.clear();
  widthCache.set(s, w);
  return w;
}

// ---- Colors ---------------------------------------------------------------

const supportsTrueColor = (() => {
  const ct = process.env.COLORTERM ?? '';
  if (/truecolor|24bit/i.test(ct)) return true;
  const tp = process.env.TERM_PROGRAM ?? '';
  if (['iTerm.app', 'WezTerm', 'ghostty', 'vscode', 'WarpTerminal', 'Hyper', 'kitty'].includes(tp)) return true;
  if (process.env.KITTY_WINDOW_ID || process.env.WT_SESSION) return true;
  return false;
})();

export const noColor = !!process.env.NO_COLOR;

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function rgbTo256(r: number, g: number, b: number): number {
  // Grayscale ramp when the color is close to gray.
  if (Math.abs(r - g) < 10 && Math.abs(g - b) < 10) {
    if (r < 8) return 16;
    if (r > 248) return 231;
    return Math.round(((r - 8) / 247) * 24) + 232;
  }
  const q = (v: number) => (v < 48 ? 0 : v < 115 ? 1 : Math.floor((v - 35) / 40));
  return 16 + 36 * q(r) + 6 * q(g) + q(b);
}

export function fg(hex: string): (s: string) => string {
  if (noColor) return (s) => s;
  const [r, g, b] = hexToRgb(hex);
  const open = supportsTrueColor ? `${CSI}38;2;${r};${g};${b}m` : `${CSI}38;5;${rgbTo256(r, g, b)}m`;
  return (s) => (s ? `${open}${s}${CSI}39m` : s);
}

export function bg(hex: string): (s: string) => string {
  if (noColor) return (s) => s;
  const [r, g, b] = hexToRgb(hex);
  const open = supportsTrueColor ? `${CSI}48;2;${r};${g};${b}m` : `${CSI}48;5;${rgbTo256(r, g, b)}m`;
  return (s) => (s ? `${open}${s}${CSI}49m` : s);
}

const wrap = (open: number, close: number) => (s: string) => (noColor || !s ? s : `${CSI}${open}m${s}${CSI}${close}m`);
export const bold = wrap(1, 22);
export const dim = wrap(2, 22);
export const italic = wrap(3, 23);
export const underline = wrap(4, 24);
export const inverse = wrap(7, 27);
export const strike = wrap(9, 29);

/** OSC 8 hyperlink. */
export function link(text: string, url: string): string {
  if (noColor) return text;
  return `\x1b]8;;${url}\x07${text}\x1b]8;;\x07`;
}

// ---- Theme ----------------------------------------------------------------

export type ThemeName = 'mono' | 'dark' | 'light';

export const THEMES: Array<{ name: ThemeName; label: string; description: string }> = [
  { name: 'mono', label: 'Mono', description: 'black and white; color only marks running, success and errors' },
  { name: 'dark', label: 'Color', description: 'full color for dark backgrounds' },
  { name: 'light', label: 'Color light', description: 'full color for light backgrounds' },
];

export function isThemeName(v: unknown): v is ThemeName {
  return v === 'mono' || v === 'dark' || v === 'light';
}

export interface Theme {
  name: ThemeName;
  accent: (s: string) => string;
  accent2: (s: string) => string;
  text: (s: string) => string;
  /** Work in progress: a running tool, agent, shell or connection. */
  running: (s: string) => string;
  muted: (s: string) => string;
  faint: (s: string) => string;
  success: (s: string) => string;
  error: (s: string) => string;
  warning: (s: string) => string;
  info: (s: string) => string;
  user: (s: string) => string;
  userBg: (s: string) => string;
  code: (s: string) => string;
  codeBg: (s: string) => string;
  heading: (s: string) => string;
  link: (s: string) => string;
  diffAdd: (s: string) => string;
  diffDel: (s: string) => string;
  diffAddBg: (s: string) => string;
  diffDelBg: (s: string) => string;
  border: (s: string) => string;
  selected: (s: string) => string;
  /** Syntax highlighting palette. */
  syntax: Record<'keyword' | 'string' | 'number' | 'comment' | 'function' | 'type' | 'variable' | 'operator' | 'punctuation' | 'tag' | 'attr' | 'builtin' | 'meta', (s: string) => string>;
  hex: { accent: string; accent2: string };
}

/**
 * Black and white: weight (bold/dim) carries the hierarchy, and only three states get a color
 * from the terminal's own palette: running (yellow), success (green), error (red). Works on dark
 * and light backgrounds alike because nothing is a fixed RGB value.
 */
function makeMono(): Theme {
  const plain = (s: string) => s;
  return {
    name: 'mono',
    accent: bold,
    accent2: bold,
    text: plain,
    running: wrap(33, 39),
    muted: dim,
    faint: dim,
    success: wrap(32, 39),
    error: wrap(31, 39),
    warning: bold,
    info: plain,
    user: plain,
    userBg: plain,
    code: bold,
    codeBg: plain,
    heading: bold,
    link: underline,
    diffAdd: bold,
    diffDel: dim,
    diffAddBg: plain,
    diffDelBg: plain,
    border: dim,
    selected: bold,
    syntax: {
      keyword: bold,
      string: plain,
      number: plain,
      comment: (s) => dim(italic(s)),
      function: plain,
      type: plain,
      variable: plain,
      operator: plain,
      punctuation: plain,
      tag: bold,
      attr: plain,
      builtin: plain,
      meta: dim,
    },
    hex: { accent: '#ffffff', accent2: '#ffffff' },
  };
}

function makeTheme(dark: boolean): Theme {
  const d = dark;
  return {
    name: d ? 'dark' : 'light',
    running: fg(d ? '#e0af68' : '#a8650a'),
    accent: fg(d ? '#7aa2f7' : '#2f5bd3'),
    accent2: fg(d ? '#bb9af7' : '#7a3fc1'),
    text: (s) => s,
    muted: fg(d ? '#8a8f98' : '#6b7079'),
    faint: fg(d ? '#565b66' : '#a0a4ab'),
    success: fg(d ? '#73daca' : '#1f8a65'),
    error: fg(d ? '#f7768e' : '#c4314b'),
    warning: fg(d ? '#e0af68' : '#a8650a'),
    info: fg(d ? '#7dcfff' : '#0f7bb8'),
    user: fg(d ? '#c0caf5' : '#2a2e38'),
    userBg: bg(d ? '#24283b' : '#eef0f5'),
    code: fg(d ? '#e0af68' : '#a8650a'),
    codeBg: bg(d ? '#1f2335' : '#f3f4f7'),
    heading: (s) => bold(fg(d ? '#7aa2f7' : '#2f5bd3')(s)),
    link: (s) => underline(fg(d ? '#7dcfff' : '#0f7bb8')(s)),
    diffAdd: fg(d ? '#9ece6a' : '#2b7a0b'),
    diffDel: fg(d ? '#f7768e' : '#c4314b'),
    diffAddBg: bg(d ? '#20303b' : '#e6f4e0'),
    diffDelBg: bg(d ? '#37222c' : '#fbe7ea'),
    border: fg(d ? '#3b4261' : '#c8ccd4'),
    selected: (s) => bold(fg(d ? '#7aa2f7' : '#2f5bd3')(s)),
    syntax: {
      keyword: fg(d ? '#bb9af7' : '#7a3fc1'),
      string: fg(d ? '#9ece6a' : '#2b7a0b'),
      number: fg(d ? '#ff9e64' : '#b35900'),
      comment: (s) => italic(fg(d ? '#565f89' : '#8a8f98')(s)),
      function: fg(d ? '#7aa2f7' : '#2f5bd3'),
      type: fg(d ? '#2ac3de' : '#0f7bb8'),
      variable: fg(d ? '#c0caf5' : '#2a2e38'),
      operator: fg(d ? '#89ddff' : '#3a6e8f'),
      punctuation: fg(d ? '#a9b1d6' : '#555b66'),
      tag: fg(d ? '#f7768e' : '#c4314b'),
      attr: fg(d ? '#e0af68' : '#a8650a'),
      builtin: fg(d ? '#e0af68' : '#a8650a'),
      meta: fg(d ? '#7dcfff' : '#0f7bb8'),
    },
    hex: { accent: d ? '#7aa2f7' : '#2f5bd3', accent2: d ? '#bb9af7' : '#7a3fc1' },
  };
}

export let theme: Theme = makeMono();
export function setTheme(name: ThemeName | string | undefined): void {
  theme = name === 'dark' ? makeTheme(true) : name === 'light' ? makeTheme(false) : makeMono();
}

/** Horizontal gradient across a string (used by the logo). */
export function gradient(s: string, from: string, to: string): string {
  if (noColor) return s;
  const [r1, g1, b1] = hexToRgb(from);
  const [r2, g2, b2] = hexToRgb(to);
  const chars = [...s];
  const n = Math.max(1, chars.length - 1);
  return chars
    .map((ch, i) => {
      if (ch === ' ') return ch;
      const t = i / n;
      const r = Math.round(r1 + (r2 - r1) * t);
      const g = Math.round(g1 + (g2 - g1) * t);
      const b = Math.round(b1 + (b2 - b1) * t);
      const hex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
      return fg(hex)(ch);
    })
    .join('');
}

// ---- Layout helpers -------------------------------------------------------

interface Token {
  text: string;
  esc: boolean;
}

function tokenize(s: string): Token[] {
  const out: Token[] = [];
  let last = 0;
  ANSI_RE.lastIndex = 0;
  for (let m = ANSI_RE.exec(s); m; m = ANSI_RE.exec(s)) {
    if (m.index > last) out.push({ text: s.slice(last, m.index), esc: false });
    out.push({ text: m[0], esc: true });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ text: s.slice(last), esc: false });
  return out;
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
export function graphemes(s: string): string[] {
  if (/^[\x20-\x7e]*$/.test(s)) return s.split('');
  return Array.from(segmenter.segment(s), (x) => x.segment);
}

/** Track the active SGR state so styles can be re-applied after a line break. */
class SgrState {
  private codes: string[] = [];
  apply(seq: string): void {
    if (!seq.startsWith(CSI) || !seq.endsWith('m')) return;
    const body = seq.slice(2, -1);
    if (body === '' || body === '0') {
      this.codes = [];
      return;
    }
    this.codes.push(seq);
    if (this.codes.length > 32) this.codes = this.codes.slice(-16);
  }
  get open(): string {
    return this.codes.join('');
  }
  get active(): boolean {
    return this.codes.length > 0;
  }
}

/** Cut to at most `max` columns, appending `ellipsis` when truncated. Keeps escapes balanced. */
export function truncate(s: string, max: number, ellipsis = '…'): string {
  if (max <= 0) return '';
  if (width(s) <= max) return s;
  const ew = width(ellipsis);
  const limit = Math.max(0, max - ew);
  let out = '';
  let w = 0;
  let hadEsc = false;
  for (const tok of tokenize(s)) {
    if (tok.esc) {
      out += tok.text;
      hadEsc = true;
      continue;
    }
    for (const g of graphemes(tok.text)) {
      const gw = width(g);
      if (w + gw > limit) {
        return out + ellipsis + (hadEsc ? `${CSI}0m` : '');
      }
      out += g;
      w += gw;
    }
  }
  return out;
}

/** Pad with spaces to exactly `w` columns (truncating if longer). */
export function pad(s: string, w: number): string {
  const cur = width(s);
  if (cur > w) return truncate(s, w);
  return s + ' '.repeat(w - cur);
}

export function padStart(s: string, w: number): string {
  const cur = width(s);
  return cur >= w ? s : ' '.repeat(w - cur) + s;
}

/**
 * Word-wrap text (which may contain ANSI escapes) to `w` columns. Hard-breaks words longer than a line.
 * Existing newlines are respected. Styles continue across wrapped lines.
 */
export function wrapText(s: string, w: number): string[] {
  if (w <= 0) return [s];
  const out: string[] = [];
  for (const rawLine of s.split('\n')) {
    if (width(rawLine) <= w) {
      out.push(rawLine);
      continue;
    }
    out.push(...wrapLine(rawLine, w));
  }
  return out;
}

function wrapLine(line: string, w: number): string[] {
  const lines: string[] = [];
  const sgr = new SgrState();
  let cur = '';
  let curW = 0;
  // Pending word (graphemes + escapes) that has not been placed yet.
  let word = '';
  let wordW = 0;
  let spaces = '';
  let spacesW = 0;

  const flushLine = () => {
    lines.push(cur + (sgr.active ? `${CSI}0m` : ''));
    cur = sgr.open;
    curW = 0;
  };
  const placeWord = () => {
    if (!word) return;
    if (curW + spacesW + wordW <= w) {
      cur += spaces + word;
      curW += spacesW + wordW;
    } else if (wordW <= w) {
      if (curW > 0) flushLine();
      cur += word;
      curW = wordW;
    } else {
      // Hard-break a long word.
      if (curW > 0 && curW + spacesW < w) {
        cur += spaces;
        curW += spacesW;
      } else if (curW > 0) flushLine();
      for (const tok of tokenize(word)) {
        if (tok.esc) {
          cur += tok.text;
          continue;
        }
        for (const g of graphemes(tok.text)) {
          const gw = width(g);
          if (curW + gw > w) flushLine();
          cur += g;
          curW += gw;
        }
      }
    }
    word = '';
    wordW = 0;
    spaces = '';
    spacesW = 0;
  };

  for (const tok of tokenize(line)) {
    if (tok.esc) {
      sgr.apply(tok.text);
      word += tok.text;
      continue;
    }
    for (const g of graphemes(tok.text)) {
      if (g === ' ' || g === '\t') {
        if (word) placeWord();
        const sw = g === '\t' ? 2 : 1;
        spaces += g === '\t' ? '  ' : ' ';
        spacesW += sw;
      } else {
        word += g;
        wordW += width(g);
      }
    }
  }
  placeWord();
  if (cur || lines.length === 0) lines.push(cur);
  return lines;
}

/** Indent every line after wrapping to (w - indent) columns; `first` replaces the indent on line 1. */
export function hangingWrap(s: string, w: number, first: string, rest: string): string[] {
  const inner = Math.max(10, w - width(first));
  return wrapText(s, inner).map((l, i) => (i === 0 ? first : rest) + l);
}

export function hr(w: number, ch = '─'): string {
  return ch.repeat(Math.max(0, w));
}

export function formatTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 10_000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
  if (n < 1_000_000) return Math.round(n / 1000) + 'k';
  return (n / 1_000_000).toFixed(2).replace(/0$/, '').replace(/\.0$/, '') + 'M';
}

export function formatCost(c: number): string {
  if (c === 0) return '$0';
  if (c < 0.01) return '$' + c.toFixed(4);
  if (c < 10) return '$' + c.toFixed(3);
  return '$' + c.toFixed(2);
}

export function formatDuration(ms: number): string {
  if (ms > 0 && ms < 1000) return `${(ms / 1000).toFixed(1)}s`;
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

export function relativeTime(ts: number): string {
  const d = Date.now() - ts;
  const m = Math.floor(d / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const days = Math.floor(h / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(ts).toISOString().slice(0, 10);
}
