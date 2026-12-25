// The app's own code against the real other side: the relay in Cloudflare's runtime, a computer with real sessions and a stand-in
// model, and a stand-in for the speech service. Run from anywhere: node android/test/chain.mjs. Needs npm ci here and in relay/,
// and node scripts/build-test.mjs before.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
process.env.CODING_HOME = mkdtempSync(join(tmpdir(), 'chain-'));
const { KEY, MockServer } = await import('../../test/speech-mock.mjs');
const speech = new MockServer();
await speech.listen();
speech.reset({ segments: ['Make the button a little larger'], batchText: () => 'Make the button a little larger (all of it)' });
Object.assign(process.env, { CODING_ELEVENLABS_BASE: speech.base, ELEVENLABS_API_KEY: KEY, NO_PROXY: '127.0.0.1,localhost' });

const store = await import('../../build-test/remote/store.js');
const { RemoteHost } = await import('../../build-test/remote/host.js');
const { Session } = await import('../../build-test/agent/session.js');
const { default: uqr } = await import('uqr').then((m) => ({ default: m }));

// ---- a model that does what the message says ---------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const model = http.createServer((q, r) => {
  let b = '';
  q.on('data', (d) => (b += d));
  q.on('end', async () => {
    const msgs = JSON.parse(b).messages;
    const last = msgs.at(-1);
    const said = JSON.stringify(last.content);
    const call = last.role === 'user' && said.includes('run') ? { name: 'Bash', arguments: JSON.stringify({ command: 'mkdir -p made && echo one two', description: 'Say something' }) } : null;
    r.writeHead(200, { 'content-type': 'text/event-stream' });
    const chunk = (delta, end = null) => r.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta, finish_reason: end }] })}\n\n`);
    if (said.includes('slow')) for (let i = 0; i < 100 && !r.destroyed; i++) { chunk({ content: `word ${i} ` }); await sleep(50); }
    if (call) chunk({ tool_calls: [{ index: 0, id: 'c' + Date.now(), type: 'function', function: call }] });
    else for (const w of ['Done', ', ', 'all ', 'of ', 'it 🙂.']) chunk({ content: w });
    chunk({}, call ? 'tool_calls' : 'stop');
    r.end('data: [DONE]\n\n');
  });
});
await new Promise((r) => model.listen(0, '127.0.0.1', r));
writeFileSync(join(process.env.CODING_HOME, 'settings.json'), JSON.stringify({
  providers: { p: { format: 'chat', baseUrl: `http://127.0.0.1:${model.address().port}/v1`, apiKey: 'k' } }, groups: { G: { provider: 'p', models: { m: { id: 'm-1', name: 'One' }, n: { id: 'n-1', name: 'Two' } } } }, model: 'G/m', titles: { enabled: false },
}));

// ---- the relay and the computer ----------------------------------------------------------------------
const require = createRequire(createRequire(join(root, 'relay/package.json')).resolve('wrangler/package.json'));
const { Miniflare, Response, convertV4MiniflareOptions } = require('miniflare');
const APP = 'Zx81kQp0secretpath7Rw2', RELAY = 'k'.repeat(64);
const { outputFiles } = await require('esbuild').build({ entryPoints: [join(root, 'relay/src/worker.ts')], bundle: true, format: 'esm', write: false, target: 'es2023' });
const mf = new Miniflare(convertV4MiniflareOptions({
  name: 'coding', port: 0, modules: true, script: outputFiles[0].text, compatibilityDate: '2026-12-01', bindings: { APP_PATH: APP, RELAY_KEY: RELAY, ALLOWED_IPS: '*' }, durableObjects: { ROOMS: { className: 'Room', useSQLite: true } }, serviceBindings: { ASSETS: () => new Response('') },
}));
const site = `http://localhost:${(await mf.ready).port}/${APP}/`;
const config = await store.newRemote({ site, relayKey: RELAY, ips: '*', name: 'Mac' });
store.saveRemote(config);
const work = realpathSync(mkdtempSync(join(tmpdir(), 'work-')));
mkdirSync(join(work, 'shop'));
const until = (sig, v) => new Promise((r) => sig.addEventListener('abort', () => r(v), { once: true }));
const ui = { onEvent() {}, requestPermission: (_r, sig) => until(sig, { action: 'deny' }), ask: (_q, sig) => until(sig, null), approvePlan: (_p, sig) => until(sig, { approved: false }) };
const sessions = [];
const openWindow = (cmd, _title, cwd) => {
  const at = (f) => (cmd.argv.includes(f) ? cmd.argv[cmd.argv.indexOf(f) + 1] : undefined);
  void (async () => {
    process.env.CODING_SPAWN = cmd.env.CODING_SPAWN;
    const s = await Session.create({ cwd, name: at('--name'), resume: at('--resume'), model: at('--model'), ui });
    s.setMode('ask');
    sessions.push(s);
  })();
  return { ok: true, how: 'Terminal window' };
};
const host = new RemoteHost(config, { version: 'chain', openWindow, retryMs: 50, push: async () => 'sent' });
await host.start();

// ---- the app -------------------------------------------------------------------------------------------
const { url: link } = await store.openLink(config, 'link');
const qr = uqr.encode(link, { border: 4 });
const out = join(root, 'android/app/build');
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'chain.json'), JSON.stringify({ link, folder: join(work, 'shop'), speech: speech.base, speechKey: KEY, qr: qr.data.map((row) => row.map((x) => (x ? '#' : '.')).join('')) }));
// The app would end the process of a session, which is this one here: so the test asks for it in another way.
const asked = join(out, 'chain.close');
rmSync(asked, { force: true });
const watch = setInterval(async () => {
  if (!existsSync(asked)) return;
  rmSync(asked);
  for (const s of sessions.splice(0)) await s.close();
}, 100);
const env = { ...process.env };
for (const k of ['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy', 'CODING_HOME']) delete env[k];
const child = spawn('./gradlew', ['--console=plain', '--quiet', ':app:testDebugUnitTest', '--tests', '*ChainTest', '--rerun'], { cwd: join(root, 'android'), stdio: 'inherit', env });
const code = await new Promise((r) => child.on('exit', r));
clearInterval(watch);
rmSync(join(out, 'chain.json'));
for (const s of sessions) await s.close().catch(() => {});
host.stop();
await mf.dispose();
console.log(code ? 'the chain does not hold' : 'the chain holds');
process.exit(code ?? 1);
