// What a model may do besides talking. Each is told to it in a few words, and does its work here, on the phone.
import type { Picture, Said } from '../core/chats.ts';
import { newId } from '../core/chats.ts';
import type { McpServer, Settings } from '../core/settings.ts';
import { keyOf } from '../core/settings.ts';
import type { Json, Offer } from '../providers/ask.ts';
import { parse } from '../providers/ask.ts';
import { language, languageName, t } from '../words/index.ts';
import { smaller } from './images.ts';
import { near, photo, weather, wikipedia } from './look.ts';
import { Mcp, type McpTool } from './mcp.ts';
import { chosenPainter, paint } from './painters.ts';
import { READY } from './servers.ts';
import { cleanSvg } from './svg.ts';
import { readPage, search, searcher } from './web.ts';

/** What the program gives to the tools. */
export interface Room {
  settings: Settings; change(f: (s: Settings) => void): void;
  said: Said; signal: AbortSignal;
  doing(what: string): void;
  ask(title: string, about: string, options: string[]): Promise<number>;
  keep(data: string, w: number, h: number, about: string, kind: Picture['kind'], from?: string): Promise<Picture>;
  where(): Promise<{ lat: number; lon: number } | null>;
}
export interface Result { text: string; failed?: boolean }
type Doing = (i: Json, r: Room) => Promise<string | Result>;
interface Tool { offer: Offer; run: Doing }

const str = (about: string): Json => ({ type: 'string', description: about });
const tool = (name: string, about: string, properties: Json, required: string[], run: Doing): Tool => ({ offer: { name, about, input: { type: 'object', properties, required, additionalProperties: false } }, run });
const text = (x: unknown): string => (typeof x === 'string' ? x.trim() : x === undefined || x === null ? '' : String(x));

