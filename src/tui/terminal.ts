// Terminal I/O: raw mode, a key/paste parser (legacy xterm, SS3, CSI-u / kitty, bracketed paste),
// resize events and guaranteed cleanup of terminal modes on exit.
import { StringDecoder } from 'node:string_decoder';

export interface Key {
  /** Normalized key name: 'a', 'enter', 'escape', 'up', 'backspace', 'tab', 'space', 'f5'… */
  name: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  /** Printable text this key produces (absent for control keys). */
  text?: string;
  sequence: string;
}

export type InputEvent = { type: 'key'; key: Key } | { type: 'paste'; text: string };

function key(name: string, mods: Partial<Pick<Key, 'ctrl' | 'alt' | 'shift'>> = {}, sequence = '', text?: string): Key {
  return { name, ctrl: !!mods.ctrl, alt: !!mods.alt, shift: !!mods.shift, sequence, ...(text !== undefined ? { text } : {}) };
}

function modsFrom(n: number | undefined): { shift: boolean; alt: boolean; ctrl: boolean } {
  const m = Math.max(0, (n ?? 1) - 1);
  return { shift: !!(m & 1), alt: !!(m & 2), ctrl: !!(m & 4) };
}

const CSI_TILDE: Record<number, string> = {
  1: 'home', 2: 'insert', 3: 'delete', 4: 'end', 5: 'pageup', 6: 'pagedown', 7: 'home', 8: 'end',
  11: 'f1', 12: 'f2', 13: 'f3', 14: 'f4', 15: 'f5', 17: 'f6', 18: 'f7', 19: 'f8', 20: 'f9', 21: 'f10', 23: 'f11', 24: 'f12',
};
const CSI_LETTER: Record<string, string> = { A: 'up', B: 'down', C: 'right', D: 'left', H: 'home', F: 'end', P: 'f1', Q: 'f2', R: 'f3', S: 'f4', E: 'clear' };

function codepointKey(code: number, mods: { shift: boolean; alt: boolean; ctrl: boolean }, seq: string): Key {
  switch (code) {
    case 13: return key('enter', mods, seq);
    case 9: return key('tab', mods, seq);
    case 27: return key('escape', mods, seq);
    case 127:
    case 8: return key('backspace', mods, seq);
    case 32: return key('space', mods, seq, mods.ctrl || mods.alt ? undefined : ' ');
    default: {
      if (code >= 57344 && code <= 63743) return key(`private-${code}`, mods, seq); // kitty functional keys (keypad etc.)
      const ch = String.fromCodePoint(code);
      const name = ch.toLowerCase();
      const printable = !mods.ctrl && !mods.alt;
      return key(name, mods, seq, printable ? (mods.shift ? ch.toUpperCase() : ch) : undefined);
    }
  }
}

