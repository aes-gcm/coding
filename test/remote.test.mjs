// Remote control on this computer: linking a device, what stays closed without Face ID, talking to sessions, opening
// them in windows, notifications. The relay is replaced by a pair of functions (relay/test covers the real one).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createECDH, createHash, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { Session } from '../build-test/agent/session.js';
import { RemoteHost } from '../build-test/remote/host.js';
import { DeviceConnection } from '../build-test/remote/device.js';
import { Tickets } from '../build-test/remote/tickets.js';
import { encryptPush, validSubscription, vapidHeader } from '../build-test/remote/push.js';
import { generateKeyPair } from '../build-test/remote/noise.js';
import { concat, fromB64u, random, toB64u, utf8 } from '../build-test/remote/bytes.js';
import { parseLink, unlockChallenge } from '../build-test/remote/link.js';
import { applyMessage } from '../build-test/control/mirror.js';
import * as store from '../build-test/remote/store.js';
import { closed } from './acl.mjs';
import { KEY, MockServer } from './speech-mock.mjs';

const WIN = process.platform === 'win32';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, what, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await pred();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

const SITE = 'https://coding.test.workers.dev/Zx81kQp0secretpath7Rw2/';
const ORIGIN = new URL(SITE).origin;

/** Stands for the relay: numbers connections and passes frames. */
class Wire {
  devices = new Map();
  next = 1;
  uplink = (on) => {
    this.on = on;
    return {
      start: () => on.onState(true),
      stop: () => {},
      send: (c, d) => setImmediate(() => this.devices.get(c)?.receive(d.slice())),
      kick: (c) => setImmediate(() => { const d = this.devices.get(c); this.devices.delete(c); d?.closedByHost(); }),
    };
  };
  /** Everything a device sent, for replaying it. */
  sent = [];
  open(device) {
    const c = this.next++;
    this.devices.set(c, device);
    this.on.onOpen(c);
    return { c, send: (f) => { this.sent.push(f.slice()); setImmediate(() => this.devices.has(c) && this.on.onFrame(c, f.slice())); }, close: () => { this.devices.delete(c); this.on.onClose(c); } };
  }
}

/** A phone: its key, its passkey, and one connection at a time. */
class Phone {
  constructor(name) {
    this.name = name;
    this.passkey = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.credentialId = toB64u(random(20));
  }
  async connect({ link, key } = {}) {
    this.key ??= await generateKeyPair();
    if (link) this.link = parseLink(link);
    this.log = [];
    this.ended = null;
    this.closed = false;
    this.mirrors = {};
    const conn = new DeviceConnection({
      transmit: (f) => this.port.send(f),
      onMessage: (m) => {
        this.log.push(m);
        if (m.t === 's') this.mirrors[m.sid] = applyMessage(this.mirrors[m.sid] ?? null, m.m);
        if (m.t === 'ready') this.ticket = m.ticket;
      },
      onEnd: (why) => (this.ended = why),
    });
    this.conn = conn;
    this.port = wire.open({ receive: (f) => conn.receive(f), closedByHost: () => ((this.closed = true), conn.close()) });
    await conn.start({ host: this.link.host, hostKey: this.link.key, key: key ?? this.key, ...(link ? { secret: this.link.secret } : {}) });
    await until(() => this.ended || this.closed || this.log.length, 'an answer to the handshake');
    return this;
  }
  get last() {
    return this.log.at(-1);
  }
  authData(flags = 0x1d, host = new URL(ORIGIN).hostname) {
    return concat(createHash('sha256').update(host).digest(), Uint8Array.of(flags), new Uint8Array(4));
  }
  async clientData(type, bindings, origin = ORIGIN) {
    return utf8(JSON.stringify({ type, challenge: toB64u(await unlockChallenge(bindings)), origin, crossOrigin: false }));
  }
  async assertion({ bindings = [this.conn.binding], flags, origin, passkey = this.passkey } = {}) {
    const cd = await this.clientData('webauthn.get', bindings, origin);
    const ad = this.authData(flags);
    return { credentialId: this.credentialId, authenticatorData: toB64u(ad), clientDataJSON: toB64u(cd), signature: toB64u(sign('sha256', Buffer.concat([ad, createHash('sha256').update(cd).digest()]), passkey.privateKey)), bindings: bindings.map(toB64u) };
  }
  async sendLink(over = {}) {
    this.conn.send({ t: 'link', name: this.name, credentialId: this.credentialId, passkey: toB64u(this.passkey.publicKey.export({ format: 'der', type: 'spki' })), created: { clientDataJSON: toB64u(await this.clientData('webauthn.create', [this.conn.binding])), authenticatorData: toB64u(this.authData()) }, ...over });
  }
  async pair() {
    await this.connect({ link: (await store.openLink(config, 'link')).url });
    await this.sendLink();
    await until(() => this.last?.t === 'ready', 'the link');
    return this;
  }
  async unlock(o) {
    this.conn.send({ t: 'unlock', assertion: await this.assertion(o) });
    await until(() => this.last?.t === 'ready' || this.last?.why || this.closed, 'the unlock');
    return this;
  }
  req(m, p = {}) {
    return this.conn.request(m, p, 8000);
  }
  s(sid, m, p = {}) {
    return this.req('session', { sid, m, p });
  }
  leave() {
    this.port.close();
    this.conn.close();
  }
}

