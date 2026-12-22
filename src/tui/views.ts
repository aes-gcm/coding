// Rendering of conversation items into terminal lines.
import type { Usage } from '../core/types.js';
import type { ToolResult } from '../tools/types.js';
import type { Todo } from '../store/chats.js';
import { theme, dim, bold, italic, strike, wrapText, truncate, width as strWidth, pad, formatTokens, formatCost, formatDuration, stripAnsi } from './ansi.js';
import { SYM } from './symbols.js';
import { renderMarkdown, renderMarkdownStream } from './markdown.js';
import { highlightCode, languageFromPath, sanitizeControls } from './highlight.js';

export type UserSource = 'prompt' | 'queue' | 'mail' | 'agent' | 'hook' | 'system' | 'bash';

export interface SubState {
  runId: string;
  activity: string[];
  toolCalls: number;
  tokens: number;
  background: boolean;
  status: string;
}

export type Item =
  | { kind: 'logo'; lines: (w: number) => string[] }
  | { kind: 'user'; text: string; source: UserSource }
  | { kind: 'assistant'; text: string; done: boolean; committed: number }
  | { kind: 'thinking'; text: string; done: boolean; started: number; ms?: number }
  | {
      kind: 'tool';
      id: string;
      name: string;
      title: string;
      input: Record<string, unknown>;
      status: 'streaming' | 'running' | 'done' | 'error';
      result?: ToolResult;
      progress?: string;
      started: number;
      ms?: number;
      sub?: SubState;
      bytes?: number;
    }
  | { kind: 'notice'; level: 'info' | 'warn' | 'error' | 'success'; text: string }
  | { kind: 'turn'; ms: number; usage: Usage; interrupted: boolean; priced: boolean }
  | { kind: 'compact'; summary: string }
  | { kind: 'bash'; command: string; output: string; code: number | null }
  | { kind: 'server'; text: string };

export interface RenderOpts {
  expanded: boolean;
  previewLines: number;
  frame: number;
  showThinking: boolean;
}

const BULLET = SYM.bullet;
const ELBOW = '⎿';

function indentLines(lines: string[], first: string, rest: string): string[] {
  return lines.map((l, i) => (i === 0 ? first : rest) + l);
}

function clean(s: string): string {
  return sanitizeControls(stripAnsi(s)).replace(/\t/g, '    ');
}

/** Wrap plain text to width, hanging under a prefix. */
function block(text: string, width: number, first: string, rest: string, style?: (s: string) => string): string[] {
  const w = Math.max(10, width - strWidth(first));
  const out: string[] = [];
  for (const raw of text.split('\n')) {
    const wrapped = wrapText(raw, w);
    for (const l of wrapped.length ? wrapped : ['']) out.push(style ? style(l) : l);
  }
  return indentLines(out, first, rest);
}

function moreLine(n: number, expandable = true): string {
  return dim(`… +${n} line${n === 1 ? '' : 's'}${expandable ? ' (ctrl+o to expand)' : ''}`);
}

export function renderUser(text: string, source: UserSource, width: number): string[] {
  const t = text.replace(/\s+$/, '');
  if (source === 'mail') return ['', ...block(t, width, theme.info('› '), '  ', (s) => theme.info(s))];
  if (source === 'agent') return ['', ...block(t, width, theme.accent2('› '), '  ', dim)];
  if (source === 'hook' || source === 'system') return ['', ...block(t, width, dim('› '), '  ', dim)];
  const lines = block(t, width, theme.muted('> '), '  ', (s) => theme.user(s));
  return ['', ...lines];
}

export function renderAssistant(item: Extract<Item, { kind: 'assistant' }>, width: number): { lines: string[]; stable: number } {
  const w = Math.max(10, width - 2);
  const md = item.done ? { lines: renderMarkdown(item.text, w), stable: Infinity } : renderMarkdownStream(item.text, w);
  const lines = md.lines.map((l, i) => (i === 0 ? theme.text(BULLET) + ' ' + l : '  ' + l));
  const stable = item.done ? lines.length : Math.min(lines.length, md.stable);
  return { lines: ['', ...lines], stable: stable === 0 ? 0 : stable + 1 };
}

export function renderThinking(item: Extract<Item, { kind: 'thinking' }>, width: number, o: RenderOpts): string[] {
  const secs = item.ms !== undefined ? formatDuration(item.ms) : undefined;
  const head = dim(italic(item.done ? `✻ Thought${secs ? ` for ${secs}` : ''}` : '✻ Thinking…'));
  if (!o.showThinking && !o.expanded) return item.done ? ['', head] : [];
  const text = item.text.trim();
  if (!text) return ['', head];
  const body = block(text, width, '  ', '  ', (s) => dim(italic(s)));
  const limit = o.expanded ? Infinity : item.done ? 3 : 6;
  if (body.length <= limit) return ['', head, ...body];
  if (!item.done) return ['', head, ...body.slice(-limit)];
  return ['', head, ...body.slice(0, limit), '  ' + moreLine(body.length - limit)];
}

