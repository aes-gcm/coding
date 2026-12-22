// Dictation from a device, in the background process: audio comes in pieces, the text of the speech service goes back.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { KEY, MockServer } from './speech-mock.mjs';
import { Dictation } from '../build-test/remote/dictation.js';

for (const k of ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'XI_API_KEY', 'ELEVENLABS_API_KEY', 'OPENAI_API_KEY']) delete process.env[k];
process.env.NO_PROXY = '127.0.0.1';
const mock = new MockServer();
const settings = (voice) => writeFileSync(join(process.env.CODING_HOME, 'settings.json'), JSON.stringify({ voice }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** `ms` of a tone, as a device sends it. */
const tone = (ms) => {
  const b = Buffer.alloc(ms * 32);
  for (let i = 0; i < b.length / 2; i++) b.writeInt16LE(Math.round(8000 * Math.sin(i / 6)), i * 2);
  return b.toString('base64');
};
const start = (live = true, seen = []) => Object.assign(new Dictation('Mac', live, (id, text, done) => seen.push({ id, text, done })), { seen });

before(async () => {
  await mock.listen();
  process.env.CODING_ELEVENLABS_BASE = mock.base;
});
after(() => mock.close());
beforeEach(() => {
  mock.reset();
  settings({ apiKey: KEY });
});

test('what is said comes back while it is said, and whole at the end', async () => {
  const d = start();
  for (let i = 0; i < 5; i++) {
    d.audio(tone(200));
    await sleep(30);
  }
  assert.equal(await d.stop(), 'hello world');
  assert.ok(d.seen.some((x) => x.text === 'hello' && !x.done), JSON.stringify(d.seen));
  assert.ok(d.seen.every((x) => x.id === d.id && !x.done), 'the end is the answer to the one who asked for it');
  assert.equal(mock.sessions[0].audioBytes, 5 * 200 * 32, 'nothing is lost, also not what came before the connection stood');
  assert.equal(mock.batch.length, 0);
});

test('all of it at once, after a lost connection: written down in one piece', async () => {
  const d = start(false);
  d.audio(tone(4000));
  d.audio(tone(1000));
  assert.equal(await d.stop(), `batch ${5000 * 32} bytes`);
  assert.equal(mock.sessions.length, 0);
});

test('when the live service fails, the whole recording is sent in one piece', async () => {
  mock.reset({ errorAfterOpen: 'transcriber_error' });
  const d = start();
  d.audio(tone(600));
  await sleep(120);
  d.audio(tone(600));
  assert.equal(await d.stop(), `batch ${1200 * 32} bytes`);
});

test('without a key, or with a proxy that is not there, it says so and sends nothing', () => {
  settings({});
  assert.throws(() => start(), /Voice input is not set up on Mac\. Run \/voice in coding there\./);
  settings({ apiKey: KEY, proxy: 'file:~/no/such/file' });
  assert.throws(() => start(), /voice\.proxy .* is empty or missing\. Fix it in \/voice on Mac/);
  assert.equal(mock.upgrades.length, 0);
});

test('a refused key is an error, not an empty text', async () => {
  settings({ apiKey: 'wrong' });
  const d = start();
  d.audio(tone(500));
  await assert.rejects(d.stop(), /Invalid API key/);
});

test('silence and nothing at all', async () => {
  const nothing = start();
  assert.equal(await nothing.stop(), '');
  const quiet = start();
  quiet.audio(Buffer.alloc(2 * 32_000).toString('base64'));
  await assert.rejects(quiet.stop(), /gave only silence/);
  assert.equal(mock.batch.length, 0);
});

test('cancelled: the service is left, and nothing more is told', async () => {
  const d = start();
  d.audio(tone(400));
  await sleep(100);
  const n = d.seen.length;
  d.cancel();
  d.audio(tone(400));
  await sleep(100);
  assert.equal(d.seen.length, n);
  assert.ok(mock.sessions.every((s) => s.closed));
  assert.equal(mock.batch.length, 0);
});

test('only audio of a sensible size is taken', () => {
  const d = start();
  for (const bad of [undefined, 5, {}, 'A'.repeat(3 * 1024 * 1024 + 4)]) assert.throws(() => d.audio(bad), /Bad audio/);
  d.audio('');
  d.audio('AA==');
  d.cancel();
});
