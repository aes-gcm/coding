import TurndownService from 'turndown';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import type { Tool } from './types.js';
import { ok, fail, text } from './types.js';
import { netFetch, getGlobalProxy, isDirect, isLoopbackUrl, redact } from '../net/http.js';
import { resolveSecret, SEARCH_KEY_PROVIDERS, type Config, type SearchKeyProvider } from '../config/config.js';
import { paths } from '../config/paths.js';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const cache = new Map<string, { at: number; content: string; type: string }>();
const MAX_CHARS = 100_000;

let turndown: TurndownService | undefined;
function htmlToMarkdown(html: string): string {
  if (!turndown) {
    turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' });
    turndown.remove(['script', 'style', 'noscript', 'iframe', 'svg', 'canvas', 'form', 'nav', 'footer'] as never);
  }
  // Prefer the main content when the page marks it.
  const main = /<main[\s\S]*?<\/main>/i.exec(html)?.[0] ?? /<article[\s\S]*?<\/article>/i.exec(html)?.[0] ?? html;
  return turndown.turndown(main).replace(/\n{3,}/g, '\n\n').trim();
}

export async function fetchUrl(url: string, signal: AbortSignal): Promise<{ content: string; type: string; status: number; finalUrl: string; image?: { data: string; mediaType: string } }> {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < 15 * 60_000) return { content: hit.content, type: hit.type, status: 200, finalUrl: url };
  const res = await netFetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]),
    redirect: 'follow',
    headers: { 'user-agent': UA, accept: 'text/markdown, text/html;q=0.9, application/json;q=0.8, */*;q=0.5', 'accept-language': 'en-US,en;q=0.9' },
  });
  const type = res.headers.get('content-type') ?? '';
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 15 * 1024 * 1024) throw new Error('response larger than 15 MB');
  let content: string;
  if (/^image\//.test(type)) {
    return { content: `Image (${type}, ${Math.round(buf.length / 1024)} KB)`, type, status: res.status, finalUrl: res.url, image: { data: buf.toString('base64'), mediaType: type.split(';')[0]! } };
  } else if (type.includes('application/pdf')) {
    mkdirSync(paths.tmp, { recursive: true });
    const f = join(paths.tmp, `fetch-${Date.now()}.pdf`);
    writeFileSync(f, buf);
    try {
      content = execFileSync('pdftotext', ['-layout', f, '-'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 60_000 });
    } catch {
      content = `PDF saved to ${f} (install poppler's pdftotext to extract text).`;
    }
  } else {
    const raw = buf.toString('utf8');
    content = type.includes('html') || /^\s*<(!doctype|html)/i.test(raw) ? htmlToMarkdown(raw) : raw;
  }
  cache.set(url, { at: Date.now(), content, type });
  return { content, type, status: res.status, finalUrl: res.url };
}

export const WebFetchTool: Tool<{ url: string; prompt?: string }> = {
  name: 'WebFetch',
  kind: 'network',
  readOnly: true,
  description:
    'Fetch a URL and return its content as markdown (HTML is converted; PDFs and images are supported). ' +
    'If you pass a prompt and the page is long, the page is first condensed to what the prompt asks for. Results are cached for 15 minutes. ' +
    'For GitHub content prefer the gh CLI via Bash when available.',
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'Fully-formed URL (http/https)' },
      prompt: { type: 'string', description: 'What to extract from the page' },
    },
    required: ['url'],
  },
  title: (i) => `Fetch(${i.url})`,
  async run(input, { host, signal }) {
    let url = String(input.url ?? '').trim();
    if (!url) return fail('url is required');
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    let r;
    try {
      r = await fetchUrl(url, signal);
    } catch (e) {
      return fail(`Fetch failed: ${(e as Error).message}`);
    }
    if (r.image) {
      return { content: [text(`${url}: ${r.content}`), { type: 'image', mediaType: r.image.mediaType, data: r.image.data }], summary: r.content };
    }
    const header = `URL: ${r.finalUrl}${r.status !== 200 ? ` (HTTP ${r.status})` : ''}\n\n`;
    let content = r.content;
    const kb = Math.round(content.length / 1024);
    if (input.prompt && content.length > 24_000 && host.sideQuery) {
      try {
        const answer = await host.sideQuery(
          `Web page content from ${r.finalUrl}:\n\n<page>\n${content.slice(0, 400_000)}\n</page>\n\nTask: ${input.prompt}\n\nAnswer using only the page content above. Quote exact text, code and numbers where relevant. Be thorough but concise.`,
          signal,
        );
        return ok(header + answer, { summary: `Fetched ${kb} KB (condensed)` });
      } catch {
        /* fall back to raw content */
      }
    }
    if (content.length > MAX_CHARS) content = content.slice(0, MAX_CHARS) + `\n\n[… truncated, ${content.length - MAX_CHARS} more characters]`;
    return ok(header + content, { summary: `Fetched ${kb} KB${r.status !== 200 ? ` · HTTP ${r.status}` : ''}` });
  },
};

interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

interface SearchOutput {
  results: SearchResult[];
  /** A direct answer the engine put above the results (Google's answer box or knowledge panel). */
  answer?: string;
}

export const SEARCH_NAMES: Record<SearchKeyProvider | 'duckduckgo', string> = { serper: 'Serper', tavily: 'Tavily', brave: 'Brave', exa: 'Exa', duckduckgo: 'DuckDuckGo' };
export const SEARCH_SITES: Record<SearchKeyProvider, string> = { serper: 'https://serper.dev', tavily: 'https://tavily.com', brave: 'https://brave.com/search/api', exa: 'https://exa.ai' };
const KEY_ENV: Record<SearchKeyProvider, string> = { serper: 'SERPER_API_KEY', tavily: 'TAVILY_API_KEY', brave: 'BRAVE_API_KEY', exa: 'EXA_API_KEY' };

/** A search provider's key is missing, spent or refused: search cannot work until the user acts. */
export class SearchKeyError extends Error {
  constructor(
    readonly provider: SearchKeyProvider,
    readonly problem: 'missing' | 'exhausted' | 'invalid',
    readonly detail = '',
  ) {
    super(`${SEARCH_NAMES[provider]} API key: ${problem}${detail ? ` (${detail})` : ''}`);
  }
}

/** The key for a provider: its own entry, else the older single key when it is the selected provider, else $<NAME>_API_KEY. */
export function searchKey(cfg: Config['webSearch'], p: SearchKeyProvider): string | undefined {
  return resolveSecret(cfg.keys?.[p]) ?? (cfg.provider === p ? resolveSecret(cfg.apiKey) : undefined) ?? (process.env[KEY_ENV[p]] || undefined);
}

/** The provider a search goes to: the chosen one, or for auto (and native where the model has none) the first with a key. */
export function pickSearchProvider(cfg: Config['webSearch']): SearchKeyProvider | 'duckduckgo' {
  if (cfg.provider !== 'auto' && cfg.provider !== 'native') return cfg.provider;
  return SEARCH_KEY_PROVIDERS.find((p) => searchKey(cfg, p)) ?? 'duckduckgo';
}

const CREDITS_RE = /credit|balance|quota|payment|insufficient|usage limit/i;

async function errorMessage(res: Response): Promise<string> {
  const raw = (await res.text().catch(() => '')).trim();
  try {
    const j = JSON.parse(raw) as any;
    const m = j?.message ?? j?.error?.message ?? j?.detail?.error ?? j?.error ?? j?.detail;
    if (typeof m === 'string') return m.trim().slice(0, 300);
  } catch {
    /* not JSON */
  }
  return /^\s*</.test(raw) ? '' : raw.slice(0, 300);
}

/** Why a keyed provider refused: a key problem when the status or message says so, else a plain error. */
async function keyedFailure(p: SearchKeyProvider, res: Response): Promise<Error> {
  const msg = await errorMessage(res);
  if (res.status === 401 || res.status === 403) return new SearchKeyError(p, 'invalid', msg);
  if (res.status === 402 || res.status === 432 || res.status === 433 || CREDITS_RE.test(msg)) return new SearchKeyError(p, 'exhausted', msg);
  return new Error(`${SEARCH_NAMES[p]} HTTP ${res.status}${msg ? `: ${msg}` : ''}`);
}

