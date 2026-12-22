// Permission prompts, AskUserQuestion and plan approval.
import type { Key } from './terminal.js';
import type { PermissionAnswer, PermissionRequest } from '../agent/agent.js';
import type { Question } from '../tools/types.js';
import { ChoicePrompt, editKey, rule, type Modal, type ModalView } from './widgets.js';
import { Editor } from './editor.js';
import { theme, dim, bold, truncate, wrapText } from './ansi.js';
import { renderDiff } from './views.js';
import { highlightCode } from './highlight.js';

function previewBody(req: PermissionRequest, width: number): { title: string; body: string[]; question: string } {
  const t = req.tool;
  const input = req.input as Record<string, any>;
  const w = width - 4;
  const who = req.agentLabel ? ` · agent: ${req.agentLabel}` : '';
  if (t.name === 'Bash') {
    const cmd = String(input.command ?? '');
    const body = highlightCode(cmd, 'bash').split('\n').flatMap((l) => wrapText(l, w)).map((l) => '  ' + l);
    if (input.description) body.push('  ' + dim(String(input.description)));
    return { title: `Bash command${who}`, body, question: 'Do you want to run this command?' };
  }
  if (req.preview?.kind === 'diff') {
    const d = req.preview;
    const body = renderDiff(d.path, d.diff, w, 40).map((l) => '  ' + l);
    const path = req.title.replace(/^\w+\((.*)\)$/, '$1');
    return { title: `${d.created ? 'Create file' : 'Edit file'}${who}`, body: [bold(' ' + path), ...body], question: d.created ? `Do you want to create ${path}?` : `Do you want to make this edit to ${path}?` };
  }
  if (req.preview?.kind === 'text') return { title: `${t.name}${who}`, body: wrapText(req.preview.text, w).map((l) => '  ' + l), question: 'Do you want to proceed?' };
  if (t.name === 'WebFetch') return { title: `Fetch${who}`, body: ['  ' + String(input.url ?? '')], question: 'Do you want to allow this fetch?' };
  const json = JSON.stringify(input, null, 2);
  const lines = json.split('\n').flatMap((l) => wrapText(l, w)).map((l) => '  ' + dim(l));
  return { title: `${t.kind === 'mcp' ? 'MCP tool' : t.name}${who}`, body: ['  ' + bold(req.title), ...lines.slice(0, 30)], question: 'Do you want to proceed?' };
}

export function permissionModal(req: PermissionRequest, width: number, done: (a: PermissionAnswer) => void): Modal {
  const { title, body, question } = previewBody(req, width);
  return new ChoicePrompt({
    title,
    body,
    question,
    options: [
      { label: 'Yes' },
      { label: `Yes, and don't ask again for ${req.suggestion.label} this session` },
      { label: 'No, and tell the agent what to do differently', feedbackPrompt: 'What should the agent do instead?' },
    ],
    onChoose: (i, feedback) => {
      if (i === 0) done({ action: 'allow' });
      else if (i === 1) done({ action: 'allow_always' });
      else done({ action: 'deny', feedback });
    },
    onCancel: () => done({ action: 'deny' }),
  });
}

/** AskUserQuestion: one tab per question, options plus a free-form answer. */
export class QuestionModal implements Modal {
  private q = 0;
  private sel: number[];
  private multi: Array<Set<number>>;
  private other: Editor[];
  private typing = false;
  constructor(private questions: Question[], private done: (answers: Record<string, string> | null) => void) {
    this.sel = questions.map(() => 0);
    this.multi = questions.map(() => new Set());
    this.other = questions.map(() => new Editor());
  }

  private get cur(): Question {
    return this.questions[this.q]!;
  }

  private optionCount(): number {
    return this.cur.options.length + 1;
  }

  private answer(i: number): string {
    const q = this.questions[i]!;
    const otherText = this.other[i]!.text.trim();
    if (q.multiSelect) {
      const picked = [...this.multi[i]!].sort().map((k) => (k < q.options.length ? q.options[k]!.label : otherText)).filter(Boolean);
      return picked.join(', ');
    }
    const s = this.sel[i]!;
    return s < q.options.length ? q.options[s]!.label : otherText;
  }

  private next(): void {
    if (this.q < this.questions.length - 1) {
      this.q++;
      this.typing = false;
      return;
    }
    const out: Record<string, string> = {};
    this.questions.forEach((q, i) => (out[q.question] = this.answer(i)));
    this.done(out);
  }