class Model {
  requests = [];
  script = [];
  async listen() {
    this.server = http.createServer((req, res) => {
      let b = '';
      req.on('data', (d) => (b += d));
      req.on('end', async () => {
        const j = JSON.parse(b);
        this.requests.push(j);
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const chunk = (delta, f = null) => res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta, finish_reason: f }] })}\n\n`);
        const s = this.script.shift() ?? { text: 'OK.' };
        if (s.gate) await s.gate;
        if (s.text) chunk({ content: s.text });
        if (s.call) chunk({ tool_calls: [{ index: 0, id: 'c', type: 'function', function: { name: s.call, arguments: JSON.stringify(s.args) } }] });
        chunk({}, s.call ? 'tool_calls' : 'stop');
        res.end('data: [DONE]\n\n');
      });
    });
    await new Promise((r) => this.server.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${this.server.address().port}/v1`;
  }
  close() {
    this.server.closeAllConnections?.();
    return new Promise((r) => this.server.close(r));
  }
}

const model = new Model();
const wire = new Wire();
const pushed = [];
let pushResult = 'sent';
let clock = 0;
let config;
let host;
let dir;
const windows = [];
const sessions = [];
let windowOk = true;
const openWindow = (cmd, title, cwd) => {
  windows.push({ cmd, title, cwd });
  if (!windowOk) return { ok: false, how: 'no terminal found' };
  const at = (f) => (cmd.argv.includes(f) ? cmd.argv[cmd.argv.indexOf(f) + 1] : undefined);
  process.env.CODING_SPAWN = cmd.env.CODING_SPAWN;
  sessions.push(Session.create({ cwd, name: at('--name'), resume: at('--resume'), model: at('--model'), ui: { onEvent() {}, requestPermission: (_r, sig) => new Promise((r) => sig.addEventListener('abort', () => r({ action: 'deny' }))) } }));
  return { ok: true, how: 'test window' };
};

before(async () => {
  const baseUrl = await model.listen();
  writeFileSync(join(process.env.CODING_HOME, 'settings.json'), JSON.stringify({ providers: { p: { format: 'chat', baseUrl, apiKey: 'k' } }, groups: { G: { provider: 'p', models: { m: { id: 'm-1', name: 'One' }, n: { id: 'n-1', name: 'Two' } } } }, model: 'G/m', titles: { enabled: false } }));
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'remote-')));
  mkdirSync(join(dir, 'sub'));
  mkdirSync(join(dir, '.hidden'));
  config = await store.newRemote({ site: SITE, relayKey: 'r'.repeat(64), ips: '*', name: 'Mac' });
  store.saveRemote(config);
  host = new RemoteHost(config, { version: 'test', uplink: wire.uplink, openWindow, now: () => Date.now() + clock, push: async (_c, sub, n) => (pushed.push({ to: sub.endpoint, ...n }), pushResult) });
  await host.start();
});
after(async () => {
  host.stop();
  for (const s of sessions) await (await s).close();
  await model.close();
});

