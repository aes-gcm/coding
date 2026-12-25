// The conversation as a remote client shows it: a list of small items, kept up to date from the session's
// events. Items keep their id, so a client only ever needs three things: put (add or replace an item), delta
// (more text at the end of one) and a fresh list. Tool output is sent as a short preview; the whole of it, and
// long reasoning, is fetched per item (detail).
import type { ImagePart, Message, TextPart, ToolCallPart, ToolResultPart } from '../core/types.js';
import type { Tool, ToolDisplay, ToolHost } from '../tools/types.js';
import type { SessionEvent } from '../agent/session.js';

export type ViewItem =
  | { k: 'user'; id: string; ts: number; text: string; source: string; images?: number; more?: boolean; /** The message in the chat, for going back to it. */ mid?: string }
  | { k: 'assistant'; id: string; ts: number; text: string; live?: boolean }
  | { k: 'thinking'; id: string; ts: number; text: string; live?: boolean; ms?: number; more?: boolean }
  | {
      k: 'tool';
      id: string;
      ts: number;
      name: string;
      title: string;
      status: 'preparing' | 'running' | 'done' | 'error';
      summary?: string;
      ms?: number;
      /** Live output of a running command (its end). */
      progress?: string;
      preview?: Preview;
      /** Size of the arguments received so far, while the model writes them. */
      bytes?: number;
      agent?: { id: string; activity: string[]; toolCalls: number; tokens: number; status: string };
    }
  | { k: 'notice'; id: string; ts: number; level: 'info' | 'warn' | 'error'; text: string }
  | { k: 'compact'; id: string; ts: number; text: string }
  | { k: 'server'; id: string; ts: number; text: string }
  | { k: 'turn'; id: string; ts: number; ms: number; interrupted: boolean; error?: string };

export type Preview =
  | { kind: 'diff'; path: string; diff: string; added: number; removed: number; created: boolean; more?: boolean }
  | { kind: 'text'; text: string; exitCode?: number | null; more?: boolean };

export interface Detail {
  text?: string;
  input?: Record<string, unknown>;
  diff?: Extract<ToolDisplay, { kind: 'diff' }>;
  images?: Array<{ mediaType: string; data: string }>;
}

/** What the log keeps: the wire item, plus what its detail is made of (shared with the chat, not copied). */
interface Entry {
  item: ViewItem;
  full?: string;
  input?: Record<string, unknown>;
  result?: { content: Array<TextPart | ImagePart>; display?: ToolDisplay };
  images?: ImagePart[];
}

const PREVIEW_CHARS = 1500;
const PREVIEW_LINES = 24;
const DIFF_CHARS = 6000;
const THINKING_CHARS = 400;
const USER_CHARS = 20_000;
const PROGRESS_CHARS = 1500;
const DETAIL_CHARS = 200_000;
const DETAIL_IMAGE_CHARS = 8 * 1024 * 1024;

function head(s: string, chars: number, lines = Infinity): { text: string; more: boolean } {
  let t = s.length > chars ? s.slice(0, chars) : s;
  if (Number.isFinite(lines)) {
    const l = t.split('\n');
    if (l.length > lines) t = l.slice(0, lines).join('\n');
  }
  // Never half of a surrogate pair.
  if (t.length < s.length && /[\ud800-\udbff]$/.test(t)) t = t.slice(0, -1);
  return { text: t, more: t.length < s.length };
}

const more = (m: boolean) => (m ? { more: true } : {});

export function userText(m: Message): string {
  if (m.display) return m.display;
  return m.parts.filter((p) => p.type === 'text' && !p.synthetic).map((p) => (p as TextPart).text).join('\n');
}

/** `!command` as the agent reads it. */
export function shellText(command: string, output: string, code: number | null): string {
  const out = output.length > 30_000 ? output.slice(0, 12_000) + '\n…\n' + output.slice(-12_000) : output;
  return `<bash-input>${command}</bash-input>\n<bash-output exit-code="${code}">\n${out}\n</bash-output>`;
}

/** Takes the user's own commands (shellText) out of a message: people see them as steps, not as something that was written. */
export function splitShells(text: string): { text: string; shells: Array<{ command: string; output: string; code: number | null }> } {
  if (!text.includes('<bash-input>')) return { text, shells: [] };
  const shells: Array<{ command: string; output: string; code: number | null }> = [];
  const rest = text.replace(/\n?<bash-input>([\s\S]*?)<\/bash-input>\n<bash-output exit-code="(-?\d+|null)">\n([\s\S]*?)\n<\/bash-output>/g, (_, command: string, code: string, output: string) => {
    shells.push({ command, output, code: code === 'null' ? null : Number(code) });
    return '';
  });
  return { text: rest.trim(), shells };
}

function resultText(content: Array<TextPart | ImagePart>): string {
  return content.filter((c): c is TextPart => c.type === 'text').map((c) => c.text).join('\n');
}

