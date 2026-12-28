// Words that nothing uses any more. node scripts/words-used.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
const code = walk('src').filter((f) => f.endsWith('.ts') && !f.includes('words/')).map((f) => readFileSync(f, 'utf8')).join('\n'), { en } = await import('../src/words/en.ts');
const idle = Object.keys(en).filter((k) => !code.includes(`'${k}'`));
console.log(idle.length ? idle.join(' ') : 'all of them are used');
process.exit(idle.length ? 1 : 0);
