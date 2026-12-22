// Plain-text view of a conversation, for agents: a coding session's chat, a closed chat, or the
// transcript of a Claude Code session that talks to coding (read-only; its format is Claude Code's).
import { openSync, readSync, fstatSync, closeSync, existsSync, readdirSync } from 'node:fs';
import { join, sep } from 'node:path';
import { homedir } from 'node:os';
import { paths } from '../config/paths.js';
import { readJsonl, readJson } from '../util/fsx.js';
import { replay, type ChatEvent, type ChatMeta } from '../store/chats.js';
import { findTarget, peerState, readPeer, type LiveRecord, type PeerRecord } from '../store/live.js';
import type { Message } from '../core/types.js';

export interface Item {
  role: 'user' | 'assistant';
  kind: 'text' | 'tool';
  text: string;
  ts?: number;
}

const TOOL_KEYS = ['command', 'file_path', 'path', 'pattern', 'url', 'query', 'description', 'to', 'session', 'prompt', 'name'];

function oneLine(s: string, max: number): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

export function toolLine(name: string, input: unknown): string {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  for (const k of TOOL_KEYS) {
    const v = i[k];
    if (typeof v === 'string' && v.trim()) return `${name}: ${oneLine(v, 100)}`;
  }
  return name;
}

/** What was said and done in a coding chat; tool results and harness text are left out. */
export function itemsFromChat(messages: Message[]): Item[] {
  const out: Item[] = [];
  for (const m of messages) {
    if (m.role === 'user') {
      const texts = m.parts.filter((p) => p.type === 'text' && !p.synthetic).map((p) => (p as { text: string }).text);
      const images = m.parts.filter((p) => p.type === 'image').length;
      let t = (m.display ?? texts.join('\n')).trim();
      if (images && !m.display) t = (t ? t + '\n' : '') + `[${images} image${images > 1 ? 's' : ''}]`;
      if (t) out.push({ role: 'user', kind: 'text', text: t, ts: m.ts });
      continue;
    }
    for (const p of m.parts) {
      if (p.type === 'text' && p.text.trim() && !p.synthetic) out.push({ role: 'assistant', kind: 'text', text: p.text.trim(), ts: m.ts });
      else if (p.type === 'tool_call') out.push({ role: 'assistant', kind: 'tool', text: toolLine(p.name, p.input), ts: m.ts });
      else if (p.type === 'provider' && p.summary) out.push({ role: 'assistant', kind: 'tool', text: p.summary, ts: m.ts });
    }
  }
  return out;
}

function cleanClaudeText(s: string): string {
  let t = s
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<(local-command-stdout|local-command-stderr|local-command-caveat)>[\s\S]*?<\/\1>/g, '');
  // A slash command is stored as tags: show it as typed.
  const name = t.match(/<command-name>([\s\S]*?)<\/command-name>/)?.[1];
  if (name !== undefined) {
    const args = t.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1] ?? '';
    t = t.replace(/<command-(name|message|args)>[\s\S]*?<\/command-\1>/g, '').trim();
    t = `${name.trim()} ${args.trim()}`.trim() + (t ? `\n${t}` : '');
  }
  return t.replace(/\n{3,}/g, '\n\n').trim();
}

/** The main thread of a Claude Code transcript (one JSON object per line). */
export function itemsFromClaude(lines: unknown[]): Item[] {
  const out: Item[] = [];
  for (const raw of lines) {
    const o = raw as {
      type?: string;
      isSidechain?: boolean;
      isMeta?: boolean;
      isCompactSummary?: boolean;
      isVisibleInTranscriptOnly?: boolean;
      timestamp?: string;
      message?: { content?: unknown };
    };
    if (o.type !== 'user' && o.type !== 'assistant') continue;
    if (o.isSidechain || o.isMeta || o.isCompactSummary || o.isVisibleInTranscriptOnly) continue;
    const ts = o.timestamp ? Date.parse(o.timestamp) || undefined : undefined;
    const c = o.message?.content;
    const blocks = (Array.isArray(c) ? c : []) as Array<{ type?: string; text?: string; name?: string; input?: unknown }>;
    if (o.type === 'user') {
      const texts = typeof c === 'string' ? [c] : blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '');
      const images = blocks.filter((b) => b.type === 'image').length;
      let t = cleanClaudeText(texts.join('\n'));
      if (images) t = (t ? t + '\n' : '') + `[${images} image${images > 1 ? 's' : ''}]`;
      if (t) out.push({ role: 'user', kind: 'text', text: t, ts });
      continue;
    }
    if (typeof c === 'string') {
      if (c.trim()) out.push({ role: 'assistant', kind: 'text', text: c.trim(), ts });
      continue;
    }
    for (const b of blocks) {
      if (b.type === 'text' && b.text?.trim()) out.push({ role: 'assistant', kind: 'text', text: b.text.trim(), ts });
      else if (b.type === 'tool_use') out.push({ role: 'assistant', kind: 'tool', text: toolLine(b.name ?? 'tool', b.input), ts });
    }
  }
  return out;
}

function time(ts: number): string {
  const d = new Date(ts);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (d.toDateString() === new Date().toDateString()) return hm;
  return `${d.toLocaleString('en-US', { month: 'short' })} ${d.getDate()} ${hm}`;
}

export function tilde(p: string): string {
  const h = homedir();
  return p === h || p.startsWith(h + sep) ? '~' + p.slice(h.length) : p;
}

interface Block {
  role: 'user' | 'assistant';
  ts?: number;
  items: Item[];
}

