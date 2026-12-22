// Inline renderer. Finished output is printed once into the normal scrollback (so the terminal's own
// scrolling, search and copy work); only a small live region at the bottom is redrawn, by diffing lines
// inside a synchronized-output frame. On resize everything is re-flowed to the new width.
import type { Terminal } from './terminal.js';

const SYNC_ON = '\x1b[?2026h';
const SYNC_OFF = '\x1b[?2026l';
const HIDE = '\x1b[?25l';
const SHOW = '\x1b[?25h';

export interface Frame {
  lines: string[];
  /** Where to put the terminal cursor (row within `lines`, column). Hidden if absent. */
  cursor?: { row: number; col: number };
}

export class Renderer {
  private prev: string[] = [];
  /** Cursor row (relative to the live region's top) after the last frame. */
  private cursorRow = 0;
  private pendingStatic: string[] = [];
  private altScreen = false;
  private scheduled = false;
  private lastWidth: number;
  /** Produces the live frame. */
  frame: () => Frame = () => ({ lines: [] });
  /** Produces the whole static history, for re-flow after a resize. */
  history: (width: number) => string[] = () => [];

  private closed = false;

  constructor(private term: Terminal) {
    this.lastWidth = term.width;
  }

  get width(): number {
    return this.term.width;
  }

  get height(): number {
    return this.term.height;
  }

  /** Lines to print permanently above the live region. */
  commit(lines: string[]): void {
    if (lines.length === 0) return;
    this.pendingStatic.push(...lines);
    this.schedule();
  }

  /** After close() nothing is drawn any more (late timers during exit). */
  close(): void {
    this.closed = true;
  }

  schedule(): void {
    if (this.scheduled || this.closed) return;
    this.scheduled = true;
    setTimeout(() => {
      this.scheduled = false;
      this.draw();
    }, 16);
  }

  /** Draw immediately. */
  draw(): void {
    if (this.altScreen || this.closed) return;
    const f = this.frame();
    const height = this.term.height;
    let lines = f.lines;
    let cursor = f.cursor;
    // The live region cannot be taller than the screen (the cursor cannot move above row 0).
    const maxLive = Math.max(1, height - 1);
    if (lines.length > maxLive) {
      const cut = lines.length - maxLive;
      lines = lines.slice(cut);
      if (cursor) cursor = cursor.row - cut >= 0 ? { row: cursor.row - cut, col: cursor.col } : undefined;
    }
    let out = SYNC_ON + HIDE;
    // Back to the top of the live region.
    if (this.cursorRow > 0) out += `\x1b[${this.cursorRow}A`;
    out += '\r';
    let start = 0;
    if (this.pendingStatic.length) {
      out += '\x1b[J' + this.pendingStatic.join('\r\n') + '\r\n';
      this.pendingStatic = [];
      this.prev = [];
    } else {
      // First line that differs; everything from there down is rewritten.
      while (start < lines.length && start < this.prev.length && lines[start] === this.prev[start]) start++;
      if (start === lines.length && lines.length === this.prev.length) {
        // Nothing changed: just restore the cursor.
        out += this.placeCursor(lines.length, cursor, 0);
        this.term.write(out + SYNC_OFF);
        return;
      }
      if (start > 0) out += `\x1b[${start}B`;
      out += '\r';
    }
    out += '\x1b[J';
    out += lines.slice(start).join('\r\n');
    const endRow = lines.length === 0 ? 0 : lines.length - 1;
    out += this.placeCursor(lines.length, cursor, endRow);
    this.prev = lines;
    this.term.write(out + SYNC_OFF);
  }

  /** Move from the end of the last written line to the cursor position, and remember where we are. */
  private placeCursor(count: number, cursor: Frame['cursor'], fromRow: number): string {
    let out = '';
    if (count === 0) {
      this.cursorRow = 0;
      return out;
    }
    // When nothing was rewritten we are at the region's top row; otherwise at fromRow (end of last line).
    const at = fromRow;
    const target = cursor ? Math.min(cursor.row, count - 1) : count - 1;
    if (at > target) out += `\x1b[${at - target}A`;
    else if (target > at) out += `\x1b[${target - at}B`;
    out += '\r';
    if (cursor) {
      if (cursor.col > 0) out += `\x1b[${cursor.col}C`;
      out += SHOW;
    }
    this.cursorRow = target;
    return out;
  }

  /** Re-flow everything after a width change (clears the screen and scrollback, like other inline TUIs). */
  reflow(): void {
    if (this.altScreen) {
      this.lastWidth = this.term.width;
      return;
    }
    const w = this.term.width;
    this.lastWidth = w;
    const hist = this.history(w);
    this.pendingStatic = [];
    this.prev = [];
    this.cursorRow = 0;
    this.term.write(SYNC_ON + '\x1b[2J\x1b[3J\x1b[H' + (hist.length ? hist.join('\r\n') + '\r\n' : '') + SYNC_OFF);
    this.draw();
  }

  widthChanged(): boolean {
    return this.term.width !== this.lastWidth;
  }

  /** Clear the live region (before exit or handing the terminal to another program). */
  clearLive(): void {
    let out = SYNC_ON;
    if (this.cursorRow > 0) out += `\x1b[${this.cursorRow}A`;
    out += '\r\x1b[J' + SHOW + SYNC_OFF;
    this.term.write(out);
    this.prev = [];
    this.cursorRow = 0;
  }

  /** Clear the whole screen and scrollback, then redraw the live region (Ctrl+L / /clear). */
  clearScreen(keepHistory: boolean): void {
    this.term.write('\x1b[2J\x1b[3J\x1b[H');
    this.prev = [];
    this.cursorRow = 0;
    this.pendingStatic = [];
    if (keepHistory) {
      const hist = this.history(this.term.width);
      if (hist.length) this.term.write(hist.join('\r\n') + '\r\n');
    }
    this.draw();
  }

  enterAlt(): void {
    if (this.altScreen) return;
    this.clearLive();
    this.altScreen = true;
    this.term.altScreen = true;
    this.term.write('\x1b[?1049h\x1b[H\x1b[2J');
  }

  exitAlt(): void {
    if (!this.altScreen) return;
    this.altScreen = false;
    this.term.altScreen = false;
    this.term.write('\x1b[?1049l');
    this.prev = [];
    this.cursorRow = 0;
    if (this.widthChanged()) this.reflow();
    else this.draw();
  }

  get inAlt(): boolean {
    return this.altScreen;
  }

  /** Full-screen draw while in the alternate screen. */
  drawAlt(lines: string[], cursor?: { row: number; col: number }): void {
    if (!this.altScreen) return;
    const h = this.term.height;
    const out = lines.slice(0, h).map((l, i) => `\x1b[${i + 1};1H${l}\x1b[K`).join('');
    let tail = '';
    for (let i = lines.length; i < h; i++) tail += `\x1b[${i + 1};1H\x1b[K`;
    const cur = cursor ? `\x1b[${cursor.row + 1};${cursor.col + 1}H${SHOW}` : HIDE;
    this.term.write(SYNC_ON + HIDE + out + tail + cur + SYNC_OFF);
  }
}
