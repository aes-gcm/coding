// Fetches the glasses' own font out of the official simulator, so that tests and pictures show what the firmware shows.
//
//   node test/harvest.mjs <path to evenhub-simulator>      about two minutes, opens the simulator's window
//
// The font belongs to Even Realities: what comes out of this stays in test/.font, which git does not see.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { getAdvW, getTextWidth } from '@evenrealities/pretext';
import { readPng } from './png.mjs';

const here = dirname(fileURLToPath(import.meta.url)), out = join(here, '.font');
const sim = process.argv[2], port = 9871, api = 9872;
if (!sim) { console.error('Where is the simulator? node test/harvest.mjs <path to evenhub-simulator>'); process.exit(1); }
mkdirSync(out, { recursive: true });

const has = (c) => getAdvW(c) > 0;
const want = [];
const range = (a, b) => { for (let c = a; c <= b; c++) if (has(c)) want.push(c); };
range(0x21, 0x2fff); range(0x3001, 0x30ff); range(0x3130, 0x318f); range(0xff01, 0xffee); range(0xac00, 0xd7a3); range(0x4e00, 0x9fff);
for (let c = 0x1f000; c < 0x1fb00; c++) if (has(c)) want.push(c);
if (process.argv[3]) want.length = +process.argv[3];

// Lines of glyphs with a space on both sides, so that none touches another, and a mark at the end: where the simulator lacks a
// glyph everything after it moves, and the mark is not where it should be. Such a line is tried again in halves.
const width = getTextWidth;
const layout = (groups) => {
  const pages = [];
  let lines = [], bytes = 0;
  const add = (cells, text) => {
    const size = Buffer.byteLength(text) + 1;
    if (lines.length === 10 || bytes + size > 950) { pages.push(lines); lines = []; bytes = 0; }
    lines.push({ text, cells, end: width(text) - width('|') });
    bytes += size;
  };
  for (const g of groups) for (let i = 0; i < g.length;) {
    let line = '|', cells = [];
    while (i < g.length) {
      const ch = String.fromCodePoint(g[i]), next = `${line} ${ch}`;
      if (width(`${next} |`) > 560) break;
      cells.push([g[i], width(next) - width(ch), width(ch)]);
      line = next;
      i++;
    }
    add(cells, `${line} |`);
  }
  if (lines.length) pages.push(lines);
  return pages;
};

const page = `<!doctype html><meta charset=utf-8><script type=module>
import * as E from '/sdk.js';
const b = await E.waitForEvenAppBridge();
const box = (content) => ({ containerTotalNum: 1, textObject: [new E.TextContainerProperty({ xPosition: 0, yPosition: 0, width: 576, height: 288, containerID: 1, containerName: 'a', content, isEventCapture: 1 })] });
await b.createStartUpPageContainer(new E.CreateStartUpPageContainer(box('.')));
for (;;) {
  const j = await (await fetch('/next')).json();
  if (!j) break;
  await b.rebuildPageContainer(new E.RebuildPageContainer(box(j)));
  await fetch('/shown', { method: 'POST' });
}
</script>`;

let give = null, shown = null;
const server = createServer((q, r) => {
  const say = (type, body) => { r.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }); r.end(body); };
  if (q.url === '/sdk.js') return say('text/javascript', readFileSync(join(here, '../node_modules/@evenrealities/even_hub_sdk/dist/index.js')));
  if (q.url === '/next') { give = (t) => say('application/json', JSON.stringify(t)); return; }
  if (q.url === '/shown') { shown?.(); return say('text/plain', ''); }
  say('text/html', page);
}).listen(port, '127.0.0.1');

writeFileSync(join(out, 'sim.yaml'), '');
const child = spawn(sim, ['-c', join(out, 'sim.yaml'), '--no-glow', '--automation-port', String(api), `http://127.0.0.1:${port}/`], { stdio: 'ignore' });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async () => readPng(Buffer.from(await (await fetch(`http://127.0.0.1:${api}/api/screenshot/glasses`)).arrayBuffer()));
const glyphs = {};
try {
  for (let i = 0; !give; i++) { if (i > 300) throw new Error('The simulator did not open the page.'); await wait(100); }
  let last = '', groups = [want];
  const missing = [];
  while (groups.length) {
    const pages = layout(groups);
    console.log(groups.flat().length, 'glyphs on', pages.length, 'pages');
    groups = [];
    for (const p of pages) {
      while (!give) await wait(5);
      const g = give; give = null;
      const done = new Promise((r) => { shown = r; });
      g(p.map((l) => l.text).join('\n'));
      await done;
      // Drawn when it is different from before and stays the same.
      let img, sum = '', same = 0;
      for (let i = 0; i < 100 && same < 2; i++) {
        await wait(25);
        img = await shot();
        const s = Buffer.from(img.data).toString('base64');
        same = s === sum && s !== last ? same + 1 : 0;
        sum = s;
      }
      last = sum;
      const at = (row, x, y) => (img.data[((row * 27 + y) * 576 + x) * 4 + 3] ?? 0) >> 4;
      for (const [row, l] of p.entries()) {
        let right = true;
        for (let y = 0; y < 27 && right; y++) for (let x = 0; x < 4; x++) if (at(row, x, y) !== at(row, l.end + x, y)) right = false;
        if (!right) {
          if (l.cells.length === 1) missing.push(l.cells[0][0]);
          else { const c = l.cells.map((x) => x[0]), half = c.length >> 1; groups.push(c.slice(0, half), c.slice(half)); }
          continue;
        }
        for (const [cp, x, w] of l.cells) {
          // 2 more pixels at the left and right, and the whole line; four bits each.
          const W = w + 4, packed = Buffer.alloc(Math.ceil((W * 27) / 2));
          for (let i = 0; i < W * 27; i++) { const v = at(row, x - 2 + (i % W), (i / W) | 0); packed[i >> 1] |= i & 1 ? v : v << 4; }
          glyphs[cp] = [w, packed.toString('base64')];
        }
      }
    }
  }
  console.log('not in the simulator:', missing.length, String.fromCodePoint(...missing.slice(0, 300)));
  writeFileSync(join(out, 'glyphs.json.gz'), gzipSync(JSON.stringify(glyphs)));
  console.log(Object.keys(glyphs).length, 'glyphs written');
} finally { child.kill(); server.close(); server.closeAllConnections(); }
