// Ctrl+O: full transcript with every tool input/output and thinking, in the alternate screen.
import type { Key } from './terminal.js';
import type { App } from './app.js';
import { dim, theme, truncate, stripAnsi } from './ansi.js';

export class Transcript {
  private top = -1;
  private lines: string[] = [];
  private prompts: number[] = [];
  private follow = true;
  private search: string | null = null;
  private query = '';
  private timer?: NodeJS.Timeout;

  constructor(private app: App, private onClose: () => void) {
    this.timer = setInterval(() => this.draw(), 500);
  }

  close(): void {
    clearInterval(this.timer);
    this.onClose();
  }

  private compute(): void {
    const w = this.app.r.width;
    const t = this.app.transcriptLines(w);
    this.lines = t.lines;
    this.prompts = t.prompts;
  }

  private get pageSize(): number {
    return Math.max(1, this.app.r.height - 1);
  }

  draw(): void {
    this.compute();
    const page = this.pageSize;
    const maxTop = Math.max(0, this.lines.length - page);
    if (this.top < 0 || this.follow) this.top = maxTop;
    this.top = Math.min(this.top, maxTop);
    const view = this.lines.slice(this.top, this.top + page);
    while (view.length < page) view.push('');
    const pct = this.lines.length ? Math.round(((this.top + page) / this.lines.length) * 100) : 100;
    const status = this.search !== null
      ? `${theme.accent('/')}${this.search}`
      : dim(`transcript · ${Math.min(100, pct)}% · ↑↓ scroll · space/b page · g/G top/bottom · {/} prompts · / search · q to close`);
    view.push(truncate(status, this.app.r.width));
    this.app.r.drawAlt(view, this.search !== null ? { row: page, col: 1 + this.search.length } : undefined);
  }

  private scroll(d: number): void {
    this.top = Math.max(0, this.top + d);
    this.follow = this.top >= this.lines.length - this.pageSize;
  }

  private find(next: boolean): void {
    if (!this.query) return;
    const q = this.query.toLowerCase();
    const from = this.top + (next ? 1 : 0);
    for (let i = from; i < this.lines.length; i++) {
      if (stripAnsi(this.lines[i]!).toLowerCase().includes(q)) {
        this.top = i;
        this.follow = false;
        return;
      }
    }
  }

  key(k: Key): void {
    if (this.search !== null) {
      if (k.name === 'escape') this.search = null;
      else if (k.name === 'enter') {
        this.query = this.search;
        this.search = null;
        this.find(false);
      } else if (k.name === 'backspace') this.search = this.search.slice(0, -1);
      else if (k.text) this.search += k.text;
      this.draw();
      return;
    }
    const page = this.pageSize;
    switch (true) {
      case k.name === 'q' || k.name === 'escape' || (k.ctrl && (k.name === 'o' || k.name === 'c')):
        this.close();
        return;
      case k.name === 'up' || k.name === 'k':
        this.scroll(-1);
        break;
      case k.name === 'down' || k.name === 'j':
        this.scroll(1);
        break;
      case k.name === 'pageup' || k.name === 'b' || (k.ctrl && k.name === 'u'):
        this.scroll(-page);
        break;
      case k.name === 'pagedown' || k.name === 'space' || (k.ctrl && k.name === 'd'):
        this.scroll(page);
        break;
      case k.name === 'home' || (k.name === 'g' && !k.shift):
        this.top = 0;
        this.follow = false;
        break;
      case k.name === 'end' || (k.name === 'g' && k.shift):
        this.follow = true;
        break;
      case k.text === '{': {
        const prev = [...this.prompts].reverse().find((p) => p < this.top);
        if (prev !== undefined) {
          this.top = prev;
          this.follow = false;
        }
        break;
      }
      case k.text === '}': {
        const next = this.prompts.find((p) => p > this.top);
        if (next !== undefined) {
          this.top = next;
          this.follow = false;
        }
        break;
      }
      case k.text === '/':
        this.search = '';
        break;
      case k.name === 'n':
        this.find(true);
        break;
    }
    this.draw();
  }
}
