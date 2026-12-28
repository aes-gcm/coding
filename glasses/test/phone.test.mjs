// The page on the phone: every setting that one changes is there again after closing and opening.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setUp, sound, stand, wait } from './stand.mjs';

let st;
before(async () => { st = await stand(); });
after(async () => { await st.close(); });

/** A person at the page: finds by what is written there. */
const hand = (g) => ({
  tap: (words, sel = 'button') => g.until((w, s) => { const b = [...document.querySelectorAll(s)].filter((x) => x.textContent.includes(w) || x.getAttribute('aria-label') === w).pop(); b?.click(); return !!b; }, 4000, words, sel),
  type: (hint, v, sel = 'input, textarea') => g.until((h, v, s) => { const f = [...document.querySelectorAll(s)].find((x) => (x.placeholder ?? '').includes(h)); if (!f) return false; f.focus(); f.value = v; f.dispatchEvent(new Event('input', { bubbles: true })); f.dispatchEvent(new Event('change', { bubbles: true })); return true; }, 4000, hint, v, sel),
  sees: (re) => g.until((r) => new RegExp(r, 's').test(document.body.textContent), 5000, re.source),
  back: () => g.run(() => [...document.querySelectorAll('.bar .round')][0].click()),
  kept: (name) => g.run((n) => JSON.parse(localStorage.getItem(`${n}/coding.settings`)), name),
});

test('voice: another service with its key, checked; the trial writes down; words, pause and language stay', async () => {
  const g = await st.open({ name: 'voice', kept: { settings: setUp() } }), me = hand(g);
  await me.tap('Settings');
  await me.tap('Voice');
  await me.sees(/Now: OpenAI/);
  await me.tap('ElevenLabs');
  await me.type('Paste the key', 'bad');
  await me.type('Paste the key', 'made-up-eleven-key-9f3c');
  await me.sees(/…9f3c/);
  await wait(200);
  st.s.heard = 'one two three four';
  await me.tap('Tap, say something');
  await g.until(() => window.host.mic);
  await g.speak(sound(0.9), 12);
  await me.sees(/one two/);
  await me.tap('Stop');
  await me.sees(/one two three four/);
  await g.until(() => window.host.mic === null, 2000);
  await me.tap('3 s');
  await me.tap('Of the phone');
  await g.run(() => { const f = document.querySelector('.area'); f.value = 'Claude\nDeepSeek'; f.dispatchEvent(new Event('input', { bubbles: true })); });
  await me.tap('Language you speak');
  await me.tap('Русский');
  await me.sees(/Русский/);
  await wait(250);
  await g.clean();
  await g.close();
  const h = await st.open({ name: 'voice' });
  const v = (await hand(h).kept('voice')).voice;
  assert.deepEqual([v.with, v.pause, v.mic, v.language, v.words], ['elevenlabs', 3, 'phone', 'ru', ['Claude', 'DeepSeek']]);
  await h.ask('hello');
  await h.shows(/You asked: hello/);
  assert.match(st.s.sockets.at(-1).search, /scribe_v3_live.*language_code=ru.*keyterms=Claude&keyterms=DeepSeek/);
  await h.close();
});

test('a model by its name, how much it thinks, instructions and phrases', async () => {
  const g = await st.open({ name: 'model2', kept: { settings: setUp() } }), me = hand(g);
  await me.tap('GPT-6.1 Terra');
  await me.tap('A lot');
  await me.type('Search, or write', 'gpt-of-my-own');
  await me.tap('Use “gpt-of-my-own”');
  await me.tap('Settings');
  await me.tap('Instructions');
  await g.run(() => { const f = document.querySelector('.area'); f.value = 'Always rhyme.'; f.dispatchEvent(new Event('input', { bubbles: true })); });
  await me.back();
  await me.tap('My phrases');
  await g.run(() => { const f = document.querySelector('.area'); f.value = 'Say it shorter\n\nThank you'; f.dispatchEvent(new Event('input', { bubbles: true })); });
  await wait(250);
  await g.close();
  const h = await st.open({ name: 'model2' });
  await h.system('Write silently');
  const w = await h.shows(/Say it shorter/);
  assert.deepEqual(w.rows.slice(2), ['Say it shorter', 'Thank you']);
  await wait(400);
  await h.pick('Say it shorter');
  await h.shows(/You asked: Say it shorter/);
  const a = st.s.asked.filter((x) => x.way).pop();
  assert.equal(a.body.model, 'gpt-of-my-own');
  assert.equal(a.body.reasoning.effort, 'high');
  assert.match(a.system, /From the user:\nAlways rhyme\./);
  await h.clean();
  await h.close();
});

test('a server of one’s own is added by its address; an empty one leaves nothing behind; its key is not shown again', async () => {
  const g = await st.open({ name: 'server', kept: { settings: setUp() } }), me = hand(g);
  await me.tap('Settings');
  await me.tap('Servers');
  await me.tap('DeepWiki');
  await me.tap('Add');
  await me.back();
  await wait(100);
  assert.equal((await me.kept('server')).servers.length, 1, 'only DeepWiki');
  await me.tap('Add');
  await me.type('Name', 'Notes');
  await me.type('Address', 'https://notes.example/mcp');
  await me.type('Key, if', 'secret-token-1234');
  await me.back();
  await me.sees(/Notes.*notes\.example/);
  await me.tap('Notes');
  assert.doesNotMatch(await g.run(() => [...document.querySelectorAll('input')].map((i) => i.value).join() + document.body.innerHTML), /secret-token/);
  await wait(200);
  await g.close();
  const h = await st.open({ name: 'server' });
  await h.ask('hello');
  await h.shows(/You asked/);
  const m = st.s.asked.filter((x) => x.way).pop().body.tools.find((t) => t.type === 'mcp');
  assert.deepEqual([m.server_url, m.authorization], ['https://notes.example/mcp', 'secret-token-1234']);
  await h.close();
});

test('a key is deleted, all chats are deleted: nothing of them is left on the phone', async () => {
  const g = await st.open({ name: 'gone', kept: { settings: setUp() } }), me = hand(g);
  await g.ask('hello');
  await g.shows(/You asked: hello/);
  await wait(300);
  await me.tap('Settings');
  await me.tap('Delete all chats');
  await me.sees(/for good/);
  await me.tap('Delete all chats', '.ask button');
  await wait(300);
  await me.tap('Services');
  await me.tap('OpenAI');
  await me.tap('Delete the key');
  await me.tap('Delete the key', '.ask button');
  await g.shows(/Even app on your phone/);
  await wait(300);
  const all = await g.run(() => Object.entries(localStorage).filter(([k]) => k.startsWith('gone/')).map(([k, v]) => k + v).join('\n'));
  assert.doesNotMatch(all, /sk-made-up|hello|chat\./);
  await g.clean();
  await g.close();
});
