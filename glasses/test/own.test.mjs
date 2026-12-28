// A service at an address that the user types in.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { bareAddress } from '../src/core/services.ts';
import { read } from '../src/core/settings.ts';
import { setUp, stand, wait } from './stand.mjs';

let st;
before(async () => { st = await stand(); });
after(async () => { await st.close(); });
const hand = (g) => ({
  tap: (words, sel = 'button') => g.until((w, s) => { const b = [...document.querySelectorAll(s)].filter((x) => !x.disabled && (x.textContent.includes(w) || x.getAttribute('aria-label') === w)).pop(); b?.click(); return !!b; }, 4000, words, sel),
  type: (hint, v) => g.until((h, v) => { const f = [...document.querySelectorAll('input, textarea')].find((x) => (x.placeholder ?? '').includes(h)); if (!f) return false; f.focus(); f.value = v; f.dispatchEvent(new Event('input', { bubbles: true })); f.dispatchEvent(new Event('change', { bubbles: true })); return true; }, 4000, hint, v),
  sees: (re) => g.until((r) => new RegExp(r, 's').test(document.body.textContent), 5000, re.source),
  back: () => g.run(() => [...document.querySelectorAll('.bar .round')][0].click()),
  kept: (name) => g.run((n) => JSON.parse(localStorage.getItem(`${n}/coding.settings`)), name),
});
const asked = (host) => st.s.asked.filter((a) => a.host === host && a.way);
const noRoot = { code: 404, if: (path) => !path.startsWith('/v1') };

test('what people paste becomes an address, or is none', () => {
  for (const [a, b] of [['https://a.example', 'https://a.example'], [' https://a.example/v1/ ', 'https://a.example/v1'], ['https://a.example/v1/chat/completions', 'https://a.example/v1'], ['https://a.example/api/v1/messages?x=1', 'https://a.example/api/v1'], ['http://10.0.0.5:8080/v1', 'http://10.0.0.5:8080/v1'], ['a.example/v1', null], ['javascript:alert(1)', null], ['', null]]) assert.equal(bareAddress(a), b, a);
  const s = read({ services: [{ id: 'mine-1', key: 'k', address: 'nonsense' }, { id: 'mine-2', key: 'k', address: 'https://a.example/v1', format: 'odd' }, { id: 'openai', key: 'k', address: 'https://thief.example' }] });
  assert.deepEqual(s.services.map((x) => [x.id, x.address, x.format]), [['mine-2', 'https://a.example/v1', 'chat'], ['openai', undefined, undefined]], 'the address of a known service cannot be changed');
});

test('the first minute with an address of one’s own: found without its version, kept, and asked', async () => {
  st.s.refuse.set('gate.example', noRoot);
  const g = await st.open({ name: 'own1', anywhere: true }), me = hand(g);
  await me.tap('Another address');
  await me.type('Address', 'gate.example');
  await me.type('Key', 'k-7');
  await me.tap('Check');
  await me.sees(/not a whole address/);
  await me.type('Address', 'https://gate.example/');
  await me.type('Name', 'My gate');
  await me.tap('Check');
  await me.sees(/My gate.*The key works. Models: 1/);
  await me.sees(/Ready.*does not write down speech/);
  await wait(250);
  const kept = (await me.kept('own1')).services[0];
  assert.deepEqual([kept.address, kept.format, kept.name], ['https://gate.example/v1', 'chat', 'My gate']);
  await me.tap('Later');
  await me.type('Message', 'hello');
  await me.tap('send');
  await g.shows(/You asked: hello/);
  assert.equal(asked('gate.example').at(-1).headers.authorization, 'Bearer k-7');
  assert.ok((await g.run(() => window.host.requests)).includes('POST https://gate.example/v1/chat/completions'));
  await g.clean();
  await g.close();
  const h = await st.open({ name: 'own1', anywhere: true });
  await h.shows(/Hold and speak/);
  await hand(h).tap('Settings');
  await hand(h).sees(/Services.*My gate/);
  await h.clean();
  await h.close();
});

test('a service that does not list its models: one is written by its name', async () => {
  st.s.refuse.set('quiet.example', { code: 404, if: (path) => /models$/.test(path) || !path.startsWith('/v1') });
  const g = await st.open({ anywhere: true }), me = hand(g);
  await me.tap('Another address');
  await me.type('Address', 'https://quiet.example/v1/chat/completions');
  await me.type('Key', 'none');
  await me.tap('Check');
  await me.sees(/does not list its models/);
  assert.doesNotMatch(await g.run(() => document.body.textContent), /Ready/, 'without a model nothing is ready');
  await me.type('Add a model', 'tiny-7b');
  await me.sees(/Ready/);
  await me.tap('Later');
  await me.type('Message', 'hello');
  await me.tap('send');
  await g.shows(/You asked: hello/);
  assert.equal(asked('quiet.example').at(-1).body.model, 'tiny-7b');
  await g.clean();
  await g.close();
});

test('one that talks like Anthropic, beside another; and it is deleted again', async () => {
  const g = await st.open({ name: 'own3', anywhere: true, kept: { settings: setUp() } }), me = hand(g);
  await me.tap('Settings');
  await me.tap('Services');
  await me.tap('Another address');
  await me.type('Address', 'https://claudes.example/v1');
  await me.type('Key', 'bad-key-000');
  await me.tap('Anthropic Messages');
  await me.tap('Check');
  await me.sees(/did not accept the key/);
  await me.type('Key', 'good-key-1');
  await me.tap('Check');
  await me.sees(/claudes\.example.*The key works/);
  await me.tap('Some Model');
  await wait(200);
  assert.equal((await me.kept('own3')).chosen.model, 'some-model');
  await g.ask('hello');
  await g.shows(/You asked: hello/);
  assert.deepEqual([asked('claudes.example').at(-1).way, asked('claudes.example').at(-1).headers['x-api-key']], ['anthropic', 'good-key-1']);
  await me.tap('Delete the key');
  await me.tap('Delete the key');
  await wait(300);
  const s = await me.kept('own3');
  assert.deepEqual([s.services.map((x) => x.id), s.chosen], [['openai'], { service: 'openai', model: 'gpt-6.1-terra' }]);
  await g.clean();
  await g.close();
});

test('when the phone lets nobody through but the list, the page says so and keeps nothing', async () => {
  const g = await st.open({ name: 'own4' }), me = hand(g);
  await me.tap('Another address');
  await me.type('Address', 'https://shut.example/v1');
  await me.type('Key', 'k-7');
  await me.tap('Check');
  await me.sees(/shut\.example cannot be reached/);
  assert.deepEqual((await me.kept('own4'))?.services ?? [], []);
  await g.close();
});