function previewOf(r: { content: Array<TextPart | ImagePart>; display?: ToolDisplay }): Preview | undefined {
  const d = r.display;
  if (d?.kind === 'diff') {
    const h = head(d.diff, DIFF_CHARS);
    return { kind: 'diff', path: d.path, diff: h.text, added: d.added, removed: d.removed, created: d.created, ...more(h.more) };
  }
  const t = d?.kind === 'output' || d?.kind === 'text' ? d.text : d ? '' : resultText(r.content);
  if (!t.trim()) return undefined;
  const h = head(t.replace(/\s+$/, ''), PREVIEW_CHARS, PREVIEW_LINES);
  return { kind: 'text', text: h.text, ...(d?.kind === 'output' && d.exitCode !== undefined ? { exitCode: d.exitCode } : {}), ...more(h.more) };
}

export interface ViewChanges {
  put: ViewItem[];
  /** Text added at the end of an item the client has; `at` is the item's length before it. */
  deltas: Array<{ id: string; at: number; text: string }>;
}

export class ViewLog {
  private entries: Entry[] = [];
  private byId = new Map<string, Entry>();
  private seq = 0;
  /** The item a running tool call shows as. Call ids may repeat within a chat, item ids never do. */
  private calls = new Map<string, Entry>();
  /** The user's own commands that run, and those that were shown and have not reached the agent yet. */
  private shells = new Map<string, Entry>();
  private ran: string[] = [];
  private text: Entry | null = null;
  private thinking: Entry | null = null;
  private dirty = new Set<Entry>();
  private grown = new Map<Entry, number>();

  constructor(
    private tools: () => Tool[],
    private host: () => Pick<ToolHost, 'cwd'>,
  ) {}

  get length(): number {
    return this.entries.length;
  }

  /** Items [start, end) of the list. */
  slice(start: number, end = this.entries.length): ViewItem[] {
    return this.entries.slice(Math.max(0, start), end).map((e) => e.item);
  }

  detail(id: string): Detail | undefined {
    const e = this.byId.get(id);
    if (!e) return undefined;
    const out: Detail = {};
    if (e.input) out.input = e.input;
    if (e.result) {
      const d = e.result.display;
      if (d?.kind === 'diff') out.diff = d;
      const t = resultText(e.result.content);
      if (t) out.text = head(t, DETAIL_CHARS).text;
    } else if (e.full !== undefined) out.text = head(e.full, DETAIL_CHARS).text;
    const images: NonNullable<Detail['images']> = [];
    let size = 0;
    for (const p of [...(e.images ?? []), ...(e.result?.content ?? [])]) {
      if (p.type !== 'image' || (size += p.data.length) > DETAIL_IMAGE_CHARS) continue;
      images.push({ mediaType: p.mediaType, data: p.data });
    }
    if (images.length) out.images = images;
    return out;
  }

  /** What changed since the last call. */
  take(): ViewChanges {
    const put = [...this.dirty].map((e) => e.item);
    const deltas: ViewChanges['deltas'] = [];
    for (const [e, at] of this.grown) {
      if (this.dirty.has(e)) continue;
      const it = e.item as { id: string; text: string };
      deltas.push({ id: it.id, at, text: it.text.slice(at) });
    }
    this.dirty.clear();
    this.grown.clear();
    return { put, deltas };
  }

  private add(e: Entry): Entry {
    this.entries.push(e);
    this.byId.set(e.item.id, e);
    this.dirty.add(e);
    return e;
  }

  private id(): string {
    return `i${(++this.seq).toString(36)}`;
  }

  /** The whole list again, from the chat (opened, rewound, or another chat). */
  rebuild(messages: Message[]): void {
    this.entries = [];
    this.byId.clear();
    this.calls.clear();
    this.shells.clear();
    this.ran = [];
    this.text = null;
    this.thinking = null;
    const tools = this.tools();
    const open = new Map<string, Entry>();
    for (const m of messages) {
      if (m.role === 'user') {
        for (const p of m.parts) if (p.type === 'tool_result') this.closeCall(open, p);
        if (m.compactSummary) this.add({ item: { k: 'compact', id: this.id(), ts: m.ts, text: 'Conversation compacted' } });
        else this.addUser(m, 'prompt');
        continue;
      }
      for (const p of m.parts) {
        if (p.type === 'thinking' && p.text.trim()) this.addThinking(p.text, m.ts);
        else if (p.type === 'text' && p.text.trim()) this.add({ item: { k: 'assistant', id: this.id(), ts: m.ts, text: p.text } });
        else if (p.type === 'tool_call') open.set(p.id, this.addCall(p, this.titleOf(p, tools), 'done', m.ts));
        else if (p.type === 'provider' && p.summary) this.add({ item: { k: 'server', id: this.id(), ts: m.ts, text: p.summary } });
      }
    }
    this.dirty.clear();
    this.grown.clear();
  }

