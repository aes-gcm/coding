// Interactive widgets shown in the live region: select lists, text prompts, permission and question prompts.
import type { Key } from './terminal.js';
import { theme, dim, bold, truncate, width as strWidth, wrapText, pad } from './ansi.js';
import { Editor } from './editor.js';

export interface ModalView {
  lines: string[];
  cursor?: { row: number; col: number };
}

export interface Modal {
  render(width: number, height: number): ModalView;
  key(k: Key): void;
  paste?(text: string): void;
  /** Keep the prompt editor visible underneath. */
  showEditor?: boolean;
}

export function rule(width: number, label?: string): string {
  if (!label) return theme.border('─'.repeat(width));
  const l = ` ${label} `;
  return theme.border('──') + theme.accent(l) + theme.border('─'.repeat(Math.max(0, width - 2 - strWidth(l))));
}

// ---- fuzzy matching ---------------------------------------------------------------

/** Subsequence match score (higher is better); null when not matching. */
export function fuzzyScore(query: string, target: string): number | null {
  if (!query) return 0;
  const q = query.toLowerCase();
  const t = target.toLowerCase();
  if (t.startsWith(q)) return 1000 - t.length;
  const idx = t.indexOf(q);
  if (idx !== -1) return 800 - idx - t.length / 10;
  let ti = 0;
  let score = 0;
  let streak = 0;
  for (const ch of q) {
    const found = t.indexOf(ch, ti);
    if (found === -1) return null;
    streak = found === ti ? streak + 1 : 0;
    score += 10 + streak * 5 - Math.min(9, found - ti);
    if (found === 0 || /[\s/_\-.]/.test(t[found - 1] ?? '')) score += 8;
    ti = found + 1;
  }
  return score - t.length / 20;
}

// ---- select list ----------------------------------------------------------------------

export interface SelectItem<T> {
  label: string;
  value: T;
  description?: string;
  /** Right-aligned dim detail. */
  detail?: string;
  /** Extra text used only for filtering. */
  keywords?: string;
  disabled?: boolean;
  /** Section header shown above this item. */
  section?: string;
}

export interface SelectOptions<T> {
  title?: string;
  subtitle?: string;
  items: SelectItem<T>[];
  initial?: number;
  filterable?: boolean;
  /** Footer hint line. */
  hint?: string;
  maxVisible?: number;
  onSelect: (item: SelectItem<T>, index: number) => void;
  onCancel: () => void;
  /** Extra key handling (←/→, tab, ctrl+d…). Return true when handled. */
  onKey?: (k: Key, item: SelectItem<T> | undefined, list: SelectList<T>) => boolean;
  numbered?: boolean;
}

export class SelectList<T> implements Modal {
  index: number;
  query = '';
  private filtered: Array<{ item: SelectItem<T>; i: number }> = [];
  constructor(public o: SelectOptions<T>) {
    this.index = 0;
    this.refilter();
    if (o.initial !== undefined) {
      const at = this.filtered.findIndex((f) => f.i === o.initial);
      if (at >= 0) this.index = at;
    }
    this.skipDisabled(1);
  }

  setItems(items: SelectItem<T>[], keepValue = true): void {
    const cur = this.current?.value;
    this.o.items = items;
    this.refilter();
    if (keepValue && cur !== undefined) {
      const at = this.filtered.findIndex((f) => f.item.value === cur);
      if (at >= 0) this.index = at;
    }
  }

  get current(): SelectItem<T> | undefined {
    return this.filtered[this.index]?.item;
  }

  private refilter(): void {
    const q = this.query.trim();
    if (!q) this.filtered = this.o.items.map((item, i) => ({ item, i }));
    else {
      const scored = this.o.items
        .map((item, i) => ({ item, i, s: fuzzyScore(q, `${item.label} ${item.keywords ?? ''} ${item.description ?? ''}`) }))
        .filter((x) => x.s !== null && !x.item.disabled) as Array<{ item: SelectItem<T>; i: number; s: number }>;
      scored.sort((a, b) => b.s - a.s);
      this.filtered = scored;
    }
    this.index = Math.min(this.index, Math.max(0, this.filtered.length - 1));
  }