/** Parse one escape sequence at the start of `s`. */
function parseEscape(s: string, winConsole = false): { key: Key | null; len: number } | 'incomplete' {
  if (s.length === 1) return 'incomplete';
  const c1 = s[1]!;
  if (c1 === '[' && winConsole && s.length >= 3 && s[2] === '[') {
    // libuv's F1–F5 in the Windows console: ESC [ [ A … E.
    if (s.length < 4) return 'incomplete';
    const f = 'ABCDE'.indexOf(s[3]!);
    return { key: f >= 0 ? key(`f${f + 1}`, {}, s.slice(0, 4)) : null, len: 4 };
  }
  if (c1 === '[') {
    // CSI: params 0x30–0x3F, intermediates 0x20–0x2F, final 0x40–0x7E
    let i = 2;
    while (i < s.length && s.charCodeAt(i) >= 0x30 && s.charCodeAt(i) <= 0x3f) i++;
    while (i < s.length && s.charCodeAt(i) >= 0x20 && s.charCodeAt(i) <= 0x2f) i++;
    if (i >= s.length) return 'incomplete';
    const final = s[i]!;
    const seq = s.slice(0, i + 1);
    const params = s.slice(2, i);
    if (final.charCodeAt(0) < 0x40 || final.charCodeAt(0) > 0x7e) return { key: null, len: i + 1 };
    if (params.startsWith('?') || params.startsWith('>') || params.startsWith('<') || params.startsWith('=')) {
      // Replies to queries (kitty flags, device attributes): surfaced as a pseudo key.
      return { key: key('reply', {}, seq), len: i + 1 };
    }
    const parts = params.split(';');
    if (final === '~') {
      const n = Number(parts[0]);
      if (n === 27 && parts.length >= 3) {
        // xterm modifyOtherKeys: CSI 27 ; mod ; code ~
        return { key: codepointKey(Number(parts[2]), modsFrom(Number(parts[1])), seq), len: i + 1 };
      }
      if (n === 200 || n === 201) return { key: key(n === 200 ? 'paste-start' : 'paste-end', {}, seq), len: i + 1 };
      const name = CSI_TILDE[n];
      return { key: name ? key(name, modsFrom(Number(parts[1] || 1)), seq) : null, len: i + 1 };
    }
    if (final === 'u') {
      const code = Number((parts[0] ?? '').split(':')[0]);
      const mod = Number((parts[1] ?? '1').split(':')[0]);
      const ev = Number((parts[1] ?? '').split(':')[1] ?? 1);
      if (ev === 3) return { key: null, len: i + 1 }; // key release
      const mods = modsFrom(mod);
      const k = codepointKey(code, mods, seq);
      // Text from the "associated text" field when present.
      if (parts[2] && !mods.ctrl && !mods.alt) k.text = String.fromCodePoint(...parts[2].split(':').map(Number));
      return { key: k, len: i + 1 };
    }
    if (final === 'Z') return { key: key('tab', { shift: true }, seq), len: i + 1 };
    if (final === 'I' || final === 'O') return { key: key(final === 'I' ? 'focus-in' : 'focus-out', {}, seq), len: i + 1 };
    const name = CSI_LETTER[final];
    if (name) {
      const mod = parts.length > 1 ? Number(parts[1]) : 1;
      return { key: key(name, modsFrom(mod), seq), len: i + 1 };
    }
    return { key: null, len: i + 1 };
  }
  if (c1 === 'O') {
    if (s.length < 3) return 'incomplete';
    const name = CSI_LETTER[s[2]!];
    return { key: name ? key(name, {}, s.slice(0, 3)) : null, len: 3 };
  }
  if (c1 === '\x1b') {
    // ESC ESC [ … : alt + arrow on some terminals; otherwise a double escape.
    if (s.length >= 3 && (s[2] === '[' || s[2] === 'O')) {
      const inner = parseEscape(s.slice(1), winConsole);
      if (inner === 'incomplete') return 'incomplete';
      if (inner.key) inner.key.alt = true;
      return { key: inner.key, len: inner.len + 1 };
    }
    return { key: key('escape', {}, '\x1b'), len: 1 };
  }
  // Alt + key
  const cp = s.codePointAt(1)!;
  const ch = String.fromCodePoint(cp);
  const len = 1 + ch.length;
  const seq = s.slice(0, len);
  if (ch === '\r') return { key: key('enter', { alt: true }, seq), len };
  if (ch === '\n') return { key: key('enter', { alt: true }, seq), len };
  if (ch === '\x7f' || ch === '\b') return { key: key('backspace', { alt: true }, seq), len };
  if (ch === '\t') return { key: key('tab', { alt: true }, seq), len };
  if (cp < 32) {
    const k = ctrlKey(cp, seq, winConsole);
    k.alt = true;
    return { key: k, len };
  }
  return { key: key(ch.toLowerCase(), { alt: true, shift: ch !== ch.toLowerCase() }, seq), len };
}

function ctrlKey(cp: number, seq: string, winConsole = false): Key {
  if (cp === 13) return key('enter', {}, seq);
  if (cp === 10) return key('j', { ctrl: true }, seq);
  if (cp === 9) return key('tab', {}, seq);
  // BS is Ctrl+Backspace from a terminal, but the Backspace key itself in the Windows console.
  if (cp === 8) return key('backspace', winConsole ? {} : { ctrl: true }, seq);
  if (cp === 0) return key('space', { ctrl: true }, seq);
  if (cp === 27) return key('escape', {}, seq);
  if (cp >= 1 && cp <= 26) return key(String.fromCharCode(cp + 96), { ctrl: true }, seq);
  const map: Record<number, string> = { 28: '\\', 29: ']', 30: '^', 31: '_' };
  return key(map[cp] ?? `ctrl-${cp}`, { ctrl: true }, seq);
}

/**
 * Keys as only a terminal sends them. libuv's console translation never writes these: it sends Home and
 * End as ESC [ 1 ~ and ESC [ 4 ~, F1–F4 as ESC [ [ A–D, Shift+Tab as a plain Tab, Alt+Backspace as ESC BS.
 */