  private titleOf(call: ToolCallPart, tools: Tool[]): string {
    try {
      const t = tools.find((x) => x.name === call.name);
      if (t) return t.title(call.input as never, this.host() as ToolHost);
    } catch { /* keep the name */ }
    return call.name;
  }

  private addShell(command: string, status: 'running' | 'done', ts: number): Entry {
    return this.addCall({ id: '', name: 'Bash', input: { command } }, `Bash(${command.split('\n')[0]})`, status, ts);
  }

  private endShell(e: Entry, output: string, code: number | null, ms?: number): void {
    const lines = output.trim() ? output.trimEnd().split('\n').length : 0;
    this.finish(e, { content: [{ type: 'text', text: output }], isError: code !== 0, summary: code === 0 ? (lines ? `${lines} line${lines === 1 ? '' : 's'} of output` : '(no output)') : code === null ? 'Stopped' : `Exit code ${code}`, display: { kind: 'output', text: output, exitCode: code } }, ms);
  }

  private addUser(m: Message, source: string): void {
    const { text, shells } = splitShells(userText(m));
    for (const x of shells) {
      const shown = this.ran.indexOf(x.command);
      if (shown >= 0) this.ran.splice(shown, 1);
      else this.endShell(this.addShell(x.command, 'done', m.ts), x.output, x.code);
    }
    const images = m.parts.filter((p): p is ImagePart => p.type === 'image');
    if ((!text.trim() && !images.length) || text.startsWith('[Request interrupted')) return;
    const h = head(text, USER_CHARS);
    this.add({
      item: { k: 'user', id: this.id(), ts: m.ts, text: h.text, source, mid: m.id, ...(images.length ? { images: images.length } : {}), ...more(h.more) },
      ...(h.more ? { full: text } : {}),
      ...(images.length ? { images } : {}),
    });
  }

  private addThinking(text: string, ts: number): void {
    const h = head(text.trim(), THINKING_CHARS);
    this.add({ item: { k: 'thinking', id: this.id(), ts, text: h.text, ...more(h.more) }, full: text });
  }

  private addCall(call: { id: string; name: string; input?: Record<string, unknown> }, title: string, status: 'preparing' | 'running' | 'done', ts: number): Entry {
    return this.add({ item: { k: 'tool', id: this.id(), ts, name: call.name, title: head(title, 400).text, status }, ...(call.input ? { input: call.input } : {}) });
  }

  private closeCall(open: Map<string, Entry>, p: ToolResultPart): void {
    const e = open.get(p.callId);
    if (!e) return;
    open.delete(p.callId);
    this.finish(e, { content: p.content, isError: p.isError, summary: p.summary, display: p.display as ToolDisplay | undefined });
  }

  private finish(e: Entry, r: { content: Array<TextPart | ImagePart>; isError?: boolean; summary?: string; display?: ToolDisplay }, ms?: number): void {
    const { progress: _p, bytes: _b, ...it } = e.item as Extract<ViewItem, { k: 'tool' }>;
    const preview = previewOf(r);
    e.item = { ...it, status: r.isError ? 'error' : 'done', ...(r.summary ? { summary: head(r.summary, 300).text } : {}), ...(ms !== undefined ? { ms } : {}), ...(preview ? { preview } : {}) };
    e.result = r;
    this.dirty.add(e);
  }

  private grow(e: Entry, text: string): void {
    const it = e.item as { text: string };
    if (!this.grown.has(e)) this.grown.set(e, it.text.length);
    it.text += text;
  }

  private endThinking(): void {
    const e = this.thinking;
    if (!e) return;
    this.thinking = null;
    const it = e.item as Extract<ViewItem, { k: 'thinking' }>;
    e.full = it.text;
    const h = head(it.text.trim(), THINKING_CHARS);
    e.item = { k: 'thinking', id: it.id, ts: it.ts, text: h.text, ms: Date.now() - it.ts, ...more(h.more) };
    this.dirty.add(e);
  }

  private endText(text?: string): void {
    const e = this.text;
    if (!e) return;
    this.text = null;
    const { live: _l, ...it } = e.item as Extract<ViewItem, { k: 'assistant' }>;
    e.item = { ...it, text: text || it.text };
    this.dirty.add(e);
  }

