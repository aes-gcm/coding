// One request to a model, whatever way its service talks. The four ways are in the files beside this one; each turns a question
// into its request, and what comes back into the same few pieces.
import { type Trouble, Failure, events, json, send } from '../core/http.ts';
import { type Effort, type Format, type Known, bareAddress, hostOf } from '../core/services.ts';
import type { McpServer } from '../core/settings.ts';
import { t } from '../words/index.ts';
import { anthropic } from './anthropic.ts';
import { chat } from './chat.ts';
import { gemini } from './gemini.ts';
import { responses } from './responses.ts';

export type Json = Record<string, any>;
/** A function of the page, as a model hears of it. */
export interface Offer { name: string; about: string; input: Json }
/** What was said before. Only words and photos: thoughts and calls of earlier answers are bound to the request they were made in. */
export interface Turn { who: 'user' | 'model'; text: string; photos?: string[]; thoughts?: string }
/** A call of the answer that is being written. */
export interface Wanted { id: string; name: string; input: string; output?: string; failed?: boolean }
/** A go of the same answer: `raw` is what the service said, and it gets it back exactly like that. */
export interface Go { raw: Json[]; calls: Wanted[]; /** Tools on a server that the service calls, and may it? */ approvals?: { id: string; yes: boolean }[] }

export interface Question {
  service: Known; key: string; model: string; system: string; turns: Turn[]; goes: Go[]; tools: Offer[]; effort: Effort;
  /** With the service's own search. */ search: boolean;
  /** Servers that the service calls itself. */ servers: McpServer[]; /** Ask before their tools change something. */ careful: boolean;
  /** The system prompt comes again and again: let the service keep it. */ stable?: boolean;
  signal?: AbortSignal;
}
/** How a service wants to be asked. What it refuses is left out the next time. */
export interface Way { think: number; tools: boolean; search: boolean }

export type Piece =
  | { kind: 'text'; text: string } | { kind: 'thought'; text: string } | { kind: 'doing'; what: 'search' | 'server'; text: string } | { kind: 'source'; title: string; url: string }
  | { kind: 'approval'; id: string; name: string; input: string }
  | { kind: 'end'; why: 'done' | 'calls' | 'again' | 'cut' | 'refused'; raw: Json[]; calls: Wanted[] };

export interface Talker {
  /** How many ways there are to ask for thoughts; the last asks for none. */
  ways(q: Question): number;
  request(q: Question, w: Way): { path: string; headers: Record<string, string>; body: Json };
  read(all: AsyncGenerator<Json>, q: Question): AsyncGenerator<Piece>;
}
const TALKERS: Record<Known['format'], Talker> = { anthropic, chat, gemini, responses };

/** What worked, for as long as the page is open. */
const worked = new Map<string, Way>();
const wayKey = (q: Question): string => `${q.service.id} ${q.model} ${q.effort} ${q.search} ${q.tools.map((o) => o.name)} ${q.servers.map((s) => s.address)}`;

export async function* ask(q: Question): AsyncGenerator<Piece> {
  const talker = TALKERS[q.service.format], n = talker.ways(q), key = wayKey(q);
  let way = worked.get(key) ?? { think: 0, tools: true, search: q.search };
  for (;;) {
    const r = talker.request(q, way);
    let a: Response;
    try { a = await send({ name: q.service.name, url: q.service.address + r.path, headers: r.headers, json: r.body, signal: q.signal, wait: 120_000 }); }
    catch (e) {
      const next = e instanceof Failure && q.goes.length === 0 ? without(e, way, n, q) : null;
      if (!next) throw e;
      way = next;
      continue;
    }
    worked.set(key, way);
    let ended = false;
    for await (const p of talker.read(events(a, q.service.name, q.signal), q)) { if (p.kind === 'end') ended = true; yield p; }
    if (!ended) throw new Failure('broken', t('brokeOff'));
    return;
  }
}