  private skipDisabled(dir: 1 | -1): void {
    let guard = 0;
    while (this.filtered[this.index]?.item.disabled && guard++ < this.filtered.length) {
      this.index = (this.index + dir + this.filtered.length) % this.filtered.length;
    }
  }

  move(d: number): void {
    if (!this.filtered.length) return;
    this.index = (this.index + d + this.filtered.length) % this.filtered.length;
    this.skipDisabled(d > 0 ? 1 : -1);
  }

  key(k: Key): void {
    if (this.o.onKey?.(k, this.current, this)) return;
    if (k.name === 'up' || (k.ctrl && k.name === 'p')) return this.move(-1);
    if (k.name === 'down' || (k.ctrl && k.name === 'n') || (k.name === 'tab' && !k.shift && !this.o.onKey)) return this.move(1);
    if (k.name === 'pageup') return this.move(-(this.o.maxVisible ?? 10));
    if (k.name === 'pagedown') return this.move(this.o.maxVisible ?? 10);
    if (k.name === 'escape' || (k.ctrl && k.name === 'c')) {
      if (this.query) {
        this.query = '';
        this.refilter();
        return;
      }
      return this.o.onCancel();
    }
    if (k.name === 'enter') {
      const f = this.filtered[this.index];
      if (f && !f.item.disabled) this.o.onSelect(f.item, f.i);
      return;
    }
    if (this.o.numbered && !this.o.filterable && k.text && /^[1-9]$/.test(k.text)) {
      const f = this.filtered[Number(k.text) - 1];
      if (f && !f.item.disabled) this.o.onSelect(f.item, f.i);
      return;
    }
    if (this.o.filterable) {
      if (k.name === 'backspace') {
        this.query = this.query.slice(0, -1);
        this.refilter();
        return;
      }
      if (k.text && !k.ctrl && !k.alt) {
        this.query += k.text;
        this.index = 0;
        this.refilter();
      }
    }
  }

  paste(text: string): void {
    if (!this.o.filterable) return;
    this.query += text.replace(/\s+/g, ' ');
    this.refilter();
  }

  render(width: number, height: number): ModalView {
    const lines: string[] = [];
    lines.push(rule(width, this.o.title));
    if (this.o.subtitle) for (const l of wrapText(this.o.subtitle, width - 2)) lines.push(' ' + dim(l));
    let cursor: ModalView['cursor'];
    if (this.o.filterable) {
      const q = `${theme.accent('⌕')} ${this.query}`;
      lines.push(' ' + q + (this.query ? '' : dim('type to filter')));
      cursor = { row: lines.length - 1, col: 3 + strWidth(this.query) };
    }
    const maxVisible = Math.max(3, Math.min(this.o.maxVisible ?? 12, height - lines.length - 4));
    const total = this.filtered.length;
    let start = Math.max(0, Math.min(this.index - Math.floor(maxVisible / 2), total - maxVisible));
    if (start < 0) start = 0;
    const end = Math.min(total, start + maxVisible);
    if (total === 0) lines.push('  ' + dim(this.query ? 'No matches' : 'Nothing here'));
    if (start > 0) lines.push('  ' + dim(`↑ ${start} more`));
    const numW = this.o.numbered ? String(end).length + 2 : 0;
    const labelW = Math.min(Math.max(...this.filtered.slice(start, end).map((f) => strWidth(f.item.label) + numW), 8) + 2, Math.floor(width * 0.45));
    for (let i = start; i < end; i++) {
      const { item } = this.filtered[i]!;
      if (item.section && !this.query) lines.push(' ' + dim(item.section));
      const sel = i === this.index;
      const num = this.o.numbered ? `${i + 1}. ` : '';
      const pointer = sel ? theme.accent('❯ ') : '  ';
      let label = truncate(num + item.label, labelW);
      label = item.disabled ? dim(label) : sel ? theme.selected(label) : label;
      const detail = item.detail ? dim(item.detail) : '';
      const descRoom = width - 2 - labelW - (item.detail ? strWidth(item.detail) + 2 : 0) - 2;
      const desc = item.description && descRoom > 8 ? dim(truncate(item.description, descRoom)) : '';
      let row = pointer + pad(label, labelW) + (desc ? ' ' + desc : '');
      if (detail) row = pad(row, width - strWidth(item.detail!) - 1) + detail;
      lines.push(truncate(row, width));
    }
    if (end < total) lines.push('  ' + dim(`↓ ${total - end} more`));
    if (this.o.hint) lines.push(' ' + dim(truncate(this.o.hint, width - 2)));
    return { lines, cursor };
  }
}

