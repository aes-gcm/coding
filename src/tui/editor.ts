// The prompt editor: multi-line text with a cursor, readline-style editing, undo, a kill ring,
// history, and atomic placeholders for large pastes and images.
import type { ImagePart } from '../core/types.js';
import { width as strWidth, theme, dim } from './ansi.js';

const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const PLACEHOLDER = /\[Pasted text #(\d+)(?: \+\d+ lines?)?\]|\[Image #(\d+)\]/g;

export interface EditorSnapshot {
  text: string;
  cursor: number;
}

export interface Expanded {
  text: string;
  display: string;
  images: ImagePart[];
  pastes: Record<string, string>;
}

function graphemeBoundaries(s: string): number[] {
  const out: number[] = [];
  for (const g of seg.segment(s)) out.push(g.index);
  out.push(s.length);
  return out;
}

export class Editor {
  text = '';
  cursor = 0;
  pastes = new Map<number, string>();
  images = new Map<number, ImagePart>();
  private pasteSeq = 0;
  private imageSeq = 0;
  private undoStack: EditorSnapshot[] = [];
  private redoStack: EditorSnapshot[] = [];
  private lastUndoAt = 0;
  private kill = '';
  /** Preferred column for vertical movement. */
  private goalCol: number | null = null;
  pasteCollapseChars = 800;

  // ---- history -------------------------------------------------------------------
  history: string[] = [];
  historyPastes: Array<Record<string, string> | undefined> = [];
  private historyIndex = -1;
  private draft: EditorSnapshot | null = null;

  get empty(): boolean {
    return this.text.length === 0;
  }

  snapshot(): EditorSnapshot {
    return { text: this.text, cursor: this.cursor };
  }

  private saveUndo(force = false): void {
    const now = Date.now();
    // Group fast typing into one undo step.
    if (!force && now - this.lastUndoAt < 600 && this.undoStack.length) {
      this.lastUndoAt = now;
      return;
    }
    this.lastUndoAt = now;
    this.undoStack.push(this.snapshot());
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack = [];
  }

  undo(): void {
    const s = this.undoStack.pop();
    if (!s) return;
    this.redoStack.push(this.snapshot());
    this.text = s.text;
    this.cursor = Math.min(s.cursor, s.text.length);
    this.lastUndoAt = 0;
  }

  redo(): void {
    const s = this.redoStack.pop();
    if (!s) return;
    this.undoStack.push(this.snapshot());
    this.text = s.text;
    this.cursor = Math.min(s.cursor, s.text.length);
  }

  setText(text: string, cursor = text.length): void {
    this.saveUndo(true);
    this.text = text;
    this.cursor = Math.max(0, Math.min(cursor, text.length));
    this.goalCol = null;
  }

  clear(): void {
    if (this.text) this.saveUndo(true);
    this.text = '';
    this.cursor = 0;
    this.goalCol = null;
    this.historyIndex = -1;
    this.draft = null;
  }

  /** Reset placeholders after a submit (keeps nothing that was attached). */
  resetAttachments(): void {
    this.pastes.clear();
    this.images.clear();
  }

  // ---- placeholders ----------------------------------------------------------------

  /** Placeholder ranges that refer to real attachments. */
  private placeholders(): Array<{ start: number; end: number }> {
    const out: Array<{ start: number; end: number }> = [];
    PLACEHOLDER.lastIndex = 0;
    for (let m = PLACEHOLDER.exec(this.text); m; m = PLACEHOLDER.exec(this.text)) {
      const id = Number(m[1] ?? m[2]);
      if ((m[1] && this.pastes.has(id)) || (m[2] && this.images.has(id))) out.push({ start: m.index, end: m.index + m[0].length });
    }
    return out;
  }

  private placeholderAt(pos: number, side: 'before' | 'after' | 'inside'): { start: number; end: number } | undefined {
    for (const p of this.placeholders()) {
      if (side === 'before' && pos === p.end) return p;
      if (side === 'after' && pos === p.start) return p;
      if (side === 'inside' && pos > p.start && pos < p.end) return p;
    }
    return undefined;
  }

  insertPaste(raw: string): void {
    const content = raw.replace(/\r\n?/g, '\n');
    const lines = content.split('\n').length;
    if (content.length > this.pasteCollapseChars || lines > 3 && content.length > 200) {
      const id = ++this.pasteSeq;
      this.pastes.set(id, content);
      const label = lines > 1 ? `[Pasted text #${id} +${lines} lines]` : `[Pasted text #${id}]`;
      this.insert(label, true);
      return;
    }
    this.insert(content, true);
  }

  insertImage(img: ImagePart): void {
    const id = ++this.imageSeq;
    this.images.set(id, img);
    this.insert(`[Image #${id}]`, true);
  }

  /** Placeholders expanded for the model; display keeps them for history and the transcript. */
  expand(): Expanded {
    const images: ImagePart[] = [];
    const pastes: Record<string, string> = {};
    PLACEHOLDER.lastIndex = 0;
    const text = this.text.replace(PLACEHOLDER, (m, pid, iid) => {
      if (pid && this.pastes.has(Number(pid))) {
        pastes[m] = this.pastes.get(Number(pid))!;
        return this.pastes.get(Number(pid))!;
      }
      if (iid && this.images.has(Number(iid))) {
        images.push(this.images.get(Number(iid))!);
        return m;
      }
      return m;
    });
    return { text, display: this.text, images, pastes };
  }

  /** Restore text that contains placeholders (history, rewind). */
  restore(display: string, pastes?: Record<string, string>): void {
    let text = display;
    if (pastes) {
      for (const [label, content] of Object.entries(pastes)) {
        const id = ++this.pasteSeq;
        this.pastes.set(id, content);
        const lines = content.split('\n').length;
        text = text.split(label).join(lines > 1 ? `[Pasted text #${id} +${lines} lines]` : `[Pasted text #${id}]`);
      }
    }
    this.setText(text);
  }

  // ---- editing ----------------------------------------------------------------------

  insert(s: string, forceUndo = false): void {
    if (!s) return;
    this.saveUndo(forceUndo || s.length > 1);
    // Never insert inside a placeholder.
    const inside = this.placeholderAt(this.cursor, 'inside');
    if (inside) this.cursor = inside.end;
    this.text = this.text.slice(0, this.cursor) + s + this.text.slice(this.cursor);
    this.cursor += s.length;
    this.goalCol = null;
    this.historyIndex = -1;
  }

  private prevPos(pos: number): number {
    if (pos <= 0) return 0;
    const ph = this.placeholderAt(pos, 'before');
    if (ph) return ph.start;
    const from = Math.max(0, pos - 32);
    const b = graphemeBoundaries(this.text.slice(from, pos + 8));
    let best = from;
    for (const x of b) if (from + x < pos) best = from + x;
    return best;
  }

  private nextPos(pos: number): number {
    if (pos >= this.text.length) return this.text.length;
    const ph = this.placeholderAt(pos, 'after');
    if (ph) return ph.end;
    const b = graphemeBoundaries(this.text.slice(pos, pos + 32));
    for (const x of b) if (x > 0) return pos + x;
    return this.text.length;
  }

  left(): void {
    this.cursor = this.prevPos(this.cursor);
    this.goalCol = null;
  }

  right(): void {
    this.cursor = this.nextPos(this.cursor);
    this.goalCol = null;
  }

  backspace(): void {
    if (this.cursor === 0) return;
    const start = this.prevPos(this.cursor);
    this.saveUndo(this.placeholderAt(this.cursor, 'before') !== undefined);
    this.text = this.text.slice(0, start) + this.text.slice(this.cursor);
    this.cursor = start;
    this.goalCol = null;
  }

  deleteForward(): void {
    if (this.cursor >= this.text.length) return;
    const end = this.nextPos(this.cursor);
    this.saveUndo();
    this.text = this.text.slice(0, this.cursor) + this.text.slice(end);
    this.goalCol = null;
  }

  private isWordChar(ch: string): boolean {
    return /[\p{L}\p{N}_]/u.test(ch);
  }

  private wordStartBefore(pos: number): number {
    let i = pos;
    const ph = this.placeholderAt(i, 'before');
    if (ph) return ph.start;
    while (i > 0 && !this.isWordChar(this.text[i - 1]!)) i--;
    while (i > 0 && this.isWordChar(this.text[i - 1]!)) i--;
    return i;
  }

  private wordEndAfter(pos: number): number {
    let i = pos;
    const ph = this.placeholderAt(i, 'after');
    if (ph) return ph.end;
    while (i < this.text.length && !this.isWordChar(this.text[i]!)) i++;
    while (i < this.text.length && this.isWordChar(this.text[i]!)) i++;
    return i;
  }

  wordLeft(): void {
    this.cursor = this.wordStartBefore(this.cursor);
    this.goalCol = null;
  }

  wordRight(): void {
    this.cursor = this.wordEndAfter(this.cursor);
    this.goalCol = null;
  }

  /** Ctrl+W / Alt+Backspace. A placeholder the deletion reaches into goes as a whole. */
  deleteWordBack(): void {
    if (this.cursor === 0) return;
    let start = this.wordStartBefore(this.cursor);
    const inside = this.placeholders().find((p) => start > p.start && start < p.end);
    if (inside) start = inside.start;
    this.saveUndo(true);
    this.kill = this.text.slice(start, this.cursor);
    this.text = this.text.slice(0, start) + this.text.slice(this.cursor);
    this.cursor = start;
  }

  deleteWordForward(): void {
    let end = this.wordEndAfter(this.cursor);
    const inside = this.placeholders().find((p) => end > p.start && end < p.end);
    if (inside) end = inside.end;
    this.saveUndo(true);
    this.kill = this.text.slice(this.cursor, end);
    this.text = this.text.slice(0, this.cursor) + this.text.slice(end);
  }

  private lineStart(pos = this.cursor): number {
    return this.text.lastIndexOf('\n', pos - 1) + 1;
  }

  private lineEnd(pos = this.cursor): number {
    const i = this.text.indexOf('\n', pos);
    return i === -1 ? this.text.length : i;
  }

  home(): void {
    this.cursor = this.lineStart();
    this.goalCol = null;
  }

  end(): void {
    this.cursor = this.lineEnd();
    this.goalCol = null;
  }

  /** Ctrl+K: kill to end of line (or the newline itself at end of line). */
  killToEnd(): void {
    let end = this.lineEnd();
    if (end === this.cursor && end < this.text.length) end++;
    const inside = this.placeholders().find((p) => end > p.start && end < p.end);
    if (inside) end = inside.end;
    if (end === this.cursor) return;
    this.saveUndo(true);
    this.kill = this.text.slice(this.cursor, end);
    this.text = this.text.slice(0, this.cursor) + this.text.slice(end);
  }

  /** Ctrl+U: kill to start of line. */
  killToStart(): void {
    let start = this.lineStart();
    if (start === this.cursor && start > 0) start--;
    const inside = this.placeholders().find((p) => start > p.start && start < p.end);
    if (inside) start = inside.start;
    if (start === this.cursor) return;
    this.saveUndo(true);
    this.kill = this.text.slice(start, this.cursor);
    this.text = this.text.slice(0, start) + this.text.slice(this.cursor);
    this.cursor = start;
  }

  yank(): void {
    if (this.kill) this.insert(this.kill, true);
  }

  get onFirstLine(): boolean {
    return this.text.lastIndexOf('\n', this.cursor - 1) === -1;
  }

  get onLastLine(): boolean {
    return this.text.indexOf('\n', this.cursor) === -1;
  }

  private col(pos: number): number {
    return strWidth(this.text.slice(this.lineStart(pos), pos));
  }

  private posAtCol(lineStart: number, col: number): number {
    const end = this.lineEnd(lineStart);
    let pos = lineStart;
    while (pos < end) {
      const next = this.nextPos(pos);
      if (strWidth(this.text.slice(lineStart, next)) > col) break;
      pos = next;
    }
    return pos;
  }

  /** Move up a logical line. Returns false when already on the first line. */
  up(): boolean {
    if (this.onFirstLine) return false;
    const col = this.goalCol ?? this.col(this.cursor);
    const prevStart = this.lineStart(this.lineStart() - 1);
    this.cursor = this.posAtCol(prevStart, col);
    this.goalCol = col;
    return true;
  }

  down(): boolean {
    if (this.onLastLine) return false;
    const col = this.goalCol ?? this.col(this.cursor);
    const nextStart = this.lineEnd() + 1;
    this.cursor = this.posAtCol(nextStart, col);
    this.goalCol = col;
    return true;
  }

  // ---- history navigation ----------------------------------------------------------

  historyPrev(): boolean {
    if (this.historyIndex + 1 >= this.history.length) return false;
    if (this.historyIndex === -1) this.draft = this.snapshot();
    this.historyIndex++;
    const t = this.history[this.historyIndex]!;
    this.restore(t, this.historyPastes[this.historyIndex]);
    this.cursor = this.lineEnd(0) === this.text.length ? this.text.length : this.lineEnd(0);
    return true;
  }

  historyNext(): boolean {
    if (this.historyIndex < 0) return false;
    this.historyIndex--;
    if (this.historyIndex === -1) {
      const d = this.draft ?? { text: '', cursor: 0 };
      this.text = d.text;
      this.cursor = d.cursor;
      this.draft = null;
      return true;
    }
    this.restore(this.history[this.historyIndex]!, this.historyPastes[this.historyIndex]);
    return true;
  }

  get browsingHistory(): boolean {
    return this.historyIndex >= 0;
  }

  // ---- layout --------------------------------------------------------------------

  /**
   * Wrap the text into visual lines of `width` columns (after the prompt prefix) and locate the cursor.
   * Placeholders are highlighted.
   */
  layout(width: number, prefix: string, contPrefix: string): { lines: string[]; cursor: { row: number; col: number } } {
    const pw = strWidth(prefix);
    const avail = Math.max(4, width - pw);
    const marks = new Uint8Array(this.text.length);
    for (const p of this.placeholders()) marks.fill(1, p.start, p.end);
    const lines: string[] = [];
    let row = 0;
    let curRow = 0;
    let curCol = pw;
    let line = '';
    let lineW = 0;
    let styled = false;
    const style = (s: string) => theme.accent(s);
    const flush = () => {
      lines.push((row === 0 ? prefix : contPrefix) + line);
      row++;
      line = '';
      lineW = 0;
    };
    let idx = 0;
    const segs = [...seg.segment(this.text)];
    for (const g of segs) {
      if (idx === this.cursor) {
        curRow = row;
        curCol = pw + lineW;
      }
      const ch = g.segment;
      if (ch === '\n') {
        flush();
        idx += ch.length;
        continue;
      }
      const w = strWidth(ch);
      if (lineW + w > avail) {
        flush();
        if (idx === this.cursor) {
          curRow = row;
          curCol = pw;
        }
      }
      const isMark = marks[idx] === 1;
      if (isMark !== styled) styled = isMark;
      line += isMark ? style(ch) : ch;
      lineW += w;
      idx += ch.length;
    }
    if (this.cursor >= this.text.length) {
      if (lineW >= avail) {
        flush();
        curRow = row;
        curCol = pw;
      } else {
        curRow = row;
        curCol = pw + lineW;
      }
    }
    flush();
    return { lines, cursor: { row: curRow, col: curCol } };
  }

  /** Text before the cursor on the current line (for @ and / completion). */
  get lineBeforeCursor(): string {
    return this.text.slice(this.lineStart(), this.cursor);
  }

  /** The word being typed at the cursor (for completions): start index and text. */
  currentToken(): { start: number; text: string } {
    let i = this.cursor;
    while (i > 0 && !/\s/.test(this.text[i - 1]!)) i--;
    return { start: i, text: this.text.slice(i, this.cursor) };
  }

  replaceRange(start: number, end: number, s: string): void {
    this.saveUndo(true);
    this.text = this.text.slice(0, start) + s + this.text.slice(end);
    this.cursor = start + s.length;
  }
}

export const hint = (s: string) => dim(s);
