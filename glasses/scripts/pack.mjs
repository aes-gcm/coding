// Builds and packs, and makes the folder with everything that the store asks for.
//
//   node scripts/pack.mjs                       coding.ehpk here
//   node scripts/pack.mjs --own                 coding-own.ehpk, with the addresses in own.json (see own.example.json)
//   node scripts/pack.mjs --shop <folder>       also icon, background, texts, and the pictures of test/simulator.mjs
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MARK, PROMPT } from '../src/glass/pixels.ts';
import { writePng } from '../test/png.mjs';

const root = fileURLToPath(new URL('..', import.meta.url)), own = process.argv.includes('--own'), at = process.argv.indexOf('--shop'), shop = at > 0 ? process.argv[at + 1] : null;
const run = (...a) => execFileSync(process.execPath, a, { cwd: root, stdio: ['ignore', 'pipe', 'inherit'], env: process.env }).toString().trim();
const pack = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')), sdk = pack.dependencies['@evenrealities/even_hub_sdk'];
const manifest = own ? 'app.own.json' : 'app.json', dist = own ? 'dist-own' : 'dist', file = own ? 'coding-own.ehpk' : 'coding.ehpk';

console.log(run('scripts/manifest.mjs', ...(own ? ['--own'] : [])));
run('node_modules/typescript/bin/tsc', '--noEmit', '-p', '.');
run('node_modules/vite/bin/vite.js', 'build', ...(own ? ['--mode', 'own'] : []));
console.log(run('scripts/addresses.mjs', manifest, dist));
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
// Things that look like a key have no place in a package that everybody can open.
for (const f of walk(join(root, dist))) for (const m of readFileSync(f, 'latin1').matchAll(/\b(sk-[A-Za-z0-9_-]{16,}|AIza[\w-]{20,}|gsk_\w{16,}|xai-\w{16,}|ghp_\w{20,})\b/g)) throw new Error(`This looks like a key, in ${f}: ${m[0].slice(0, 6)}…`);
console.log(run('node_modules/@evenrealities/evenhub-cli/main.js', 'pack', manifest, dist, '--sdk-ver', sdk, '-o', file).split('\n').filter((l) => /min_app_version|WARN/.test(l)).join('\n').trim());
console.log(`${file}: ${(statSync(join(root, file)).size / 1e6).toFixed(2)} MB`);

if (shop) {
  mkdirSync(shop, { recursive: true });
  // The store's icon: 24 by 24, each lit pixel #F4F4F4 in a whole block of 2 by 2. The mark is 12 by 8 squares: it fits as it is.
  const paint = (w, h, f, back) => { const data = new Uint8ClampedArray(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(f(x, y) ? [0xf4, 0xf4, 0xf4, 255] : back, (y * w + x) * 4); return writePng({ width: w, height: h, data }); };
  const icon = (x, y) => MARK[(y - 4) >> 1]?.[x >> 1] === '#' && y >= 4;
  writeFileSync(join(shop, 'icon-24.png'), paint(24, 24, icon, [0, 0, 0, 0]));
  writeFileSync(join(shop, 'icon-large-to-look-at.png'), paint(480, 480, (x, y) => icon(Math.floor(x / 20), Math.floor(y / 20)), [0, 0, 0, 255]));
  const sign = (w, h, c) => (x, y) => { const X = x - (w - 9 * c) / 2, Y = y - (h - 5 * c) / 2, i = Math.floor(X / c), j = Math.floor(Y / c); if (X < 0 || Y < 0 || X % c > c * 0.92 || Y % c > c * 0.92) return false; return j < 5 && (i < 4 ? PROMPT[j][i] === '#' : j === 4 && i >= 5 && i < 8); };
  for (const [w, h, c] of [[576, 288, 36], [1920, 1080, 130]]) writeFileSync(join(shop, `background-${w}x${h}.png`), paint(w, h, sign(w, h, c), [0, 0, 0, 255]));
  copyFileSync(join(root, file), join(shop, file));
  mkdirSync(join(shop, 'texts'), { recursive: true });
  for (const f of readdirSync(join(root, 'shop')).filter((x) => x.endsWith('.json'))) {
    const l = f.slice(0, 2), j = JSON.parse(readFileSync(join(root, 'shop', f), 'utf8')), n = (s) => [...s].length;
    if (n(j.tagline) > 50 || n(j.description) > 2000 || n(j.news) > 500 || Object.values(j.permissions).some((p) => n(p) > 300)) throw new Error(`${f}: tagline ${n(j.tagline)} of 50, description ${n(j.description)} of 2000, news ${n(j.news)} of 500`);
    writeFileSync(join(shop, 'texts', `${l}.txt`), `NAME\ncoding\n\nTAGLINE (${n(j.tagline)} of 50)\n${j.tagline}\n\nDESCRIPTION (${n(j.description)} of 2000)\n${j.description}\n\nWHAT IS NEW (${n(j.news)} of 500)\n${j.news}\n\nWHY EACH PERMISSION\n${Object.entries(j.permissions).map(([k, v]) => `${k}: ${v}`).join('\n')}\n`);
  }
  const shots = join(root, 'test/out/simulator');
  if (existsSync(shots)) { mkdirSync(join(shop, 'pictures'), { recursive: true }); for (const f of readdirSync(shots).filter((x) => /^\d+-[a-z]+\.png$/.test(x) && !/^1[45]-/.test(x))) copyFileSync(join(shots, f), join(shop, 'pictures', f)); }
  console.log(`everything for the store: ${shop}`);
}