function toBlocks(items: Item[]): Block[] {
  const blocks: Block[] = [];
  for (const it of items) {
    const b = blocks[blocks.length - 1];
    // One block per user message; an assistant's text and tool calls up to the next user message stay together.
    if (b && it.role === 'assistant' && b.role === 'assistant') b.items.push(it);
    else blocks.push({ role: it.role, ts: it.ts, items: [it] });
  }
  return blocks;
}

const MAX_TEXT = 3000;

/** The last `last` entries (a user message, or everything the assistant did until the next one). */
export function renderItems(items: Item[], opts: { last?: number; full?: boolean } = {}): string {
  const blocks = toBlocks(items);
  if (!blocks.length) return '(nothing has been said yet)';
  const last = Math.max(1, opts.last ?? 10);
  const shown = blocks.slice(-last);
  const out: string[] = [];
  const skipped = blocks.length - shown.length;
  if (skipped) out.push(`(${skipped} earlier ${skipped === 1 ? 'entry' : 'entries'}; --last N shows more)`);
  for (const b of shown) {
    out.push(`── ${b.role}${b.ts ? ` · ${time(b.ts)}` : ''}`);
    let run: string[] = [];
    const flush = () => {
      if (!run.length) return;
      if (!opts.full && run.length > 6) run = [...run.slice(0, 2), `… ${run.length - 5} more tool calls`, ...run.slice(-3)];
      for (const r of run) out.push(`  → ${r}`);
      run = [];
    };
    for (const it of b.items) {
      if (it.kind === 'tool') {
        run.push(it.text);
        continue;
      }
      flush();
      const t = it.text;
      if (!opts.full && t.length > MAX_TEXT) out.push(`${t.slice(0, MAX_TEXT)}\n… (${t.length - MAX_TEXT} more characters; --full shows everything)`);
      else out.push(t);
    }
    flush();
  }
  return out.join('\n');
}

/** Read the end of a possibly huge file, starting at a line boundary. */
function readTail(file: string, maxBytes: number): { text: string; whole: boolean } {
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    let text = buf.toString('utf8');
    if (start > 0) text = text.slice(text.indexOf('\n') + 1);
    return { text, whole: start === 0 };
  } finally {
    closeSync(fd);
  }
}

function parseLines(text: string): unknown[] {
  const out: unknown[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch { /* torn line */ }
  }
  return out;
}

/** Claude Code transcripts grow to hundreds of megabytes: read only as much of the end as the view needs. */
export function claudeItems(file: string, last: number): Item[] {
  let items: Item[] = [];
  for (const bytes of [4 << 20, 32 << 20, 256 << 20]) {
    const { text, whole } = readTail(file, bytes);
    items = itemsFromClaude(parseLines(text));
    if (whole || toBlocks(items).length > last) break;
  }
  return items;
}

function chatItems(chatId: string): Item[] {
  const events = readJsonl<ChatEvent>(join(paths.chats, chatId, 'events.jsonl'));
  return itemsFromChat(replay(events).display);
}

function findChat(id: string): ChatMeta | null {
  const exact = readJson<ChatMeta | null>(join(paths.chats, id, 'meta.json'), null);
  if (exact) return exact;
  if (id.length < 6) return null;
  try {
    const hit = readdirSync(paths.chats).find((d) => d.startsWith(id));
    return hit ? readJson<ChatMeta | null>(join(paths.chats, hit, 'meta.json'), null) : null;
  } catch {
    return null;
  }
}

export function sessionHeader(r: LiveRecord): string {
  const by = r.spawnedBy ? ` · started by @${readPeer(r.spawnedBy)?.name ?? r.spawnedBy}` : '';
  return `coding session ${r.name} (id ${r.id}) · ${r.busy ? 'working' : 'idle'} · ${tilde(r.cwd)}${r.title ? ` · chat "${r.title}"` : ''}${r.model ? ` · ${r.model}` : ''}${by}`;
}

export function peerHeader(p: PeerRecord): string {
  const st = peerState(p);
  return `${p.agent} @${p.name} · ${st === 'listening' ? 'listening for messages' : st} · ${tilde(p.cwd)}`;
}

/** A session, a peer with a transcript, or a chat id (also closed chats), as text. */
export function readConversation(target: string, opts: { last?: number; full?: boolean; exclude?: string } = {}): { ok: true; text: string } | { ok: false; error: string } {
  const last = opts.last ?? 10;
  const found = findTarget(target, opts.exclude);
  if (found?.kind === 'session') {
    const r = found.rec;
    const body = r.chatId ? renderItems(chatItems(r.chatId), opts) : '(nothing has been said yet)';
    return { ok: true, text: `${sessionHeader(r)}\n\n${body}` };
  }
  if (found?.kind === 'peer') {
    const p = found.rec;
    if (!p.transcript || !existsSync(p.transcript)) {
      return { ok: false, error: `@${p.name} (${p.agent}) has no conversation coding can read: only Claude Code sessions do. Ask it with a message instead.` };
    }
    try {
      return { ok: true, text: `${peerHeader(p)}\n\n${renderItems(claudeItems(p.transcript, last), opts)}` };
    } catch (e) {
      return { ok: false, error: `Could not read @${p.name}'s transcript: ${(e as Error).message}` };
    }
  }
  const chat = findChat(target.trim());
  if (chat) {
    return { ok: true, text: `chat "${chat.title}" (id ${chat.id}) · ${tilde(chat.cwd)} · not open now\n\n${renderItems(chatItems(chat.id), opts)}` };
  }
  return { ok: false, error: `No session, agent or chat "${target}". See coding sessions.` };
}