const TOOLS = {
  number: tool('show_number', 'Shows one number large, with a line under it, when the answer is a number: a sum, a price, a temperature, a time. Then say no more than is needed.', { value: str('Digits and signs only, at most 10 characters, for example "45 €", "+18°", "7:10"'), about: str('What it is, a few words') }, ['value', 'about'], async (i, r) => { r.said.number = { value: text(i.value).slice(0, 14), about: text(i.about).slice(0, 90) }; return 'It is shown.'; }),
  ask: tool('ask_user', 'Asks the user to choose, when the answer depends on it. They see a list and tap. Not for finding out what was meant by a word that was written down wrong: take the likeliest.', { question: str('Short'), options: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 6, description: 'A few words each' } }, ['question', 'options'], async (i, r) => {
    const o = (Array.isArray(i.options) ? i.options : []).map(text).filter(Boolean).slice(0, 8);
    if (o.length < 2) return { text: 'Give at least two options.', failed: true };
    const n = await r.ask(text(i.question), '', o);
    return n < 0 ? 'The user did not choose. Go on without it.' : `The user chose: ${o[n]}`;
  }),
  draw: tool('draw', 'Draws a diagram, a chart, a plan or a sign for the glasses, as SVG that you write.', { svg: str('A whole <svg viewBox="0 0 576 288">. The ground is black and transparent: draw with white and light greys, never a background. Lines 3 or thicker, text 24 or larger and short, nothing at the very edge. No scripts, no images, no links.'), about: str('What it shows, a few words') }, ['svg', 'about'], async (i, r) => {
    r.doing(t('drawing'));
    const s = cleanSvg(text(i.svg));
    if (!s) return { text: 'This is not a whole and valid SVG. Write it again, smaller.', failed: true };
    const p = await smaller(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(s)}`, 1152, true);
    await r.keep(p.data, p.w, p.h, text(i.about), 'drawn');
    return 'The user sees the drawing.';
  }),
  photo: tool('show_photo', 'Shows a real photo of something that exists: an animal, a building, a person of public life, a work of art.', { query: str('Its name in English, as an encyclopedia has it'), about: str('A few words in the user\'s language') }, ['query', 'about'], async (i, r) => {
    r.doing(t('lookingAt'));
    const p = await photo(text(i.query), r.signal);
    if (!p) return { text: 'No photo was found. Try another name, or say it in words.', failed: true };
    await r.keep(p.data, p.w, p.h, text(i.about), 'found', p.from);
    return `The user sees the photo. It is from ${p.from}.`;
  }),
  paint: tool('make_picture', 'Has a picture made by a model for pictures, when the user wants something that no photo shows. It takes a while and costs the user money.', { prompt: str('What it shows, in detail, in English. High contrast and a dark ground look best on the glasses.'), about: str('A few words in the user\'s language') }, ['prompt', 'about'], async (i, r) => {
    const p = chosenPainter(r.settings);
    if (!p) return { text: 'There is no key for a model that makes pictures. The user can add one on the phone: Settings, Pictures. You can still use draw or show_photo.', failed: true };
    r.doing(t('drawing'));
    const k = await smaller(await paint(p, r.settings.tools.painterModel || p.models[0], keyOf(r.settings, p.id), text(i.prompt), r.signal), 1536);
    await r.keep(k.data, k.w, k.h, text(i.about), 'made');
    return 'The user sees the picture.';
  }),
  wiki: tool('wikipedia', 'Looks something up in Wikipedia.', { query: str('What to look for'), language: str('Two letters, for example "en"') }, ['query'], async (i, r) => { r.doing(t('reading', { what: 'Wikipedia' })); return wikipedia(text(i.query), text(i.language) || language(), r.signal); }),
  weather: tool('weather', 'The weather now and in the next days.', { town: str('Its name in English, without the country. Leave it out for where the user is.'), days: { type: 'integer', minimum: 1, maximum: 10 } }, [], async (i, r) => {
    r.doing(t('weather'));
    if (text(i.town)) return weather(text(i.town), Number(i.days), r.signal);
    if (r.settings.tools.off.includes('place')) return { text: 'Where the user is may not be asked: it is turned off in the settings under Tools. Ask for the town.', failed: true };
    const w = await orStop(r.where(), r.signal);
    return w ? weather(w, Number(i.days), r.signal) : { text: t('noPlace'), failed: true };
  }),
  place: tool('where_am_i', 'Where the user is right now, and what is known to be near.', {}, [], async (_, r) => {
    r.doing(t('place'));
    const w = await orStop(r.where(), r.signal);
    if (!w) return { text: t('noPlace'), failed: true };
    return `Latitude ${w.lat.toFixed(5)}, longitude ${w.lon.toFixed(5)}. Near it: ${(await near(w.lat, w.lon, language(), r.signal).catch(() => [])).join('; ') || 'nothing in Wikipedia'}`;
  }),
  remember: tool('remember', 'Keeps something about the user for all later chats, when they ask for it.', { fact: str('One sentence') }, ['fact'], async (i, r) => { const f = text(i.fact); if (!f) return { text: 'What?', failed: true }; r.change((s) => { s.memory = [...s.memory.filter((m) => m.text !== f), { id: newId(), text: f, at: Date.now() }].slice(-60); }); return 'It is kept.'; }),
  forget: tool('forget', 'Forgets something that was kept.', { fact: str('As it stands in the list of what you know') }, ['fact'], async (i, r) => { const f = text(i.fact).toLowerCase(), n = r.settings.memory.length; r.change((s) => { s.memory = s.memory.filter((m) => !(f && (m.text.toLowerCase().includes(f) || f.includes(m.text.toLowerCase())))); }); return r.settings.memory.length < n ? 'It is forgotten.' : { text: 'Nothing like that was kept.', failed: true }; }),
  search: tool('web_search', 'Searches the web, for what is new or what you do not know.', { query: str('As one would type it') }, ['query'], async (i, r) => {
    const who = searcher(r.settings);
    if (!who || who === 'model') return { text: 'There is no search.', failed: true };
    r.doing(t('searching', { what: text(i.query) }));
    const f = await search(who, who === 'open' ? '' : keyOf(r.settings, who), text(i.query), language(), r.signal);
    (r.said.sources ??= []).push(...f.sources);
    return f.text;
  }),
  read: tool('read_page', 'Reads a page of the web.', { url: str('Its whole address') }, ['url'], async (i, r) => { r.doing(t('reading', { what: text(i.url).replace(/^https?:\/\/(www\.)?/, '').replace(/\/.*$/, '') })); return readPage(text(i.url), r.signal); }),
} as const;

// ---- servers -----------------------------------------------------------------------------------------

const open = new Map<string, Mcp>();
export function server(s: McpServer): Mcp {
  const k = `${s.address} ${s.key}`;
  let m = open.get(k);
  if (!m) open.set(k, (m = new Mcp(s)));
  return m;
}
/** Names that all services take, and that say whose tool it is. */
const named = (s: McpServer, x: string): string => `${s.id.slice(0, 20)}__${x}`.replace(/[^\w-]/g, '_').slice(0, 64);

export interface Kitbag { offers: Offer[]; /** The model's service searches itself. */ search: boolean; /** Servers its service calls. */ far: McpServer[]; run(name: string, input: string, r: Room): Promise<Result> }

/** All that the model may use now. */
export async function kitbag(s: Settings, signal: AbortSignal): Promise<Kitbag> {
  if (!s.tools.on) return { offers: [], search: false, far: [], run: async () => ({ text: 'Tools are turned off.', failed: true }) };
  const on = (k: Settings['tools']['off'][number]) => !s.tools.off.includes(k), all: Tool[] = [TOOLS.number, TOOLS.ask], who = searcher(s);
  if (on('pictures')) { all.push(TOOLS.draw); if (chosenPainter(s)) all.push(TOOLS.paint); }
  if (on('wiki')) all.push(TOOLS.wiki, TOOLS.photo);
  if (on('weather')) all.push(TOOLS.weather);
  if (on('place')) all.push(TOOLS.place);
  if (on('memory')) { all.push(TOOLS.remember); if (s.memory.length) all.push(TOOLS.forget); }
  if (who && who !== 'model') all.push(TOOLS.search, TOOLS.read);
  const by = new Map<string, Doing>(all.map((x) => [x.offer.name, x.run])), offers = all.map((x) => x.offer);
  await orStop(Promise.all(s.servers.filter((x) => x.on && x.via === 'page').map(async (x) => {
    // A server that does not answer is left out, and holds nothing up.
    const m = server(x), ready = READY.find((y) => y.id === x.id), list = await Promise.race([m.list(signal), new Promise<McpTool[]>((ok) => setTimeout(() => ok([]), 6000))]).catch(() => [] as McpTool[]);
    for (const f of list.slice(0, 24)) {
      if (ready?.not?.test(f.name)) continue;
      const name = named(x, f.name);
      offers.push({ name, about: f.about, input: f.input });
      by.set(name, async (i, r) => {
        const mark = `${x.id}/${f.name}`;
        if (s.tools.ask && !f.reads && !ready && !allowed.has(mark)) {
          const a = await r.ask(t('mayUse', { what: `${x.name}: ${f.name.replace(/_/g, ' ')}` }), brief(i), [t('allow'), t('deny'), t('always')]);
          if (a !== 0 && a !== 2) return { text: 'The user did not allow it.', failed: true };
          if (a === 2) allowed.add(mark);
        }
        r.doing(t('usingTool', { what: x.name }));
        const a = await m.call(f.name, i, r.signal);
        for (const p of a.pictures.slice(0, 1)) { const k = await smaller(p, 1280).catch(() => null); if (k) await r.keep(k.data, k.w, k.h, x.name, 'found', x.name); }
        return { text: a.text.slice(0, 12_000) || (a.pictures.length ? 'The user sees the picture.' : 'Done.'), failed: a.failed };
      });
    }
  })), signal);
  const service = s.chosen?.service;
  return {
    offers, search: who === 'model', far: service === 'anthropic' || service === 'openai' || service === 'xai' ? s.servers.filter((x) => x.on && x.via === 'model' && /^https:\/\/[^\s/]+\.[^\s]+$/.test(x.address)) : [],
    async run(name, input, r) {
      const f = by.get(name);
      if (!f) return { text: `There is no tool "${name}".`, failed: true };
      try { const a = await f(parse(input), r); return typeof a === 'string' ? { text: a } : a; }
      catch (e) { if (r.signal.aborted) throw e; return { text: (e as Error).message || 'It did not work.', failed: true }; }
    },
  };
}
const allowed = new Set<string>();
/** Whoever stops does not wait for something that hangs. */
const orStop = <T>(p: Promise<T>, signal: AbortSignal): Promise<T> => new Promise((ok, no) => { const stop = () => no(new DOMException('stopped', 'AbortError')); if (signal.aborted) { stop(); return; } signal.addEventListener('abort', stop, { once: true }); p.then(ok, no); });
/** What a tool is given, for people. */
export const brief = (i: Json): string => Object.entries(i).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join('\n').slice(0, 300);
export const speaks = (): string => languageName(language());