  /** Update the list from a session event. */
  event(e: SessionEvent): void {
    const now = Date.now();
    switch (e.type) {
      case 'user':
        this.endThinking();
        this.endText();
        this.addUser(e.message, e.source);
        break;
      case 'thinking_start':
      case 'thinking_delta':
        this.thinking ??= this.add({ item: { k: 'thinking', id: this.id(), ts: now, text: '', live: true } });
        if (e.type === 'thinking_delta') this.grow(this.thinking, e.text);
        break;
      case 'text_delta':
        this.endThinking();
        this.text ??= this.add({ item: { k: 'assistant', id: this.id(), ts: now, text: '', live: true } });
        this.grow(this.text, e.text);
        break;
      case 'retry':
        // The answer starts again from the beginning.
        for (const x of [this.text, this.thinking]) {
          if (!x) continue;
          x.item = { ...x.item, text: '' } as ViewItem;
          this.dirty.add(x);
        }
        break;
      case 'assistant': {
        this.endThinking();
        const text = e.message.parts.filter((p) => p.type === 'text').map((p) => (p as TextPart).text).join('');
        if (this.text) this.endText(text);
        else if (text.trim()) this.add({ item: { k: 'assistant', id: this.id(), ts: now, text } });
        break;
      }
      case 'server_tool':
        this.endThinking();
        this.add({ item: { k: 'server', id: this.id(), ts: now, text: e.summary } });
        break;
      case 'tool_input': {
        this.endThinking();
        let c = this.calls.get(e.id);
        if (!c) this.calls.set(e.id, (c = this.addCall({ id: e.id, name: e.name }, e.name, 'preparing', now)));
        const it = c.item as Extract<ViewItem, { k: 'tool' }>;
        // Not on every token: a long file would send thousands of updates.
        if (e.bytes - (it.bytes ?? 0) >= 1000) {
          c.item = { ...it, bytes: e.bytes };
          this.dirty.add(c);
        }
        break;
      }
      case 'tool_start': {
        let c = this.calls.get(e.call.id);
        if (!c) this.calls.set(e.call.id, (c = this.addCall(e.call, e.title, 'running', now)));
        const { bytes: _b, ...it } = c.item as Extract<ViewItem, { k: 'tool' }>;
        c.item = { ...it, ts: now, title: head(e.title, 400).text, status: 'running' };
        c.input = e.call.input;
        this.dirty.add(c);
        break;
      }
      case 'tool_progress': {
        const c = this.calls.get(e.id);
        if (!c) break;
        c.item = { ...c.item, progress: e.text.slice(-PROGRESS_CHARS) } as ViewItem;
        this.dirty.add(c);
        break;
      }
      case 'tool_end': {
        const c = this.calls.get(e.call.id) ?? this.addCall(e.call, e.title, 'running', now - e.ms);
        this.calls.delete(e.call.id);
        c.item = { ...c.item, title: head(e.title, 400).text } as ViewItem;
        c.input = e.call.input;
        this.finish(c, e.result, e.ms);
        break;
      }
      case 'shell':
        if (e.phase === 'start') this.shells.set(e.id, this.addShell(e.command, 'running', now));
        else {
          const c = this.shells.get(e.id);
          if (!c) break;
          if (e.phase === 'progress') {
            c.item = { ...c.item, progress: (e.text ?? '').slice(-PROGRESS_CHARS) } as ViewItem;
            this.dirty.add(c);
          } else {
            this.shells.delete(e.id);
            this.ran.push(e.command);
            this.endShell(c, e.text ?? '', e.code ?? null, e.ms);
          }
        }
        break;
      case 'subagent': {
        const c = this.calls.get(e.callId);
        if (!c || e.background) break;
        c.item = { ...c.item, agent: { id: e.run.id, activity: e.activity.slice(-3).map((a) => head(a, 200).text), toolCalls: e.run.toolCalls, tokens: e.tokens, status: e.run.status } } as ViewItem;
        this.dirty.add(c);
        break;
      }
      case 'compact':
        if (e.phase === 'done') this.add({ item: { k: 'compact', id: this.id(), ts: now, text: e.kind === 'truncate' ? 'Older messages trimmed to fit the context limit' : 'Conversation compacted' } });
        else if (e.phase === 'error') this.add({ item: { k: 'notice', id: this.id(), ts: now, level: 'error', text: `Compaction failed: ${e.error}` } });
        break;
      case 'notice':
        this.add({ item: { k: 'notice', id: this.id(), ts: now, level: e.level, text: head(e.text, 4000).text } });
        break;
      case 'turn_end':
        this.endThinking();
        this.endText();
        // Calls the model was still writing, or that never ran.
        for (const c of this.calls.values()) {
          const { progress: _p, bytes: _b, ...it } = c.item as Extract<ViewItem, { k: 'tool' }>;
          c.item = { ...it, status: 'error', summary: it.summary ?? (e.interrupted ? 'Interrupted' : 'Not run') };
          this.dirty.add(c);
        }
        this.calls.clear();
        this.add({ item: { k: 'turn', id: this.id(), ts: now, ms: e.ms, interrupted: e.interrupted, ...(e.error ? { error: head(e.error, 1000).text } : {}) } });
        break;
      default:
        break;
    }
  }
}