/** What the model is told when the key is the problem: not to retry, and what the user has to do. */
function keyProblemText(e: SearchKeyError): string {
  const name = SEARCH_NAMES[e.provider];
  const site = SEARCH_SITES[e.provider];
  const where = `/config → ${name} API key`;
  const said = e.detail ? ` (${name} said: "${e.detail}")` : '';
  if (e.problem === 'missing') {
    return `Web search is not set up: there is no ${name} API key. Do not retry the search. Tell the user you cannot search the web until they add a ${name} key (from ${site}) in ${where}.`;
  }
  if (e.problem === 'exhausted') {
    return (
      `Web search is unavailable: the ${name} API key has run out of credits${said}. Do not retry the search. ` +
      `Tell the user you cannot search the web because their ${name} key has run out of credits, and ask them to top up the balance at ${site} or change the key in ${where}.`
    );
  }
  return (
    `Web search is unavailable: ${name} rejected the API key as invalid or inactive${said}. Do not retry the search. ` +
    `Tell the user you cannot search the web because their ${name} key is invalid or inactive, and ask them to change the key in ${where} or to check the account and its balance at ${site}.`
  );
}

const serperBase = () => process.env.CODING_SERPER_URL || 'https://google.serper.dev';

/** A Serper key's remaining credits (Serper's account endpoint; checking costs nothing). */
export async function serperAccount(key: string, signal?: AbortSignal): Promise<{ balance: number; rateLimit?: number }> {
  const res = await netFetch(`${serperBase()}/account`, {
    headers: { 'x-api-key': key },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000),
  });
  if (res.status === 401 || res.status === 403) throw new SearchKeyError('serper', 'invalid', await errorMessage(res));
  if (!res.ok) throw new Error(`Serper HTTP ${res.status}`);
  const j = (await res.json()) as { balance?: unknown; rateLimit?: unknown };
  const balance = Number(j.balance);
  if (!Number.isFinite(balance)) throw new Error('Serper sent no balance');
  return { balance, rateLimit: typeof j.rateLimit === 'number' ? j.rateLimit : undefined };
}

/** Google results through serper.dev: 1 credit per search. */
async function serper(query: string, key: string, signal: AbortSignal): Promise<SearchOutput> {
  const res = await netFetch(`${serperBase()}/search`, {
    method: 'POST',
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    headers: { 'x-api-key': key, 'content-type': 'application/json' },
    body: JSON.stringify({ q: query, num: 10 }),
  });
  if (!res.ok) {
    const msg = await errorMessage(res);
    if (res.status === 429 && !CREDITS_RE.test(msg)) throw new Error(`Serper is limiting how fast this key searches (HTTP 429); try again in a moment`);
    if (res.status >= 500) throw new Error(`Serper is unavailable (HTTP ${res.status}${msg ? `: ${msg}` : ''})`);
    // The account tells a spent key (balance 0) from a refused one (it is refused there too), whatever the
    // search error says. Without it, go by the status and message.
    const account = await serperAccount(key, signal).catch((e: unknown) => (e instanceof SearchKeyError ? ('refused' as const) : null));
    if (account === 'refused') throw new SearchKeyError('serper', 'invalid', msg);
    if (account && account.balance <= 0) throw new SearchKeyError('serper', 'exhausted', msg);
    if (!account && (res.status === 402 || CREDITS_RE.test(msg))) throw new SearchKeyError('serper', 'exhausted', msg);
    if (!account && (res.status === 401 || res.status === 403)) throw new SearchKeyError('serper', 'invalid', msg);
    throw new Error(`Serper HTTP ${res.status}${msg ? `: ${msg}` : ''}`);
  }
  const j = (await res.json()) as any;
  const results: SearchResult[] = (Array.isArray(j.organic) ? j.organic : [])
    .filter((r: any) => typeof r?.link === 'string')
    .map((r: any) => ({ title: String(r.title ?? r.link), url: r.link, snippet: String(r.snippet ?? '') }));
  const box = j.answerBox;
  const kg = j.knowledgeGraph;
  const boxText = box ? box.answer ?? box.snippet ?? (Array.isArray(box.snippetHighlighted) ? box.snippetHighlighted.join(' … ') : undefined) : undefined;
  const answer = boxText
    ? [box.title, boxText].filter(Boolean).join(': ')
    : kg?.description
      ? `${kg.title ?? ''}${kg.type ? ` (${kg.type})` : ''}: ${kg.description}`
      : undefined;
  return { results, answer };
}

const NAMED: Record<string, string> = {
  lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', middot: '·', bull: '•',
  laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', copy: '©', reg: '®', trade: '™', deg: '°', euro: '€',
};

