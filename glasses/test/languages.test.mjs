// Every screen in every language: nothing against the rules of the glasses, nothing cut off, nothing left in English.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { measureTextWrap } from '@evenrealities/pretext';
import { LANGUAGES } from '../src/words/index.ts';
import { saveSheet, setUp, sound, stand, wait } from './stand.mjs';

let st;
const shots = {};
before(async () => { st = await stand(); });
after(async () => { await st.close(); for (const [l, s] of Object.entries(shots)) saveSheet(`lang-${l}`, s, 4); });

/** Every text fits into its box, as the firmware breaks it. */
const fits = async (g, where) => { for (const b of (await g.page()).page.boxes) if (b.kind === 'text' && b.text.trim()) { const m = measureTextWrap(b.text, b.w); assert.ok(m.height <= b.h, `${where}: ${JSON.stringify(b.text)} needs ${m.height} of ${b.h}`); } };

describe('languages', { concurrency: 5 }, () => { for (const { id } of LANGUAGES) it(id, async () => {
  const s = setUp('openai', 'gpt-6.1-terra', { language: id }), list = (shots[id] = []), first = await st.open({ kept: { settings: { ...s, services: [], chosen: null } } });
  const look = async (g, where) => { await g.quiet(); await fits(g, where); list.push(await g.pixels()); };
  await look(first, 'nothing set up');
  await first.clean();
  await first.close();
  const g = await st.open({ kept: { settings: s, chats: [{ id: 'k', title: 'Rome', at: Date.now() }], 'chat.k': { id: 'k', title: 'Rome', at: 1, entries: [{ who: 'user', at: 1, text: 'Rome' }] } } });
  await look(g, 'the first screen');
  st.s.heard = 'hello';
  await g.act('hold');
  await g.until(() => window.host.mic);
  await g.speak(sound(0.08), 10);
  await wait(150);
  await fits(g, 'listening');
  list.push(await g.pixels());
  await g.speak(sound(0.7), 12);
  await g.act('release');
  await g.shows(/You asked: hello/);
  await g.until(() => !document.querySelector('.composer .send u'));
  await g.act('down');
  await g.until(() => window.host.words().rows);
  await look(g, 'what next');
  // The system's menu holds the same entries as ours: silent is the third, pictures the fourth.
  const menu = (await g.words()).menu;
  assert.equal(menu.length, 7);
  for (const i of [2, 3]) { await g.system(menu[i]); await wait(80); await look(g, menu[i]); }
  await g.system(menu[2]);
  await wait(450);
  await g.pick(0);
  await g.until(() => window.host.words().rows?.length === 12, 4000);
  await wait(380);
  await g.pick(3);
  await look(g, 'the keyboard');
  await wait(380);
  await g.pick(10);
  await g.until(() => window.host.words().rows?.length === 19, 4000);
  await g.clean();
  // The phone: no name of a row runs out of it.
  await g.act('double');
  const cut = await g.run(async () => {
    const bad = [], look = (where) => { for (const e of document.querySelectorAll('.bar h1, .line div, .big, .ask button, .head, .state')) if (e.scrollWidth > e.clientWidth + 1) bad.push(`${where}: ${e.textContent}`); };
    const tap = async (e) => { e.click(); await new Promise((r) => setTimeout(r, 30)); };
    await tap(document.querySelector('.bar .round.right'));
    look('settings');
    const n = document.querySelectorAll('.line').length;
    for (let i = 0; i < Math.min(11, n); i++) { if (i === 1) continue; await tap(document.querySelectorAll('.line')[i]); look(document.querySelector('.bar h1').textContent); await tap(document.querySelector('.bar .round')); }
    return bad;
  });
  assert.deepEqual(cut, []);
  if (id !== 'en') { const w = await g.run(() => document.body.textContent); assert.doesNotMatch(w, /How much it thinks|Hold and speak|Tap to speak|On the glasses now|Suggest what/); }
  await g.close();
}); });