const VT_ONLY = /^\x1b(?:\[(?:1;\d+)?[HFZ]|O[PQRSHF]|\[[\d;:]*u|\x7f)$/;

export interface KeyParserOptions {
  /**
   * Input from the Windows console, which Node reads through libuv's own key translation: Backspace
   * arrives as BS and Ctrl+Backspace as DEL (a terminal sends the opposite), F1–F5 as ESC [ [ A–E.
   */
  windowsConsole?: boolean;
}

export class KeyParser {
  private buf = '';
  private paste: string | null = null;
  private timer?: NodeJS.Timeout;
  /**
   * Set once a key arrives the way only a terminal sends it, should a later Node pass the terminal's
   * bytes through: DEL is then the Backspace key again.
   */
  private vtSeen = false;

  constructor(private emit: (e: InputEvent) => void, private escDelay = 35, private opts: KeyParserOptions = {}) {}

  private get winConsole(): boolean {
    return !!this.opts.windowsConsole;
  }

  feed(data: string): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.buf += data;
    this.process(false);
    if (this.buf.length) {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        this.process(true);
      }, this.escDelay);
    }
  }

  private process(flush: boolean): void {
    while (this.buf.length) {
      if (this.paste !== null) {
        const end = this.buf.indexOf('\x1b[201~');
        if (end === -1) {
          // Keep a possible partial terminator at the end of the buffer for the next read.
          let keep = 0;
          for (let k = Math.min(5, this.buf.length); k > 0; k--) {
            if ('\x1b[201~'.startsWith(this.buf.slice(-k))) {
              keep = k;
              break;
            }
          }
          this.paste += this.buf.slice(0, this.buf.length - keep);
          this.buf = this.buf.slice(this.buf.length - keep);
          return;
        }
        this.paste += this.buf.slice(0, end);
        this.buf = this.buf.slice(end + 6);
        const text = this.paste.replace(/\r\n?/g, '\n');
        this.paste = null;
        this.emit({ type: 'paste', text });
        continue;
      }
      const c = this.buf[0]!;
      if (c === '\x1b') {
        const r = parseEscape(this.buf, this.winConsole);
        if (r === 'incomplete') {
          if (!flush) return;
          // Lone ESC (or truncated sequence) after the timeout.
          if (this.buf.length === 1) {
            this.buf = '';
            this.emit({ type: 'key', key: key('escape', {}, '\x1b') });
          } else {
            const rest = this.buf.slice(1);
            this.buf = '';
            this.emit({ type: 'key', key: key('escape', {}, '\x1b') });
            this.buf = rest;
          }
          continue;
        }
        this.buf = this.buf.slice(r.len);
        if (!r.key) continue;
        if (this.winConsole && !this.vtSeen && VT_ONLY.test(r.key.sequence)) this.vtSeen = true;
        if (r.key.name === 'paste-start') {
          this.paste = '';
          continue;
        }
        if (r.key.name === 'paste-end') continue;
        this.emit({ type: 'key', key: r.key });
        continue;
      }
      const cp = this.buf.codePointAt(0)!;
      if (cp < 32 || cp === 127) {
        // A chunk of text with newlines arriving at once (no bracketed paste) is a paste.
        if ((cp === 13 || cp === 10) && this.looksLikePaste()) {
          this.emitPasteRun();
          continue;
        }
        this.buf = this.buf.slice(1);
        if (cp === 127) this.emit({ type: 'key', key: key('backspace', { ctrl: this.winConsole && !this.vtSeen }, '\x7f') });
        else this.emit({ type: 'key', key: ctrlKey(cp, String.fromCharCode(cp), this.winConsole) });
        continue;
      }
      // Run of printable text.
      let i = 0;
      while (i < this.buf.length) {
        const code = this.buf.codePointAt(i)!;
        if (code < 32 || code === 127 || code === 27) break;
        i += code > 0xffff ? 2 : 1;
      }
      const run = this.buf.slice(0, i);
      if (i < this.buf.length && (this.buf[i] === '\r' || this.buf[i] === '\n') && this.looksLikePaste()) {
        this.emitPasteRun();
        continue;
      }
      this.buf = this.buf.slice(i);
      for (const ch of run) this.emit({ type: 'key', key: key(ch === ' ' ? 'space' : ch.toLowerCase(), { shift: ch !== ch.toLowerCase() }, ch, ch) });
    }
  }

  /** Heuristic for terminals without bracketed paste: lots of text including a newline in one read. */
  private looksLikePaste(): boolean {
    const nl = this.buf.search(/[\r\n]/);
    return nl !== -1 && this.buf.length > 3 && this.buf.length - 1 > nl && !this.buf.includes('\x1b');
  }

  private emitPasteRun(): void {
    const text = this.buf.replace(/\r\n?/g, '\n');
    this.buf = '';
    this.emit({ type: 'paste', text });
  }
}