  key(k: Key): void {
    const n = this.optionCount();
    const isOther = this.sel[this.q] === n - 1;
    if (this.typing) {
      if (k.name === 'escape') {
        this.typing = false;
        return;
      }
      if (k.name === 'enter') {
        this.typing = false;
        if (this.cur.multiSelect) {
          if (this.other[this.q]!.text.trim()) this.multi[this.q]!.add(n - 1);
          return;
        }
        if (this.other[this.q]!.text.trim()) this.next();
        return;
      }
      editKey(this.other[this.q]!, k);
      return;
    }
    if (k.name === 'escape' || (k.ctrl && k.name === 'c')) return this.done(null);
    if (k.name === 'up') this.sel[this.q] = (this.sel[this.q]! - 1 + n) % n;
    else if (k.name === 'down') this.sel[this.q] = (this.sel[this.q]! + 1) % n;
    else if (k.name === 'left' && this.q > 0) this.q--;
    else if ((k.name === 'right' || k.name === 'tab') && this.q < this.questions.length - 1) this.q++;
    else if (k.name === 'space' && this.cur.multiSelect) {
      const s = this.sel[this.q]!;
      if (s === n - 1) {
        this.typing = true;
        return;
      }
      const set = this.multi[this.q]!;
      if (set.has(s)) set.delete(s);
      else set.add(s);
    } else if (k.name === 'enter') {
      if (isOther && !this.other[this.q]!.text.trim()) {
        this.typing = true;
        return;
      }
      if (this.cur.multiSelect && this.multi[this.q]!.size === 0 && !isOther) this.multi[this.q]!.add(this.sel[this.q]!);
      this.next();
    } else if (k.text && /^[1-9]$/.test(k.text) && Number(k.text) <= n) {
      this.sel[this.q] = Number(k.text) - 1;
      if (this.sel[this.q] === n - 1) this.typing = true;
      else if (!this.cur.multiSelect) this.next();
    } else if (isOther && k.text) {
      this.typing = true;
      editKey(this.other[this.q]!, k);
    }
  }

  paste(text: string): void {
    this.typing = true;
    this.other[this.q]!.insert(text.replace(/\r?\n/g, ' '), true);
  }

  render(width: number): ModalView {
    const lines: string[] = [rule(width, 'Question')];
    if (this.questions.length > 1) {
      const tabs = this.questions.map((q, i) => {
        const label = ` ${q.header ?? `Q${i + 1}`} `;
        const answered = this.answer(i) !== '';
        return i === this.q ? theme.selected(`[${label.trim()}]`) : answered ? label : dim(label);
      });
      lines.push(' ' + tabs.join(' '));
    }
    for (const l of wrapText(this.cur.question, width - 2)) lines.push(' ' + bold(l));
    if (this.cur.multiSelect) lines.push(' ' + dim('Select all that apply (space to toggle)'));
    const n = this.optionCount();
    let cursor: ModalView['cursor'];
    for (let i = 0; i < n; i++) {
      const sel = this.sel[this.q] === i;
      const isOther = i === n - 1;
      const checked = this.cur.multiSelect ? (this.multi[this.q]!.has(i) ? theme.accent('[x] ') : '[ ] ') : '';
      const pointer = sel ? theme.accent('❯ ') : '  ';
      if (isOther) {
        const ed = this.other[this.q]!;
        const label = `${i + 1}. ${checked}`;
        if (this.typing || ed.text) {
          const lay = ed.layout(width - 2, pointer + label, '      ');
          if (this.typing) cursor = { row: lines.length + lay.cursor.row, col: lay.cursor.col };
          lines.push(...lay.lines);
        } else {
          lines.push(pointer + (sel ? theme.selected(label + 'Type something else…') : label + dim('Type something else…')));
        }
        continue;
      }
      const opt = this.cur.options[i]!;
      const label = `${i + 1}. ${checked}${opt.label}`;
      lines.push(truncate(pointer + (sel ? theme.selected(label) : label), width));
      if (opt.description) for (const l of wrapText(opt.description, width - 7).slice(0, 3)) lines.push('     ' + dim(l));
    }
    lines.push(' ' + dim(this.typing ? 'enter to confirm · esc to go back' : `enter to select${this.questions.length > 1 ? ' · ←/→ switch questions' : ''} · esc to dismiss`));
    return { lines, cursor };
  }
}

export function planModal(done: (choice: number, feedback?: string) => void): Modal {
  return new ChoicePrompt({
    title: 'Plan',
    body: [],
    question: 'Ready to implement this plan?',
    options: [
      { label: 'Yes, and work autonomously (auto mode)' },
      { label: 'Yes, but ask before making changes' },
      { label: 'No, keep planning', feedbackPrompt: 'What should change in the plan?' },
    ],
    onChoose: (i, fb) => done(i, fb),
    onCancel: () => done(2),
  });
}
