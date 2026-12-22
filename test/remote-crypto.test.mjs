// Remote control, the protected layer: the Noise handshakes against the published vectors, messages over them,
// the link in the QR code, and the passkey check.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { Handshake, generateKeyPair, importKeyPair, exportPrivate } from '../build-test/remote/noise.js';
import { SecureChannel } from '../build-test/remote/channel.js';
import { concat, equal, fromB64u, random, toB64u, utf8 } from '../build-test/remote/bytes.js';
import { encodeLink, parseLink, linkKeys, firstFrame, parseFirstFrame, prologue, unlockChallenge, challengeCovers } from '../build-test/remote/link.js';
import { passkeyKey, verifyAssertion } from '../build-test/remote/passkey.js';

const hex = (s) => new Uint8Array(Buffer.from(s, 'hex'));
const str = (b) => Buffer.from(b).toString('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** The public key of raw private bytes, from Node's own X25519. */
async function pair(raw) {
  const { createPrivateKey, createPublicKey } = await import('node:crypto');
  const k = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), raw]), format: 'der', type: 'pkcs8' });
  return importKeyPair(raw, new Uint8Array(createPublicKey(k).export({ format: 'der', type: 'spki' }).subarray(-32)));
}

describe('Noise', () => {
  const vectors = JSON.parse(readFileSync(new URL('./fixtures/noise-vectors.json', import.meta.url), 'utf8'));
  for (const v of vectors) {
    test(`${v.protocol_name} (${v.source})`, async () => {
      const pattern = v.protocol_name.split('_')[1];
      const [is, rs, ie, re] = await Promise.all([v.init_static, v.resp_static, v.init_ephemeral, v.resp_ephemeral].map((x) => pair(hex(x))));
      const psk = pattern === 'IKpsk1' ? hex(v.init_psks[0]) : undefined;
      const a = await Handshake.create({ pattern, initiator: true, prologue: hex(v.init_prologue), s: is, rs: rs.publicKey, psk, e: ie });
      const b = await Handshake.create({ pattern, initiator: false, prologue: hex(v.resp_prologue), s: rs, rs: pattern === 'KK' ? is.publicKey : undefined, psk, e: re });
      const [m1, m2, ...rest] = v.messages;
      for (const [from, to, m] of [[a, b, m1], [b, a, m2]]) {
        const c = await from.write(hex(m.payload));
        assert.equal(str(c), m.ciphertext);
        assert.equal(str(await to.read(c)), m.payload);
      }
      const [A, B] = [await a.finish(), await b.finish()];
      if (v.handshake_hash) assert.equal(str(A.binding), v.handshake_hash);
      assert.ok(equal(A.binding, B.binding));
      assert.ok(equal(B.remote, is.publicKey) && equal(A.remote, rs.publicKey));
      assert.ok(rest.length >= 2);
      for (const [i, m] of rest.entries()) {
        const [from, to] = i % 2 === 0 ? [A, B] : [B, A];
        const c = await from.send.encrypt(hex(m.payload));
        assert.equal(str(c), m.ciphertext);
        assert.equal(str(await to.receive.decrypt(c)), m.payload);
      }
    });
  }
  test('both patterns are covered by vectors', () => {
    assert.deepEqual([...new Set(vectors.map((v) => v.protocol_name.split('_')[1]))].sort(), ['IKpsk1', 'KK']);
  });

  const host = random(20);
  const id = random(16);
  async function kk(over = {}) {
    const [p, h] = [over.p ?? (await generateKeyPair()), over.h ?? (await generateKeyPair())];
    const a = await Handshake.create({ pattern: 'KK', initiator: true, prologue: prologue('connect', host, id), s: p, rs: h.publicKey, ...over.a });
    const b = await Handshake.create({ pattern: 'KK', initiator: false, prologue: prologue('connect', host, id), s: h, rs: p.publicKey, ...over.b });
    return { a, b };
  }

  test('a wrong device key, wrong computer key, wrong purpose or changed byte is refused', async () => {
    const other = await generateKeyPair();
    let { a, b } = await kk({ a: { s: other } });
    await assert.rejects(b.read(await a.write()));
    await assert.rejects(b.write(), /out of order/, 'and the handshake is over');
    ({ a, b } = await kk({ a: { rs: other.publicKey } }));
    await assert.rejects(b.read(await a.write()));
    ({ a, b } = await kk({ a: { prologue: prologue('connect', host, random(16)) } }));
    await assert.rejects(b.read(await a.write()));
    ({ a, b } = await kk());
    const m = await a.write();
    m[40] ^= 1;
    await assert.rejects(b.read(m));
    ({ a, b } = await kk());
    await assert.rejects(b.read(new Uint8Array(20)), /too short/);
    ({ a, b } = await kk());
    await assert.rejects(b.read(concat(new Uint8Array(32), new Uint8Array(16))), undefined, 'a public key of zeros');
    ({ a, b } = await kk());
    await assert.rejects(a.finish(), /not finished/);
  });

  test('linking without the secret of the link fails at the first message', async () => {
    const h = await generateKeyPair();
    const p = await generateKeyPair();
    const mk = async (psk, initiator) => Handshake.create({ pattern: 'IKpsk1', initiator, prologue: prologue('link', host, id), s: initiator ? p : h, rs: initiator ? h.publicKey : undefined, psk });
    await assert.rejects((await mk(random(32), false)).read(await (await mk(random(32), true)).write()));
    await assert.rejects(mk(undefined, true), /32-byte secret/);
  });

  test('a key kept on disk is the same key; the page keeps one that cannot be read', async () => {
    const k = await generateKeyPair(true);
    const again = await importKeyPair(await exportPrivate(k), k.publicKey);
    const { a, b } = await kk({ p: k, a: { s: again } });
    await b.read(await a.write());
    await a.read(await b.write());
    assert.ok(equal((await a.finish()).binding, (await b.finish()).binding));
    await assert.rejects(exportPrivate(await generateKeyPair()));
  });

  async function channels(limit = () => 1e9) {
    const { a, b } = await kk();
    await b.read(await a.write());
    await a.read(await b.write());
    const got = [];
    const fails = [];
    const frames = [];
    const A = new SecureChannel(await a.finish(), { transmit: (f) => frames.push(f), onMessage() {}, onFail() {}, limit });
    const B = new SecureChannel(await b.finish(), { transmit() {}, onMessage: (m) => got.push(m), onFail: (e) => fails.push(e.message), limit });
    return { A, B, got, fails, frames };
  }

  test('messages of any size arrive whole and in order', async () => {
    const { A, B, got, fails, frames } = await channels();
    const msgs = [{ n: 1 }, { big: 'я😀'.repeat(60_000) }, '', { n: 3 }];
    for (const m of msgs) A.send(m);
    await sleep(100);
    assert.ok(frames.length > 6 && frames.every((f) => f.length <= 65535));
    for (const f of frames) B.receive(f);
    await sleep(100);
    assert.deepEqual(got, msgs);
    assert.deepEqual(fails, []);
  });

  test('a repeated, missing, swapped or changed frame ends the connection', async () => {
    const tricks = {
      repeated: (f) => [f[0], f[0], f[1]],
      missing: (f) => [f[1]],
      swapped: (f) => [f[1], f[0]],
      changed: (f) => [f[0], f[1].map((x, i) => (i === 3 ? x ^ 1 : x))],
    };
    for (const [name, trick] of Object.entries(tricks)) {
      const { A, B, got, fails, frames } = await channels();
      A.send(1);
      A.send(2);
      await sleep(20);
      for (const f of trick(frames)) B.receive(f);
      B.receive(frames[1]);
      await sleep(20);
      assert.equal(fails.length, 1, name);
      assert.ok(!got.includes(2), name);
    }
  });

  test('a message over the limit is dropped before it is all in memory', async () => {
    const { A, B, got, fails, frames } = await channels(() => 100_000);
    A.send('x'.repeat(500_000));
    await sleep(50);
    for (const f of frames) B.receive(f);
    await sleep(50);
    assert.deepEqual([got, fails], [[], ['Message too long.']]);
  });
});

