// What the phone's page decides by itself: the computer shown, the words about it, the days, the keyboard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { byDay, chosenOf, extended, folderName, inOrder, joined, keyboardOf, loudness, nicePath, refreshed, Resampler, shortPath, statusOf, when } from '../build-test/web/logic.js';

const at = (...d) => new Date(...d).getTime();
const now = at(2026, 11, 22, 15, 30);
const chat = (id, updated) => ({ id, title: id, cwd: '/x', updated, prompts: 1 });
const ids = (l) => l.map((c) => c.id).join('');

test('the computer chosen last is shown again, while it is linked', () => {
  assert.equal(chosenOf(['a', 'b'], 'b'), 'b');
  assert.equal(chosenOf(['a', 'b'], 'gone'), 'a');
  assert.equal(chosenOf(['a', 'b'], undefined), 'a');
  assert.equal(chosenOf([], 'b'), undefined);
});

test('a few words about a computer', () => {
  const s = (busy, ...asks) => ({ busy, asks });
  const h = (phase, sessions = [], o = {}) => statusOf({ phase, known: true, slow: false, sessions, ...o });
  assert.deepEqual(h('ready'), { text: 'On', needs: 0, on: true });
  assert.equal(h('ready', [s(false), s(false)]).text, '2 open');
  assert.equal(h('ready', [s(false), s(true)]).text, '1 working');
  assert.deepEqual(h('ready', [s(true), s(true, 'permission')]), { text: 'Needs you', needs: 1, on: true });
  assert.equal(h('ready', [s(true, 'plan'), s(true, 'question')]).text, '2 need you');
  assert.equal(h('off', [s(true, 'plan')]).text, 'Off or asleep');
  assert.equal(h('off', [s(true, 'plan')]).needs, 0, 'nothing can be answered on a computer that is off');
  assert.equal(h('locked').text, 'Locked');
});

test('a short break in the connection is not mentioned', () => {
  const h = (phase, o) => statusOf({ phase, known: true, slow: false, sessions: [{ busy: true, asks: [] }], ...o }).text;
  for (const phase of ['connecting', 'offline', 'blocked']) assert.equal(h(phase), '1 working');
  assert.equal(h('connecting', { slow: true }), 'Connecting');
  assert.equal(h('connecting', { known: false }), 'Connecting');
  assert.equal(h('offline', { slow: true }), 'No internet');
  assert.equal(h('blocked', { slow: true }), 'No access');
});

test('open sessions keep their order whatever they do', () => {
  const list = [{ sid: 'old', started: 1, busy: true, asks: ['plan'] }, { sid: 'new', started: 3, busy: false, asks: [] }, { sid: 'mid', started: 2, busy: true, asks: [] }];
  assert.deepEqual(inOrder(list).map((s) => s.sid), ['new', 'mid', 'old']);
  assert.equal(list[0].sid, 'old', 'the list itself is left as it was');
});

test('chats by day', () => {
  const g = byDay([chat('a', now), chat('b', at(2026, 11, 22, 0, 0)), chat('c', at(2026, 11, 21, 23, 59)), chat('d', at(2026, 11, 15, 0, 0)), chat('e', at(2026, 11, 14, 23, 59)), chat('f', at(2026, 10, 30)), chat('g', at(2025, 10, 30))], now);
  assert.deepEqual(g.map((x) => [x.name, ids(x.items)]), [['Today', 'ab'], ['Yesterday', 'c'], ['Previous 7 days', 'd'], ['December', 'e'], ['November', 'f'], ['November 2025', 'g']]);
  assert.deepEqual(byDay([], now), []);
});

test('the time of a chat says less the older it is, and does not change while it is read', () => {
  assert.match(when(at(2026, 11, 22, 14, 5), now), /^(14:05|2:05\sPM)$/);
  assert.match(when(at(2026, 11, 21, 9, 5), now), /9:05/);
  assert.equal(when(at(2026, 11, 18, 9, 5), now), 'Fri');
  assert.equal(when(at(2026, 9, 3), now), '3 Oct');
});

test('chats asked again go in front of the older ones loaded before', () => {
  const old = [chat('a', 90), chat('b', 80), chat('c', 70), chat('d', 60), chat('e', 50)];
  assert.equal(ids(refreshed(old, [chat('d', 95), chat('a', 90), chat('b', 80)], 5)), 'dabce', 'used again: moved, not doubled');
  assert.equal(ids(refreshed(old, [chat('a', 90), chat('c', 70), chat('d', 60)], 4)), 'acde', 'deleted on the computer: gone');
  assert.equal(ids(refreshed(old, [chat('a', 90)], 1)), 'a', 'all there is');
  assert.equal(ids(refreshed(old, [], 0)), '');
  assert.equal(ids(refreshed([], [chat('a', 90)], 7)), 'a');
  assert.equal(ids(extended(old, [chat('e', 50), chat('f', 40)])), 'abcdef');
});

test('paths of both kinds', () => {
  assert.equal(shortPath('/Users/me/projects/site'), 'projects/site');
  assert.equal(shortPath('C:\\Users\\Admin\\Desktop\\tools'), 'Desktop/tools');
  for (const home of ['/Users/me', '/home/me/', 'C:\\Users\\Admin']) assert.equal(shortPath(home), 'Home folder');
  assert.equal(shortPath('/'), '/');
  assert.equal(folderName('D:\\work\\installer'), 'installer');
  assert.equal(folderName('/Users/me', '/Users/me'), 'Home folder');
  assert.equal(folderName('/'), '/');
  assert.equal(nicePath('/Users/me/projects/site', '/Users/me'), '~/projects/site');
  assert.equal(nicePath('/Users/meow', '/Users/me'), '/Users/meow');
  assert.equal(nicePath(`/${'x'.repeat(80)}/end`).length, 44);
});