function statusBullet(status: string, frame: number): string {
  switch (status) {
    case 'done':
      return theme.success(BULLET);
    case 'error':
      return theme.error(BULLET);
    default:
      return frame % 2 === 0 ? theme.running(BULLET) : dim(BULLET);
  }
}

function toolTitle(title: string, width: number): string[] {
  const m = /^([^(]+)\((.*)\)$/s.exec(title);
  const name = m ? m[1]! : title;
  const args = m ? m[2]! : '';
  const flat = args.replace(/\s*\n\s*/g, ' ⏎ ');
  const full = m ? `${bold(name)}${dim('(')}${flat}${dim(')')}` : bold(name);
  if (strWidth(stripAnsi(full)) <= width) return [full];
  const wrapped = wrapText(full, width);
  return wrapped.length > 3 ? [...wrapped.slice(0, 2), truncate(wrapped[2]!, width - 1) + '…'] : wrapped;
}

export function renderDiff(path: string, diff: string, width: number, maxLines: number): string[] {
  const lang = languageFromPath(path);
  const out: string[] = [];
  let oldNo = 0;
  let newNo = 0;
  const rows: Array<{ no: number; sign: ' ' | '+' | '-' | '@'; text: string }> = [];
  for (const line of diff.split('\n')) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (h) {
      if (rows.length) rows.push({ no: 0, sign: '@', text: '' });
      oldNo = Number(h[1]);
      newNo = Number(h[2]);
      continue;
    }
    const sign = line[0];
    const text = line.slice(1);
    if (sign === '+') rows.push({ no: newNo++, sign: '+', text });
    else if (sign === '-') rows.push({ no: oldNo++, sign: '-', text });
    else if (sign === ' ') {
      rows.push({ no: newNo, sign: ' ', text });
      oldNo++;
      newNo++;
    }
  }
  const numW = Math.max(3, String(Math.max(oldNo, newNo)).length);
  const avail = Math.max(10, width - numW - 3);
  for (const r of rows) {
    if (r.sign === '@') {
      out.push(dim(' '.repeat(numW) + '  ⋮'));
      continue;
    }
    const code = clean(r.text);
    // Mono has no line backgrounds: added lines keep a bold gutter, removed lines fade as a whole
    // (unhighlighted, so no bold keyword resets the dim halfway through the line).
    const mono = theme.name === 'mono';
    const fade = mono && r.sign === '-';
    const hl = lang && !fade ? highlightCode(code, lang) : code;
    const pieces = wrapText(hl, avail);
    pieces.forEach((p, i) => {
      const no = i === 0 ? String(r.no).padStart(numW) : ' '.repeat(numW);
      const sign = i === 0 ? r.sign : ' ';
      if (fade) out.push(dim(`${no} ${sign} ${p}`));
      else if (r.sign === '+') out.push(mono ? theme.diffAdd(`${no} ${sign} `) + p : theme.diffAddBg(pad(theme.diffAdd(`${no} ${sign} `) + p, width)));
      else if (r.sign === '-') out.push(theme.diffDelBg(pad(theme.diffDel(`${no} ${sign} `) + p, width)));
      else out.push(dim(`${no}   `) + p);
    });
  }
  if (out.length > maxLines) return [...out.slice(0, maxLines), moreLine(out.length - maxLines)];
  return out;
}

function renderTodos(todos: Todo[], width: number): string[] {
  return todos.map((t) => {
    const box = t.status === 'completed' ? theme.muted('☒') : t.status === 'in_progress' ? theme.accent(SYM.doing) : dim('☐');
    const text = t.status === 'completed' ? dim(strike(t.content)) : t.status === 'in_progress' ? bold(t.content) : t.content;
    return truncate(`${box} ${text}`, width);
  });
}

function outputPreview(text: string, width: number, max: number, style?: (s: string) => string): string[] {
  const lines: string[] = [];
  const src = clean(text).replace(/\n+$/, '');
  if (!src) return [];
  for (const raw of src.split('\n')) for (const l of wrapText(raw, width)) lines.push(style ? style(l) : l);
  if (lines.length > max) return [...lines.slice(0, max), moreLine(lines.length - max)];
  return lines;
}

