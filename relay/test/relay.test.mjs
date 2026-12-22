// The relay in Cloudflare's own runtime (workerd, through Miniflare): who gets an answer, and how messages pass.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(createRequire(import.meta.url).resolve('wrangler/package.json'));
const { Miniflare, Response: MfResponse, convertV4MiniflareOptions } = require('miniflare');
const esbuild = require('esbuild');

const APP = 'Zx81kQp0secretpath7Rw2';
const KEY = randomBytes(32).toString('hex');
const ME = '203.0.113.7';
const ORIGIN = 'https://coding.test.workers.dev';
const mac = (t) => createHmac('sha256', KEY).update(t).digest();
export const hostId = (raw = randomBytes(10)) => Buffer.concat([raw, mac(Buffer.concat([Buffer.from('room:'), raw])).subarray(0, 10)]).toString('base64url');
const token = (id) => mac(`host:${id}`).toString('base64url');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, what) {
  const end = Date.now() + 4000;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

let script;
let mf;
const start = (bindings) =>
  new Miniflare(convertV4MiniflareOptions({
    name: 'coding',
    modules: true,
    script,
    compatibilityDate: '2026-12-01',
    bindings,
    durableObjects: { ROOMS: { className: 'Room', useSQLite: true } },
    serviceBindings: { ASSETS: (req) => (new URL(req.url).pathname === '/' ? new MfResponse('<!doctype html>page', { headers: { 'content-type': 'text/html' } }) : new MfResponse('asset 404 page', { status: 404 })) },
  }));
before(async () => {
  const r = await esbuild.build({ entryPoints: [fileURLToPath(new URL('../src/worker.ts', import.meta.url))], bundle: true, format: 'esm', write: false, target: 'es2023' });
  script = r.outputFiles[0].text;
  mf = start({ APP_PATH: APP, RELAY_KEY: KEY, ALLOWED_IPS: `198.51.100.1, ${ME}\n2001:db8:5::/48` });
  await mf.ready;
});
after(() => mf?.dispose());

const get = (path, { ip = ME, m = mf, ...o } = {}) => m.dispatchFetch(ORIGIN + path, { redirect: 'manual', ...o, headers: { 'cf-connecting-ip': ip, ...o.headers } });
const isNothing = async (r) => {
  assert.equal(r.status, 404);
  assert.equal(await r.text(), '');
  assert.deepEqual([...r.headers.keys()].filter((k) => !['cache-control', 'content-length', 'transfer-encoding', 'date', 'mf-content-encoding'].includes(k)), [], 'nothing in the headers either');
};
async function open(path, { ip = ME, headers = {} } = {}) {
  const r = await get(path, { ip, headers: { upgrade: 'websocket', ...headers } });
  if (r.status !== 101) return { r };
  const ws = r.webSocket;
  const s = { r, ws, text: [], bin: [], closed: null };
  ws.accept();
  ws.binaryType = 'arraybuffer';
  ws.addEventListener('message', (e) => (typeof e.data === 'string' ? s.text.push(e.data === 'pong' ? 'pong' : JSON.parse(e.data)) : s.bin.push(Buffer.from(e.data))));
  ws.addEventListener('close', (e) => (s.closed = e.code));
  return s;
}
const host = (id, o = {}) => open(`/${APP}/host/${id}`, { ip: '192.0.2.99', headers: { authorization: `Bearer ${token(id)}` }, ...o });
const phone = (id, o = {}) => open(`/${APP}/to/${id}`, { headers: { origin: ORIGIN }, ...o });
const framed = (c, s) => Buffer.concat([Buffer.from(Uint32Array.of(c).buffer).reverse(), Buffer.from(s)]);

describe('who gets an answer', () => {
  test('the front page and every other address are an empty 404', async () => {
    for (const p of ['/', '/index.html', '/robots.txt', '/favicon.ico', `/${APP.slice(0, -1)}`, `/${APP}x/`, `/${APP.toLowerCase()}/`, `/x/${APP}/`, '/to/x', '/host/x']) await isNothing(await get(p));
  });

  test('the secret path shows the page to a listed address only; elsewhere it looks like nothing', async () => {
    const r = await get(`/${APP}/`);
    assert.equal(r.status, 200);
    assert.match(await r.text(), /page/);
    const csp = r.headers.get('content-security-policy');
    assert.match(csp, /default-src 'none'; script-src 'self';/);
    assert.doesNotMatch(csp, /unsafe/);
    assert.match(r.headers.get('permissions-policy'), /camera=\(self\), microphone=\(self\), geolocation=\(\)/);
    assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
    assert.equal((await get(`/${APP}/`, { ip: '2001:db8:5:1::9' })).status, 200);
    const to = await get(`/${APP}`);
    assert.deepEqual([to.status, to.headers.get('location')], [308, `/${APP}/`]);
    for (const ip of ['203.0.113.8', '2001:db8:6::1', '', 'junk']) for (const p of [`/${APP}/`, `/${APP}`]) await isNothing(await get(p, { ip }));
    await isNothing(await get(`/${APP}/missing.js`));
    await isNothing(await get(`/${APP}/`, { method: 'POST', body: 'x' }));
  });

  test('without its settings the relay is closed to everyone', async () => {
    for (const b of [{}, { APP_PATH: APP, RELAY_KEY: KEY }, { APP_PATH: APP, ALLOWED_IPS: '*' }, { APP_PATH: 'short', RELAY_KEY: KEY, ALLOWED_IPS: '*' }]) {
      const m = start(b);
      try {
        await isNothing(await get(`/${b.APP_PATH ?? APP}/`, { m }));
        await isNothing(await get('/undefined/', { m }));
      } finally {
        await m.dispose();
      }
    }
  });

  test('a computer needs its token and a real address; a phone needs our page and a listed address', async () => {
    const id = hostId();
    const other = hostId();
    const bad = [
      host(id, { headers: {} }),
      host(id, { headers: { authorization: `Bearer ${token(other)}` } }),
      host(randomBytes(20).toString('base64url')),
      phone(randomBytes(20).toString('base64url')),
      phone(id, { headers: {} }),
      phone(id, { headers: { origin: 'https://evil.example' } }),
      phone(id, { ip: '203.0.113.8' }),
    ];
    for (const s of await Promise.all(bad)) await isNothing(s.r);
    await isNothing(await get(`/${APP}/to/${id}`, { headers: { origin: ORIGIN } }));
  });
});

describe('passing messages', () => {
  test('each phone talks to its own computer only, and learns when it comes and goes', async () => {
    const [idA, idB] = [hostId(), hostId()];
    const p1 = await phone(idA);
    await until(() => p1.text.length === 1, 'the state');
    assert.deepEqual(p1.text, [{ t: 'host', on: false }]);
    const [a, b] = [await host(idA), await host(idB)];
    await until(() => p1.text.length === 2 && a.text.length === 1, 'the computer');
    assert.deepEqual(p1.text[1], { t: 'host', on: true });
    const c1 = a.text[0].c;
    const p2 = await phone(idA);
    await until(() => a.text.length === 2, 'the second phone');
    const c2 = a.text[1].c;
    assert.notEqual(c1, c2);

    p1.ws.send(Buffer.from('from one'));
    p2.ws.send(Buffer.from('from two'));
    await until(() => a.bin.length === 2, 'both messages');
    assert.deepEqual(a.bin.map(String).sort(), [framed(c1, 'from one'), framed(c2, 'from two')].map(String).sort());
    a.ws.send(framed(c2, 'to two'));
    await until(() => p2.bin.length === 1, 'the answer');
    assert.equal(p2.bin[0].toString(), 'to two');
    b.ws.send(framed(c1, 'from a stranger'));
    a.ws.send(framed(12345, 'to nobody'));
    a.ws.send(Buffer.from('x'));
    p1.ws.send('{"t":"kick","c":' + c2 + '}');
    await sleep(80);
    assert.deepEqual([p1.bin.length, p2.bin.length, b.bin.length, p2.closed], [0, 1, 0, null]);

    a.ws.send(JSON.stringify({ t: 'kick', c: c2 }));
    await until(() => p2.closed === 4001, 'the kick');
    p1.ws.close(1000);
    await until(() => a.text.some((t) => t.t === 'close' && t.c === c1), 'the goodbye');
    const p3 = await phone(idA);
    await until(() => p3.text.length === 1, 'the state');
    a.ws.close(1000);
    await until(() => p3.text.at(-1).on === false, 'the computer leaving');
    p3.ws.close();
    b.ws.close();
  });

  test('a computer that connects again takes over from its dead connection', async () => {
    const id = hostId();
    const h1 = await host(id);
    const p = await phone(id);
    await until(() => h1.text.length === 1, 'the phone');
    const h2 = await host(id);
    await until(() => h1.text.at(-1).t === 'replaced' && h2.text.length === 1, 'the takeover');
    await until(() => p.text.length === 3, 'the news');
    assert.deepEqual(p.text.map((t) => t.on), [true, false, true]);
    await sleep(80);
    p.ws.send(Buffer.from('hi'));
    await until(() => h2.bin.length === 1, 'the message');
    assert.equal(p.text.length, 3, 'the old one leaving does not look like the computer leaving');
    p.ws.close();
    h2.ws.close();
  });

  test('ping, a frame too long, too many phones', async () => {
    const id = hostId();
    const h = await host(id);
    h.ws.send('ping');
    await until(() => h.text.includes('pong'), 'the pong');
    const big = await phone(id);
    big.ws.send(Buffer.alloc(65_600));
    await until(() => h.bin.length === 1, 'the longest frame');
    big.ws.send(Buffer.alloc(70_000));
    await until(() => big.closed === 1009, 'the refusal');
    const all = [];
    for (let i = 0; i < 17; i++) all.push(await phone(id));
    await until(() => all.some((p) => p.closed === 4002), 'the limit');
    assert.equal(all.filter((p) => p.closed !== null).length, 1);
    for (const p of all) p.ws.close();
    h.ws.close();
  });
});