/** The service understood, and does not do one thing that was asked: which one can go? */
function without(e: Failure, w: Way, n: number, q: Question): Way | null {
  if (![400, 404, 405, 422, 501].includes(e.code)) return null;
  const s = e.said.toLowerCase(), hasTools = q.tools.length > 0 || q.servers.length > 0;
  if (w.search && /search|browser|ground|server.?side/.test(s)) return { ...w, search: false };
  if (w.think < n - 1 && /reason|think|effort|budget|verbosity/.test(s)) return { ...w, think: w.think + 1 };
  if (w.tools && hasTools && /tool|function/.test(s)) return { ...w, tools: false, search: false };
  if (e.code === 404 || /model/.test(s)) return null;
  if (w.think < n - 1) return { ...w, think: w.think + 1 };
  if (w.search) return { ...w, search: false };
  return null;
}

/** Which models are there? It also shows whether the key is right. */
export async function models(k: Known, key: string, signal?: AbortSignal): Promise<string[]> {
  const out: string[] = [], base = { name: k.name, signal, wait: 20_000 };
  if (k.format === 'gemini') {
    for (let page = ''; ;) {
      const j = await json({ ...base, url: `${k.address}/models?pageSize=1000${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`, headers: { 'x-goog-api-key': key } });
      for (const m of j.models ?? []) if (!m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent')) out.push(String(m.name).replace(/^models\//, ''));
      if (!(page = j.nextPageToken ?? '')) break;
    }
  } else if (k.format === 'anthropic') {
    for (let after = ''; ;) {
      const j = await json({ ...base, url: `${k.address}/models?limit=1000${after ? `&after_id=${encodeURIComponent(after)}` : ''}`, headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' } });
      for (const m of j.data ?? []) out.push(String(m.id));
      if (!j.has_more || !(after = j.last_id ?? '')) break;
    }
  } else {
    // OpenRouter tells everybody its models: the key is asked about somewhere else.
    if (k.id === 'openrouter') await json({ ...base, url: `${k.address}/key`, headers: { authorization: `Bearer ${key}` } });
    const j = await json({ ...base, url: `${k.address}/models`, headers: { authorization: `Bearer ${key}` } });
    for (const m of (Array.isArray(j) ? j : (j.data ?? j.models ?? [])) as Json[]) if (!m.architecture?.output_modalities || m.architecture.output_modalities.includes('text')) out.push(String(m.id ?? m.name));
  }
  if (!out.length) throw new Failure('refused', t('emptyAnswer'));
  return [...new Set(out)];
}
/** An address that the user typed in: with or without the version, with the path of a request or without. Not everyone lists their
    models: then there are none, but an answer shows that the service is there. */
export async function tryAddress(typed: string, format: Format, key: string): Promise<{ address: string; models: string[] }> {
  const at = bareAddress(typed);
  if (!at) throw new Failure('refused', t('badAddress'));
  const name = hostOf(at), tries = /\/v\d\w*$/.test(at) ? [at] : [at, at + (format === 'gemini' ? '/v1beta' : '/v1')];
  const went = await Promise.allSettled(tries.map((address) => models({ id: '', name, address, format }, key)));
  const good = went.findIndex((w) => w.status === 'fulfilled');
  if (good >= 0) return { address: tries[good]!, models: (went[good] as PromiseFulfilledResult<string[]>).value };
  const why = went.map((w) => (w as PromiseRejectedResult).reason as unknown), of = (f: (e: Failure) => boolean) => why.find((e): e is Failure => e instanceof Failure && f(e));
  const no = of((e) => e.kind === 'key') ?? of((e) => e.kind === 'credit' || e.kind === 'blocked' || e.code >= 500);
  if (no) throw no;
  const there = why.findLastIndex((e) => e instanceof Failure && e.kind !== 'network');
  if (there >= 0) return { address: tries[there]!, models: [] };
  throw new Failure('network', globalThis.navigator?.onLine === false ? t('noNetwork') : t('addressSilent', { name }));
}
export type { Trouble };

export const parse = (s: string): Json => { try { const j = JSON.parse(s || '{}'); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch { return {}; } };
/** "data:image/jpeg;base64,…" in its two parts. */
export const photo = (url: string): { type: string; data: string } => { const m = /^data:([^;,]+)[^,]*,(.*)$/s.exec(url); return { type: m?.[1] ?? 'image/jpeg', data: m?.[2] ?? '' }; };
/** Names that services take, and no two the same. */
export function labels(l: readonly McpServer[]): string[] {
  const out: string[] = [];
  l.forEach((s, i) => { const n = s.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'server'; out.push(out.includes(n) ? `${n}-${i + 1}` : n); });
  return out;
}