describe('linking', () => {
  test('a link works once; its device comes back with its own key and Face ID', async () => {
    const { url } = await store.openLink(config, 'link');
    assert.ok(url.startsWith(`${SITE}#p=`));
    const p = await new Phone('iPhone').connect({ link: url });
    assert.equal(p.last.t, 'locked');
    await p.sendLink();
    await until(() => p.last.t === 'ready', 'the link');
    assert.equal(p.last.host.name, 'Mac');
    const second = await new Phone('Thief').connect({ link: url });
    assert.equal(second.ended, 'unknown-link');
    p.leave();
    await p.connect();
    assert.deepEqual([p.last.t, p.last.why], ['locked', undefined]);
    await p.unlock();
    assert.equal(p.last.t, 'ready');
    p.leave();
    assert.deepEqual(store.listDevices().map((d) => d.name), ['iPhone']);
  });

  test('two devices of one name are told apart', async () => {
    const p = await new Phone('iPhone').pair();
    assert.equal(p.last.device.name, 'iPhone 2');
    await p.req('revoke', { id: p.last.device.id });
    await until(() => p.closed, 'the end');
  });

  test('a link that ran out, or whose secret is wrong, does not open', async () => {
    const { url } = await store.openLink(config, 'link');
    const real = parseLink(url);
    // Knows the id of the link (the relay sees it), but not the secret.
    const folder = join(process.env.CODING_HOME, 'remote', 'links');
    const change = (o) => readdirSync(folder).forEach((n) => writeFileSync(join(folder, n), JSON.stringify({ ...JSON.parse(readFileSync(join(folder, n), 'utf8')), ...o })));
    change({ secret: toB64u(random(16)) });
    for (let i = 0; i < 10; i++) assert.equal((await new Phone('x').connect({ link: url })).ended, 'bad-handshake');
    assert.equal((await new Phone('x').connect({ link: url })).ended, 'unknown-link', 'closed after ten wrong tries');
    assert.ok(real);
    const { url: late } = await store.openLink(config, 'link');
    change({ expires: Date.now() - 1 });
    assert.equal((await new Phone('x').connect({ link: late })).ended, 'unknown-link');
  });

  test('linking needs a passkey made here, now, with Face ID', async () => {
    const bad = async (over, why) => {
      const p = await new Phone('x').connect({ link: (await store.openLink(config, 'link')).url });
      await p.sendLink(await over(p));
      await until(() => p.last.why || p.last.t === 'ready', 'an answer');
      assert.match(p.last.why ?? 'linked', why);
      await until(() => p.closed, 'the end');
    };
    const made = async (p, o = {}) => ({ created: { clientDataJSON: toB64u(await p.clientData('webauthn.create', o.bindings ?? [p.conn.binding], o.origin)), authenticatorData: toB64u(p.authData(o.flags, o.host)) } });
    await bad((p) => made(p, { origin: 'https://evil.example' }), /another site/);
    await bad((p) => made(p, { host: 'evil.example' }), /another site/);
    await bad((p) => made(p, { bindings: [random(32)] }), /another connection/);
    await bad((p) => made(p, { flags: 1 }), /Face ID/);
    await bad(() => ({ created: undefined }), /Incomplete/);
    await bad(() => ({ passkey: toB64u(random(40)) }), /./);
    assert.equal(store.listDevices().length, 1);
  });

  test('the recovery code: works once, and tells the other devices', async () => {
    const { code } = await store.openLink(config, 'recovery');
    await store.openLink(config, 'link');
    assert.ok(store.hasRecovery(), 'a QR code does not replace it');
    const [d] = store.listDevices();
    store.updateDevice(d.id, { push: { endpoint: 'https://push.example/1', p256dh: 'a', auth: 'b' } });
    const p = await new Phone('New phone').connect({ link: code });
    await p.sendLink();
    await until(() => p.last.t === 'ready', 'the link');
    await until(() => pushed.length === 2, 'the notifications');
    assert.deepEqual(pushed.map((n) => n.title), ['Recovery code used', 'New device linked']);
    assert.ok(!store.hasRecovery());
    assert.equal((await new Phone('x').connect({ link: code })).ended, 'unknown-link');
    await p.req('revoke', { id: p.last.device.id });
    store.updateDevice(d.id, { push: undefined });
    pushed.length = 0;
  });

  test('keys and devices are readable by the user only', () => {
    const r = join(process.env.CODING_HOME, 'remote');
    const [d] = store.listDevices();
    const files = ['config.json', join('devices', `${d.id}.json`), join('state', `${d.id}.json`), 'log.jsonl', 'status.json'].map((f) => join(r, f));
    if (WIN) closed([r, ...files]);
    else {
      assert.equal(statSync(r).mode & 0o777, 0o700);
      for (const f of files) assert.equal(statSync(f).mode & 0o777, 0o600, f);
    }
    assert.equal(store.readStatus().connected, true);
    assert.ok(!readFileSync(join(r, 'log.jsonl'), 'utf8').includes(config.relayKey));
  });
});

