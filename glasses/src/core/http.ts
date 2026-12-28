// Requests, and what went wrong with them, in words that help.
import { t } from '../words/index.ts';

export type Trouble = 'key' | 'credit' | 'model' | 'network' | 'blocked' | 'refused' | 'broken';
export class Failure extends Error {
  kind: Trouble; code: number; /** What the service said itself. */ said: string;
  constructor(kind: Trouble, message: string, code = 0, said = '') { super(message); [this.kind, this.code, this.said] = [kind, code, said]; }
}
export const isAbort = (e: unknown): boolean => e instanceof DOMException && e.name === 'AbortError';

type Json = Record<string, any>;
/** Every service has its own form for an error. */
export function reason(j: unknown): string {
  const o = (Array.isArray(j) ? j[0] : j) as Json | null, e = o?.error, d = o?.detail;
  const s = e?.metadata?.raw ?? e?.message ?? (typeof e === 'string' ? e : undefined) ?? d?.message ?? (Array.isArray(d) ? d[0]?.msg : d) ?? o?.err_msg ?? o?.error_message ?? o?.message ?? o?.title;
  return typeof s === 'string' ? s.replace(/\s+/g, ' ').slice(0, 300) : '';
}

export function failure(name: string, code: number, said: string): Failure {
  const more = said ? ` ${t('says', { what: said })}` : '';
  if (code === 401 || (code === 403 && !/region|countr|location|territor/i.test(said)) || (code === 400 && /api.?key/i.test(said))) return new Failure('key', t('badKey', { name }) + more, code, said);
  if (code === 402 || code === 429) return new Failure('credit', t('noCredit', { name }) + more, code, said);
  if ((code >= 300 && code < 400) || code === 451 || code === 403) return new Failure('blocked', t('blocked', { name }) + more, code, said);
  if (code === 404) return new Failure('model', t('notFound', { name }) + more, code, said);
  return new Failure('refused', t('refused', { name, code }) + more, code, said);
}

/** When the page gets no answer at all, a browser does not say why. */
export const unreachable = (name: string): Failure => new Failure('network', globalThis.navigator?.onLine === false ? t('noNetwork') : t('unreachable', { name }));

export interface Request { name: string; url: string; headers?: Record<string, string>; json?: unknown; body?: BodyInit; method?: string; signal?: AbortSignal; /** Until the answer begins. */ wait?: number }

export async function send(r: Request): Promise<Response> {
  const own = new AbortController(), stop = () => own.abort(r.signal!.reason);
  if (r.signal?.aborted) own.abort(r.signal.reason); else r.signal?.addEventListener('abort', stop, { once: true });
  let late = false;
  const timer = setTimeout(() => { late = true; own.abort(); }, r.wait ?? 60_000);
  let a: Response;
  try {
    // "manual": ElevenLabs sends those it does not serve to another page; following it would only fetch that page.
    a = await fetch(r.url, { method: r.method ?? (r.json !== undefined || r.body !== undefined ? 'POST' : 'GET'), headers: { ...(r.json !== undefined ? { 'content-type': 'application/json' } : {}), ...r.headers }, body: r.json !== undefined ? JSON.stringify(r.json) : r.body, signal: own.signal, redirect: 'manual', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
  } catch (e) {
    if (r.signal?.aborted) throw new DOMException('stopped', 'AbortError');
    if (late) throw new Failure('network', `${r.name}: ${t('tooLong')}`);
    if (isAbort(e)) throw e;
    throw unreachable(r.name);
  } finally { clearTimeout(timer); }
  if (a.type === 'opaqueredirect') throw failure(r.name, 302, '');
  if (!a.ok) {
    let said = '';
    try { const b = await a.text(); try { said = reason(JSON.parse(b)); } catch { said = /^\s*</.test(b) ? '' : b.slice(0, 200); } } catch { /* the code says enough */ }
    throw failure(r.name, a.status, said);
  }
  return a;
}
export async function json(r: Request): Promise<Json> {
  const a = await send(r);
  try { return (await a.json()) as Json; } catch (e) { if (r.signal?.aborted) throw new DOMException('stopped', 'AbortError'); throw new Failure('broken', isAbort(e) ? t('brokeOff') : t('emptyAnswer')); }
}

/** The events of a stream, as JSON. Ends with an error when nothing comes for `quiet` ms. */
export async function* events(a: Response, name: string, signal?: AbortSignal, quiet = 120_000): AsyncGenerator<Json> {
  const reader = a.body?.getReader();
  if (!reader) throw new Failure('broken', t('emptyAnswer'));
  const dec = new TextDecoder();
  let rest = '', data: string[] = [];
  const take = (): Json | null => { const s = data.join('\n'); data = []; if (!s || s === '[DONE]') return null; try { return JSON.parse(s) as Json; } catch { return null; } };
  const stop = () => void reader.cancel().catch(() => {});
  signal?.addEventListener('abort', stop, { once: true });
  try {
    for (;;) {
      let timer = 0;
      const part = await Promise.race([reader.read(), new Promise<never>((_, no) => { timer = setTimeout(() => no(new Failure('network', `${name}: ${t('tooLong')}`)), quiet) as unknown as number; })]).catch((e: unknown) => { if (signal?.aborted) throw new DOMException('stopped', 'AbortError'); throw e instanceof Failure ? e : new Failure('broken', t('brokeOff')); }).finally(() => clearTimeout(timer));
      if (signal?.aborted) throw new DOMException('stopped', 'AbortError');
      rest += part.done ? `${dec.decode()}\n\n` : dec.decode(part.value, { stream: true });
      const lines = rest.split(/\r\n|\n|\r(?!$)/);
      rest = lines.pop()!;
      for (const l of lines) {
        if (l === '') { const j = take(); if (j) yield j; } else if (l.startsWith('data:')) {
          // Some send no empty line between two events.
          if (data.length) { const j = take(); if (j) yield j; }
          data.push(l.slice(5).replace(/^ /, ''));
        }
      }
      if (part.done) { const j = take(); if (j) yield j; return; }
    }
  } finally { signal?.removeEventListener('abort', stop); void reader.cancel().catch(() => {}); }
}