function decodeEntities(s: string): string {
  return s
    .replace(/<[^>]+>/g, '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, name: string) => NAMED[name.toLowerCase()] ?? m)
    .replace(/&amp;/g, '&')
    .trim();
}

/**
 * A request through the system curl, for sites that turn away Node's own TLS handshake: DuckDuckGo answers
 * Node with HTTP 403 or a "select the ducks" challenge, and curl with results. curl ships with macOS,
 * Windows 10+ and most Linux systems. The proxy is the one every other request uses: the proxy setting
 * (given on stdin, so its password is not on a command line), else the *_PROXY variables, which curl reads
 * itself; this machine's own servers directly. null when there is no curl.
 */
export function curlText(
  url: string,
  o: { form?: string; headers?: Record<string, string>; signal?: AbortSignal; timeoutMs?: number },
): Promise<{ status: number; body: string } | null> {
  const args = ['-sS', '--compressed', '-m', String(Math.max(1, Math.ceil((o.timeoutMs ?? 20_000) / 1000))), '-w', '\n%{http_code}'];
  for (const [k, v] of Object.entries(o.headers ?? {})) args.push('-H', `${k}: ${v}`);
  const proxy = getGlobalProxy();
  let config = '';
  if (isLoopbackUrl(url) || (proxy !== undefined && isDirect(proxy))) args.push('--noproxy', '*');
  else if (proxy) {
    config = `proxy = "${proxy.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"\n`;
    args.push('-K', '-');
  }
  if (o.form !== undefined) args.push('--data-raw', o.form);
  args.push(url);
  return new Promise((resolve, reject) => {
    const child = execFile('curl', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, signal: o.signal }, (err, stdout, stderr) => {
      if (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return resolve(null);
        if (o.signal?.aborted) return reject(new Error('aborted'));
        const msg = String(stderr || err.message).trim().split('\n').pop() || 'curl failed';
        return reject(new Error(proxy ? msg.split(proxy).join(redact(proxy)) : msg));
      }
      const i = stdout.lastIndexOf('\n');
      resolve({ status: Number(stdout.slice(i + 1)) || 0, body: i >= 0 ? stdout.slice(0, i) : '' });
    });
    child.stdin?.on('error', () => { /* curl exited before reading its config */ });
    child.stdin?.end(config);
  });
}

const DDG_HTML = 'https://html.duckduckgo.com/html/';

async function duckduckgo(query: string, signal: AbortSignal): Promise<SearchResult[]> {
  const url = process.env.CODING_DDG_URL || DDG_HTML;
  const form = new URLSearchParams({ q: query, kl: 'wt-wt' }).toString();
  const headers = { 'user-agent': UA, 'accept-language': 'en-US,en;q=0.9' };
  const s = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  // No content-type of our own: curl sets it for form data, and a hand-set one goes out in another place
  // among the headers, which DuckDuckGo refuses (HTTP 403).
  let r = await curlText(url, { form, headers, signal: s, timeoutMs: 20_000 });
  if (!r) {
    const res = await netFetch(url, { method: 'POST', signal: s, headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' }, body: form });
    r = { status: res.status, body: await res.text() };
  }
  return parseDuckDuckGo(r.status, r.body);
}

/** Results from DuckDuckGo's HTML page; an error when it turned the search away instead of answering. */
export function parseDuckDuckGo(status: number, html: string): SearchResult[] {
  const out: SearchResult[] = [];
  // One block per result; ads carry result--ad in the rest of that class list.
  for (const block of html.split(/<div[^>]+class="[^"]*\bresults_links\b/).slice(1)) {
    if (out.length >= 10) break;
    if (/^[^>]*\bresult--ad\b/.test(block)) continue;
    const a = /<a\b([^>]*\bclass="result__a"[^>]*)>([\s\S]*?)<\/a>/.exec(block);
    let href = a ? /\bhref="([^"]+)"/.exec(a[1]!)?.[1] : undefined;
    if (!a || !href) continue;
    href = decodeEntities(href);
    const uddg = /[?&]uddg=([^&]+)/.exec(href);
    if (uddg) href = decodeURIComponent(uddg[1]!);
    if (href.startsWith('//')) href = 'https:' + href;
    if (/duckduckgo\.com\/y\.js/.test(href)) continue;
    const snippet = /class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|div|td)>/.exec(block)?.[1];
    out.push({ title: decodeEntities(a[2]!), url: href, snippet: snippet ? decodeEntities(snippet) : '' });
  }
  if (out.length) return out;
  if (status === 202 || /anomaly|challenge|captcha/i.test(html)) throw new Error('DuckDuckGo answered with a bot check instead of results');
  if (status !== 200) throw new Error(`DuckDuckGo refused the search (HTTP ${status})`);
  return out;
}

