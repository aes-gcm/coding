// The test files side by side, three at a time: each has a browser and services of its own. node test/run.mjs [name …]
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const here = fileURLToPath(new URL('.', import.meta.url)), want = process.argv.slice(2);
const files = readdirSync(here).filter((f) => f.endsWith('.test.mjs') && (!want.length || want.some((w) => f.startsWith(w))));
mkdirSync(`${here}out`, { recursive: true });
let failed = 0;
const one = (f) => new Promise((ok) => {
  const began = Date.now(), c = spawn(process.execPath, ['--test', here + f], { stdio: ['ignore', 'pipe', 'pipe'] });
  let said = '';
  c.stdout.on('data', (d) => { said += d; }); c.stderr.on('data', (d) => { said += d; });
  c.on('exit', (code) => {
    writeFileSync(`${here}out/${f.replace('.test.mjs', '.log')}`, said);
    const good = (said.match(/^\s*✔ /gm) ?? []).length;
    console.log(`${code ? '✖' : '✔'} ${f.replace('.test.mjs', '')}: ${good} good, ${Math.round((Date.now() - began) / 1000)} s`);
    if (code) { failed++; console.log((said.split('✖ failing tests:')[1] ?? said).replace(/^\s+(log|debug|info): .*\n/gm, '').slice(0, 6000)); }
    ok();
  });
});
await Promise.all([0, 1, 2].map(async () => { for (let f; (f = files.shift());) await one(f); }));
process.exit(failed ? 1 : 0);
