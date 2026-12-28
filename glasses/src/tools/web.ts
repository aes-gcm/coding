// The web, for models that cannot search by themselves: with a key of the user, or with Exa's open server.
import { A } from '../core/addresses.ts';
import { json } from '../core/http.ts';
import { known } from '../core/services.ts';
import { type SearchId, type Settings, keyOf } from '../core/settings.ts';
import { searchesItself } from '../providers/chat.ts';
import { Mcp } from './mcp.ts';
import { EXA } from './servers.ts';

type Json = Record<string, any>;
export interface Found { text: string; sources: { title: string; url: string }[] }

/** Does the service of the model search itself, beside our functions? */
export function ownSearch(service: string, model: string): boolean {
  const f = known(service)?.format;
  return f === 'anthropic' || f === 'responses' || (f === 'gemini' && !/gemini-(1|2)/.test(model)) || searchesItself(service, model);
}
/** 'model': the service does it. Otherwise who is asked by the page. */
export function searcher(s: Settings): 'model' | SearchId | 'open' | null {
  if (!s.tools.on || s.tools.off.includes('web') || !s.chosen) return null;
  const own = ownSearch(s.chosen.service, s.chosen.model), w = s.tools.search;
  if (w !== 'auto' && w !== 'model' && keyOf(s, w)) return w;
  if (own) return 'model';
  return (['serper', 'tavily', 'exa'] as const).find((x) => keyOf(s, x)) ?? 'open';
}

const open = new Mcp({ name: EXA.name, address: EXA.address, key: '' });
const lines = (l: { title: string; url: string; text: string }[]): Found => ({ text: l.map((r, i) => `${i + 1}. ${r.title}\n${r.url}\n${r.text.replace(/\s+/g, ' ').slice(0, 900)}`).join('\n\n') || 'Nothing was found.', sources: l.map(({ title, url }) => ({ title, url })) });

export async function search(who: SearchId | 'open', key: string, query: string, language: string, signal?: AbortSignal): Promise<Found> {
  switch (who) {
    case 'serper': {
      const j = await json({ name: 'Serper', url: `${A.serper}/search`, headers: { 'x-api-key': key }, json: { q: query, hl: language, num: 8 }, signal, wait: 20_000 });
      const top = j.answerBox ?? j.knowledgeGraph, l = ((j.organic ?? []) as Json[]).slice(0, 8).map((r) => ({ title: String(r.title ?? ''), url: String(r.link ?? ''), text: `${r.date ? `${r.date}: ` : ''}${r.snippet ?? ''}` }));
      const f = lines(l);
      return top ? { ...f, text: `${[top.title, top.answer, top.snippet, top.description].filter(Boolean).join('. ')}\n\n${f.text}` } : f;
    }
    case 'tavily': { const j = await json({ name: 'Tavily', url: `${A.tavily}/search`, headers: { authorization: `Bearer ${key}` }, json: { query, max_results: 6 }, signal, wait: 30_000 }); return lines(((j.results ?? []) as Json[]).map((r) => ({ title: r.title ?? '', url: r.url ?? '', text: r.content ?? '' }))); }
    case 'exa': { const j = await json({ name: 'Exa', url: `${A.exa}/search`, headers: { 'x-api-key': key }, json: { query, numResults: 6, contents: { text: { maxCharacters: 900 } } }, signal, wait: 30_000 }); return lines(((j.results ?? []) as Json[]).map((r) => ({ title: r.title ?? '', url: r.url ?? '', text: `${r.publishedDate ? `${String(r.publishedDate).slice(0, 10)}: ` : ''}${r.text ?? ''}` }))); }
    case 'open': {
      const name = (await open.list(signal)).find((x) => /web_search/.test(x.name))?.name ?? 'web_search_exa', r = await open.call(name, { query, numResults: 6 }, signal);
      return { text: r.text.slice(0, 9000) || 'Nothing was found.', sources: [...r.text.matchAll(/^(?:URL|url): (https?:\/\/\S+)/gm)].slice(0, 6).map((m) => ({ title: '', url: m[1] })) };
    }
  }
}
export async function readPage(url: string, signal?: AbortSignal): Promise<string> {
  const x = (await open.list(signal)).find((y) => /fetch|crawl/.test(y.name));
  if (!x) return 'Pages cannot be read right now.';
  const many = !!(x.input.properties as Json | undefined)?.urls;
  return (await open.call(x.name, many ? { urls: [url] } : { url }, signal)).text.slice(0, 12_000);
}
