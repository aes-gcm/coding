// Pictures, tools, servers, choices.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readPng, writePng } from './png.mjs';
import { saveSheet, setUp, stand, wait } from './stand.mjs';

let st;
const shots = [];
/** A picture with light and shade, as a photo would be. */
const shaded = (w, h) => { const d = new Uint8ClampedArray(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = 40 + 200 * Math.exp(-((x - w * 0.6) ** 2 + (y - h * 0.4) ** 2) / (w * w * 0.05)); d.set([v, v * 0.8, v * 0.5, 255], (y * w + x) * 4); } return writePng({ width: w, height: h, data: d }); };
before(async () => { st = await stand(); st.s.files.panda = shaded(960, 640); st.s.files.picture = shaded(1024, 512).toString('base64'); });
after(async () => { await st.close(); if (shots.length) saveSheet('tools', shots); });
const lastAsked = () => st.s.asked.filter((a) => a.way).pop();
const lit = (px) => px.reduce((n, v) => n + (v > 0 ? 1 : 0), 0);

test('draws: the glasses show it over the whole screen, and what is dangerous in it is gone', async () => {
  const g = await st.open({ kept: { settings: setUp() } });
  await g.ask('draw me a circle');
  await g.until(() => window.host.page.image.length === 4 && window.host.page.image[0].width === 288 && window.host.page.image.every((i) => i.data) && window.host.page.image[3].yPosition === 144);
  await g.until(() => /↓/.test(window.host.words().status), 4000);
  await wait(500);
  const px = await g.pixels();
  shots.push(px);
  assert.ok(lit(px) > 2000 && px[144 * 576 + 198] > 0, 'the circle is there');
  assert.equal(await g.run(() => window.hacked), undefined);
  assert.ok(!(await g.run(() => window.host.requests)).some((r) => r.includes('evil')));
  await g.act('down');
  await g.shows(/There it is, as you wanted/);
  await g.clean();
  await g.close();
});

test('a real photo beside the words, then large; and it stays in the chat, in colour', async () => {
  const g = await st.open({ name: 'photo', kept: { settings: setUp('anthropic', 'claude-sonnet-5-6') } });
  st.s.busy = 2;
  await g.ask('photo of a red panda');
  await g.shows(/There it is/);
  await g.until(() => window.host.page.image.find((i) => i.containerName === 'right-top')?.data, 4000);
  await wait(300);
  const px = await g.pixels();
  shots.push(px);
  let right = 0, left = 0;
  for (let y = 0; y < 240; y++) for (let x = 0; x < 576; x++) if (px[y * 576 + x]) if (x >= 292) right++; else if (x > 266) left++;
  assert.ok(right > 15000, `the photo stands at the right (${right})`);
  assert.equal(left, 0, 'the words do not run into it');
  await g.act('down');
  await g.until(() => window.host.page.image[0].xPosition === 0 && window.host.page.image[0].yPosition === 0 && window.host.page.image[3].data);
  await wait(200);
  shots.push(await g.pixels());
  await g.run(() => document.querySelector('.chat')?.click());
  const size = await g.until(() => { const i = document.querySelector('img.made'); return i?.complete && i.naturalWidth > 10 && [i.naturalWidth, i.naturalHeight]; });
  assert.deepEqual(size, [960, 640]);
  await g.clean();
  await g.close();
  const h = await st.open({ name: 'photo' });
  await h.run(() => document.querySelector('.chat').click());
  await h.until(() => document.querySelector('img.made')?.naturalWidth === 960);
  await h.close();
});