export function renderTool(item: Extract<Item, { kind: 'tool' }>, width: number, o: RenderOpts): string[] {
  const head = toolTitle(item.title, width - 2);
  const lines = ['', ...indentLines(head, statusBullet(item.status, o.frame) + ' ', '  ')];
  const inner = width - 5;
  const body: string[] = [];
  const r = item.result;
  const max = o.expanded ? Infinity : o.previewLines;

  if (item.status === 'streaming') {
    if (item.bytes) body.push(dim(`Writing… ${formatTokens(Math.round(item.bytes / 4))} tokens`));
  } else if (item.status === 'running') {
    if (item.sub) {
      for (const a of item.sub.activity.slice(-3)) body.push(dim(truncate(a, inner)));
      const n = item.sub.toolCalls;
      body.push(dim(`${n} tool use${n === 1 ? '' : 's'} · ${formatTokens(item.sub.tokens)} tokens · ${formatDuration(Date.now() - item.started)}`));
    } else if (item.progress) {
      const p = outputPreview(item.progress, inner, o.expanded ? 400 : 5, dim);
      // Show the latest output while it runs.
      body.push(...(p.length > 5 && !o.expanded ? p.slice(-5) : p));
    } else if (Date.now() - item.started > 2000) {
      body.push(dim(`Running… ${formatDuration(Date.now() - item.started)}`));
    }
  } else if (r) {
    const d = r.display;
    if (r.isError) {
      const text = r.content.filter((c) => c.type === 'text').map((c) => (c as { text: string }).text).join('\n');
      body.push(...outputPreview(text, inner, o.expanded ? Infinity : Math.max(2, o.previewLines), theme.error));
    } else if (d?.kind === 'diff') {
      const verb = d.created ? 'Created' : 'Updated';
      body.push(`${verb} ${bold(item.title.replace(/^\w+\((.*)\)$/, '$1'))} with ${theme.diffAdd(`${d.added} addition${d.added === 1 ? '' : 's'}`)} and ${theme.diffDel(`${d.removed} removal${d.removed === 1 ? '' : 's'}`)}`);
      body.push(...renderDiff(d.path, d.diff, inner, o.expanded ? Infinity : d.created ? 12 : 30));
    } else if (d?.kind === 'todos') {
      body.push(...renderTodos(d.todos, inner));
    } else if (d?.kind === 'agent') {
      body.push(dim(d.summary));
      if (o.expanded) {
        const text = r.content.filter((c) => c.type === 'text').map((c) => (c as { text: string }).text).join('\n');
        body.push(...renderMarkdown(text, inner));
      }
    } else if (d?.kind === 'output') {
      if (d.background) body.push(dim(r.summary ?? 'Running in background'));
      else if (d.text.trim()) body.push(...outputPreview(d.text, inner, max));
      else body.push(dim(r.summary ?? '(no output)'));
    } else if (o.expanded) {
      const text = r.content.filter((c) => c.type === 'text').map((c) => (c as { text: string }).text).join('\n');
      body.push(...outputPreview(text, inner, Infinity));
    } else {
      body.push(dim(r.summary ?? 'Done'));
    }
  }
  if (body.length) lines.push(...indentLines(body, `  ${dim(ELBOW)}  `, '     '));
  return lines;
}

export function renderNotice(item: Extract<Item, { kind: 'notice' }>, width: number): string[] {
  // Only the glyph says how it went; the text stays black and white (errors excepted).
  const glyph = item.level === 'error' ? theme.error('⎿ ') : item.level === 'warn' ? theme.warning('⎿ ') : item.level === 'success' ? theme.success('⎿ ') : theme.muted('⎿ ');
  const style = item.level === 'error' ? theme.error : item.level === 'info' ? theme.muted : undefined;
  return ['', ...block(item.text, width, glyph, '  ', style)];
}

export function usageLine(usage: Usage, priced: boolean): string {
  const parts: string[] = [];
  parts.push(`input ${formatTokens(usage.input)}`);
  if (usage.cacheRead) parts.push(`cached ${formatTokens(usage.cacheRead)}`);
  if (usage.cacheWrite) parts.push(`cache write ${formatTokens(usage.cacheWrite)}`);
  parts.push(`output ${formatTokens(usage.output)}`);
  if (priced) parts.push(formatCost(usage.cost));
  return parts.join(' · ');
}

export function renderTurn(item: Extract<Item, { kind: 'turn' }>, width: number): string[] {
  const head = item.interrupted ? theme.warning('✻ Interrupted') : theme.muted(`✻ Worked for ${formatDuration(item.ms)}`);
  const total = item.usage.input + item.usage.cacheRead + item.usage.cacheWrite + item.usage.output;
  const line = total > 0 ? `${head}${dim(' · ' + usageLine(item.usage, item.priced))}` : head;
  return ['', truncate(line, width)];
}

export function renderBash(item: Extract<Item, { kind: 'bash' }>, width: number, o: RenderOpts): string[] {
  const head = `${theme.accent2('!')} ${item.command}`;
  const lines = ['', truncate(head, width)];
  const body = outputPreview(item.output, width - 5, o.expanded ? Infinity : Math.max(o.previewLines, 8), item.code ? theme.error : undefined);
  if (body.length) lines.push(...indentLines(body, `  ${dim(ELBOW)}  `, '     '));
  return lines;
}

export function renderItem(item: Item, width: number, o: RenderOpts): string[] {
  switch (item.kind) {
    case 'logo':
      return item.lines(width);
    case 'user':
      return renderUser(item.text, item.source, width);
    case 'assistant':
      return renderAssistant(item, width).lines;
    case 'thinking':
      return renderThinking(item, width, o);
    case 'tool':
      return renderTool(item, width, o);
    case 'notice':
      return renderNotice(item, width);
    case 'turn':
      return renderTurn(item, width);
    case 'compact':
      return ['', dim(truncate(`✻ ${item.summary}`, width))];
    case 'bash':
      return renderBash(item, width, o);
    case 'server':
      return ['', `  ${dim(ELBOW)}  ${dim(truncate(item.text, width - 5))}`];
  }
}