// ---- text prompt --------------------------------------------------------------------

export interface PromptOptions {
  title: string;
  message?: string;
  initial?: string;
  placeholder?: string;
  secret?: boolean;
  hint?: string;
  multiline?: boolean;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}

export class TextPrompt implements Modal {
  editor = new Editor();
  constructor(private o: PromptOptions) {
    if (o.initial) this.editor.setText(o.initial);
    this.editor.pasteCollapseChars = Infinity;
  }
  key(k: Key): void {
    const e = this.editor;
    if (k.name === 'escape' || (k.ctrl && k.name === 'c')) return this.o.onCancel();
    if (k.name === 'enter' && !(this.o.multiline && (k.shift || k.alt))) return this.o.onSubmit(e.text);
    // Ctrl+J is also Ctrl+Enter in the Windows console, where Shift+Enter arrives as Enter.
    if (k.name === 'enter' || (this.o.multiline && k.ctrl && k.name === 'j')) return e.insert('\n');
    editKey(e, k);
  }
  paste(text: string): void {
    this.editor.insert(this.o.multiline ? text : text.replace(/\r?\n/g, ' ').trim(), true);
  }
  render(width: number): ModalView {
    const lines = [rule(width, this.o.title)];
    if (this.o.message) for (const l of wrapText(this.o.message, width - 2)) lines.push(' ' + l);
    const shown = this.o.secret ? '•'.repeat(Math.min(this.editor.text.length, width - 6)) : undefined;
    let cursor: ModalView['cursor'];
    if (shown !== undefined) {
      lines.push(` ${theme.accent('›')} ${shown}`);
      cursor = { row: lines.length - 1, col: 3 + shown.length };
    } else {
      const lay = this.editor.layout(width - 1, ` ${theme.accent('›')} `, '   ');
      const base = lines.length;
      lines.push(...lay.lines);
      if (!this.editor.text && this.o.placeholder) lines[base] = ` ${theme.accent('›')} ${dim(this.o.placeholder)}`;
      cursor = { row: base + lay.cursor.row, col: lay.cursor.col };
    }
    lines.push(' ' + dim(this.o.hint ?? 'enter to confirm · esc to cancel'));
    return { lines, cursor };
  }
}

/** Shared readline-style editing keys. Returns true when handled. */
export function editKey(e: Editor, k: Key): boolean {
  if (k.ctrl && !k.alt) {
    switch (k.name) {
      case 'a': e.home(); return true;
      case 'e': e.end(); return true;
      case 'b': e.left(); return true;
      case 'f': e.right(); return true;
      case 'h': e.backspace(); return true;
      case 'd': e.deleteForward(); return true;
      case 'w': e.deleteWordBack(); return true;
      case 'u': e.killToStart(); return true;
      case 'k': e.killToEnd(); return true;
      case 'y': e.yank(); return true;
      case '_': case 'z': e.undo(); return true;
      case 'left': e.wordLeft(); return true;
      case 'right': e.wordRight(); return true;
      case 'backspace': e.deleteWordBack(); return true;
      case 'delete': e.deleteWordForward(); return true;
    }
  }
  if (k.alt && !k.ctrl) {
    switch (k.name) {
      case 'b': case 'left': e.wordLeft(); return true;
      case 'f': case 'right': e.wordRight(); return true;
      case 'backspace': e.deleteWordBack(); return true;
      case 'd': case 'delete': e.deleteWordForward(); return true;
    }
  }
  switch (k.name) {
    case 'left': e.left(); return true;
    case 'right': e.right(); return true;
    case 'home': e.home(); return true;
    case 'end': e.end(); return true;
    case 'backspace': e.backspace(); return true;
    case 'delete': e.deleteForward(); return true;
  }
  if (k.text && !k.ctrl && !k.alt) {
    e.insert(k.text);
    return true;
  }
  return false;
}

