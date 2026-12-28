// Writes app.json: what the Even app must know about the package, with the list of addresses made from the code itself.
//
//   node scripts/manifest.mjs            app.json, for the store
//   node scripts/manifest.mjs --own      app.own.json, with the addresses in own.json (or the file named in OWN) added
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url)), own = process.argv.includes('--own');
const { A, WIKIS } = await import('../src/core/addresses.ts'), { KNOWN } = await import('../src/core/services.ts'), { READY } = await import('../src/tools/servers.ts');
const pack = JSON.parse(readFileSync(here('package.json'), 'utf8')), mine = own ? JSON.parse(readFileSync(process.env.OWN ?? here('own.json'), 'utf8')) : [];
const all = [...KNOWN.map((k) => k.address), ...mine.map((o) => o.address), ...Object.values(A), ...Object.values(WIKIS), ...READY.map((r) => r.address)];
export const whitelist = [...new Set(all.map((u) => { const x = new URL(u); return `${x.protocol}//${x.host}`; }))].sort();
for (const w of whitelist) if (!/^(https|wss):\/\/[a-z0-9.-]+$/.test(w)) throw new Error(`Not an address the Even app takes: ${w}`);

/** For the service at an address that the user types in. Even's documents say that stars are not supported; published apps have them. */
const ANY = '*';
const app = {
  package_id: own ? 'io.github.aesgcm.codingown' : 'io.github.aesgcm.coding',
  edition: '202601',
  name: own ? 'coding own' : 'coding',
  version: pack.version,
  min_sdk_version: pack.dependencies['@evenrealities/even_hub_sdk'],
  entrypoint: 'index.html',
  permissions: [
    { name: 'network', desc: 'Sends your question, voice and photos straight to the AI and speech services you chose, with your own key, and looks up Wikipedia, photos and weather. Any other address is one that you typed in yourself. coding has no server of its own.', whitelist: [...whitelist, ANY] },
    { name: 'g2-microphone', desc: 'Hears your question while you hold the temple or the ring, or after a tap until you stop speaking. Also while the prompter runs, which you start, and when you try your voice in the settings. It is off at all other times.' },
    { name: 'phone-microphone', desc: 'Hears your question through the phone instead, if you choose that in Settings, Voice.' },
    { name: 'camera', desc: 'Takes a photo with the phone when you want to ask about something you see.' },
    { name: 'album', desc: 'Lets you pick a photo from the phone to ask about it.' },
    { name: 'location', desc: 'Tells the model where you are when you ask for something near you. Off until you turn it on in Settings, Tools.' },
  ],
  supported_languages: ['en', 'de', 'fr', 'es', 'it', 'zh', 'ja', 'ko'],
};
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = here(own ? 'app.own.json' : 'app.json');
  writeFileSync(file, `${JSON.stringify(app, null, 2)}\n`);
  console.log(`${file.split('/').pop()}: ${app.package_id} ${app.version}, ${whitelist.length} addresses`);
}
export { app };
