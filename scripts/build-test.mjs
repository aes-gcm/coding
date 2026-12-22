// Transpiles every src/**/*.ts module one to one into build-test/ (mirroring the tree) so node:test
// files can import individual modules: import { x } from '../build-test/tui/ansi.js'. Imports stay
// imports, so tests share module state with the code they test (e.g. the current theme).
// Usage: node scripts/build-test.mjs [entry ...]   (default: all modules)
import { build } from 'esbuild';
import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (p.endsWith('.ts') && !p.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

const entries = process.argv.slice(2).length ? process.argv.slice(2) : walk('src');
await build({
  entryPoints: entries,
  outdir: 'build-test',
  outbase: 'src',
  bundle: false,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  sourcemap: 'inline',
  logLevel: 'error',
  define: { __CODING_VERSION__: '"test"' },
});
// The parts of the phone's page that need no browser.
if (!process.argv[2]) await build({ entryPoints: ['web/src/logic.ts', 'web/src/db.ts'], outdir: 'build-test/web', bundle: true, format: 'esm', target: 'node20', logLevel: 'error' });
console.log(`built ${entries.length} module(s) into build-test/ (${entries.map((e) => relative('src', e)).slice(0, 5).join(', ')}${entries.length > 5 ? ', …' : ''})`);
