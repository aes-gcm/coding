import type { Message, ModelRequest, ModelResponse, Part, ToolResultPart } from '../core/types.js';
import type { ModelInfo } from '../config/discovery.js';

export interface Provider {
  stream(req: ModelRequest): Promise<ModelResponse>;
  /** Models served by the endpoint, with what the listing says about them (for /provider). */
  listModels?(): Promise<ModelInfo[]>;
}

export class ProviderError extends Error {
  status?: number;
  retryable: boolean;
  contextOverflow: boolean;
  retryAfterMs?: number;
  /** The request carried replayed reasoning the API refused (signature / binding mismatch). */
  thinkingRejected: boolean;
  constructor(message: string, opts: { status?: number; retryable?: boolean; contextOverflow?: boolean; retryAfterMs?: number; thinkingRejected?: boolean } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.status = opts.status;
    this.retryable = opts.retryable ?? false;
    this.contextOverflow = opts.contextOverflow ?? false;
    this.retryAfterMs = opts.retryAfterMs;
    this.thinkingRejected = opts.thinkingRejected ?? false;
  }
}

export class AbortedError extends Error {
  constructor() {
    super('aborted');
    this.name = 'AbortedError';
  }
}

const OVERFLOW_PATTERNS = [
  /prompt is too long/i,
  /context.{0,20}(length|window|limit)/i,
  /maximum context/i,
  /too many (input )?tokens/i,
  /input length and `?max_tokens`? exceed/i,
  /exceeds? the (model'?s? )?(maximum|max) (context|input)/i,
  /context_length_exceeded/i,
  /request too large/i,
];

/** Turn any thrown error (SDK, fetch, abort) into a ProviderError or AbortedError. */
export function classifyError(err: unknown, signal?: AbortSignal): Error {
  if (signal?.aborted) return new AbortedError();
  if (err instanceof ProviderError || err instanceof AbortedError) return err;
  const e = err as { status?: number; message?: string; name?: string; headers?: Headers | Record<string, string>; error?: unknown; code?: string; cause?: unknown };
  const name = e?.name ?? '';
  if (name === 'AbortError' || name === 'APIUserAbortError') return new AbortedError();
  const status = typeof e?.status === 'number' ? e.status : undefined;
  let message = e?.message ?? String(err);
  // Surface nested provider error messages (SDKs wrap them).
  const inner = (e?.error as { error?: { message?: string }; message?: string } | undefined);
  const innerMsg = inner?.error?.message ?? inner?.message;
  if (innerMsg && !message.includes(innerMsg)) message = `${message} — ${innerMsg}`;
  const overflow = OVERFLOW_PATTERNS.some((p) => p.test(message)) && (status === undefined || status === 400 || status === 413 || status === 422);
  let retryAfterMs: number | undefined;
  const h = e?.headers;
  const ra = h ? (typeof (h as Headers).get === 'function' ? (h as Headers).get('retry-after') : (h as Record<string, string>)['retry-after']) : undefined;
  if (ra) {
    const secs = Number(ra);
    retryAfterMs = Number.isFinite(secs) ? secs * 1000 : Math.max(0, Date.parse(ra) - Date.now()) || undefined;
  }
  const network = status === undefined && /fetch failed|ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|socket|network|terminated|Connection error|timed out|UND_ERR|other side closed/i.test(message + ' ' + String((e?.cause as Error | undefined)?.message ?? ''));
  const retryable = !overflow && (network || status === 408 || status === 409 || status === 425 || status === 429 || (status !== undefined && status >= 500));
  const thinkingRejected = status === 400 && /signature|thinking|block_binding|bound to a different|reasoning/i.test(message) && !overflow;
  if (network && e?.cause && !message.includes(String((e.cause as Error).message))) {
    message = `${message} (${(e.cause as Error).message ?? e.cause})`;
  }
  return new ProviderError(message, { status, retryable, contextOverflow: overflow, retryAfterMs, thinkingRejected });
}

/**
 * Make a history valid for any API: every tool call answered exactly once, no results without calls,
 * no empty messages, starts with a user message.
 */
export function sanitizeHistory(messages: Message[]): Message[] {
  const out: Message[] = [];
  const answered = new Set<string>();
  for (const m of messages) for (const p of m.parts) if (p.type === 'tool_result') answered.add(p.callId);

  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]!;
    if (m.role === 'assistant') {
      const parts = m.parts.filter((p) => !(p.type === 'text' && !p.text.trim()));
      if (parts.length === 0) continue;
      out.push({ ...m, parts });
      const calls = parts.filter((p): p is Extract<Part, { type: 'tool_call' }> => p.type === 'tool_call');
      const missing = calls.filter((c) => !answered.has(c.id));
      if (missing.length) {
        const synth: ToolResultPart[] = missing.map((c) => ({
          type: 'tool_result',
          callId: c.id,
          name: c.name,
          content: [{ type: 'text', text: 'Tool call was interrupted before it returned a result.' }],
          isError: true,
        }));
        // Attach to the following user message if it exists, else add one.
        const next = messages[i + 1];
        if (next && next.role === 'user') {
          messages = messages.slice();
          messages[i + 1] = { ...next, parts: [...synth, ...next.parts] };
        } else {
          out.push({ id: `${m.id}-r`, role: 'user', parts: synth, ts: m.ts });
        }
        for (const c of missing) answered.add(c.id);
      }
    } else {
      out.push(m);
    }
  }
  // Drop tool results whose call is not in the preceding assistant message.
  const result: Message[] = [];
  let prevCalls = new Set<string>();
  for (const m of out) {
    if (m.role === 'assistant') {
      prevCalls = new Set(m.parts.filter((p) => p.type === 'tool_call').map((p) => (p as { id: string }).id));
      result.push(m);
      continue;
    }
    const parts = m.parts.filter((p) => p.type !== 'tool_result' || prevCalls.has(p.callId)).filter((p) => !(p.type === 'text' && !p.text));
    prevCalls = new Set();
    if (parts.length) result.push({ ...m, parts });
  }
  while (result.length && result[0]!.role !== 'user') result.shift();
  return result;
}

