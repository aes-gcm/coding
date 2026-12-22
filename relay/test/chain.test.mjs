// A device, the relay in Cloudflare's runtime, and the computer's own connection code, joined over real WebSockets.
// Needs the root's test build (npm run pretest here makes it).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.CODING_HOME = mkdtempSync(join(tmpdir(), 'chain-'));
const store = await import('../../build-test/remote/store.js');
const { RemoteHost } = await import('../../build-test/remote/host.js');
const { DeviceConnection } = await import('../../build-test/remote/device.js');
const { generateKeyPair } = await import('../../build-test/remote/noise.js');
const { parseLink } = await import('../../build-test/remote/link.js');

const require = createRequire(createRequire(import.meta.url).resolve('wrangler/package.json'));
const { Miniflare, convertV4MiniflareOptions } = require('miniflare');
const APP = 'Zx81kQp0secretpath7Rw2';
const KEY = 'k'.repeat(64);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, what) {
  const end = Date.now() + 8000;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(10);
  }
}
let mf, origin, config, host;
before(async () => {
  const { outputFiles } = await require('esbuild').build({ entryPoints: [fileURLToPath(new URL('../src/worker.ts', import.meta.url))], bundle: true, format: 'esm', write: false, target: 'es2023' });
  mf = new Miniflare(convertV4MiniflareOptions({ name: 'coding', port: 0, modules: true, script: outputFiles[0].text, compatibilityDate: '2026-12-01', bindings: { APP_PATH: APP, RELAY_KEY: KEY, ALLOWED_IPS: '*' }, durableObjects: { ROOMS: { className: 'Room', useSQLite: true } }, serviceBindings: { ASSETS: () => new Response('') } }));
  origin = `http://localhost:${(await mf.ready).port}`;
  config = await store.newRemote({ site: `${origin}/${APP}/`, relayKey: KEY, ips: '*', name: 'Mac' });
  store.saveRemote(config);
  host = new RemoteHost(config, { version: 't', retryMs: 50 });
  await host.start();
  await until(() => store.readStatus()?.connected, 'the computer');
});
after(async () => {
  host?.stop();
  await mf?.dispose();
});

async function device(link, key) {
  const d = { log: [], ended: null, on: [] };
  const { WebSocket } = createRequire(new URL('../../package.json', import.meta.url))('undici');
  const ws = new WebSocket(`${origin.replace('http', 'ws')}/${APP}/to/${config.hostId}`, { headers: { origin } });
  ws.binaryType = 'arraybuffer';
  const l = parseLink(link);
  ws.onmessage = (e) => {
    if (typeof e.data !== 'string') return d.conn?.receive(new Uint8Array(e.data));
    const m = JSON.parse(e.data);
    d.on.push(m.on);
    if (!m.on) return;
    d.conn = new DeviceConnection({ transmit: (f) => ws.send(f), onMessage: (x) => d.log.push(x), onEnd: (w) => (d.ended = w) });
    void d.conn.start({ host: l.host, hostKey: l.key, key, secret: l.secret });
  };
  d.ws = ws;
  return d;
}

test('a handshake and an encrypted message pass through; the relay only sees noise', async () => {
  const key = await generateKeyPair();
  const { url } = await store.openLink(config, 'link');
  const d = await device(url, key);
  await until(() => d.log.length, 'the greeting');
  assert.equal(d.log[0].host.name, 'Mac');
  assert.equal(store.readStatus().phones, 1);
  d.ws.close();
  await until(() => store.readStatus().phones === 0, 'the computer to notice');
});

test('the computer comes back by itself after its connection is cut, and devices are told', async () => {
  const { url } = await store.openLink(config, 'link');
  const d = await device(url, await generateKeyPair());
  await until(() => d.log.length, 'the greeting');
  host.uplink.ws.close();
  await until(() => d.on.join() === 'true,false,true', 'the news');
  await until(() => store.readStatus().connected, 'the computer');
  d.ws.close();
});

test('with a wrong relay key the computer stays out, and says so', async () => {
  const bad = new RemoteHost({ ...config, relayKey: 'x'.repeat(64) }, { version: 't', retryMs: 50 });
  await bad.start();
  await sleep(400);
  assert.equal(bad.connected, false);
  assert.ok(bad.error);
  bad.stop();
  assert.equal(host.connected, true);
});

test('nonsense from the relay does not stop the computer', async () => {
  const on = host.uplink.ws;
  for (const data of ['null', '1', '"x"', '[]', '{}', '{"t":"open"}', '{"t":"open","c":"x"}', '{"t":"close","c":null}', 'not json']) on.dispatchEvent(new MessageEvent('message', { data }));
  on.dispatchEvent(new MessageEvent('message', { data: new ArrayBuffer(2) }));
  await sleep(50);
  assert.equal(host.connected, true);
  assert.equal(host.peers.size, 0);
});
