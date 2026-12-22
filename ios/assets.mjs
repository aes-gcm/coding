// Draws what comes from the coding mark (src/tui/logo.ts): the app's icon, its two colours, and the mark for the screens.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';

const here = fileURLToPath(new URL('.', import.meta.url));
const src = readFileSync(join(here, '..', 'src', 'tui', 'logo.ts'), 'utf8');
const rows = [...src.match(/ICON = \[(.*?)\];/s)[1].matchAll(/'([^']*)'/g)].map((m) => m[1]);
const mark = rows.flatMap((r) => ['▀', '▄'].map((half) => [...r].map((c) => c === '█' || c === half)));

function png(size, scale, paper, ink) {
  const [x0, y0] = [Math.floor((size - mark[0].length * scale) / 2), Math.floor((size - mark.length * scale) / 2)];
  const data = Buffer.alloc(size * (size + 1), paper);
  for (let y = 0; y < size; y++) {
    data[y * (size + 1)] = 0;
    for (let x = 0; x < size; x++) if (mark[Math.floor((y - y0) / scale)]?.[Math.floor((x - x0) / scale)]) data[y * (size + 1) + 1 + x] = ink;
  }
  const chunk = (type, body) => {
    const b = Buffer.concat([Buffer.from(type), body]);
    const [len, crc] = [Buffer.alloc(4), Buffer.alloc(4)];
    len.writeUInt32BE(body.length);
    crc.writeUInt32BE(crc32(b));
    return Buffer.concat([len, b, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head[8] = 8; // 8-bit grey
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(data)), chunk('IEND', Buffer.alloc(0))]);
}

const out = join(here, 'App', 'Made');
const set = join(out, 'Assets.xcassets');
rmSync(out, { recursive: true, force: true });
const json = (folder, v) => {
  mkdirSync(join(set, folder), { recursive: true });
  writeFileSync(join(set, folder, 'Contents.json'), JSON.stringify({ ...v, info: { author: 'xcode', version: 1 } }, null, 2));
};
json('', {});
const dark = { appearances: [{ appearance: 'luminosity', value: 'dark' }] };
const icon = { idiom: 'universal', platform: 'ios', size: '1024x1024' };
json('AppIcon.appiconset', { images: [{ ...icon, filename: 'icon.png' }, { ...icon, ...dark, filename: 'icon.png' }] });
writeFileSync(join(set, 'AppIcon.appiconset', 'icon.png'), png(1024, 58, 0, 255));
const grey = (n) => ({ 'color-space': 'srgb', components: { red: n, green: n, blue: n, alpha: '1.000' } });
for (const [name, light, night] of [['Paper', '1.000', '0.000'], ['Ink', '0.000', '1.000']]) {
  json(`${name}.colorset`, { colors: [{ idiom: 'universal', color: grey(light) }, { idiom: 'universal', ...dark, color: grey(night) }] });
}
writeFileSync(join(out, 'Mark.swift'), `// Made by ios/assets.mjs from src/tui/logo.ts.\nnonisolated let MARK: [String] = [\n${mark.map((r) => `    "${r.map((p) => (p ? '#' : ' ')).join('')}",`).join('\n')}\n]\n`);
console.log('drew the icon');