export class Terminal {
  /** True while the alternate screen (transcript view) is shown. */
  altScreen = false;
  readonly out: NodeJS.WriteStream = process.stdout;
  readonly inp: NodeJS.ReadStream = process.stdin;
  private parser: KeyParser;
  private decoder = new StringDecoder('utf8');
  private handlers: Array<(e: InputEvent) => void> = [];
  private resizeHandlers: Array<() => void> = [];
  private started = false;
  kitty = false;
  private onData = (d: Buffer) => this.parser.feed(this.decoder.write(d));
  private onResize = () => this.resizeHandlers.forEach((h) => h());

  constructor() {
    this.parser = new KeyParser(
      (e) => {
        if (e.type === 'key' && e.key.name === 'reply') {
          if (/^\x1b\[\?\d+u$/.test(e.key.sequence)) this.kittyReply();
          return;
        }
        for (const h of this.handlers) h(e);
      },
      undefined,
      { windowsConsole: process.platform === 'win32' },
    );
  }

  get width(): number {
    return Math.max(20, this.out.columns || 80);
  }
  get height(): number {
    return Math.max(8, this.out.rows || 24);
  }

  onInput(h: (e: InputEvent) => void): void {
    this.handlers.push(h);
  }
  onResizeEvent(h: () => void): void {
    this.resizeHandlers.push(h);
  }

  write(s: string): void {
    this.out.write(s);
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    if (this.inp.isTTY) this.inp.setRawMode(true);
    this.inp.resume();
    this.inp.on('data', this.onData);
    this.out.on('resize', this.onResize);
    // Bracketed paste; ask whether the kitty keyboard protocol is available.
    this.write('\x1b[?2004h');
    if (process.env.CODING_KITTY_KEYS !== '0' && process.env.TERM_PROGRAM !== 'vscode') this.write('\x1b[?u');
    installCleanup(() => this.stop());
  }

  private kittyReply(): void {
    if (this.kitty) return;
    this.kitty = true;
    // Flag 1: disambiguate escape codes (Esc, Shift+Enter, Ctrl+keys arrive unambiguously).
    this.write('\x1b[>1u');
  }

  /** Temporarily give the terminal back (external editor, shell). */
  suspend(): void {
    if (!this.started) return;
    if (this.kitty) this.write('\x1b[<u');
    this.write('\x1b[?2004l\x1b[?25h');
    this.inp.off('data', this.onData);
    if (this.inp.isTTY) this.inp.setRawMode(false);
    this.inp.pause();
  }

  resume(): void {
    if (!this.started) return;
    if (this.inp.isTTY) this.inp.setRawMode(true);
    this.inp.resume();
    this.inp.on('data', this.onData);
    this.write('\x1b[?2004h');
    if (this.kitty) this.write('\x1b[>1u');
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    if (this.kitty) this.write('\x1b[<u');
    // Leave the alternate screen only if it is open: elsewhere ?1049l would move the cursor to an old saved spot.
    this.write('\x1b[?2004l\x1b[?25h' + (this.altScreen ? '\x1b[?1049l' : ''));
    this.altScreen = false;
    this.inp.off('data', this.onData);
    this.out.off('resize', this.onResize);
    try {
      if (this.inp.isTTY) this.inp.setRawMode(false);
    } catch { /* ignore */ }
    this.inp.pause();
  }
}

let cleanupInstalled = false;
const cleanups: Array<() => void> = [];
export function installCleanup(fn: () => void): void {
  cleanups.push(fn);
  if (cleanupInstalled) return;
  cleanupInstalled = true;
  const run = () => {
    while (cleanups.length) {
      try {
        cleanups.pop()!();
      } catch { /* ignore */ }
    }
  };
  process.on('exit', run);
  for (const sig of ['SIGTERM', 'SIGHUP'] as const) {
    process.on(sig, () => {
      run();
      process.exit(128 + (sig === 'SIGTERM' ? 15 : 1));
    });
  }
  process.on('uncaughtException', (e) => {
    run();
    process.stderr.write(`\ncoding crashed: ${e?.stack ?? e}\n`);
    process.exit(1);
  });
}
