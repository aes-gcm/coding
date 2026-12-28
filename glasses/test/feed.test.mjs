// The chat as one long sheet, the list of chats before it, and pictures on glasses that are not as good as one would like.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { setUp, sound, stand, wait } from './stand.mjs';

let st;
before(async () => { st = await stand(); });
after(async () => { await st.close(); });
const lit = (px) => px.reduce((n, v) => n + (v > 0 ? 1 : 0), 0);
const done = (g) => g.until(() => !document.querySelector('.composer .send u'));
const chat = (id, title, entries) => ({ chats: [{ id, title, at: Date.now() }], [`chat.${id}`]: { id, title, at: 1, entries } });
const said = (...l) => l.flatMap(([q, a]) => [{ who: 'user', at: 1, text: q }, { who: 'model', at: 1, model: 'm', text: a }]);

// One after another: what is said is the same for all of them.
describe('feed', { concurrency: 1 }, () => {
  it('short talk stands together on one screen, without empty lines, and goes on under it', async () => {
    const g = await st.open({ kept: { settings: setUp(), ...chat('a', 'Hello', said(['Hello', 'All is well.\n\nHow can I help?'], ['Second', 'Two'])) } });
    await g.pick('Hello');
    assert.equal((await g.shows(/Two/)).main, '> Hello\nAll is well.\nHow can I help?\n> Second\nTwo');
    st.s.heard = 'third one';
    await g.act('hold');
    await g.until(() => window.host.mic);
    const speaks = g.speak(sound(1.2), 6);
    assert.match((await g.shows(/> third/)).main, /^> Hello\n[\s\S]*Two\n> third/, 'what is said stands where it will stay');
    await speaks;
    await g.act('release');
    await g.shows(/You asked: third one/);
    await done(g);
    await wait(300);
    assert.match((await g.words()).main, /^> Hello\n[\s\S]*Two\n> third one\nYou asked: third one/);
    await g.clean();
    await g.close();
  });

  it('a long chat opens at its last question; swipes go to the first word and back', async () => {
    const long = (n) => Array.from({ length: 30 }, (_, i) => `Предложение ${n}.${i + 1} стоит здесь, чтобы было что читать.`).join(' ');
    const g = await st.open({ kept: { settings: setUp(), ...chat('a', 'Long', said(['Первый', long(1)], ['Второй', long(2)])) } });
    await g.pick('Long');
    const w = await g.shows(/> Второй/);
    assert.match(w.main, /^> Второй\nПредложение 2\.1 /);
    assert.equal(w.main.split('\n').length, 10);
    let n = 0;
    for (; n < 12 && (await g.words()).edge !== '↓'; n++) { await g.act('up'); await wait(620); }
    assert.match((await g.words()).main, /^> Первый\nПредложение 1\.1 /);
    assert.ok(n < 5, `${n} swipes`);
    for (n = 0; n < 12 && (await g.words()).edge !== '↑'; n++) { await g.act('down'); await wait(620); }
    assert.match((await g.words()).main, /2\.30 [^\n]*[\s\S]*читать\.$/);
    await g.clean();
    await g.close();
  });

  it('holding on the list of chats asks in a new one; two taps lead back to the list', async () => {
    const g = await st.open({ name: 'front', kept: { settings: setUp(), ...chat('a', 'Old one', said(['Old one', 'Yes'])) } });
    assert.deepEqual((await g.shows(/Hold and speak/)).rows, ['New chat', 'Prompter', 'Old one', 'Menu']);
    await g.ask('brand new');
    await g.shows(/You asked: brand new/);
    assert.doesNotMatch((await g.words()).main, /Old one/);
    await done(g);
    await wait(300);
    await g.act('double');
    assert.deepEqual((await g.shows(/Hold and speak/)).rows, ['New chat', 'Prompter', 'Brand new', 'Old one', 'Menu']);
    await wait(500);
    await g.act('double');
    assert.equal(await g.host(() => window.host.exit), true);
    await g.act('no');
    await wait(300);
    assert.deepEqual((await g.words()).rows, ['New chat', 'Prompter', 'Brand new', 'Old one', 'Menu']);
    await g.clean();
    await g.close();
  });

  it('some glasses tap the first row of a new list by themselves: nothing happens', async () => {
    const g = await st.open({ kept: { settings: setUp(), ...chat('a', 'Old one', said(['Old one', 'Yes'])) } });
    await g.system('Chats');
    await g.until(() => window.host.words().rows?.length === 1);
    await g.run(() => { const l = window.host.page.list[0]; window._listenEvenAppMessage({ type: 'listen_even_app_data', method: 'evenHubEvent', data: { type: 'listEvent', jsonData: { containerID: l.containerID, containerName: l.containerName } } }); });
    await wait(300);
    assert.deepEqual((await g.words()).rows, ['Old one']);
    await g.close();
  });

  it('a picture that the glasses swallow right after a new page comes once more', async () => {
    const g = await st.open({ kept: { settings: setUp() } });
    await g.run(() => { window.host.forgets = 700; });
    await g.ask('draw me a circle');
    await g.until(() => window.host.page.image[3]?.yPosition === 144, 5000);
    await wait(2600);
    assert.ok(lit(await g.pixels()) > 2000);
    await g.close();
  });

  it('glasses that take no pictures: words instead of an empty screen, the phone says so, and it ends by itself', async () => {
    const g = await st.open({ kept: { settings: setUp() } });
    await g.run(() => { window.host.wedged = true; });
    await g.ask('draw me a circle');
    await g.shows(/A circle\nThe glasses did not take this picture/, 8000);
    await g.until(() => /take no pictures now \(sendFailed\)/.test(document.body.textContent));
    await done(g);
    await g.run(() => { window.host.wedged = false; });
    await g.ask('number please');
    await g.shows(/18 % of 250/);
    await g.until(() => !/take no pictures now/.test(document.body.textContent), 6000);
    await g.close();
  });
});
