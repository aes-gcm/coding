// Everything together on one machine: the page as it is packed, glasses and phone that are imitated (host.js), services that are
// imitated (services.mjs), and a browser without a window.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { browser } from './chrome.mjs';
import { draw, realFont, sheet, toRgba } from './glass.mjs';
import { readPng, writePng } from './png.mjs';
import { services } from './services.mjs';

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
/** OWN=1: the package with addresses of one's own. */
const DIST = process.env.OWN ? '../dist-own' : '../dist';
/** Without the star, so that an address that was forgotten is still noticed. `anywhere` gives it back to a test. */
export const allow = JSON.parse(readFileSync(at(process.env.OWN ? '../app.own.json' : '../app.json'), 'utf8')).permissions.find((p) => p.name === 'network').whitelist.filter((w) => w !== '*');
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Mono, 16 kHz: something like a voice for `voice` seconds, then the quiet of a room. */
export function sound(voice, quiet = 0) {
  const n = Math.round((voice + quiet) * 16000), b = Buffer.alloc(n * 2);
  let seed = 7;
  const noise = () => { seed = (seed * 16807) % 2147483647; return seed / 1073741823.5 - 1; };
  for (let i = 0; i < n; i++) { const s = i / 16000, on = s < voice ? Math.abs(Math.sin(s * 7)) ** 0.6 : 0; b.writeInt16LE(Math.round(on * 7000 * Math.sin(s * 900 + 3 * Math.sin(s * 40)) + 60 * noise()), i * 2); }
  return b.toString('base64');
}

export async function stand() {
  if (!existsSync(at(`${DIST}/index.html`))) throw new Error('Build it first: npm run build');
  const s = await services({ dist: at(DIST) }), b = await browser(), host = readFileSync(at('host.js'), 'utf8');
  let count = 0;
  /** `kept`: what lies in the phone already. The same `name` finds what an earlier page has left. */
  async function open({ name = `p${++count}`, kept, slow = Number(process.env.SLOW ?? 0.15), lang = 'en-US', dark = false, ready = true, scale = 1, anywhere = false } = {}) {
    const url = `http://127.0.0.1:${s.port}/?${new URLSearchParams({ t: name, slow, port: s.port, allow: JSON.stringify(anywhere ? [...allow, '*'] : allow) })}`;
    const p = await b.page(null, { width: 390, height: 780, scale, dark, locale: lang, before: `${kept ? `for (const [k, v] of Object.entries(${JSON.stringify(kept)})) if (localStorage.getItem('${name}/coding.' + k) === null) localStorage.setItem('${name}/coding.' + k, typeof v === 'string' ? v : JSON.stringify(v));` : ''}${host}` });
    await p.go(url);
    if (ready) await p.until(() => window.host.page?.text.length > 0);
    const g = {
      ...p, name,
      act: (a, o) => p.run((a, o) => window.host.act(a, o), a, o ?? {}), pick: (r) => p.run((r) => window.host.pick(r), r), system: (i) => p.run((i) => window.host.system(i), i), speak: (pcm, fast, role) => p.run((x, f, r) => window.host.speak(x, f, r ?? undefined), pcm, fast ?? 10, role ?? null),
      words: () => p.run(() => window.host.words()), host: (f, ...a) => p.run(f, ...a),
      /** Until the glasses show this, anywhere. */
      shows: async (re, ms) => { try { return await p.until((r, f) => { const w = window.host.words(), all = [w.main, w.status, ...(w.rows ?? [])].join('\n'); return new RegExp(r, f).test(all) && w; }, ms ?? 6000, re.source, re.flags); } catch (e) { throw new Error(`${e.message}\nThe glasses show: ${JSON.stringify(await g.words())}`); } },
      quiet: (ms = 5000) => p.until(() => { const n = window.host.calls.length; const same = window.__n === n; window.__n = n; return same; }, ms),
      page: async () => fromHost(await p.run(() => ({ page: window.host.page, focus: window.host.focus }))),
      pixels: async () => { const x = await g.page(); return draw(x.page, x.state); },
      /** Nothing against the rules of the glasses, and no error in the page. */
      clean: async () => { const bad = await p.run(() => window.host.broken); const log = p.log.filter((l) => /^(error|uncaught)/.test(l)); if (bad.length || log.length) throw new Error([...bad, ...log].join('\n')); },
      /** Speaks a question, held, and lets go. */
      ask: async (text, seconds = 0.8) => { s.heard = text; await g.act('hold'); await p.until(() => window.host.mic); await g.speak(sound(seconds, 0.1), 12); await g.act('release'); },
    };
    return g;
  }
  return { s, b, open, close: async () => { await b.close(); s.close(); } };
}

/** The page as the imitated glasses hold it, for glass.mjs. */
function fromHost({ page, focus }) {
  const at = (x) => ({ x: x.xPosition ?? 0, y: x.yPosition ?? 0, w: x.width, h: x.height, z: x.zOrderIndex });
  const image = (x) => { if (!x.data) return undefined; const p = readPng(Buffer.from(x.data)); return { w: p.width, h: p.height, px: Uint8Array.from({ length: p.width * p.height }, (_, i) => Math.round(p.data[i * 4] / 17)) }; };
  return { page: { boxes: [...page.text.map((x) => ({ kind: 'text', ...at(x), text: x.content, bright: x.textColor, capture: x.isEventCapture === 1 })), ...page.list.map((x) => ({ kind: 'list', ...at(x), items: x.itemContainer.itemName, itemWidth: x.itemContainer.itemWidth })), ...page.image.map((x) => ({ kind: 'image', ...at(x), image: image(x) }))] }, state: { focus } };
}
export const picture = (px, o) => writePng(toRgba(px, o));
export function saveSheet(name, list, cols = 3) { mkdirSync(at('out'), { recursive: true }); writeFileSync(at(`out/${name}.png`), writePng(sheet(list, cols))); }
export { realFont };

export const KEYS = { openai: 'sk-made-up-openai-key-a1b2', anthropic: 'made-up-anthropic-key-77qz', google: 'made-up-google-key-41fd', groq: 'made-up-groq-key-9c3e' };
/** Settings with one service that answers. */
export const setUp = (service = 'openai', model = 'gpt-6.1-terra', more = {}) => ({ v: 1, services: [{ id: service, key: KEYS[service] ?? `made-up-${service}-key`, models: [model], own: [] }], chosen: { service, model }, keys: ['openai', 'google', 'groq', 'mistral'].includes(service) ? {} : { groq: KEYS.groq }, ...more });