describe('without Face ID', () => {
  let p;
  before(async () => (p = await new Phone('Locked').pair()));
  after(() => p.leave());

  test('requests get no answer, and nothing about sessions is sent', async () => {
    p.leave();
    await p.connect();
    let answered = false;
    p.conn.request('chats', {}).then(() => (answered = true), () => {});
    p.conn.request('open', { cwd: dir, text: 'rm -rf' }).then(() => (answered = true), () => {});
    p.conn.send({ t: 'active', visible: true });
    p.conn.send(null);
    p.conn.send({ t: 'req', id: 'x' });
    await sleep(200);
    assert.equal(answered, false);
    assert.deepEqual(p.log.map((m) => m.t), ['locked']);
    assert.equal(windows.length, 0);
    assert.ok(!JSON.stringify(p.log).includes(dir));
  });

  test('a signature by another passkey, for another connection or site, or without Face ID is refused', async () => {
    const other = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    for (const [o, why] of [[{ passkey: other }, /signature is wrong/], [{ bindings: [random(32)] }, /another connection/], [{ flags: 1 }, /Face ID/], [{ origin: 'https://evil.example' }, /another site/]]) {
      await p.connect();
      await p.unlock(o);
      assert.match(p.last.why, why);
      p.leave();
    }
    await p.connect();
    const old = await p.assertion();
    p.leave();
    await p.connect();
    p.conn.send({ t: 'unlock', assertion: old });
    await until(() => p.last.why, 'the refusal');
    assert.match(p.last.why, /another connection/, 'a signature from an earlier connection');
  });

  test('five wrong tries end the connection', async () => {
    await p.connect();
    for (let i = 0; i < 5; i++) p.conn.send({ t: 'resume', ticket: 'guess' });
    await until(() => p.closed, 'the end');
  });

  test('frames of an unlocked connection sent again on another do nothing', async () => {
    await p.connect();
    wire.sent.length = 0;
    await p.unlock();
    await p.req('chats');
    const frames = wire.sent.slice();
    p.leave();
    const got = [];
    const port = wire.open({ receive: (f) => got.push(f), closedByHost: () => got.push('closed') });
    for (const f of frames) port.send(f);
    await until(() => got.includes('closed'), 'the end');
    await p.connect();
    const first = wire.sent.at(-1);
    p.leave();
    got.length = 0;
    const again = wire.open({ receive: (f) => got.push(f), closedByHost: () => got.push('closed') });
    again.send(first);
    await until(() => got.length, 'an answer');
    again.send(frames[0]);
    await until(() => got.includes('closed'), 'the end');
  });

  test('a device nobody linked, and a linked id with another key', async () => {
    const stranger = new Phone('x');
    stranger.link = p.link;
    assert.equal((await stranger.connect()).ended, 'unknown-device');
  });

  test('garbage ends the connection', async () => {
    for (const f of [new Uint8Array(0), Uint8Array.of(9), random(200), concat(Uint8Array.of(1, 1), random(80)), concat(Uint8Array.of(1, 99), random(80))]) {
      const got = [];
      wire.open({ receive() {}, closedByHost: () => got.push('closed') }).send(f);
      await until(() => got.length, 'the end');
    }
  });

  test('a short break needs no Face ID, a long one does; at the latest after twelve hours', async () => {
    await p.connect();
    await p.unlock();
    const t = p.ticket;
    const resume = async (ticket = t) => {
      p.leave();
      await p.connect();
      p.conn.send({ t: 'resume', ticket });
      await until(() => p.log.length > 1 || p.closed, 'an answer');
      return p.last.t;
    };
    try {
      clock += 14 * 60_000;
      assert.equal(await resume(), 'ready');
      clock += 14 * 60_000;
      assert.equal(await resume(), 'ready', 'each use counts');
      clock += 16 * 60_000;
      host.check();
      await until(() => p.closed, 'the lock');
      assert.equal(p.last.why, 'idle');
      assert.equal(await resume(), 'locked');
      const other = await new Phone('Other').pair();
      assert.equal(await resume(other.ticket), 'locked', 'a ticket of another device');
      await other.req('revoke', { id: other.last.device?.id ?? other.log.find((m) => m.t === 'ready').device.id });
    } finally {
      clock = 0;
    }
    let now = 0;
    const tickets = new Tickets(() => ({ idleMinutes: 15, maxHours: 12 }), () => now);
    const x = tickets.issue('d');
    for (let i = 0; i < 71; i++) {
      now += 10 * 60_000;
      tickets.use(x);
      assert.ok(tickets.valid(x, 'd'));
    }
    now += 11 * 60_000;
    assert.ok(!tickets.valid(x, 'd'), 'used all the time, but twelve hours old');
  });

  test('a removed device is cut off at once and cannot come back', async () => {
    const lost = await new Phone('Lost').pair();
    const boss = await new Phone('Boss').pair();
    const list = await boss.req('devices');
    assert.equal(list.find((d) => d.me).name, 'Boss');
    await boss.req('revoke', { id: list.find((d) => d.name === 'Lost').id });
    await until(() => lost.closed, 'the end');
    assert.equal((await lost.connect()).ended, 'unknown-device');
    // Removed with the command on the computer: the background process notices by itself.
    store.removeDevice(list.find((d) => d.me).id);
    host.check();
    await until(() => boss.closed, 'the end');
  });
});

