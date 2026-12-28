// The whole way once in Even's own simulator, which draws like the firmware, and the pictures for the store.
//
//   node test/simulator.mjs <path to evenhub-simulator> [language] [folder for the pictures]
//
// It opens the simulator's window for about half a minute. The microphone of this computer is not touched: the page is told that
// one is open, and hears made-up sound. The network leads to services.mjs, and what is kept is kept in memory.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPng, writePng } from './png.mjs';
import { services } from './services.mjs';
import { setUp, sound } from './stand.mjs';

const at = (p) => fileURLToPath(new URL(p, import.meta.url)), [program, lang = 'en', out = at('out/simulator')] = process.argv.slice(2), API = 9874;
if (!program) { console.error('Where is the simulator? node test/simulator.mjs <path to evenhub-simulator>'); process.exit(1); }
const { SAY } = await import('./shop.mjs');
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms)), s = await services({ dist: at('../dist') }), say = SAY[lang];
s.files.panda = readFileSync(at('photo/panda.jpg')); s.answers = say.answers; s.slow = 25;

const inject = `<script>(() => {
  const kept = ${JSON.stringify({ settings: JSON.stringify(setUp('openai', 'gpt-6.1-terra', { language: lang })), chats: JSON.stringify([{ id: 'k1', title: say.earlier, at: Date.now() - 3600e3 }]), 'chat.k1': JSON.stringify({ id: 'k1', title: say.earlier, at: 1, entries: [{ who: 'user', at: 1, text: say.earlier }] }) })}, pcm = atob('${sound(1.2, 0.2)}');
  let mic = 0;
  const wrap = (h) => ({ ...h, callHandler: async (n, m) => {
    const j = JSON.parse(m);
    if (j.method === 'getLocalStorage') return kept[j.data.key.replace('coding.', '')] ?? '';
    if (j.method === 'setLocalStorage') { kept[j.data.key.replace('coding.', '')] = j.data.value; return true; }
    if (j.method === 'audioControl') { clearInterval(mic); mic = 0; if (j.data.isOpen) { let i = 0; const began = Date.now(); /* A window behind others gets its timers late: what is due is made up for. */ mic = setInterval(() => { while (i < (Date.now() - began) * 32) { const p = pcm.slice(i % pcm.length, i % pcm.length + 3200); i += 3200; window._listenEvenAppMessage({ type: 'listen_even_app_data', method: 'evenHubEvent', data: { type: 'audioEvent', jsonData: { audioPcm: Array.from(p, (c) => c.charCodeAt(0)), source: 'glasses' } } }); } }, 100); } return true; }
    return h.callHandler(n, m);
  } });
  let h = window.flutter_inappwebview && wrap(window.flutter_inappwebview);
  Object.defineProperty(window, 'flutter_inappwebview', { configurable: true, get: () => h, set: (v) => { h = wrap(v); } });
  const lead = (u) => { const x = new URL(u, location.href); return !/^(https|wss):$/.test(x.protocol) || x.hostname.endsWith('localhost') ? u : (x.protocol === 'wss:' ? 'ws' : 'http') + '://127.0.0.1:${s.port}/to/' + x.host + x.pathname + x.search; };
  const f = window.fetch.bind(window), W = window.WebSocket;
  window.fetch = (u, o) => f(typeof u === 'string' ? lead(u) : u, o);
  window.WebSocket = class extends W { constructor(u, p) { super(lead(u), p); } };
})();</script>`;
const page = createServer((q, r) => { const p = q.url.split('?')[0]; const f = join(at('../dist'), p === '/' ? 'index.html' : p); try { let b = readFileSync(f); if (p === '/') b = b.toString().replace('<head>', `<head>${inject}`); r.writeHead(200, { 'content-type': { html: 'text/html', js: 'text/javascript', css: 'text/css' }[f.split('.').pop()] ?? 'text/plain' }); r.end(b); } catch { r.writeHead(404); r.end(); } });
await new Promise((ok) => page.listen(0, '127.0.0.1', ok));

