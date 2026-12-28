// Looking things up without a key: Wikipedia, real photos, the weather. All of these let a page ask them.
import { A, WIKIS } from '../core/addresses.ts';
import { json, send } from '../core/http.ts';
import { type Ready, dataUrl, smaller } from './images.ts';

type Json = Record<string, any>;
const q = (o: Record<string, string | number>): string => new URLSearchParams(Object.entries(o).map(([k, v]) => [k, String(v)])).toString();
const rest = (ms: number, s?: AbortSignal) => new Promise<void>((ok, no) => { const t = setTimeout(ok, ms); s?.addEventListener('abort', () => { clearTimeout(t); no(new DOMException('stopped', 'AbortError')); }, { once: true }); });

/** Their search is often too busy for a moment. */
async function wiki(base: string, o: Record<string, string | number>, signal?: AbortSignal): Promise<Json> {
  for (let i = 0; ; i++) {
    const j = await json({ name: 'Wikipedia', url: `${base}/w/api.php?${q({ format: 'json', formatversion: 2, origin: '*', ...o })}`, signal, wait: 15_000 });
    if (!j.error || i === 3 || !/busy|ratelimit|maxlag/.test(j.error.code ?? '')) return j;
    await rest(700 * (i + 1), signal);
  }
}
const pages = (j: Json): Json[] => ((j.query?.pages ?? []) as Json[]).sort((a, b) => (a.index ?? 0) - (b.index ?? 0));

export async function wikipedia(query: string, language: string, signal?: AbortSignal): Promise<string> {
  const base = WIKIS[language.toLowerCase().slice(0, 2)] ?? WIKIS.en;
  const found = pages(await wiki(base, { action: 'query', generator: 'search', gsrsearch: query, gsrlimit: 4, prop: 'extracts', exintro: 1, explaintext: 1, exlimit: 4 }, signal));
  if (!found.length) return base === WIKIS.en ? `Wikipedia has nothing about "${query}".` : wikipedia(query, 'en', signal);
  // The best one whole, as far as it is of use; the others with their beginning.
  const whole = pages(await wiki(base, { action: 'query', titles: found[0].title, prop: 'extracts', explaintext: 1, exsectionformat: 'plain' }, signal))[0]?.extract ?? found[0].extract ?? '';
  return [`# ${found[0].title}\n${String(whole).slice(0, 6000)}`, ...found.slice(1).map((p) => `# ${p.title}\n${String(p.extract ?? '').slice(0, 500)}`)].join('\n\n');
}

export interface Photo extends Ready { from: string }
export async function photo(query: string, signal?: AbortSignal): Promise<Photo | null> {
  const top = { prop: 'pageimages', piprop: 'thumbnail', pithumbsize: 960, pilicense: 'any' }, found = (j: Json) => pages(j).slice(0, 2).filter((p) => p.thumbnail).map((p) => ({ url: p.thumbnail.source, from: `Wikipedia: ${p.title}` }));
  // The picture at the top of the article with this name was chosen by people. Then what a search finds: in Wikipedia for a thing,
  // in Commons, where every photo has a description, for more than that ("the Eiffel Tower at night").
  const exact = async () => found(await wiki(WIKIS.en, { action: 'query', titles: query, redirects: 1, ...top }, signal));
  const article = async () => found(await wiki(WIKIS.en, { action: 'query', generator: 'search', gsrsearch: query, gsrlimit: 3, ...top }, signal));
  const commons = async () => pages(await wiki(A.commons, { action: 'query', generator: 'search', gsrsearch: `${query} filetype:bitmap`, gsrnamespace: 6, gsrlimit: 6, prop: 'imageinfo', iiprop: 'url|size|mime', iiurlwidth: 960 }, signal)).map((p) => ({ i: p.imageinfo?.[0], title: p.title })).filter((p) => p.i?.thumburl && /jpeg|png|webp/.test(p.i.mime) && p.i.width >= 500).map((p) => ({ url: p.i.thumburl, from: `Wikimedia Commons: ${String(p.title).replace(/^File:|\.\w+$/g, '')}` }));
  const tries: (() => Promise<Json[]>)[] = [exact, ...(query.trim().split(/\s+/).length > 3 ? [commons, article] : [article, commons])];
  for (const f of tries) for (const p of await f().catch((e) => { if (signal?.aborted) throw e; return [] as Json[]; })) {
    if (!p.url.startsWith(`${A.pictures}/`) && !p.url.startsWith(`${A.thumbs}/`)) continue;
    try { return { ...(await smaller(await dataUrl(await (await send({ name: 'Wikimedia', url: p.url, signal, wait: 20_000 })).blob()))), from: p.from }; } catch (e) { if (signal?.aborted) throw e; }
  }
  return null;
}

