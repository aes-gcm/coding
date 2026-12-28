// The store refuses a package that names an address which is not on the list in its app.json, wherever in the code it stands. This
// looks for them in what was built, as the store does. node scripts/addresses.mjs [app.json] [dist]
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const [manifest = 'app.json', dist = 'dist'] = process.argv.slice(2);
const list = new Set(JSON.parse(readFileSync(manifest, 'utf8')).permissions.find((p) => p.name === 'network').whitelist.filter((w) => w !== '*')), bad = new Map(), used = new Set();
/** Names, which nobody ever loads. */
const NAMES = /^http:\/\/www\.w3\.org\/(1999\/xlink|2000\/svg|1999\/xhtml|XML\/1998\/namespace|1998\/Math\/MathML)/;
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
for (const f of walk(dist)) {
  if (!/\.(js|css|html|json|svg|txt)$/.test(f)) continue;
  for (const m of readFileSync(f, 'utf8').matchAll(/(?:https?|wss?):\/\/[^\s"'`<>\\)]*/gi)) {
    if (NAMES.test(m[0])) continue;
    const o = /^(https|wss):\/\/[a-z0-9.-]+(?=[/?#$]|$)/i.exec(m[0])?.[0];
    if (o && list.has(o)) used.add(o); else bad.set(m[0].slice(0, 80), f);
  }
}
for (const [u, f] of bad) console.error(`not on the list: ${u}   in ${f}`);
for (const o of list) if (!used.has(o)) console.error(`on the list and never named: ${o}`);
if (bad.size || used.size !== list.size) process.exit(1);
console.log(`${used.size} addresses in ${dist}, all of them on the list of ${manifest}`);