describe('the link', () => {
  test('comes back from the address, or pasted alone; anything else is not a link', async () => {
    const l = { host: random(20), key: random(32), secret: random(16) };
    const code = encodeLink(l);
    assert.equal(code.length, 92);
    for (const t of [code, ` ${code}\n`, `https://x.workers.dev/#p=${code}`]) assert.deepEqual(parseLink(t), l);
    for (const t of ['', 'hello', code.slice(1), code + 'AAAA', 'https://x.workers.dev/', `https://x.workers.dev/?p=${code}`]) assert.equal(parseLink(t), null, t);
    const k = await linkKeys(l.secret);
    assert.deepEqual([k.psk.length, k.id.length], [32, 16]);
    assert.ok(!equal(k.psk.slice(0, 16), k.id), 'the id says nothing about the key');
  });

  test('the first frame', () => {
    const id = random(16);
    const m = random(80);
    assert.deepEqual(parseFirstFrame(firstFrame('link', id, m)), { kind: 'link', version: 1, id, message: m });
    assert.equal(parseFirstFrame(new Uint8Array(200)), null);
    assert.equal(parseFirstFrame(firstFrame('connect', id, random(10))), null);
    assert.equal(parseFirstFrame(new Uint8Array(0)), null);
  });

  test('base64url', () => {
    for (const n of [0, 1, 2, 3, 100_000]) {
      const b = n > 60_000 ? concat(random(60_000), random(n - 60_000)) : random(n);
      assert.ok(equal(fromB64u(toB64u(b)), b));
    }
    for (const s of ['a', 'ab=', 'a b', 'a+b']) assert.throws(() => fromB64u(s));
  });
});