async function brave(query: string, key: string, signal: AbortSignal): Promise<SearchResult[]> {
  const res = await netFetch(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=10`, {
    signal,
    headers: { accept: 'application/json', 'x-subscription-token': key },
  });
  if (!res.ok) throw await keyedFailure('brave', res);
  const j = (await res.json()) as any;
  return (j.web?.results ?? []).map((r: any) => ({ title: r.title, url: r.url, snippet: decodeEntities(r.description ?? '') }));
}

async function tavily(query: string, key: string, signal: AbortSignal): Promise<SearchResult[]> {
  const res = await netFetch('https://api.tavily.com/search', {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ query, max_results: 10, search_depth: 'basic' }),
  });
  if (!res.ok) throw await keyedFailure('tavily', res);
  const j = (await res.json()) as any;
  return (j.results ?? []).map((r: any) => ({ title: r.title, url: r.url, snippet: r.content ?? '' }));
}

async function exa(query: string, key: string, signal: AbortSignal): Promise<SearchResult[]> {
  const res = await netFetch('https://api.exa.ai/search', {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json', 'x-api-key': key },
    body: JSON.stringify({ query, numResults: 10, contents: { text: { maxCharacters: 400 } } }),
  });
  if (!res.ok) throw await keyedFailure('exa', res);
  const j = (await res.json()) as any;
  return (j.results ?? []).map((r: any) => ({ title: r.title ?? r.url, url: r.url, snippet: (r.text ?? '').slice(0, 400) }));
}

export const WebSearchTool: Tool<{ query: string; allowed_domains?: string[]; blocked_domains?: string[] }> = {
  name: 'WebSearch',
  kind: 'network',
  readOnly: true,
  description:
    'Search the web and return result titles, URLs and snippets. Use it for current information, documentation and anything after your knowledge cutoff; ' +
    'then use WebFetch to read the most relevant pages. Optionally restrict or exclude domains.',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Search query' },
      allowed_domains: { type: 'array', items: { type: 'string' }, description: 'Only include results from these domains' },
      blocked_domains: { type: 'array', items: { type: 'string' }, description: 'Exclude results from these domains' },
    },
    required: ['query'],
  },
  title: (i) => `WebSearch(${JSON.stringify(i.query)})`,
  async run(input, { host, signal }) {
    let query = String(input.query ?? '').trim();
    if (!query) return fail('query is required');
    const allowed = input.allowed_domains ?? [];
    if (allowed.length === 1) query += ` site:${allowed[0]}`;
    const cfg = host.config.webSearch;
    const provider = pickSearchProvider(cfg);
    let out: SearchOutput;
    try {
      if (provider === 'duckduckgo') out = { results: await duckduckgo(query, signal) };
      else {
        const key = searchKey(cfg, provider);
        if (!key) throw new SearchKeyError(provider, 'missing');
        if (provider === 'serper') out = await serper(query, key, signal);
        else out = { results: await (provider === 'brave' ? brave : provider === 'tavily' ? tavily : exa)(query, key, signal) };
      }
    } catch (e) {
      if (e instanceof SearchKeyError) {
        const what = { missing: 'no API key', exhausted: 'out of credits', invalid: 'invalid or inactive' }[e.problem];
        return fail(keyProblemText(e), { summary: `${SEARCH_NAMES[e.provider]} key: ${what}` });
      }
      return fail(
        `Search failed: ${(e as Error).message}.` +
          (provider === 'duckduckgo' ? ' Without an API key search relies on DuckDuckGo; a Serper, Tavily, Brave or Exa key is more dependable (/config → Web search).' : ''),
      );
    }
    let { results } = out;
    const host_ = (u: string) => {
      try {
        return new URL(u).hostname.replace(/^www\./, '');
      } catch {
        return '';
      }
    };
    const match = (h: string, d: string) => h === d || h.endsWith('.' + d);
    results = results.filter((r) => {
      const h = host_(r.url);
      if (allowed.length && !allowed.some((d) => match(h, d))) return false;
      if ((input.blocked_domains ?? []).some((d) => match(h, d))) return false;
      return true;
    });
    if (results.length === 0 && !out.answer) return ok(`No results for "${query}".`, { summary: 'No results' });
    const body = results.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}${r.snippet ? `\n   ${r.snippet}` : ''}`).join('\n\n');
    const answer = out.answer ? `Answer box: ${out.answer}\n\n` : '';
    return ok(`Search results for "${query}":\n\n${answer}${body}`, { summary: `${results.length} results` });
  },
};