/** Tool-result screenshots a model with image input keeps; older ones go in batches of the same size. */
export const KEEP_TOOL_IMAGES = 3;

/**
 * Screenshots returned by tools (computer use takes one per step, and every request re-sends the whole
 * history): a model without image input gets a short note in place of each one; a model with it keeps
 * only the most recent few. Older ones are dropped in batches, so the cached prompt prefix stays the
 * same for several steps instead of changing on every one.
 */
export function limitToolImages(messages: Message[], vision: boolean, keep = KEEP_TOOL_IMAGES): Message[] {
  let total = 0;
  for (const m of messages) for (const p of m.parts) if (p.type === 'tool_result') for (const c of p.content) if (c.type === 'image') total++;
  let drop = vision ? Math.max(0, total - keep) : total;
  if (vision && keep > 0) drop -= drop % keep;
  if (drop <= 0) return messages;
  const note = vision ? '[earlier screenshot removed to save context]' : '[image omitted: this model has no image input]';
  let seen = 0;
  return messages.map((m) => {
    if (seen >= drop || !m.parts.some((p) => p.type === 'tool_result' && p.content.some((c) => c.type === 'image'))) return m;
    const parts = m.parts.map((p): Part => {
      if (p.type !== 'tool_result' || seen >= drop) return p;
      return { ...p, content: p.content.map((c) => (c.type === 'image' && seen++ < drop ? { type: 'text' as const, text: note } : c)) };
    });
    return { ...m, parts };
  });
}

/** Collapse a tool result's content into plain text (for APIs that only accept strings). */
export function toolResultText(p: ToolResultPart): string {
  const texts = p.content.filter((c) => c.type === 'text').map((c) => (c as { text: string }).text);
  const images = p.content.filter((c) => c.type === 'image').length;
  let s = texts.join('\n');
  if (images) s += `${s ? '\n' : ''}[${images} image${images > 1 ? 's' : ''} attached below]`;
  return s || '(no output)';
}

export function safeParseJson(s: string): { ok: true; value: Record<string, unknown> } | { ok: false } {
  if (!s.trim()) return { ok: true, value: {} };
  try {
    const v = JSON.parse(s);
    if (v && typeof v === 'object' && !Array.isArray(v)) return { ok: true, value: v as Record<string, unknown> };
    return { ok: false };
  } catch {
    return { ok: false };
  }
}
