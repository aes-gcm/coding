// The way of a first day: nothing is set up, a key is put in, one speaks, reads, goes on, and leaves.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setUp, sound, stand, wait } from './stand.mjs';

let st;
before(async () => { st = await stand(); });
after(async () => { await st.close(); });

test('without a key the glasses say what to do, and two taps leave', async () => {
  const g = await st.open();
  await g.shows(/Even app on your phone/);
  await g.act('double');
  assert.equal(await g.host(() => window.host.exit), true);
  await g.act('yes');
  await g.until(() => window.host.mic === null);
  await g.clean();
  await g.close();
});

test('a key is put in on the phone, checked, and is enough for speaking and answers', async () => {
  const g = await st.open();
  const click = (words) => g.until((w) => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes(w)); b?.click(); return !!b; }, 5000, words);
  await click('OpenAI');
  const type = (v) => g.until((v) => { const f = document.querySelector('input.field'); if (!f) return false; f.value = v; f.dispatchEvent(new Event('input', { bubbles: true })); return true; }, 4000, v);
  await type('bad-key-000');
  await g.until(() => /did not accept the key/.test(document.body.textContent));
  await type('sk-made-up-openai-key-a1b2');
  await g.until(() => /The key works/.test(document.body.textContent) && /Ready/.test(document.body.textContent));
  assert.doesNotMatch(await g.run(() => document.body.innerHTML), /sk-made-up/, 'the key is not shown again');
  await click('Done');
  await g.shows(/Hold and speak/);
  await g.ask('What is the weather in Rome');
  await g.shows(/The tool said: Rome, Italy/);
  await g.clean();
  await g.close();
});

test('hold, speak, let go: words while speaking, the answer in pages, and the microphone is off', async () => {
  const g = await st.open({ kept: { settings: setUp() } });
  st.s.heard = 'please say something long';
  await g.act('hold', { traps: true });
  await g.shows(/Speak/);
  assert.equal(await g.host(() => window.host.mic), 'glasses');
  const speaking = g.speak(sound(1.6), 4);
  await g.shows(/please say/);
  await speaking;
  await g.act('release');
  await g.until(() => window.host.mic === null, 1500);
  await g.shows(/Sentence number 1 says/);
  await g.until(() => window.host.words().main.split('\n').length >= 9, 8000);
  await wait(600);
  const first = (await g.words()).main.split('\n').slice(0, 9);
  assert.match(first[0], /^> please say something long/, 'the question stands over its answer');
  await g.until(() => !document.querySelector('.composer .send u'), 9000);
  await wait(300);
  assert.deepEqual((await g.words()).main.split('\n').slice(0, 9), first, 'the page that is read does not move');
  const page = async () => { const w = await g.words(); return { edge: w.edge, lines: w.main.split('\n') }; }, one = await page();
  assert.deepEqual([one.edge, one.lines.length], ['↓', 10], 'the whole screen is used');
  await g.act('down', { traps: true });
  await g.until(() => window.host.words().edge === '↑↓', 3000);
  await wait(700);
  const two = await page();
  assert.equal(two.lines[0], one.lines[9], 'one long swipe goes on by one screen, and one line stays');
  await g.act('up');
  await wait(700);
  assert.deepEqual(await page(), one);
  assert.equal(await g.host(() => window.host.flicker), 0, 'speaking, thinking and reading never make a new page');
  await g.clean();
  await g.close();
});

test('a tap does not speak: it shows what else one can do', async () => {
  const g = await st.open({ kept: { settings: setUp() } });
  await g.act('tap', { traps: true });
  const w = await g.shows(/Menu/);
  assert.deepEqual(w.rows.slice(0, 2), ['New chat', 'Chats']);
  await wait(500);
  assert.equal(await g.host(() => window.host.mic), null);
  await g.clean();
  await g.close();
});

test('whoever wants it so, speaks with a tap: a silence sends, and the second report of the tap does nothing', async () => {
  const g = await st.open({ kept: { settings: setUp('openai', 'gpt-6.1-terra', { tapSpeaks: true }) } });
  st.s.heard = 'hello there';
  await g.act('tap', { traps: true });
  await g.shows(/Tap to send/);
  await wait(300);
  await g.speak(sound(1, 2.6), 12);
  await g.shows(/You asked: hello there/);
  assert.equal(await g.host(() => window.host.mic), null);
  await g.clean();
  await g.close();
});

test('two taps take a tap back: nothing is recorded, and the question whether to leave comes', async () => {
  const g = await st.open({ kept: { settings: setUp() } });
  const n = st.s.asked.length;
  await g.act('double', { traps: true });
  assert.equal(await g.host(() => window.host.exit), true);
  await g.act('no');
  await wait(300);
  assert.equal(await g.host(() => window.host.mic), null);
  await g.shows(/Hold and speak/);
  assert.equal(st.s.asked.length, n);
  await g.clean();
  await g.close();
});

test('nothing was said: nothing is sent', async () => {
  const g = await st.open({ kept: { settings: setUp() } });
  const n = st.s.asked.length, u = st.s.uploads.length;
  await g.act('hold');
  await g.until(() => window.host.mic);
  await g.speak(sound(0, 1), 10);
  await g.act('release');
  await g.shows(/Nothing was heard. Try again/);
  assert.equal(st.s.asked.filter((a) => a.way).length, st.s.asked.slice(0, n).filter((a) => a.way).length);
  assert.equal(st.s.uploads.length, u);
  await g.clean();
  await g.close();
});

test('closed and opened again: chats, settings and the place are there', async () => {
  const g = await st.open({ name: 'again', kept: { settings: setUp() } });
  await g.ask('hello again');
  await g.shows(/You asked: hello again/);
  await g.until(() => !/stop/i.test(''), 100);
  await wait(400);
  await g.close();
  const h = await st.open({ name: 'again' });
  assert.deepEqual((await h.shows(/Hold and speak/)).rows, ['New chat', 'Prompter', 'Hello again', 'Menu'], 'the chats are the first page');
  await h.pick('Hello again');
  await h.shows(/You asked: hello again/);
  await h.ask('and more');
  await h.shows(/You asked: and more/);
  const a = st.s.asked[st.s.asked.length - 1];
  assert.equal(a.body.input.filter((x) => x.role === 'assistant').length, 1, 'it goes on in the same chat');
  await h.clean();
  await h.close();
});
