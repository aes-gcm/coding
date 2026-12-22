// Builds the remote-control page into relay/public: app.js, the static files, and icons drawn from the coding mark.
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = process.argv[2] ?? join(root, 'relay', 'public');

/** The mark's half blocks as pixels, 12 by 8 (src/tui/logo.ts). */
function mark() {
  const src = readFileSync(join(root, 'src', 'tui', 'logo.ts'), 'utf8');
  const rows = [...src.match(/ICON = \[(.*?)\];/s)[1].matchAll(/'([^']*)'/g)].map((m) => m[1]);
  return rows.flatMap((r) => ['▀', '▄'].map((half) => [...r].map((c) => c === '█' || c === half)));
}

function png(size, scale) {
  const px = mark();
  const w = px[0].length;
  const h = px.length;
  const [x0, y0] = [Math.floor((size - w * scale) / 2), Math.floor((size - h * scale) / 2)];
  const data = Buffer.alloc(size * (size + 1));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const [cx, cy] = [Math.floor((x - x0) / scale), Math.floor((y - y0) / scale)];
      if (px[cy]?.[cx]) data[y * (size + 1) + 1 + x] = 255;
    }
  }
  const chunk = (type, body) => {
    const b = Buffer.concat([Buffer.from(type), body]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(body.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(b));
    return Buffer.concat([len, b, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head[8] = 8; // 8-bit grey
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(data)), chunk('IEND', Buffer.alloc(0))]);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await build({
  entryPoints: [join(root, 'web', 'src', 'main.tsx')],
  outfile: join(out, 'app.js'),
  bundle: true,
  minify: true,
  format: 'esm',
  target: 'es2022',
  jsx: 'automatic',
  jsxImportSource: 'preact',
  legalComments: 'none',
  logLevel: 'warning',
  define: { MARK: JSON.stringify(mark().map((r) => r.map((p) => (p ? '#' : ' ')).join(''))) },
});
for (const f of ['index.html', 'style.css', 'sw.js', 'take.js', 'manifest.webmanifest']) copyFileSync(join(root, 'web', f), join(out, f));
for (const [size, scale] of [[180, 11], [192, 11], [512, 30]]) writeFileSync(join(out, `icon-${size}.png`), png(size, scale));
console.log(`built the page into ${out}`);
