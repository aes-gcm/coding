// The icon in the format of macOS 26 (Icon Composer), from design/icons/icon.svg: black, and the mark in white. The usual
// pictures (design/icons/macos.iconset) would be put into a grey frame there. Xcode makes an .icns of it for what asks for one.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const here = fileURLToPath(new URL('.', import.meta.url));
const svg = readFileSync(join(here, '..', 'design', 'icons', 'icon.svg'), 'utf8');
const out = join(here, 'Made', 'coding.icon');
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'Assets'), { recursive: true });
// Without its background, which is the first shape: that belongs to the system, which gives it its form.
writeFileSync(join(out, 'Assets', 'mark.svg'), svg.replace(/<rect[^>]*\/>/, ''));
writeFileSync(join(out, 'icon.json'), JSON.stringify({
  fill: { solid: 'srgb:0.00000,0.00000,0.00000,1.00000' },
  groups: [{ layers: [{ 'image-name': 'mark.svg', name: 'mark', glass: false }], shadow: { kind: 'none', opacity: 0.5 }, specular: false, translucency: { enabled: false, value: 0.5 } }],
  'supported-platforms': { squares: ['macOS'] },
}, null, 2));
