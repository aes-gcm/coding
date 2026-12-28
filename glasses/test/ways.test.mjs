// Every service that answers, and what happens when something goes wrong.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setUp, stand, wait } from './stand.mjs';

let st;
before(async () => { st = await stand(); });
after(async () => { await st.close(); });
const lastAsked = () => st.s.asked.filter((a) => a.way).pop();

const MODELS = { openai: 'gpt-6.1-terra', anthropic: 'claude-sonnet-5-6', google: 'gemini-helium', groq: 'openai/gpt-oss-120b', openrouter: 'google/gemini-helium', deepseek: 'deepseek-flash', mistral: 'mistral-medium-3-5', xai: 'grok-4.7', together: 'some-model' };
for (const [id, model] of Object.entries(MODELS)) test(`${id}: thoughts, a tool, an answer, and the next question`, async () => {
  const g = await st.open({ kept: { settings: setUp(id, model, { effort: 'medium' }) } });
  await g.run((q) => { const f = document.querySelector('.composer textarea'); f.value = q; f.dispatchEvent(new Event('input', { bubbles: true })); }, 'weather please');
  await g.shows(/weather please▁/);
  await g.run(() => document.querySelector('.composer .send').click());
  await g.shows(/The tool said: Rome, Italy/);
  const a = lastAsked();
  assert.ok(a.got[0].includes('Now: 18'), 'the tool has answered');
  if (id === 'google') assert.ok(a.signed, 'the signature went back');
  if (id === 'anthropic') assert.equal(a.body.messages.at(-2).content[0].signature, 'sig');
  if (id === 'openai' || id === 'xai') assert.ok(a.body.input.some((x) => x.type === 'reasoning'), 'what it thought went back');
  assert.match(a.system, /smart glasses/);
  await g.until(() => !document.querySelector('.composer .send u'));
  await g.run((q) => { const f = document.querySelector('.composer textarea'); f.value = q; f.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.composer .send').click(); }, 'and then');
  await g.shows(/You asked: and then/);
  assert.equal(lastAsked().got.length, 0);
  assert.match(await g.run(() => document.body.textContent), /Thought for \d+ s/);
  await g.clean();
  await g.close();
});

test('what a service refuses is left out the second time', async () => {
  const g = await st.open({ kept: { settings: setUp('groq', 'openai/gpt-oss-120b') } });
  await g.ask('noeffort please');
  await g.shows(/You asked: noeffort please/);
  assert.equal(lastAsked().body.reasoning_effort, undefined);
  await g.clean();
  await g.close();
});

for (const [q, words] of [['fail500', /OpenAI answered 500.*Internal trouble/s], ['nocredit', /no credit left/], ['break here', /broke off/], ['empty', /The answer was empty/]]) test(`${q}: it says what happened, and a tap asks again`, async () => {
  const g = await st.open({ kept: { settings: setUp() } });
  await g.ask(q);
  await g.shows(words);
  await g.shows(/Tap to try again/);
  const n = st.s.asked.filter((a) => a.way).length;
  await wait(700);
  await g.act('tap');
  await g.until(() => true); await wait(500);
  assert.equal(st.s.asked.filter((a) => a.way).length, n + 1);
  await g.close();
});

test('no network: the question is kept', async () => {
  const g = await st.open({ kept: { settings: setUp() } });
  await g.run(() => { window.host.offline = true; });
  await g.run(() => { const f = document.querySelector('.composer textarea'); f.value = 'are you there'; f.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.composer .send').click(); });
  await g.shows(/cannot be reached/);
  await g.run(() => { window.host.offline = false; });
  await wait(700);
  await g.act('tap');
  await g.shows(/You asked: are you there/);
  await g.close();
});

test('the next question while it still answers: each answer stands behind its own question', async () => {
  const g = await st.open({ name: 'order', kept: { settings: setUp() } });
  const say = (q) => g.run((q) => { const f = document.querySelector('.composer textarea'); f.value = q; f.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.composer .send').click(); }, q);
  await say('slow and long');
  await g.shows(/Sentence number 1 says/, 9000);
  await say('and now this');
  await g.shows(/You asked: and now this/);
  await wait(500);
  const chat = await g.run(() => Object.entries(localStorage).filter(([k]) => k.startsWith('order/coding.chat.')).map(([, v]) => JSON.parse(v).entries.map((e) => `${e.who} ${e.text.slice(0, 12)}`)));
  assert.deepEqual(chat, [['user slow and lon', 'model Sentence num', 'user and now this', 'model You asked: a']]);
  await g.clean();
  await g.close();
});

test('slow and long: a tap stops it, what was said stays', async () => {
  const g = await st.open({ kept: { settings: setUp() }, slow: 1 });
  await g.ask('slow and long');
  await g.shows(/Sentence number 1 says something/, 9000);
  await wait(300);
  await g.act('tap');
  await g.until(() => !document.querySelector('.composer .send u'), 3000);
  await g.shows(/Sentence number 1/);
  await g.until(() => /Stopped/.test(document.body.textContent) || (document.querySelector('.chat')?.click(), false), 3000);
  await g.clean();
  await g.close();
});