describe('at work', () => {
  let p;
  let sid;
  before(async () => (p = await new Phone('Work').pair()));
  after(() => p.leave());
  const m = () => p.mirrors[sid];

  test('a new session opens in a window on the computer and gets the first message', async () => {
    model.script.push({ text: 'Hello from the Mac.' });
    ({ sid } = await p.req('open', { cwd: dir, name: 'Из телефона', model: 'G/n', text: 'hello' }));
    const w = windows.at(-1);
    assert.deepEqual([w.cwd, w.title], [dir, 'Из телефона']);
    await p.req('watch', { sid });
    await until(() => m()?.items.some((x) => x.k === 'turn'), 'the answer');
    assert.deepEqual(m().items.map((x) => [x.k, x.text]).slice(0, 2), [['user', 'hello'], ['assistant', 'Hello from the Mac.']]);
    assert.equal(m().state.title, 'Из телефона');
    assert.equal(m().state.model.ref, 'G/n');
    const s = await until(() => p.log.findLast((x) => x.t === 'sessions')?.sessions.find((x) => x.sid === sid && !x.busy), 'the list');
    assert.deepEqual([s.title, s.control, s.cwd, s.asks], ['Из телефона', true, dir, []]);
  });

  test('a watched session streams; one that is not watched does not', async () => {
    const other = await new Phone('Quiet').pair();
    let open;
    model.script.push({ gate: new Promise((r) => (open = r)), text: 'Streamed.' });
    assert.deepEqual(await p.s(sid, 'submit', { text: 'more' }), { queued: false });
    await until(() => m().state.busy, 'the turn');
    open();
    await until(() => m().items.findLast((x) => x.k === 'assistant')?.text === 'Streamed.', 'the words');
    await until(() => !m().state.busy, 'the end');
    assert.ok(!other.log.some((x) => x.t === 's'));
    const n = p.log.filter((x) => x.t === 's').length;
    await p.req('unwatch', { sid });
    await p.s(sid, 'rename', { title: 'Из телефона 2' });
    await until(() => p.log.findLast((x) => x.t === 'sessions').sessions.find((x) => x.sid === sid).title === 'Из телефона 2', 'the new title');
    assert.equal(p.log.filter((x) => x.t === 's').length, n);
    await p.req('watch', { sid });
    await other.req('revoke', { id: other.log.find((x) => x.t === 'ready').device.id });
  });

  test('a permission is asked and given from the phone', async () => {
    await p.s(sid, 'mode', { mode: 'ask' });
    model.script.push({ call: 'Bash', args: { command: 'touch phone.txt', description: 'Make a file' } }, { text: 'Made it.' });
    await p.s(sid, 'submit', { text: 'make a file' });
    const ask = await until(() => m().state.asks[0], 'the question');
    await until(() => p.log.findLast((x) => x.t === 'sessions').sessions.find((x) => x.sid === sid).asks[0] === 'permission', 'the list to show it');
    assert.ok(!existsSync(join(dir, 'phone.txt')));
    await p.s(sid, 'answer', { id: ask.id, value: { action: 'allow' } });
    await until(() => !m().state.busy, 'the end');
    assert.ok(existsSync(join(dir, 'phone.txt')));
    await p.s(sid, 'mode', { mode: 'auto' });
  });

  test('notifications: when the agent asks or has finished and nobody looks; a phone that no longer takes them is dropped', async () => {
    const sub = { endpoint: 'https://push.example/p', p256dh: toB64u(random(65)), auth: toB64u(random(16)) };
    await assert.rejects(p.req('push', { subscription: { ...sub, endpoint: 'http://x' } }), /Bad subscription/);
    await assert.rejects(p.req('testPush'), /are off/);
    await p.req('push', { subscription: sub });
    await p.req('testPush');
    assert.equal(pushed.pop().title, 'Notifications work');
    await p.s(sid, 'mode', { mode: 'ask' });
    const ask = async () => {
      model.script.push({ call: 'Bash', args: { command: 'touch one', description: 'Say one' } }, { text: 'ok' });
      await p.s(sid, 'submit', { text: 'x' });
      const a = await until(() => m().state.asks[0], 'the question');
      await sleep(50);
      await p.s(sid, 'answer', { id: a.id, value: { action: 'allow' } });
      await until(() => !m().state.busy, 'the end');
    };
    p.conn.send({ t: 'active', visible: true, sid });
    await sleep(30);
    await ask();
    assert.deepEqual(pushed, [], 'it is on the screen');
    p.conn.send({ t: 'active', visible: false, sid });
    await sleep(30);
    await ask();
    assert.deepEqual(pushed.map((n) => [n.title, n.body, n.sid]), [['Из телефона 2', 'Needs your permission: Say one: touch one', sid]]);
    pushed.length = 0;
    await p.s(sid, 'mode', { mode: 'auto' });
    host.attention({ kind: 'done', sid, title: 'T', text: '**All** `done`', ms: 60_000 });
    host.attention({ kind: 'done', sid, title: 'T', text: 'quick', ms: 2000 });
    host.attention({ kind: 'failed', sid, title: 'New chat', text: 'No credit', ms: 10 });
    assert.deepEqual(pushed.map((n) => [n.title, n.body]), [['T', 'Finished: All done'], ['coding on Mac', 'Stopped with an error: No credit']]);
    pushResult = 'gone';
    await assert.rejects(p.req('testPush'), /no longer accepts/);
    pushResult = 'sent';
    assert.equal((await p.req('devices')).find((d) => d.me).notify, false);
  });

  test('saved chats: search, read, open again; an open one is not opened twice', async () => {
    const chatId = m().state.chatId;
    let r = await p.req('chats', { q: 'телефона' });
    assert.deepEqual([r.total, r.chats[0].id, r.chats[0].sid], [1, chatId, sid]);
    assert.equal((await p.req('chats', { q: 'nothing like this' })).total, 0);
    const n = windows.length;
    assert.deepEqual(await p.req('open', { chat: chatId }), { sid });
    assert.equal(windows.length, n);
    const old = await sessions.at(-1);
    await old.close();
    await until(() => p.log.some((x) => x.t === 'gone' && x.sid === sid), 'the goodbye');
    await assert.rejects(p.s(sid, 'submit', { text: 'x' }), /has closed/);
    await assert.rejects(p.req('watch', { sid }), /has closed/);
    r = await p.req('chat', { id: chatId, limit: 2 });
    assert.equal(r.items.length, 2);
    const first = await p.req('chat', { id: chatId, before: 2 });
    assert.deepEqual([first.start, first.items[0].text, first.sid], [0, 'hello', undefined]);
    const tool = (await p.req('chat', { id: chatId })).items.find((x) => x.k === 'tool');
    assert.equal((await p.req('chatDetail', { id: chatId, item: tool.id })).input.command, 'touch phone.txt');
    const again = await p.req('open', { chat: chatId });
    assert.notEqual(again.sid, sid);
    sid = again.sid;
    await p.req('watch', { sid });
    assert.equal(m().state.chatId, chatId);
    assert.equal(m().items[0].text, 'hello');
  });

  test('folders and models to choose from', async () => {
    const f = await p.req('folders');
    assert.deepEqual([f.home, f.recent[0]], [homedir(), dir]);
    assert.deepEqual(await p.req('browse', { path: dir }), { path: dir, parent: join(dir, '..'), folders: ['sub'] });
    const { models, current, effort } = await p.req('models');
    assert.deepEqual([models.map((x) => x.name), typeof effort], [['One', 'Two'], 'string']);
    // What a session was opened with last is offered for the next one, and an unknown one changes nothing.
    const other = models.find((x) => x.ref !== current).ref;
    const made = await p.req('open', { cwd: dir, model: other });
    assert.equal((await p.req('models')).current, other);
    await assert.rejects(p.req('open', { cwd: dir, model: 'G/none' }), /Unknown model/);
    assert.equal((await p.req('models')).current, other);
    await p.req('watch', { sid: made.sid });
    await p.s(made.sid, 'model', { ref: current });
    assert.equal((await p.req('models')).current, current);
    await (await sessions.at(-1)).close();
    const root = parse(dir).root;
    const top = await p.req('browse', { path: root });
    assert.deepEqual([top.path, top.parent, Array.isArray(top.drives)], [root, undefined, WIN]);
    if (WIN) assert.ok(top.drives.every((d) => /^[A-Z]:\\$/.test(d) && d !== root.toUpperCase()) && !top.folders.some((f) => f.startsWith('$')), JSON.stringify(top.drives));
  });

  test('a saved chat is deleted for good, and nothing else; one that is open is not', async () => {
    model.script.push({ text: 'Soon gone.' });
    const made = await p.req('open', { cwd: dir, name: 'На выброс', text: 'delete me later' });
    const chat = await until(() => p.log.findLast((x) => x.t === 'sessions')?.sessions.find((x) => x.sid === made.sid && !x.busy)?.chatId, 'its chat');
    const folder = (id) => join(process.env.CODING_HOME, 'chats', id);
    await until(() => existsSync(join(folder(chat), 'meta.json')), 'the chat on the disk');
    await assert.rejects(p.req('delete', { chat }), /is open on the computer/);
    await (await sessions.at(-1)).close();
    await until(() => !p.log.findLast((x) => x.t === 'sessions').sessions.some((x) => x.sid === made.sid), 'the list without it');
    const all = readdirSync(join(process.env.CODING_HOME, 'chats')).sort();
    for (const bad of ['', '.', '..', '../remote', `../chats/${chat}`, `${chat}/`, 'nothing', chat.toUpperCase()]) await assert.rejects(p.req('delete', { chat: bad }), /no longer exists|Bad|Which|missing/i, bad);
    assert.deepEqual(readdirSync(join(process.env.CODING_HOME, 'chats')).sort(), all);
    assert.ok(existsSync(join(process.env.CODING_HOME, 'remote', 'config.json')));
    assert.equal((await p.req('chat', { id: chat })).title, 'На выброс');
    assert.equal(await p.req('delete', { chat }), null);
    assert.deepEqual(readdirSync(join(process.env.CODING_HOME, 'chats')).sort(), all.filter((x) => x !== chat));
    await assert.rejects(p.req('chat', { id: chat }), /no longer exists/);
    await assert.rejects(p.req('delete', { chat }), /no longer exists/);
    await assert.rejects(p.req('open', { chat }), /no longer exists/);
    assert.equal((await p.req('chats', { q: 'выброс' })).total, 0);
    assert.match(store.readLog().at(-1)?.what ?? JSON.stringify(store.readLog().at(-1)), /Deleted the chat "На выброс"/);
  });

  test('what cannot be done says why', async () => {
    const n = windows.length;
    await assert.rejects(p.req('open', { cwd: join(dir, 'none') }), /There is no folder/);
    await assert.rejects(p.req('open', { cwd: 'relative' }), /There is no folder/);
    await assert.rejects(p.req('open', { cwd: dir, model: 'G/zzz' }), /Unknown model/);
    await assert.rejects(p.req('open', { chat: '../../settings' }), /no longer exists/);
    await assert.rejects(p.req('chat', { id: '../remote' }), /no longer exists/);
    await assert.rejects(p.req('browse', { path: join(dir, 'none') }), /There is no folder/);
    await assert.rejects(p.req('constructor'), /Unknown request/);
    await assert.rejects(p.s(sid, 'constructor'), /Unknown request/);
    await assert.rejects(p.s('nobody', 'submit', { text: 'x' }), /has closed/);
    assert.equal(windows.length, n);
    windowOk = false;
    await assert.rejects(p.req('open', { cwd: dir }), /No terminal window could be opened \(no terminal found\)/);
    windowOk = true;
  });

  test('dictation: the text goes to the phone that talks, and to no other; it ends with its connection', async () => {
    const speech = new MockServer();
    await speech.listen();
    process.env.CODING_ELEVENLABS_BASE = speech.base;
    process.env.ELEVENLABS_API_KEY = KEY;
    try {
      const other = await new Phone('Listener').pair();
      const pcm = Buffer.alloc(200 * 32, 7).toString('base64');
      const { id } = await p.req('voiceStart', { live: true });
      for (let i = 0; i < 4; i++) {
        await p.req('voiceAudio', { id, pcm });
        await sleep(30);
      }
      await until(() => p.log.some((x) => x.t === 'voice' && x.id === id && x.text === 'hello'), 'the first word');
      for (const m of ['voiceAudio', 'voiceStop']) await assert.rejects(other.req(m, { id, pcm }), /This dictation is over/);
      await other.req('voiceCancel', { id });
      assert.deepEqual(await p.req('voiceStop', { id }), { text: 'hello world' });
      await assert.rejects(p.req('voiceStop', { id }), /This dictation is over/);
      assert.ok(!other.log.some((x) => x.t === 'voice'));
      assert.ok(!JSON.stringify(p.log).includes(KEY), 'the key stays on the computer');

      const again = await other.req('voiceStart', { live: true });
      await other.req('voiceAudio', { id: again.id, pcm });
      await until(() => speech.sessions.length === 2, 'the second one');
      other.leave();
      await until(() => speech.sessions[1].closed, 'its end');
      assert.equal(speech.batch.length, 0);
    } finally {
      delete process.env.ELEVENLABS_API_KEY;
      delete process.env.CODING_ELEVENLABS_BASE;
      await speech.close();
    }
    await assert.rejects(p.req('voiceStart', { live: true }), /Voice input is not set up on/);
  });

  test('a link for another device, made on the phone', async () => {
    const l = await p.req('link');
    assert.ok(l.expires > Date.now());
    const laptop = await new Phone('Laptop').connect({ link: l.url });
    await laptop.sendLink();
    await until(() => laptop.last.t === 'ready', 'the link');
    await laptop.req('revoke', { id: laptop.last.device.id });
  });

  test('one Face ID opens several computers', async () => {
    p.leave();
    await p.connect();
    await p.unlock({ bindings: [random(32), p.conn.binding, random(32)] });
    assert.equal(p.last.t, 'ready');
  });
});