describe('the passkey', () => {
  const origin = 'https://coding.example.workers.dev';
  const binding = random(32);
  const keys = { ec: generateKeyPairSync('ec', { namedCurve: 'P-256' }), rsa: generateKeyPairSync('rsa', { modulusLength: 2048 }), ed: generateKeyPairSync('ed25519') };
  const spki = (k) => toB64u(k.publicKey.export({ format: 'der', type: 'spki' }));
  async function assertion(k, o = {}) {
    const bindings = o.bindings ?? [random(32), binding];
    const clientData = utf8(JSON.stringify({ type: 'webauthn.get', challenge: toB64u(o.challenge ?? (await unlockChallenge(bindings))), origin, crossOrigin: false, ...o.client }));
    const data = concat(createHash('sha256').update(o.rp ?? 'coding.example.workers.dev').digest(), Uint8Array.of(o.flags ?? 0x1d), new Uint8Array(4));
    const signature = sign(k.asymmetricKeyType === 'ed25519' || k === keys.ed ? null : 'sha256', Buffer.concat([data, createHash('sha256').update(clientData).digest()]), k.privateKey);
    return { credentialId: 'cred', authenticatorData: toB64u(data), clientDataJSON: toB64u(clientData), signature: toB64u(signature), bindings: bindings.map(toB64u) };
  }
  const check = (a, k = keys.ec, over = {}) => verifyAssertion(a, { credentialId: 'cred', publicKey: spki(k), origin, binding, ...over });

  test('a good one passes, for every kind of key; one signature opens several computers', async () => {
    for (const k of Object.values(keys)) await check(await assertion(k), k);
    const other = random(32);
    const a = await assertion(keys.ec, { bindings: [binding, other] });
    await check(a);
    await check(a, keys.ec, { binding: other });
  });

  test('everything that is not this person, here, now, is refused', async () => {
    const bad = [
      [{ bindings: [random(32)] }, /another connection/],
      [{ bindings: [] }, /another connection/],
      [{ challenge: random(32) }, /another connection/],
      [{ client: { origin: 'https://evil.example' } }, /another site/],
      [{ client: { crossOrigin: true } }, /another site/],
      [{ client: { type: 'webauthn.create' } }, /Not a sign-in/],
      [{ rp: 'evil.example' }, /another site/],
      [{ flags: 0x01 }, /Face ID/],
      [{ flags: 0x04 }, /Face ID/],
    ];
    for (const [o, why] of bad) await assert.rejects(check(await assertion(keys.ec, o)), why, JSON.stringify(o));
    const good = await assertion(keys.ec);
    await assert.rejects(check(good, generateKeyPairSync('ec', { namedCurve: 'P-256' })), /signature is wrong/);
    await assert.rejects(check({ ...good, credentialId: 'x' }), /does not belong/);
    await assert.rejects(check({ ...good, signature: undefined }), /Incomplete/);
    await assert.rejects(check({ ...good, bindings: 'x' }), /Incomplete/);
    await assert.rejects(check(null), /Incomplete/);
    assert.throws(() => passkeyKey(spki(generateKeyPairSync('ec', { namedCurve: 'P-384' }))), /Unsupported/);
    assert.throws(() => passkeyKey(spki(generateKeyPairSync('rsa', { modulusLength: 1024 }))), /Unsupported/);
  });

  test('a list of connections cannot be stretched to cover another', async () => {
    assert.equal(await challengeCovers(await unlockChallenge([binding]), [binding], binding), true);
    assert.equal(await challengeCovers(await unlockChallenge([binding]), [binding.slice(0, 16), binding.slice(16)], binding), false);
  });
});
