// What a day does to a program: menus over it, a lock, glasses that go away, a phone that keeps nothing.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setUp, sound, stand, wait } from './stand.mjs';

let st;
before(async () => { st = await stand(); });
after(async () => { await st.close(); });

test('a menu of the system over the page, a notification, the lock: everything goes on', async () => {
  const g = await st.open({ kept: { settings: setUp() }, slow: 1 });
  await g.ask('slow and long');
  await g.shows(/Sentence number 1 /, 9000);
  await g.run(() => window._listenEvenAppMessage({ type: 'listen_even_app_data', method: 'evenHubEvent', data: { type: 'sysEvent', jsonData: { eventType: 4 } } }));
  await wait(200);
  await g.run(() => window._listenEvenAppMessage({ type: 'listen_even_app_data', method: 'evenHubEvent', data: { type: 'sysEvent', jsonData: { eventType: 5 } } }));
  await g.until(() => window.host.words().edge === '↓', 9000);
  await g.clean();
  await g.close();
});

test('the glasses go away and come back: the page is there again, and the microphone was turned off', async () => {
  const g = await st.open({ kept: { settings: setUp() } });
  await g.act('hold');
  await g.until(() => window.host.mic);
  await g.run(() => window.host.status('disconnected'));
  await g.until(() => window.host.mic === null, 2000);
  await g.run(() => { window.host.page.text.forEach((t) => { t.content = ''; }); window.host.status('connected'); });
  await g.until(() => window.host.words().main.length > 0);
  await g.close();
});

test('a release that never comes, and sound that never comes', async () => {
  const g = await st.open({ kept: { settings: setUp() } });
  st.s.heard = 'lost release';
  await g.act('hold');
  await g.until(() => window.host.mic);
  await g.speak(sound(0.8, 13), 60);
  await g.shows(/You asked: lost release/, 9000);
  assert.equal(await g.host(() => window.host.mic), null);
  await wait(400);
  await g.act('hold');
  await g.shows(/microphone did not start/, 8000);
  await g.until(() => window.host.mic === null, 2000);
  await g.close();
});

test('the phone does not keep, Bluetooth stutters, old and broken settings: it goes on', async () => {
  const g = await st.open({ kept: { settings: { v: 0, services: [{ id: 'openai', key: 'sk-made-up-openai-key-a1b2' }, 7, null], chosen: { service: 'openai', model: 'gpt-6.1-terra' }, effort: 'enormous', voice: 'x', unknown: { a: 1 } }, chats: '{broken', 'chat.x': '[' } });
  await g.shows(/Hold and speak/);
  await g.run(() => { window.host.fail = 3; });
  await g.ask('hello');
  await g.shows(/You asked: hello/, 9000);
  await g.run(() => { window.host.keep = false; });
  await g.ask('again');
  await g.until(() => /did not keep/.test(document.body.textContent));
  await g.close();
});

test('leaving: the question of the system, and after yes nothing is left on', async () => {
  const g = await st.open({ kept: { settings: setUp('openai', 'gpt-6.1-terra', { tilt: true }) } });
  await g.ask('hello');
  await g.shows(/You asked: hello/);
  await g.until(() => window.host.imu !== null);
  await g.act('double');
  await g.shows(/Hold and speak/);
  await wait(500);
  await g.act('double');
  assert.equal(await g.host(() => window.host.exit), true);
  await g.act('yes');
  await wait(300);
  assert.deepEqual(await g.host(() => [window.host.mic, window.host.imu]), [null, null]);
  await g.clean();
  await g.close();
});