describe('what a removed or locked device might still try', () => {
  const idOf = (p) => p.log.find((m) => m.t === 'ready').device.id;

  test('a link it made before it was removed no longer opens, nor does a connection opened with it', async () => {
    const lost = await new Phone('Lost').pair();
    const { url } = await lost.req('link');
    store.removeDevice(idOf(lost));
    host.check();
    await until(() => lost.closed, 'the end');
    assert.equal((await new Phone('Thief').connect({ link: url })).ended, 'unknown-link');

    const again = await new Phone('Lost 2').pair();
    const half = await new Phone('Thief').connect({ link: (await again.req('link')).url });
    assert.equal(half.last.t, 'locked', 'connected before the removal');
    store.removeDevice(idOf(again));
    await half.sendLink();
    await until(() => half.closed || half.last.t === 'ready', 'the end');
    assert.notEqual(half.last.t, 'ready');
    assert.ok(!store.listDevices().some((d) => d.name === 'Thief'));
  });

  test('its last requests do not bring it back, whatever is written at the same moment', async () => {
    const { spawn } = await import('node:child_process');
    const url = new URL('../build-test/remote/store.js', import.meta.url).href;
    for (let round = 0; round < 4; round++) {
      const p = await new Phone(`Busy ${round}`).pair();
      const id = idOf(p);
      // The command, in its own process, against a device that makes the background process write all the time.
      const cli = spawn(process.execPath, ['--input-type=module', '-e', `const s = await import(${JSON.stringify(url)}); await new Promise((r) => setTimeout(r, 30)); s.removeDevice(${JSON.stringify(id)});`], { env: process.env, stdio: 'inherit' });
      let done = false;
      cli.on('exit', () => (done = true));
      while (!done) {
        for (let i = 0; i < 40; i++) p.conn.send({ t: 'req', id: 100 + i, m: 'push', p: { subscription: null } });
        await sleep(1);
      }
      await sleep(30);
      assert.ok(!store.listDevices().some((d) => d.id === id), `round ${round}`);
      host.check();
      await until(() => p.closed, 'the end');
    }
  });

  test('a signature is not good again once the device was locked', async () => {
    const p = await new Phone('Idle').pair();
    p.leave();
    await p.connect();
    const assertion = await p.assertion();
    p.conn.send({ t: 'unlock', assertion });
    await until(() => p.last.t === 'ready', 'the unlock');
    const before = p.log.filter((m) => m.t === 'ready').length;
    clock += 16 * 60_000;
    try {
      host.check();
      for (let i = 0; i < 20 && !p.closed; i++) {
        p.conn.send({ t: 'unlock', assertion });
        await sleep(20);
      }
      await until(() => p.closed, 'the end');
      assert.equal(p.log.filter((m) => m.t === 'ready').length, before);
    } finally {
      clock = 0;
    }
    store.removeDevice(store.listDevices().find((d) => d.name === 'Idle').id);
  });

  test('an expired ticket answers nothing, also before the next check', async () => {
    const p = await new Phone('Late').pair();
    clock += 13 * 3600_000;
    try {
      let answered = false;
      p.conn.request('link', {}).then(() => (answered = true), () => {});
      await until(() => p.closed, 'the end');
      assert.equal(answered, false);
    } finally {
      clock = 0;
    }
    store.removeDevice(idOf(p));
  });

  test('names: no invisible characters, and none that differ only in case', async () => {
    const a = await new Phone('Tablet').pair();
    const link = async (name) => {
      const p = await new Phone(name).connect({ link: (await store.openLink(config, 'link')).url });
      await p.sendLink();
      await until(() => p.last.t === 'ready', 'the link');
      return p;
    };
    const b = await link('tab\u200blet');
    const c = await link('\u202eTABLET\x1b[2J');
    assert.deepEqual([b.last.device.name, c.last.device.name], ['tablet 2', 'TABLET[2J']);
    for (const p of [a, b, c]) store.removeDevice(idOf(p));
    host.check();
  });

  test('empty pieces of a message count towards its size', async () => {
    const { Handshake } = await import('../build-test/remote/noise.js');
    const { SecureChannel } = await import('../build-test/remote/channel.js');
    const [x, y] = [await generateKeyPair(), await generateKeyPair()];
    const A = await Handshake.create({ pattern: 'KK', initiator: true, prologue: random(1), s: x, rs: y.publicKey });
    const B = await Handshake.create({ pattern: 'KK', initiator: false, prologue: A.o.prologue, s: y, rs: x.publicKey });
    await B.read(await A.write());
    await A.read(await B.write());
    const [ea, eb] = [await A.finish(), await B.finish()];
    let failed = '';
    const ch = new SecureChannel(eb, { transmit() {}, onMessage() {}, onFail: (e) => (failed = e.message), limit: () => 100 });
    for (let i = 0; i < 120; i++) ch.receive(await ea.send.encrypt(Uint8Array.of(0)));
    await sleep(30);
    assert.equal(failed, 'Message too long.');
  });

  test('a folder or title cannot type into the terminal', async () => {
    const { mkdirSync: mk } = await import('node:fs');
    const w = await import('../build-test/agent/windows.js');
    assert.equal(w.openSessionWindow({ argv: ['coding'], env: {} }, 't', '/tmp/a\x03\nid', 'terminal').ok, false);
    assert.equal(w.openSessionWindow({ argv: ['coding', '--name', 'a\x03\nid'], env: {} }, 't', '/tmp', 'terminal').ok, false);
    assert.equal(w.runInTerminalTab('/dev/ttys999', ['coding', 'a\nid'], '/tmp'), 'none');
    assert.ok(w.sessionArgv({ spawn: 'x', name: 'a\x03\nid\u001b' }).argv.includes('a id'));
    if (WIN) return;
    const odd = join(dir, 'odd\x03\nname');
    mk(odd);
    const p = await new Phone('Odd').pair();
    await assert.rejects(p.req('open', { cwd: odd }), /control characters/);
    await p.req('revoke', { id: idOf(p) });
  });
});

