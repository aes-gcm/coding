// Draws the icons of all apps from the coding mark (src/tui/logo.ts), so that there is one mark and not several.
//   node design/icons.mjs      writes design/icons
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { deflateSync, crc32 } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const here = fileURLToPath(new URL('.', import.meta.url));
const src = readFileSync(join(here, '..', 'src', 'tui', 'logo.ts'), 'utf8');
const rows = [...src.match(/ICON = \[(.*?)\];/s)[1].matchAll(/'([^']*)'/g)].map((m) => m[1]);
/** 12 x 8 squares. */
const mark = rows.flatMap((r) => ['▀', '▄'].map((half) => [...r].map((c) => c === '█' || c === half)));
const [W, H] = [mark[0].length, mark.length];
const out = join(here, 'icons');
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'macos.iconset'), { recursive: true });
const put = (name, data) => writeFileSync(join(out, name), data);

/** The mark as one path: a rectangle for every run of squares in a row. */
const path = (unit, x0, y0) => mark.flatMap((r, y) => {
  const runs = [];
  for (let x = 0; x < W; x++) if (r[x]) { const from = x; while (r[x + 1]) x++; runs.push(`M${x0 + from * unit},${y0 + y * unit}h${(x - from + 1) * unit}v${unit}h${-(x - from + 1) * unit}z`); }
  return runs;
}).join('');

put('mark.svg', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" fill="currentColor" shape-rendering="crispEdges"><path d="${path(1, 0, 0)}"/></svg>\n`);
put('mark.txt', mark.map((r) => r.map((p) => (p ? '#' : '.')).join('')).join('\n') + '\n');
const square = (paper, ink) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><rect width="1024" height="1024" fill="${paper}"/><path fill="${ink}" d="${path(58, 164, 280)}"/></svg>\n`;
put('icon.svg', square('#000', '#fff'));

// Android: an adaptive icon. 108 dp, of which a circle of 66 dp is always seen.
const vector = (d, colour) => `<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="108dp" android:height="108dp" android:viewportWidth="108" android:viewportHeight="108">\n    <path android:fillColor="${colour}" android:pathData="${d}"/>\n</vector>\n`;
put('android-foreground.xml', vector(path(4, 30, 38), '#FFFFFFFF'));
put('android-background.xml', vector('M0,0h108v108h-108z', '#FF000000'));
put('android-monochrome.xml', vector(path(4, 30, 38), '#FFFFFFFF'));

/** A grey PNG with transparency. `at(x, y)` gives [grey, cover], both from 0 to 1. */
function png(size, at) {
  const data = Buffer.alloc(size * (size * 2 + 1));
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { const [g, a] = at(x, y), i = y * (size * 2 + 1) + 1 + x * 2; data[i] = Math.round(g * 255); data[i + 1] = Math.round(a * 255); }
  const chunk = (type, body) => { const b = Buffer.concat([Buffer.from(type), body]), [n, c] = [Buffer.alloc(4), Buffer.alloc(4)]; n.writeUInt32BE(body.length); c.writeUInt32BE(crc32(b)); return Buffer.concat([n, b, c]); };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head[8] = 8; head[9] = 4;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(data)), chunk('IEND', Buffer.alloc(0))]);
}
/** How much of a pixel is covered: looked at in 16 places. */
const cover = (f) => (x, y) => { let n = 0; for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) if (f(x + (i + 0.5) / 4, y + (j + 0.5) / 4)) n++; return n / 16; };
const inMark = (unit, x0, y0) => (x, y) => mark[Math.floor((y - y0) / unit)]?.[Math.floor((x - x0) / unit)] === true;

put('icon-1024.png', png(1024, (x, y) => [inMark(58, 164, 280)(x + 0.5, y + 0.5) ? 1 : 0, 1]));

// macOS: a rounded plate with air around it, as its icons have.
for (const [name, size] of [16, 32, 128, 256, 512].flatMap((s) => [[`icon_${s}x${s}`, s], [`icon_${s}x${s}@2x`, s * 2]])) {
  const k = size / 1024, [a, b, r] = [100 * k, 924 * k, 185 * k];
  const plate = cover((x, y) => { if (x < a || y < a || x > b || y > b) return false; const dx = Math.max(a + r - x, x - (b - r), 0), dy = Math.max(a + r - y, y - (b - r), 0); return dx * dx + dy * dy <= r * r; });
  // Whole pixels where it can be: the mark is made of squares.
  const unit = size >= 64 ? Math.round(46 * k) : 46 * k, ink = cover(inMark(unit, (size - W * unit) / 2, (size - H * unit) / 2));
  put(join('macos.iconset', `${name}.png`), png(size, (x, y) => [ink(x, y), plate(x, y)]));
}
// In the bar at the top of the screen: 18 points high at most, black, and macOS colours it.
for (const [name, k] of [['', 1], ['@2x', 2], ['@3x', 3]]) put(`macos-menubar${name}.png`, png(18 * k, (x, y) => [0, cover(inMark(1.5 * k, 0, 3 * k))(x, y)]));
console.log(`drew the icons: design/icons`);
