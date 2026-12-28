// The prompter: hears, understands when a hint is wanted, and is quick about it.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { setUp, sound, stand, wait } from './stand.mjs';

let st;
before(async () => { st = await stand(); });
after(async () => { await st.close(); });
const sheet = (o = {}) => ({ sheets: ['s1'], 'sheet.s1': { id: 's1', name: 'Meeting', how: 'I sell bicycles', text: 'The bicycle costs 450 euros. Delivery takes three days.', auto: true, ...o } });
const asks = () => st.s.asked.filter((a) => a.way), last = () => asks().at(-1);
const start = async (o, s) => { const g = await st.open({ ...o, kept: { settings: setUp('openai', 'gpt-6.1-terra', s), ...sheet(o?.sheet) } }); await g.system('Prompter'); await g.shows(/Without material/); await g.pick(o?.pick ?? 'Meeting'); await g.until(() => window.host.mic); return g; };
/** Somebody speaks, and is quiet afterwards, as fast as it was spoken. */
const says = async (g, text, role, quiet = 1.3) => { st.s.heard = text; await g.speak(sound(1.1, quiet), 1, role); };

describe('prompter', { concurrency: 1 }, () => {
  it('a question of the other one brings a hint by itself; small talk and the user’s own words bring none', async () => {
    st.s.hint = (q) => (/how much/i.test(q.split('\n').filter((l) => l.startsWith('[')).at(-1) ?? '') ? '450 euros, delivery in three days\nCheaper from two on' : '-');
    const g = await start({ name: 'pr1' });
    await g.shows(/Hints come by themselves/);
    const n = asks().length, pages = await g.host(() => window.host.flicker);
    await says(g, 'nice weather today', 'other');
    await g.until(() => /nice weather today/.test(window.host.words().status), 3000);
    await wait(400);
    assert.equal(asks().length, n + 1, 'asked once, not again when the same words are written down for good');
    assert.match((await g.words()).main, /Hints come by themselves/, 'a dash shows nothing');
    const began = Date.now();
    await says(g, 'and how much is the bicycle', 'other', 0.6);
    await g.shows(/^450 euros, delivery in three days\nCheaper from two on/, 3000);
    assert.ok(Date.now() - began < 3000, `${Date.now() - began} ms from the first word on`);
    const a = last();
    assert.match(a.system, /I sell bicycles[\s\S]*The bicycle costs 450 euros/);
    assert.match(a.q, /\[them\] nice weather today\n.*how much is the bicycle/);
    assert.deepEqual(a.tools, []);
    await g.speak(sound(0, 0.8), 1);
    await wait(500);
    const m = asks().length;
    await says(g, 'it is a very good bicycle', 'self');
    await wait(500);
    assert.equal(asks().length, m, 'while the user speaks nothing is asked');
    assert.match((await g.words()).main, /^450 euros/, 'and what one reads stays');
    assert.equal(await g.host(() => window.host.flicker), pages, 'no new page while it runs');
    await g.act('double');
    await g.shows(/Hold and speak/);
    await g.until(() => window.host.mic === null, 2000);
    await wait(300);
    const chats = await g.run(() => JSON.parse(localStorage.getItem('pr1/coding.chats')));
    assert.match(chats[0].title, /^Meeting, /);
    const e = await g.run((id) => JSON.parse(localStorage.getItem(`pr1/coding.chat.${id}`)).entries, chats[0].id);
    assert.match(e[0].text, /nice weather today/);
    assert.match(e[1].text, /^450 euros/);
    await g.clean();
    await g.close();
  });

  it('only when asked: nothing is sent before, and then what was said a while ago counts too', async () => {
    let k = 0;
    st.s.hint = (q) => (/asks for a hint now/.test(q) ? `Hint number ${++k}` : '-');
    const g = await start({ sheet: { auto: false } });
    await g.shows(/I remember the last minute and a half/);
    const n = asks().length, u = st.s.uploads.length, w = st.s.sockets.length;
    st.s.heard = 'what was the price again';
    await g.speak(sound(4, 1.2), 8, 'other');
    await g.speak(sound(2, 1.2), 8, 'other');
    await g.shows(/^(5|10) s$/m);
    await wait(500);
    assert.deepEqual([asks().length, st.s.uploads.length, st.s.sockets.length], [n, u, w], 'nothing leaves the phone');
    await g.act('hold');
    await g.shows(/Let go to send/);
    await g.act('release');
    await g.shows(/Hint number 1/);
    assert.equal(st.s.uploads.length, u + 1, 'one recording, all of it');
    assert.ok(st.s.uploads.at(-1).size > 32000 * 6, `${st.s.uploads.at(-1).size} bytes`);
    assert.match(last().q, /\[them\] what was the price again/);
    await wait(700);
    await g.act('tap');
    await g.shows(/Hint number 2/);
    assert.equal(st.s.uploads.length, u + 1, 'nothing new was said, so nothing is sent for it');
    await wait(700);
    await g.act('up');
    assert.match((await g.shows(/Hint number 1/)).edge, /↓/);
    await wait(700);
    await g.act('down');
    await g.shows(/Hint number 2/);
    await g.clean();
    await g.close();
  });
});