describe('a computer without a screen', { skip: WIN && 'Unix only' }, () => {
  test('a session opens in tmux, outside of the background process, and says so when there is no tmux', async () => {
    const w = await import('../build-test/agent/windows.js');
    assert.equal(w.noScreen({}, 'linux'), true);
    assert.equal(w.noScreen({ DISPLAY: ':0' }, 'linux'), false);
    assert.equal(w.noScreen({ WAYLAND_DISPLAY: 'wayland-0' }, 'linux'), false);
    assert.equal(w.noScreen({}, 'darwin'), false);
    const bin = mkdtempSync(join(tmpdir(), 'coding-tmux-')), told = join(bin, 'told');
    const script = (name, body) => writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    // An xterm is installed on many servers too; it would end at once.
    script('xterm', `echo xterm >> '${told}'`);
    script('which', `[ -x '${bin}'/"$1" ]`);
    const old = { platform: process.platform, env: { ...process.env } };
    Object.defineProperty(process, 'platform', { value: 'linux' });
    for (const k of ['DISPLAY', 'WAYLAND_DISPLAY', 'TMUX', 'TERM_PROGRAM', 'KITTY_WINDOW_ID']) delete process.env[k];
    process.env.PATH = `${bin}:/bin`;
    try {
      const open = () => w.openSessionWindow({ argv: ['env', 'A=1', 'coding', '--name', "it's: me"], env: { A: '1' } }, "it's: v1.2", '/tmp', 'auto');
      const none = open();
      assert.equal(none.ok, false);
      assert.match(none.how, /no screen, and tmux is not installed/);
      script('tmux', `for a in "$@"; do echo "[$a]" >> '${told}'; done`);
      assert.deepEqual(open(), { ok: true, how: 'tmux session' });
      const plain = readFileSync(told, 'utf8');
      assert.match(plain, /^\[new-session\]\n\[-d\]\n\[-s\]\n\[it's-v1-2-[0-9a-f]{4}\]\n/);
      assert.ok(plain.includes(`[-c]\n[/tmp]\n['env' 'A=1' 'coding' '--name' 'it'\\''s: me']\n`), plain);
      script('systemd-run', `echo "scope $*" > '${told}'`);
      assert.equal(open().ok, true);
      assert.match(readFileSync(told, 'utf8'), /^scope --user --scope --quiet --collect tmux new-session -d /);
    } finally {
      Object.defineProperty(process, 'platform', { value: old.platform });
      process.env = old.env;
      rmSync(bin, { recursive: true, force: true });
    }
  });
});

describe('notifications on the wire', () => {
  test('the encryption matches the example of RFC 8291', () => {
    const e = createECDH('prime256v1');
    e.setPrivateKey(Buffer.from('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', 'base64url'));
    const out = encryptPush({ p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' }, 'When I grow up, I want to be a watermelon', Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url'), e);
    assert.equal(out.toString('base64url'), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
  });

  test('the request is signed for its push service', () => {
    const h = vapidHeader(config.push, 'https://web.push.apple.com/abc', ORIGIN, 1_000_000);
    const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(h);
    const [head, body, sig] = jwt.split('.');
    assert.deepEqual(JSON.parse(Buffer.from(body, 'base64url')), { aud: 'https://web.push.apple.com', exp: 1000 + 43_200, sub: ORIGIN });
    const raw = fromB64u(k);
    const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: toB64u(raw.slice(1, 33)), y: toB64u(raw.slice(33)) }, format: 'jwk' });
    assert.ok(verify('sha256', Buffer.from(`${head}.${body}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
    assert.equal(validSubscription({ endpoint: 'https://x', p256dh: 'AA', auth: 'AA' }), null);
  });
});
