import { createServer } from 'vite'; import { readFileSync, writeFileSync } from 'node:fs';
import { browser } from './chrome.mjs'; import { draw, sheet } from './glass.mjs'; import { writePng } from './png.mjs'; import * as P from '../src/glass/page.ts'; import * as T from '../src/glass/type.ts';
const v = await createServer({ root: new URL('..', import.meta.url).pathname, configFile: false, server: { port: 5199, host: '127.0.0.1' }, logLevel: 'error', optimizeDeps: { noDiscovery: true, include: [] } }); await v.listen();
const b = await browser(); const g = await b.page('http://127.0.0.1:5199/test/pictures.html');
const photo = 'data:image/jpeg;base64,' + readFileSync(process.argv[2]).toString('base64');
const svg = (s, w, h) => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${s}</svg>`);
const chart = svg(`<g fill="none" stroke="#fff" stroke-width="2"><path d="M50 20V240H540" opacity=".5"/><path d="M60 200L140 170L220 180L300 110L380 120L460 60L530 40" stroke-width="4"/></g><g fill="#fff" font-family="sans-serif" font-size="20"><text x="60" y="270">2020</text><text x="290" y="270">2023</text><text x="490" y="270">2026</text><text x="8" y="48">9 %</text><text x="8" y="206">2 %</text></g><circle cx="530" cy="40" r="8" fill="#fff"/>`, 576, 288);
const S = [];
try { await g.until(() => window.ready); const m = (u, W, H, k, c) => g.run((u, W, H, k, c) => window.make(u, W, H, k, c), u, W, H, k, c).then((r) => ({ ...r, px: Uint8Array.from(r.px) }));
  const side = await m(photo, 276, 232), full = await m(photo, 576, 288, undefined, 0.5), ch = await m(chart, 576, 288, 'drawing', 0);
  S.push(P.talk({ text: T.wrap('Малая панда, или красная панда. Живёт в горных лесах Гималаев и Китая, ест бамбук, спит почти весь день.', P.NARROW).slice(0, 8).join('\n'), bar: { kind: 'face', face: 'ready' }, art: P.beside(side) }));
  S.push(P.whole(full)); S.push(P.whole(ch));
} finally { console.log(g.log.join('\n')); await b.close(); await v.close(); }
writeFileSync(new URL('out/pictures.png', import.meta.url), writePng(sheet(S.map((p) => draw(p)), 2)));