// ---- confirm-style choice list with optional feedback --------------------------------------

export interface ChoiceOption {
  label: string;
  /** When set, choosing this option asks for text first. */
  feedbackPrompt?: string;
}

export interface ChoiceOptions {
  title: string;
  body: string[];
  question: string;
  options: ChoiceOption[];
  onChoose: (index: number, feedback?: string) => void;
  onCancel: () => void;
  initial?: number;
}

export class ChoicePrompt implements Modal {
  index: number;
  private feedback: Editor | null = null;
  constructor(private o: ChoiceOptions) {
    this.index = o.initial ?? 0;
  }
  key(k: Key): void {
    if (this.feedback) {
      if (k.name === 'escape') {
        this.feedback = null;
        return;
      }
      if (k.name === 'enter') return this.o.onChoose(this.index, this.feedback.text.trim());
      editKey(this.feedback, k);
      return;
    }
    if (k.name === 'up' || (k.ctrl && k.name === 'p')) this.index = (this.index - 1 + this.o.options.length) % this.o.options.length;
    else if (k.name === 'down' || (k.ctrl && k.name === 'n') || k.name === 'tab') this.index = (this.index + 1) % this.o.options.length;
    else if (k.name === 'escape' || (k.ctrl && k.name === 'c')) this.o.onCancel();
    else if (k.name === 'enter') this.choose(this.index);
    else if (k.text && /^[1-9]$/.test(k.text) && Number(k.text) <= this.o.options.length) this.choose(Number(k.text) - 1);
  }
  private choose(i: number): void {
    this.index = i;
    const opt = this.o.options[i]!;
    if (opt.feedbackPrompt) {
      this.feedback = new Editor();
      return;
    }
    this.o.onChoose(i);
  }
  paste(text: string): void {
    this.feedback?.insert(text.replace(/\r?\n/g, ' '), true);
  }
  render(width: number, height: number): ModalView {
    const lines: string[] = [rule(width, this.o.title)];
    const room = Math.max(4, height - this.o.options.length - 8);
    const body = this.o.body.length > room ? [...this.o.body.slice(0, room - 1), dim(`… +${this.o.body.length - room + 1} lines`)] : this.o.body;
    for (const l of body) lines.push(truncate(' ' + l, width));
    lines.push('');
    lines.push(' ' + bold(this.o.question));
    this.o.options.forEach((opt, i) => {
      const sel = i === this.index;
      const label = `${i + 1}. ${opt.label}`;
      lines.push(truncate((sel ? theme.accent('❯ ') : '  ') + (sel ? theme.selected(label) : label), width));
    });
    let cursor: ModalView['cursor'];
    if (this.feedback) {
      const prompt = this.o.options[this.index]!.feedbackPrompt!;
      lines.push('');
      lines.push(' ' + dim(prompt));
      const lay = this.feedback.layout(width - 1, ` ${theme.accent('›')} `, '   ');
      const base = lines.length;
      lines.push(...lay.lines);
      cursor = { row: base + lay.cursor.row, col: lay.cursor.col };
      lines.push(' ' + dim('enter to send · esc to go back'));
    } else {
      lines.push(' ' + dim('enter to choose · esc to cancel'));
    }
    return { lines, cursor };
  }
}