test('how much of the page the keyboard covers', () => {
  // As measured in an installed page on iOS 26.2: laid out over 874, of which the keyboard leaves 471.
  assert.equal(keyboardOf(874, 471), 403);
  assert.equal(keyboardOf(874, 874), 0);
  assert.equal(keyboardOf(874, 812), 0, 'the status bar that iOS leaves out at the start');
  assert.equal(keyboardOf(714, 754), 0, 'Safari hides its toolbar');
  assert.equal(keyboardOf(874, 437, 2), 0, 'zoomed in');
});

test("the phone's key can be read again in a Safari that loses X25519 keys", async () => {
  // iOS 26.2: what holds such a key comes back from the database as null.
  const kept = new Map();
  const lost = (v) => v instanceof CryptoKey ? v.algorithm.name === 'X25519' : !!v && typeof v === 'object' && !ArrayBuffer.isView(v) && Object.values(v).some(lost);
  const answer = (r, result) => queueMicrotask(() => { r.result = result; r.onsuccess?.(); });
  const store = { get: (k) => { const r = {}; answer(r, lost(kept.get(k)) ? null : kept.get(k)); return r; }, put: (v, k) => void kept.set(k, structuredClone(v)) };
  const db = { transaction: () => { const t = { objectStore: () => store }; queueMicrotask(() => queueMicrotask(() => t.oncomplete?.())); return t; } };
  globalThis.indexedDB = { open: () => { const r = {}; answer(r, db); return r; } };
  try {
    const page = () => import(`../build-test/web/db.js?start=${Math.random()}`);
    const first = await page();
    assert.equal(await first.deviceKey(), undefined, 'a new phone has none');
    const made = await first.newDeviceKey();
    assert.equal(await first.deviceKey(), made);
    assert.equal(kept.get('device').seal.extractable, false);
    const again = await (await page()).deviceKey();
    assert.deepEqual(again.publicKey, made.publicKey);
    assert.equal(again.privateKey.extractable, false);
    // The same secret with a third key: it is the same private key.
    const other = await crypto.subtle.generateKey({ name: 'X25519' }, false, ['deriveBits']);
    const dh = (k) => crypto.subtle.deriveBits({ name: 'X25519', public: other.publicKey }, k, 256);
    assert.deepEqual(await dh(again.privateKey), await dh(made.privateKey));
    // A phone linked with the first version of the page has the pair itself, where Safari can read it.
    kept.set('device', undefined);
    globalThis.indexedDB = { open: () => { const r = {}; answer(r, { transaction: () => ({ objectStore: () => ({ get: () => { const q = {}; answer(q, made); return q; } }) }) }); return r; } };
    assert.equal(await (await page()).deviceKey(), made);
  } finally {
    delete globalThis.indexedDB;
  }
});

test('the sound of a microphone at 16 kHz: speech stays as it is, what 16 kHz cannot hold is gone', () => {
  const at = (rate, hz, piece) => {
    const r = new Resampler(rate);
    const out = [];
    for (let i = 0; i < rate; i += piece) out.push(...r.push(Float32Array.from({ length: Math.min(piece, rate - i) }, (_, j) => 0.5 * Math.sin((2 * Math.PI * hz * (i + j)) / rate))));
    const mid = out.slice(2000, 14_000);
    return { out, loud: Math.sqrt(mid.reduce((s, x) => s + (x / 32_767) ** 2, 0) / mid.length) / (0.5 / Math.SQRT2) };
  };
  for (const rate of [16_000, 44_100, 48_000]) {
    for (const hz of [200, 1000, 3000, 6000]) assert.ok(Math.abs(at(rate, hz, 2048).loud - 1) < 0.03, `${hz} Hz at ${rate}: ${at(rate, hz, 2048).loud}`);
    assert.ok(Math.abs(at(rate, 440, 2048).out.length - 16_000) < 30, String(at(rate, 440, 2048).out.length));
    assert.deepEqual(at(rate, 440, 2048).out.slice(0, 15_000), at(rate, 440, 333).out.slice(0, 15_000), 'no seams between pieces');
  }
  for (const hz of [10_000, 12_000, 16_000, 20_000]) assert.ok(at(48_000, hz, 2048).loud < 0.005, `${hz} Hz: ${at(48_000, hz, 2048).loud}`);
  assert.deepEqual([...new Resampler(16_000).push(new Float32Array(300).fill(5))].slice(100, 103), [32_767, 32_767, 32_767], 'too loud is cut off, not turned around');
});

test('how loud it is, and what is said behind what is written', () => {
  assert.deepEqual([loudness(new Float32Array(9)), loudness(new Float32Array(9).fill(1))], [0, 1]);
  assert.ok(Math.abs(loudness(new Float32Array(9).fill(0.001))) < 1e-6);
  assert.deepEqual([joined('', 'one'), joined('one', 'two'), joined('one\n', 'two'), joined('one', '')], ['one', 'one two', 'one\ntwo', 'one']);
});