/** What is known to be near a place. */
export async function near(lat: number, lon: number, language: string, signal?: AbortSignal): Promise<string[]> {
  const j = await wiki(WIKIS[language.slice(0, 2)] ?? WIKIS.en, { action: 'query', list: 'geosearch', gscoord: `${lat}|${lon}`, gsradius: 1500, gslimit: 12 }, signal);
  return ((j.query?.geosearch ?? []) as Json[]).map((p) => `${p.title}, ${Math.round(p.dist)} m`);
}

const SKY: Record<number, string> = { 0: 'clear', 1: 'mostly clear', 2: 'partly cloudy', 3: 'overcast', 45: 'fog', 48: 'freezing fog', 51: 'light drizzle', 53: 'drizzle', 55: 'heavy drizzle', 56: 'freezing drizzle', 57: 'freezing drizzle', 61: 'light rain', 63: 'rain', 65: 'heavy rain', 66: 'freezing rain', 67: 'freezing rain', 71: 'light snow', 73: 'snow', 75: 'heavy snow', 77: 'snow grains', 80: 'light showers', 81: 'showers', 82: 'heavy showers', 85: 'snow showers', 86: 'heavy snow showers', 95: 'thunderstorm', 96: 'thunderstorm with hail', 99: 'thunderstorm with hail' };
export async function weather(place: string | { lat: number; lon: number }, days: number, signal?: AbortSignal): Promise<string> {
  let at: { lat: number; lon: number; name: string };
  if (typeof place === 'string') {
    const j = await json({ name: 'Open-Meteo', url: `${A.towns}/v1/search?${q({ name: place, count: 1, language: 'en', format: 'json' })}`, signal, wait: 15_000 }), r = j.results?.[0];
    if (!r) return `No town is called "${place}". Try its name in English, without the country.`;
    at = { lat: r.latitude, lon: r.longitude, name: [r.name, r.admin1, r.country].filter(Boolean).join(', ') };
  } else at = { ...place, name: 'where the user is' };
  const n = Math.min(10, Math.max(1, days || 3));
  const w = await json({ name: 'Open-Meteo', url: `${A.weather}/v1/forecast?${q({ latitude: at.lat, longitude: at.lon, timezone: 'auto', forecast_days: n, current: 'temperature_2m,apparent_temperature,weather_code,wind_speed_10m,relative_humidity_2m,precipitation', daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_speed_10m_max,sunrise,sunset' })}`, signal, wait: 15_000 });
  const c = w.current ?? {}, d = w.daily ?? {};
  return [`${at.name}, ${c.time ?? ''} (${w.timezone ?? ''}), °C, km/h, mm`, `Now: ${c.temperature_2m}, feels like ${c.apparent_temperature}, ${SKY[c.weather_code] ?? ''}, wind ${c.wind_speed_10m}, humidity ${c.relative_humidity_2m} %`,
    ...((d.time ?? []) as string[]).map((day, i) => `${day}: ${d.temperature_2m_min[i]} to ${d.temperature_2m_max[i]}, ${SKY[d.weather_code[i]] ?? ''}, rain ${d.precipitation_sum[i]} (${d.precipitation_probability_max?.[i] ?? '?'} %), wind to ${d.wind_speed_10m_max[i]}, sun ${String(d.sunrise?.[i] ?? '').slice(11)} to ${String(d.sunset?.[i] ?? '').slice(11)}`)].join('\n');
}
