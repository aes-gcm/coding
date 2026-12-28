// The wrong gesture at the wrong moment. Each of these was once a bug, found by reading the code with other eyes.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { setUp, sound, stand, wait } from './stand.mjs';

let st;
before(async () => { st = await stand(); });
after(async () => { await st.close(); });
const kept = (more) => ({ settings: setUp('openai', 'gpt-6.1-terra', more) });
const type = (g, q) => g.run((q) => { const f = document.querySelector('.composer textarea'); f.value = q; f.dispatchEvent(new Event('input', { bubbles: true })); }, q);
const send = (g) => g.run(() => document.querySelector('.composer .send').click());
const off = (g) => g.until(() => window.host.mic === null, 1500);
const listening = async (g) => { await g.act('hold'); await g.until(() => window.host.mic); };

describe('rough', { concurrency: 4 }, () => {
  it('two taps while it is written down: nothing is sent, and the microphone works afterwards', async () => {
    const g = await st.open({ kept: kept() });
    st.s.heard = 'hello';
    st.s.mute = true;
    const n = st.s.uploads.length;
    await listening(g);
    await g.speak(sound(0.6), 12);
    await g.act('release');
    await g.shows(/Writing it down/);
    await g.act('double');
    await g.shows(/Hold and speak/);
    await wait(300);
    st.s.mute = false;
    assert.equal(st.s.uploads.length, n, 'a recording that was given up is not sent whole either');
    await listening(g);
    await g.act('release');
    await off(g);
    await g.clean();
    await g.close();
  });

  it('whatever leads away from listening turns the microphone off', async () => {
    const g = await st.open({ kept: { ...kept({ tapSpeaks: true }), chats: [{ id: 'k', title: 'Old', at: 1 }], 'chat.k': { id: 'k', title: 'Old', at: 1, entries: [{ who: 'user', at: 1, text: 'Old' }, { who: 'model', at: 1, model: 'm', text: 'Answer' }] } } });
    await g.pick('New chat');
    await g.shows(/Hold and speak/);
    await g.until(() => !window.host.words().rows);
    await wait(700);
    await g.act('tap');
    await g.until(() => window.host.mic);
    await g.shows(/Tap to send/);
    await g.system('Chats');
    await g.shows(/Old/);
    await off(g);
    await wait(400);
    await g.pick('Old');
    await g.shows(/Answer/);
    await g.run(() => document.querySelector('.chat').click());
    await wait(200);
    await listening(g);
    await g.run(() => [...document.querySelectorAll('.under button')].pop().click());
    await off(g);
    await g.clean();
    await g.close();
  });

  it('a tap that was meant for the list before does not answer a question', async () => {
    const g = await st.open({ kept: kept() });
    await type(g, 'choose a train');
    await send(g);
    await g.shows(/Which train/);
    // The tap was on its way when the question came: it names a row of another list.
    await g.run(() => window._listenEvenAppMessage({ type: 'listen_even_app_data', method: 'evenHubEvent', data: { type: 'listEvent', jsonData: { containerID: 7, containerName: 'list', currentSelectItemName: 'New chat' } } }));
    await wait(300);
    assert.match((await g.words()).main, /Which train/);
    await wait(200);
    await g.pick('None');
    await g.shows(/The user chose: None/);
    await g.close();
  });

  it('the glasses go away in the middle of a word, and come back: taps and holds work', async () => {
    const g = await st.open({ kept: kept({ tapSpeaks: true }) });
    await listening(g);
    await g.run(() => window.host.status('disconnected'));
    await off(g);
    await g.run(() => window.host.status('connected'));
    await g.shows(/Hold and speak/);
    await g.act('tap');
    await g.shows(/Tap to send/);
    await wait(1800);
    await g.act('double');
    await g.shows(/Hold and speak/);
    await listening(g);
    await g.act('release');
    await off(g);
    await g.clean();
    await g.close();
  });

  it('a release that got lost, then two taps: the next tap and hold are heard', async () => {
    const g = await st.open({ kept: kept({ tapSpeaks: true }) });
    await listening(g);
    await g.act('double');
    await g.shows(/Hold and speak/);
    await wait(700);
    await g.act('tap');
    await g.until(() => window.host.mic, 1500);
    await g.close();
  });

  it('typed in an older chat and sent with a tap: it goes there, once', async () => {
    const chat = (id, t) => ({ id, title: t, at: 1, entries: [{ who: 'user', at: 1, text: t }, { who: 'model', at: 1, model: 'm', text: `Answer ${t}` }] });
    const g = await st.open({ name: 'typed', kept: { ...kept(), chats: [{ id: 'a', title: 'First', at: 2 }, { id: 'b', title: 'Second', at: 1 }], 'chat.a': chat('a', 'First'), 'chat.b': chat('b', 'Second') } });
    await g.pick('First');
    await g.shows(/Answer First/);
    await g.run(() => document.querySelectorAll('.chat')[1].click());
    await g.until(() => /Answer Second/.test(document.body.textContent));
    await type(g, 'for the second');
    await g.shows(/for the second▁/);
    await wait(700);
    await g.act('tap');
    await g.shows(/You asked: for the second/);
    assert.equal(await g.run(() => document.querySelector('.composer textarea').value), '');
    await wait(300);
    const e = await g.run(() => ['a', 'b'].map((x) => JSON.parse(localStorage.getItem(`typed/coding.chat.${x}`)).entries.length));
    assert.deepEqual(e, [2, 4]);
    await g.close();
  });

  it('a photo that nobody asked about is not sent later, and leaves nothing on the phone', async () => {
    const g = await st.open({ name: 'nophoto', kept: kept() });
    await g.run((p) => { window.host.photo = p; }, 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DAAMQACQABAfAyNZwAAAAASUVORK5CYII=');
    await g.system('Picture');
    await g.shows(/Take a photo/);
    await wait(400);
    await g.pick('Take a photo');
    await g.shows(/What is this/);
    await g.act('double');
    await g.shows(/Hold and speak/);
    await type(g, 'something else');
    await send(g);
    await g.shows(/You asked: something else/);
    assert.equal(st.s.asked.filter((a) => a.way && a.q.startsWith('something else')).pop().photos, 0);
    assert.equal(await g.run(() => Object.keys(localStorage).filter((k) => /^nophoto\/coding\.picture\./.test(k)).length), 0);
    await g.close();
  });

  it('two servers without a name have two names, and a refusal of one does not turn off tools for ever', async () => {
    const servers = ['one', 'two'].map((id) => ({ id, name: '', address: `https://${id}.example/mcp`, key: '', on: true, via: 'model' }));
    const g = await st.open({ kept: kept({ servers }) });
    await type(g, 'hello there');
    await send(g);
    await g.shows(/You asked: hello there/);
    const labels = st.s.asked.filter((a) => a.way && a.q === 'hello there').pop().body.tools.filter((t) => t.type === 'mcp').map((t) => t.server_label);
    assert.deepEqual(labels, ['server', 'server-2']);
    await g.close();
  });

  it('a new key for a voice whose service has one already is the one that is used', async () => {
    const g = await st.open({ name: 'newkey', kept: kept() }), tap = (w) => g.until((w) => { const b = [...document.querySelectorAll('button')].filter((x) => x.textContent.includes(w) || x.getAttribute('aria-label') === w).pop(); b?.click(); return !!b; }, 4000, w);
    await tap('Settings');
    await tap('Voice');
    await tap('OpenAI');
    await tap('Change the key');
    await g.until(() => { const f = document.querySelector('input.field'); if (!f) return false; f.value = 'sk-another-made-up-zz99'; f.dispatchEvent(new Event('input', { bubbles: true })); return true; });
    await g.until(() => /…zz99/.test(document.body.textContent));
    await wait(200);
    const s = await g.run(() => JSON.parse(localStorage.getItem('newkey/coding.settings')));
    assert.deepEqual([s.services[0].key, s.keys], ['sk-another-made-up-zz99', {}]);
    await g.close();
  });

  it('a drawing that repeats itself a billion times is harmless', async () => {
    const g = await st.open({ kept: kept() });
    st.s.bomb = `<svg viewBox="0 0 576 288"><defs><g id="a0"><circle r="3" cx="9" cy="9" fill="#fff"/></g>${Array.from({ length: 9 }, (_, i) => `<g id="a${i + 1}">${`<use href="#a${i}"/>`.repeat(10)}</g>`).join('')}</defs><use href="#a9"/><circle cx="200" cy="144" r="80" fill="#fff"/></svg>`;
    await type(g, 'draw a bomb');
    await send(g);
    await g.until(() => window.host.page.image[3]?.yPosition === 144 && window.host.page.image.some((i) => i.data), 5000);
    await g.clean();
    await g.close();
  });

  it('two taps while listening after a tap: one step back, not two', async () => {
    const g = await st.open({ kept: kept({ tapSpeaks: true }) });
    await type(g, 'hello');
    await send(g);
    await g.shows(/You asked: hello/);
    await g.until(() => !document.querySelector('.composer .send u'));
    await g.act('tap');
    await g.shows(/Tap to send/);
    await wait(1800);
    await g.act('double', { traps: true });
    await g.shows(/You asked: hello/);
    await wait(300);
    assert.equal(await g.host(() => window.host.exit), false);
    await off(g);
    await g.clean();
    await g.close();
  });

  it('English on the keyboard keeps what is written', async () => {
    const g = await st.open({ kept: kept({ language: 'de' }) });
    const menu = (await g.words()).menu;
    await g.system(menu[2]);
    await g.until(() => window.host.words().rows);
    await wait(400);
    await g.pick(0);
    await g.until(() => window.host.words().rows?.length === 12);
    await wait(400);
    await g.pick('e f g h i j');
    await g.shows(/ich▁/);
    await wait(400);
    await g.pick(10);
    await g.until(() => window.host.words().rows?.length === 19);
    await wait(400);
    await g.pick('English');
    await g.until(() => window.host.words().rows?.length === 12);
    assert.match((await g.words()).main, /^ich ?▁/);
    await g.close();
  });

  it('suggestions and options in letters that the glasses lack are no empty rows', async () => {
    const g = await st.open({ kept: kept() });
    st.s.answers = { 'other letters': [{ text: 'An answer.\n[[ماذا بعد؟|What else?]]' }] };
    await type(g, 'other letters');
    await send(g);
    await g.shows(/An answer/);
    await g.until(() => !document.querySelector('.composer .send u'));
    await g.act('down');
    const w = await g.shows(/What next/);
    assert.equal(w.rows[0], 'What else?');
    await g.clean();
    await g.close();
  });

  it('stop does not wait for a server that hangs', async () => {
    st.s.hang = 'mcp.deepwiki.com';
    const g = await st.open({ kept: kept({ servers: [{ id: 'deepwiki', name: 'DeepWiki', address: 'https://mcp.deepwiki.com/mcp', key: '', on: true, via: 'page' }] }) });
    await type(g, 'hello');
    await send(g);
    await g.shows(/Thinking/);
    await wait(300);
    const t = Date.now();
    await g.run(() => document.querySelector('.composer .send').click());
    await g.until(() => !document.querySelector('.composer .send u'), 2000);
    assert.ok(Date.now() - t < 1500);
    await g.close();
  });

  it('the list of chats cannot be read: the second copy has it', async () => {
    const g = await st.open({ name: 'copy', kept: kept() });
    await type(g, 'hello');
    await send(g);
    await g.shows(/You asked: hello/);
    await wait(400);
    await g.run(() => localStorage.setItem('copy/coding.chats', ''));
    await g.close();
    const h = await st.open({ name: 'copy' });
    assert.equal(await h.run(() => document.querySelectorAll('.chat').length), 1);
    await h.close();
  });

  it('try again without a network does not lose the good answer', async () => {
    const g = await st.open({ name: 'good', kept: kept() });
    await type(g, 'hello');
    await send(g);
    await g.shows(/You asked: hello/);
    await g.until(() => !document.querySelector('.composer .send u'));
    await g.run(() => { window.host.offline = true; });
    await g.run(() => [...document.querySelectorAll('.under button')].pop().click());
    await g.until(() => /cannot be reached/.test(document.body.textContent));
    assert.match(await g.run(() => document.body.textContent), /You asked: hello/);
    await g.close();
  });

  it('the glasses have lost the page: it is made anew', async () => {
    const g = await st.open({ kept: kept() });
    await g.run(() => { window.host.page = null; window.host.status('disconnected'); });
    await wait(50);
    await g.run(() => window.host.status('connected'));
    await g.until(() => window.host.page && /Hold and speak/.test(window.host.words().main), 6000);
    await g.close();
  });
});
