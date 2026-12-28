// Menus, lists, and writing without a word.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { saveSheet, setUp, stand, wait } from './stand.mjs';

let st;
const shots = [];
before(async () => { st = await stand(); });
after(async () => { await st.close(); if (shots.length) saveSheet('silent', shots); });
const lastAsked = () => st.s.asked.filter((a) => a.way).pop();
const chats = (n) => { const now = Date.now(), list = Array.from({ length: n }, (_, i) => ({ id: `k${i}`, title: `Chat number ${i + 1} about something`, at: now - i * 3600e3 })); return { chats: list, ...Object.fromEntries(list.map((c) => [`chat.${c.id}`, { ...c, entries: [{ who: 'user', at: c.at, text: `Question ${c.title}` }, { who: 'model', at: c.at, model: 'm', text: `Answer in ${c.title}` }] }])) }; };

test('after the last page: suggestions, one tap asks', async () => {
  const g = await st.open({ kept: { settings: setUp() } });
  await g.ask('hello');
  await g.shows(/You asked: hello/);
  await g.until(() => !document.querySelector('.composer .send u'));
  await g.act('down');
  const w = await g.shows(/What next/);
  assert.deepEqual(w.rows, ['What else?', 'Tell me more', 'Why?', 'Say it', 'Write silently', 'New chat', 'Menu']);
  shots.push(await g.pixels());
  await g.pick('Tell me more');
  await g.shows(/You asked: Tell me more/);
  assert.doesNotMatch((await g.words()).main, /\[\[/);
  await g.clean();
  await g.close();
});

test('the ring writes: groups, the word is guessed, others can be had, and it is sent', async () => {
  const g = await st.open({ kept: { settings: setUp() } });
  await g.system('Write silently');
  await g.shows(/Write with the ring/);
  await g.pick('Write with the ring');
  await g.shows(/a b c d/);
  const type = async (w) => { for (const c of w) { await wait(370); await g.pick([...'abcdefghijklmnopqrstuvwxyz'].includes(c) ? ['a b c d', 'e f g h i j', 'k l m n o p', 'q r s t u', 'v w x y z'].find((r) => r.includes(c)) : c); } };
  await type('what');
  await wait(400);
  await g.shows(/what▁/);
  shots.push(await g.pixels());
  await g.pick('space');
  await wait(400);
  await type('is');
  await wait(400);
  let n = 0;
  while (!/what is▁/.test((await g.words()).main) && n++ < 8) { await g.pick('another word'); await wait(400); }
  await g.pick('space');
  await wait(400);
  await type('weather');
  await g.shows(/what is weather▁/);
  await wait(400);
  await g.pick('digits');
  await g.shows(/^7$/m);
  await wait(400);
  await g.pick(9);
  await wait(400);
  await g.pick(10);
  await wait(400);
  await g.pick('send');
  await g.shows(/Rome, Italy/);
  assert.match(lastAsked().q, /^what is weather 0\?/);
  assert.match(lastAsked().q, /Typed with few keys/);
  await g.clean();
  await g.close();
});

test('what is typed on the phone shows on the glasses at once, and a tap sends it', async () => {
  const g = await st.open({ kept: { settings: setUp() } });
  await g.run(() => { const f = document.querySelector('.composer textarea'); f.value = 'from the phone'; f.dispatchEvent(new Event('input', { bubbles: true })); });
  await g.shows(/from the phone▁/);
  await g.act('tap');
  await g.shows(/You asked: from the phone/);
  await g.close();
});

test('200 chats: in pages, and each opens; one goes back through what was said', async () => {
  const g = await st.open({ kept: { settings: setUp(), ...chats(200) } });
  await g.act('up');
  await g.shows(/Menu/);
  await g.pick('Chats');
  let w = await g.shows(/Chat number 1 /);
  assert.equal(w.rows.length, 19);
  await wait(400);
  await g.pick('Older');
  w = await g.shows(/Chat number 19 /);
  await wait(400);
  await g.pick('Chat number 25 ');
  await g.shows(/Answer in Chat number 25/);
  await wait(300);
  await g.act('up');
  await g.shows(/Question Chat number 25/);
  await wait(700);
  await g.act('double');
  await g.shows(/Hold and speak/);
  assert.equal(await g.run(() => document.querySelectorAll('.chat').length), 200);
  await g.clean();
  await g.close();
});

test('a chat is deleted on the phone after a question, and is gone for good', async () => {
  const g = await st.open({ name: 'del', kept: { settings: setUp(), ...chats(2) } });
  await g.run(() => document.querySelector('.chat').click());
  await g.until(() => { const b = document.querySelector('[aria-label="Delete chat"]'); b?.click(); return !!b; });
  await g.until(() => /for good/.test(document.body.textContent));
  await g.run(() => document.querySelector('.ask .del').click());
  await g.until(() => document.querySelectorAll('.chat').length === 1);
  await wait(200);
  assert.equal(await g.run(() => localStorage.getItem('del/coding.chat.k0')), null);
  await g.close();
  const h = await st.open({ name: 'del' });
  assert.equal(await h.run(() => document.querySelectorAll('.chat').length), 1);
  await h.close();
});

test('model and language are chosen on the glasses, and stay', async () => {
  const s = setUp();
  s.services[0].models = ['gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-image-2.5-flare'];
  const g = await st.open({ name: 'model', kept: { settings: s } });
  await g.system('Model');
  const w = await g.shows(/GPT-6.2 Sol/);
  assert.equal(w.rows.length, 2, 'only models that talk');
  await g.pick('GPT-6.2 Sol');
  await g.shows(/Hold and speak/);
  await wait(300);
  await g.close();
  const h = await st.open({ name: 'model' });
  await h.ask('hello');
  await h.shows(/You asked/);
  assert.equal(lastAsked().body.model, 'gpt-6.2-sol');
  await h.close();
});