mkdirSync(at('.font'), { recursive: true });
writeFileSync(at('.font/sim.yaml'), '');
const child = spawn(program, ['-c', at('.font/sim.yaml'), '--no-glow', '--automation-port', String(API), `http://127.0.0.1:${page.address().port}/`], { stdio: 'ignore' });
const get = async (p) => { const a = await fetch(`http://127.0.0.1:${API}${p}`); return a; };
const act = async (action) => { const a = await fetch(`http://127.0.0.1:${API}/api/input`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action }) }); if (!a.ok) throw new Error(`${action}: ${await a.text()}`); };
const shot = async () => Buffer.from(await (await get('/api/screenshot/glasses')).arrayBuffer());
/** Until the picture stays the same. */
const still = async (ms = 8000) => { let last = '', same = 0; const end = Date.now() + ms; while (Date.now() < end) { const b = (await shot()).toString('base64'); same = b === last ? same + 1 : 0; last = b; if (same > 4) return; await wait(120); } };
const save = async (name) => {
  const b = await shot(), p = readPng(b);
  // As the simulator gives it: green, with the light in the alpha channel. The store wants it exactly so.
  writeFileSync(join(out, `${name}.png`), b);
  for (let i = 0; i < p.data.length; i += 4) { const a = p.data[i + 3] / 255; p.data.set([92 * a, 255 * a, 122 * a, 255], i); }
  writeFileSync(join(out, `${name}-seen.png`), writePng(p));
  let lit = 0; for (let i = 0; i < p.data.length; i += 4) if (p.data[i + 1] > 0) lit++;
  console.log(name.padEnd(14), lit, 'lit');
  if (lit < 150) throw new Error(`${name}: the screen is empty`);
};
const errors = [];
try {
  let said = [];
  for (let i = 0; ; i++) { try { said = (await (await get('/api/console')).json()).entries.map((e) => e.message); if (said.some((e) => e.includes('[coding] ready'))) break; } catch { /* it is starting */ } if (i > 90) throw new Error(`The page did not start.\n${said.join('\n').slice(0, 3000)}`); await wait(100); }
  await still(); await save('1-start');
  s.heard = say.ask; await act('long_press'); await wait(700); await save('2-listening');
  await wait(1700); await save('3-words'); await act('long_press_release');
  await wait(900); await save('4-thinking');
  await wait(1000);
  await still(); await save('5-answer');
  await wait(700); await act('down'); await still(); await save('6-next');
  await act('double_click'); await wait(500);
  s.heard = say.show; await act('long_press'); await wait(1800); await act('long_press_release'); await wait(1200); await still(); await save('7-photo');
  await wait(700); await act('down'); await still(); await save('8-whole');
  s.heard = say.count; await act('long_press'); await wait(1800); await act('long_press_release'); await wait(800); await still(); await save('9-number');
  s.heard = say.draw; await act('long_press'); await wait(1800); await act('long_press_release'); await wait(1000); await still(); await save('10-drawing');
  await act('context_menu'); await wait(700); await save('11-menu');
  await act('down'); await wait(250); await act('down'); await wait(250); await act('click'); await wait(700); await still(); await save('12-silent');
  await wait(400); await act('click'); await still(); for (let i = 0; i < 4; i++) { await act('down'); await wait(200); } await act('click'); await wait(500); await act('up'); await wait(200); await act('click'); await still(); await save('13-keys');
  await act('double_click'); await wait(600); await act('double_click'); await wait(900); await save('14-first');
  await act('double_click'); await wait(700); writeFileSync(join(out, '15-leave.png'), await shot());
  const j = await (await get('/api/console')).json();
  for (const e of j.entries) if (/^\[(uncaught|unhandledrejection)\]|rror/.test(e.message) && !/jsonData|errorCode/.test(e.message)) errors.push(e.message.slice(0, 300));
} finally { child.kill(); page.close(); page.closeAllConnections(); s.close(); }
if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