for (const [id, model] of [['openai', 'gpt-6.1-terra'], ['google', 'gemini-helium'], ['openrouter', 'google/gemini-helium'], ['xai', 'grok-4.7']]) test(`${id} makes a picture`, async () => {
  const g = await st.open({ kept: { settings: setUp(id, model) } });
  await g.run(() => { const f = document.querySelector('.composer textarea'); f.value = 'paint a lighthouse'; f.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.composer .send').click(); });
  await g.shows(/There it is/);
  await g.until(() => window.host.page.image.find((i) => i.containerName === 'right-top')?.data, 4000);
  await g.clean();
  await g.close();
});

test('a number is large, with its words under it', async () => {
  const g = await st.open({ kept: { settings: setUp() } });
  await g.ask('number please');
  await g.shows(/18 % of 250 €\nThat is all/);
  await wait(500);
  const px = await g.pixels();
  shots.push(px);
  let top = 0;
  for (let i = 0; i < 576 * 150; i++) if (px[i] === 15) top++;
  assert.ok(top > 8000, 'large digits');
  assert.equal(await g.host(() => window.host.flicker), 0);
  await g.close();
});

test('it lets one choose, in a list; two taps choose nothing', async () => {
  const g = await st.open({ kept: { settings: setUp() } });
  await g.ask('choose a train');
  const w = await g.shows(/Which train/);
  assert.deepEqual(w.rows, ['The cheapest, 7:10', 'The fastest, 9:15', 'None']);
  shots.push(await g.pixels());
  await g.act('down');
  await g.act('tap', { traps: true });
  await g.shows(/You took it: The user chose: The fastest, 9:15/);
  await wait(400);
  assert.equal(await g.host(() => window.host.mic), null, 'the second report of the tap does not speak');
  await g.ask('choose again');
  await g.shows(/Which train/);
  await g.act('double');
  await g.shows(/did not choose/);
  await g.clean();
  await g.close();
});

test('looks things up, remembers, knows the place only when it may', async () => {
  const g = await st.open({ kept: { settings: setUp('deepseek', 'deepseek-flash', { tools: { on: true, off: ['place'], ask: true, search: 'auto', painter: 'auto', painterModel: '' } }) } });
  await g.run(() => { window.say = (q) => { const f = document.querySelector('.composer textarea'); f.value = q; f.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.composer .send').click(); }; });
  const say = async (q, re) => { await g.until(() => !document.querySelector('.composer .send u')); await g.run((q) => window.say(q), q); return g.shows(re, 8000); };
  await say('wiki the red panda', /small mammal of the eastern/);
  await say('search trains', /done with/);
  assert.ok(st.s.asked.some((a) => a.host === 'mcp.exa.ai' && a.mcp === 'tools/call'), 'without a key it searches with the open server');
  await say('remember this', /It is kept/);
  assert.ok(!lastAsked().tools.includes('where_am_i'));
  await say('hello', /You asked: hello/);
  assert.match(lastAsked().system, /Eats no nuts/);
  assert.ok(lastAsked().tools.includes('forget'));
  await g.clean();
  await g.close();
});

test('servers: the page asks a ready one itself; any other is asked by the service of the model', async () => {
  const servers = [{ id: 'deepwiki', name: 'DeepWiki', address: 'https://mcp.deepwiki.com/mcp', key: '', on: true, via: 'page' }, { id: 'mine', name: 'My Notes', address: 'https://notes.example/mcp', key: 'tok', on: true, via: 'model' }];
  const g = await st.open({ kept: { settings: setUp('anthropic', 'claude-sonnet-5-6', { servers }) } });
  await g.ask('server please');
  await g.shows(/done with \{"q":"x"\}/);
  const a = lastAsked();
  assert.deepEqual(a.body.mcp_servers, [{ type: 'url', url: 'https://notes.example/mcp', name: 'my-notes', authorization_token: 'tok' }]);
  assert.ok(a.body.tools.some((t) => t.type === 'mcp_toolset' && t.mcp_server_name === 'my-notes'));
  assert.match(a.headers['anthropic-beta'], /mcp-client/);
  assert.ok(st.s.asked.some((x) => x.mcp === 'tools/call' && x.session === 's1' && x.version === '2025-06-18'));
  assert.ok(!(await g.run(() => window.host.requests)).some((r) => r.includes('notes.example')), 'the page itself never goes there');
  await g.clean();
  await g.close();
  const h = await st.open({ kept: { settings: setUp('openai', 'gpt-6.1-terra', { servers }) } });
  await h.ask('hello');
  await h.shows(/You asked: hello/);
  const m = lastAsked().body.tools.find((t) => t.type === 'mcp');
  assert.deepEqual([m.server_url, m.authorization, m.require_approval], ['https://notes.example/mcp', 'tok', { never: { read_only: true } }]);
  await h.close();
});

test('a photo of one’s own goes with the question', async () => {
  const g = await st.open({ kept: { settings: setUp('google', 'gemini-helium') } });
  await g.run((p) => { window.host.photo = p; }, st.s.files.picture);
  await g.system('Picture');
  await g.shows(/Take a photo/);
  await g.pick('Take a photo');
  await g.shows(/What is this/);
  await wait(400);
  await g.pick('What is this');
  await g.shows(/You asked: What is this/);
  assert.equal(lastAsked().photos, 1);
  await g.clean();
  await g.close();
});

test('Markdown, a table and a formula become lines', async () => {
  const g = await st.open({ kept: { settings: setUp() } });
  await g.ask('markdown please');
  const w = await g.shows(/7:10: price 39, hours 3[\s\S]*≤ 10/);
  assert.match(w.main, /• First item\n• Second with code\nx² \+ a\/b ≤ 10/);
  assert.doesNotMatch(w.main, /[*#|`$]/);
  shots.push(await g.pixels());
  await g.close();
});

test('letters that the glasses do not have are drawn by the phone', async () => {
  const g = await st.open({ kept: { settings: setUp() } });
  await g.ask('arabic please');
  await g.until(() => window.host.page.image.length === 4 && window.host.page.image[1].data && window.host.page.image[1].yPosition === 0 && window.host.page.image[0].height === 144 && window.host.page.image[0].xPosition === 0, 5000);
  await wait(200);
  const px = await g.pixels();
  shots.push(px);
  assert.ok(lit(px) > 400);
  await g.close();
});
void readPng;
