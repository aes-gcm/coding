// Voice engine tests. Never touches a real microphone (the recorder is always replaced by ffmpeg's
// synthetic lavfi source or a stub) and never calls a real STT API (every endpoint is a local mock).
// Run: node scripts/build-test.mjs src/voice/index.ts && node --test test/voice.test.mjs
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KEY, MockServer, parseWav } from './speech-mock.mjs';
import * as voice from '../build-test/voice/index.js';
import { errorDetail, redirectMessage } from '../build-test/voice/elevenlabs.js';
import { COMMON, fitTerms, voiceTerms } from '../build-test/voice/terms.js';
import { resolveSecret } from '../build-test/config/config.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const fixture = (name) => readFileSync(join(HERE, 'fixtures', name), 'utf8');

// Windows: ffmpeg.exe on PATH (winget, scoop and Chocolatey put it there).
const onPath = (name) => {
  try {
    return execFileSync('where', [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).split(/\r?\n/).find((l) => /\.exe$/i.test(l.trim()))?.trim();
  } catch {
    return undefined;
  }
};
const FFMPEG = process.platform === 'win32' ? onPath('ffmpeg') : ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'].find((p) => existsSync(p));
const NO_FFMPEG = FFMPEG ? false : 'ffmpeg is not installed';

// Hermetic environment: no proxies, no real keys, and the API bases always point at local mocks.
for (const k of ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'XI_API_KEY', 'OPENAI_API_KEY']) delete process.env[k];
process.env.NO_PROXY = 'localhost,127.0.0.1,::1';
process.env.ELEVENLABS_API_KEY = KEY;
process.env.CODING_ELEVENLABS_BASE = 'http://127.0.0.1:9';
process.env.CODING_OPENAI_BASE = 'http://127.0.0.1:9';

/** ffmpeg args for a synthetic 440 Hz tone at 16 kHz (amplitude 1/8). `re` paces it in real time. */
function sine(seconds, { re = false } = {}) {
  return ['-hide_banner', '-loglevel', 'error', '-nostdin', ...(re ? ['-re'] : []), '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}:sample_rate=16000`, '-ac', '1', '-ar', '16000', '-f', 's16le', '-'];
}
const useSource = (args) => voice.setRecorderCommandForTests(FFMPEG, args);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(pred, ms = 5000, what = 'condition') {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

function record(session) {
  const ev = { states: [], texts: [], finals: [], levels: [], errors: [], t0: Date.now(), listeningAt: null };
  session.on('state', (s) => {
    ev.states.push(s);
    if (s === 'listening') ev.listeningAt = Date.now() - ev.t0;
  });
  session.on('text', (t, final) => (final ? ev.finals : ev.texts).push(t));
  session.on('level', (l) => ev.levels.push(l));
  session.on('error', (e) => ev.errors.push(e));
  return ev;
}

const settings = (over = {}) => ({ provider: 'elevenlabs', realtime: true, ...over });

/** Accepts TCP connections and never answers: a dead network past the SYN. */
async function blackhole() {
  const sockets = new Set();
  const server = net.createServer((s) => {
    sockets.add(s);
    s.on('error', () => {});
    s.on('close', () => sockets.delete(s));
    s.resume();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => {
      for (const s of sockets) s.destroy();
      return new Promise((r) => server.close(r));
    },
  };
}

const mock = new MockServer();

before(async () => {
  await mock.listen();
});

beforeEach(() => {
  mock.reset();
  process.env.CODING_ELEVENLABS_BASE = mock.base;
  process.env.CODING_OPENAI_BASE = mock.base;
  process.env.ELEVENLABS_API_KEY = KEY;
  voice.setVoiceTimingsForTests(null);
  // Safety net: a test that forgets to pick a source still never opens the real microphone.
  voice.setRecorderCommandForTests(FFMPEG ?? '/nonexistent/ffmpeg', sine(1));
});

after(async () => {
  voice.setRecorderCommandForTests(null);
  await mock.close();
});

// ---- Pure helpers -------------------------------------------------------------------------------

test('WAV header is a canonical 44-byte mono 16 kHz s16le header', () => {
  const wav = voice.pcmToWav(Buffer.alloc(1001, 1)); // odd length: the partial sample is dropped
  assert.equal(wav.length, 44 + 1000);
  assert.deepEqual(parseWav(wav), {
    riffSize: 36 + 1000,
    fmtTag: 'fmt ',
    fmtSize: 16,
    format: 1,
    channels: 1,
    sampleRate: 16000,
    byteRate: 32000,
    blockAlign: 2,
    bits: 16,
    dataTag: 'data',
    dataBytes: 1000,
    actualData: 1000,
  });
  // A list of chunks is concatenated in order.
  const chunked = voice.pcmToWav([Buffer.from([1, 2]), Buffer.from([3, 4, 5, 6])]);
  assert.deepEqual([...chunked.subarray(44)], [1, 2, 3, 4, 5, 6]);
  assert.equal(chunked.readUInt32LE(40), 6);
  assert.equal(voice.wavHeader(0).length, 44);
});

test('level meter maps RMS onto -60..0 dBFS', () => {
  const { pcmLevel, levelFromRms } = voice.voiceInternals;
  const n = 1600;
  const sineBuf = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) sineBuf.writeInt16LE(Math.round(32767 * 0.125 * Math.sin((2 * Math.PI * 440 * i) / 16000)), i * 2);
  // 1/8 amplitude sine: RMS 0.088 = -21 dBFS -> 0.65
  assert.ok(Math.abs(pcmLevel(sineBuf) - 0.649) < 0.01, `sine level ${pcmLevel(sineBuf)}`);
  assert.equal(pcmLevel(Buffer.alloc(3200)), 0);
  const square = Buffer.alloc(3200);
  for (let i = 0; i < 1600; i++) square.writeInt16LE(i % 2 ? 32767 : -32768, i * 2);
  assert.ok(pcmLevel(square) > 0.99);
  assert.equal(levelFromRms(0.001), 0); // -60 dBFS floor
  assert.equal(levelFromRms(0), 0);
});

test('segments join with spaces, but not between CJK text', () => {
  const { joinSegments } = voice.voiceInternals;
  assert.equal(joinSegments(['hello world', ' how are you ', '', 'fine']), 'hello world how are you fine');
  assert.equal(joinSegments(['你好', '世界']), '你好世界');
  assert.equal(joinSegments(['こんにちは。', 'OK']), 'こんにちは。OK');
  assert.equal(joinSegments([]), '');
});

test('device list parsers', () => {
  const { parseAvfoundationDevices, parseSystemProfilerAudio, parseDshowDevices, parsePactlSources, parseArecordList } = voice.voiceInternals;
  assert.deepEqual(parseAvfoundationDevices(fixture('voice-avfoundation-devices.txt')), [
    { index: 0, name: 'iPhone Microphone' },
    { index: 1, name: 'MacBook Air Microphone' },
  ]);
  // The default input is not index 0 here, which is why the recorder uses ":default", not ":0".
  assert.deepEqual(parseSystemProfilerAudio(fixture('voice-system-profiler-audio.json')), {
    inputs: ['iPhone Microphone', 'MacBook Air Microphone'],
    defaultInput: 'MacBook Air Microphone',
  });
  assert.deepEqual(parseSystemProfilerAudio('not json'), { inputs: [], defaultInput: null });

  const dshowNew = [
    '[dshow @ 0000020b0d0d7b80] "Integrated Camera" (video)',
    '[dshow @ 0000020b0d0d7b80]   Alternative name "@device_pnp_\\\\?\\usb#vid_04f2"',
    '[dshow @ 0000020b0d0d7b80] "Microphone Array (Realtek(R) Audio)" (audio)',
    '[dshow @ 0000020b0d0d7b80]   Alternative name "@device_cm_{33D9A762-90C8-11D0-BD43-00A0C911CE86}\\wave_{1}"',
    '[dshow @ 0000020b0d0d7b80] "Headset (Jabra)" (audio)',
  ].join('\n');
  assert.deepEqual(parseDshowDevices(dshowNew), ['Microphone Array (Realtek(R) Audio)', 'Headset (Jabra)']);
  const dshowOld = [
    '[dshow @ 0x1] DirectShow video devices (some may be both video and audio devices)',
    '[dshow @ 0x1]  "Integrated Camera"',
    '[dshow @ 0x1] DirectShow audio devices',
    '[dshow @ 0x1]  "Microphone (Realtek High Definition Audio)"',
  ].join('\n');
  assert.deepEqual(parseDshowDevices(dshowOld), ['Microphone (Realtek High Definition Audio)']);

  const pactl = [
    'Source #0',
    '\tState: SUSPENDED',
    '\tName: alsa_output.pci-0000_00_1f.3.analog-stereo.monitor',
    '\tDescription: Monitor of Built-in Audio',
    'Source #1',
    '\tName: alsa_input.pci-0000_00_1f.3.analog-stereo',
    '\tDescription: Built-in Audio Analog Stereo',
  ].join('\n');
  assert.deepEqual(parsePactlSources(pactl), [{ id: 'alsa_input.pci-0000_00_1f.3.analog-stereo', name: 'Built-in Audio Analog Stereo' }]);
  const arecord = ['null', '    Discard all samples', 'default', '    Default ALSA Output', 'sysdefault:CARD=PCH', '    HDA Intel PCH, ALC3246 Analog', '    Default Audio Device'].join('\n');
  assert.deepEqual(parseArecordList(arecord), [
    { id: 'default', name: 'Default ALSA Output' },
    { id: 'sysdefault:CARD=PCH', name: 'HDA Intel PCH, ALC3246 Analog' },
  ]);
});

test('macOS capture plan: ":default" first, list-and-retry only when ffmpeg rejects the device', async () => {
  // Pure plan logic with fixture-backed device sources: nothing is spawned, no device is opened.
  const { macCapturePlan, parseAvfoundationDevices, parseSystemProfilerAudio } = voice.voiceInternals;
  const src = {
    listAvfoundation: async () => parseAvfoundationDevices(fixture('voice-avfoundation-devices.txt')),
    profile: async () => parseSystemProfilerAudio(fixture('voice-system-profiler-audio.json')),
  };
  const input = (cmd) => cmd && cmd.args[cmd.args.indexOf('-i') + 1];
  const rejected = { message: 'exited', stderr: '[AVFoundation indev] Audio device not found' };
  const otherFailure = { message: 'exited', stderr: 'Input/output error' };

  let next = macCapturePlan('/x/ffmpeg', undefined, src);
  const first = await next(null);
  assert.equal(input(first), ':default');
  assert.deepEqual(first.args.slice(0, 6), ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'avfoundation']);
  assert.deepEqual(first.args.slice(-9), ['-ac', '1', '-ar', '16000', '-flush_packets', '1', '-f', 's16le', '-']);
  // An ffmpeg without the alias: resolve the system default input (index 1 here, not 0) by name.
  assert.equal(input(await next(rejected)), ':1');
  assert.equal(await next(rejected), null);

  next = macCapturePlan('/x/ffmpeg', undefined, src);
  await next(null);
  assert.equal(await next(otherFailure), null, 'only a rejected device spec triggers the retry');

  next = macCapturePlan('/x/ffmpeg', 'macbook', src);
  assert.equal(input(await next(null)), ':macbook');
  assert.equal(input(await next(rejected)), ':1', 'case-insensitive prefix match');

  next = macCapturePlan('/x/ffmpeg', 'Studio: Mic', src); // ':' would split ffmpeg's spec: resolve first
  await assert.rejects(next(null), /Input device "Studio: Mic" not found\. Available: iPhone Microphone, MacBook Air Microphone/);

  next = macCapturePlan('/x/ffmpeg', '1', src);
  assert.equal(input(await next(null)), ':1');
  assert.equal(await next(rejected), null, 'never retries the same spec');
});

test('the words to expect: the user\'s own first, and never more than the service takes', () => {
  const c = { voice: { terms: ['Zebra', 'ssh', ' a<b> ', 'one two three four five six', 'x'.repeat(51), ''] }, groups: { Local: {}, zebra: {} } };
  const t = voiceTerms(c);
  assert.deepEqual(t.slice(0, 4), ['Zebra', 'ssh', 'a b', 'Local']);
  assert.ok(t.includes('Claude Code') && !t.includes('SSH'), 'no word twice');
  assert.ok(COMMON.every((x) => voiceTerms({ voice: {}, groups: {} }).includes(x)), 'all the common ones fit');
  const many = fitTerms(Array.from({ length: 300 }, (_, i) => `term${i}`));
  assert.ok(many.length === 100 && many.join('').length <= 1000);
  assert.ok(fitTerms(Array.from({ length: 90 }, (_, i) => `a longer term, number ${i}`)).join('').length <= 1000);
});

test('endpoint URLs honour the base override', () => {
  const { realtimeUrl, apiUrl } = voice.voiceInternals;
  process.env.CODING_ELEVENLABS_BASE = 'http://127.0.0.1:1234';
  assert.equal(
    realtimeUrl({ language: 'en' }),
    'ws://127.0.0.1:1234/v1/speech-to-text/realtime?model_id=scribe_v3_live&audio_format=pcm_16000&commit_strategy=manual&no_verbatim=true&language_code=en',
  );
  process.env.CODING_ELEVENLABS_BASE = 'https://proxy.example/eleven/v1/';
  assert.equal(realtimeUrl({ model: 'scribe_x_realtime' }), 'wss://proxy.example/eleven/v1/speech-to-text/realtime?model_id=scribe_x_realtime&audio_format=pcm_16000&commit_strategy=manual&no_verbatim=true');
  delete process.env.CODING_ELEVENLABS_BASE;
  assert.ok(realtimeUrl({}).startsWith('wss://api.elevenlabs.io/v1/speech-to-text/realtime?'));
  const auto = new URL(realtimeUrl({ terms: ['Claude Code', 'SSH'] })).searchParams;
  assert.deepEqual([auto.get('multilang_mode'), auto.get('language_code'), auto.getAll('keyterms')], ['true', null, ['Claude Code', 'SSH']], 'two languages in one sentence, and the words to expect');
  assert.equal(apiUrl('https://api.openai.com', '/audio/transcriptions'), 'https://api.openai.com/v1/audio/transcriptions');
  assert.equal(apiUrl('http://h/v1', '/models'), 'http://h/v1/models');
});

test('resolveVoiceKey: settings first, then the provider env vars', () => {
  delete process.env.ELEVENLABS_API_KEY;
  assert.equal(voice.resolveVoiceKey(settings()), undefined);
  process.env.XI_API_KEY = 'xi';
  assert.equal(voice.resolveVoiceKey(settings()), 'xi');
  process.env.ELEVENLABS_API_KEY = 'el';
  assert.equal(voice.resolveVoiceKey(settings()), 'el');
  assert.equal(voice.resolveVoiceKey(settings({ apiKey: 'literal' })), 'literal');
  process.env.MY_VOICE_KEY = 'from-env';
  assert.equal(voice.resolveVoiceKey(settings({ apiKey: '$MY_VOICE_KEY' })), 'from-env');
  assert.equal(voice.resolveVoiceKey(settings({ apiKey: 'env:MY_VOICE_KEY' })), 'from-env');
  assert.equal(voice.resolveVoiceKey({ provider: 'openai', realtime: false }), undefined);
  process.env.OPENAI_API_KEY = 'oa';
  assert.equal(voice.resolveVoiceKey({ provider: 'openai', realtime: false }), 'oa');
  for (const k of ['XI_API_KEY', 'OPENAI_API_KEY', 'MY_VOICE_KEY']) delete process.env[k];
});

// ---- Realtime -----------------------------------------------------------------------------------

test('realtime happy path with a synthetic tone', { skip: NO_FFMPEG }, async (t) => {
  useSource(sine(5, { re: true }));
  const s = voice.startVoice(settings({ language: 'en' }));
  const ev = record(s);
  await waitUntil(() => ev.texts.length > 0, 4000, 'live text');
  await sleep(900);
  const t0 = Date.now();
  const text = await s.stop();
  const stopMs = Date.now() - t0;

  t.diagnostic(`listening after ${ev.listeningAt} ms, stop() took ${stopMs} ms, ${ev.levels.length} level events`);
  assert.equal(text, 'hello world');
  assert.deepEqual(ev.finals, ['hello world']);
  assert.deepEqual(ev.states, ['starting', 'listening', 'finalizing', 'done']);
  assert.ok(ev.texts.includes('hello'), `live texts: ${ev.texts}`);
  assert.deepEqual(ev.errors, []);
  assert.ok(ev.listeningAt < 1500, `listening after ${ev.listeningAt} ms`);
  assert.ok(stopMs < 1500, `stop took ${stopMs} ms`);
  // ~10 levels a second, all for a steady -21 dBFS tone.
  assert.ok(ev.levels.length >= 10, `levels: ${ev.levels.length}`);
  assert.ok(ev.levels.every((l) => l >= 0 && l <= 1));
  assert.ok(ev.levels.every((l) => Math.abs(l - 0.649) < 0.03), `levels: ${ev.levels.slice(0, 5)}`);

  assert.equal(mock.sessions.length, 1);
  const sess = mock.sessions[0];
  assert.equal(sess.headers['xi-api-key'], KEY);
  assert.equal(sess.url.pathname, '/v1/speech-to-text/realtime');
  assert.deepEqual(Object.fromEntries(sess.url.searchParams), { model_id: 'scribe_v3_live', audio_format: 'pcm_16000', commit_strategy: 'manual', no_verbatim: 'true', language_code: 'en' });
  assert.deepEqual(sess.invalid, []);
  assert.ok(sess.chunkSizes.every((n) => n > 0 && n <= 8000 && n % 2 === 0), `chunk sizes ${sess.chunkSizes}`);
  assert.ok(sess.chunkSizes.slice(0, -1).every((n) => n >= 3200), `chunks under 100 ms: ${sess.chunkSizes}`);
  assert.ok(sess.audioBytes >= 32000, `sent ${sess.audioBytes} bytes`);
  const last = sess.messages.at(-1);
  assert.deepEqual(last, { message_type: 'input_audio_chunk', audio_base_64: '', commit: true, sample_rate: 16000 });
  assert.equal(sess.commitRequests, 1);
  await waitUntil(() => sess.closed, 2000, 'socket close');
  // A second stop() returns the same result without doing anything.
  assert.equal(await s.stop(), 'hello world');
});

test('accumulates committed segments plus the current partial', { skip: NO_FFMPEG }, async () => {
  // The mock commits by itself after 0.5 s of audio, like the real server does every ~36 s.
  mock.reset({ autoCommitBytes: 16000 });
  useSource(sine(5, { re: true }));
  const s = voice.startVoice(settings());
  const ev = record(s);
  await waitUntil(() => ev.texts.includes('hello world how are'), 4000, 'second segment partial');
  const text = await s.stop();
  assert.equal(text, 'hello world how are you');
  // Every event carries the full text: the committed first segment is never dropped.
  assert.ok(ev.texts.includes('hello world'), `texts: ${ev.texts}`);
  assert.ok(ev.texts.includes('hello world how'), `texts: ${ev.texts}`);
  assert.ok(ev.texts.every((t) => t.startsWith('hello')), `texts: ${ev.texts}`);
  // Keepalives (repeated and empty partials) produce no events.
  for (let i = 1; i < ev.texts.length; i++) assert.notEqual(ev.texts[i], ev.texts[i - 1]);
  assert.deepEqual(ev.finals, ['hello world how are you']);
});

test('audio captured before the socket opens is buffered and sent', { skip: NO_FFMPEG }, async () => {
  // The whole 1.5 s source is captured (instantly) long before the handshake completes at 700 ms.
  mock.reset({ upgradeDelayMs: 700, commitText: ({ total }) => `heard ${total} bytes` });
  useSource(sine(1.5));
  const s = voice.startVoice(settings());
  const ev = record(s);
  // The finite source ends by itself, which finalizes the session without stop().
  await waitUntil(() => ev.states.includes('done') || ev.states.includes('error'), 5000, 'session end');
  assert.equal(await s.stop(), 'heard 48000 bytes');
  assert.deepEqual(ev.errors, []);
  const sess = mock.sessions[0];
  assert.equal(sess.audioBytes, 48000); // 1.5 s × 32000 B/s: nothing lost
  assert.ok(sess.chunkSizes.every((n) => n <= 8000), `chunk sizes ${sess.chunkSizes}`);
  assert.deepEqual(sess.invalid, []);
});

test('refused handshake falls back to batch with the buffered audio', { skip: NO_FFMPEG }, async () => {
  // 403 rather than 401: undici's fetch retries a 401 once (the spec's authentication fetch), which
  // would make the handshake count below 2.
  mock.reset({ rejectUpgrade: 403 });
  useSource(sine(3, { re: true }));
  const s = voice.startVoice(settings({ language: 'en' }));
  const ev = record(s);
  await waitUntil(() => ev.states.includes('listening'), 3000, 'listening');
  await sleep(1200);
  const text = await s.stop();
  assert.deepEqual(ev.errors, [], 'a successful fallback is not reported as an error');
  assert.equal(mock.upgrades.length, 1);
  assert.equal(mock.batch.length, 1);
  const b = mock.batch[0];
  assert.equal(text, `batch ${b.wav.dataBytes} bytes`);
  assert.ok(b.wav.dataBytes >= 32000, `uploaded ${b.wav.dataBytes} bytes`);
  assert.equal(b.headers['xi-api-key'], KEY);
  assert.deepEqual(b.fields.model_id, ['scribe_v3']);
  assert.deepEqual(b.fields.language_code, ['en']);
  assert.deepEqual(b.fields.tag_audio_events, ['false']);
  assert.deepEqual(b.fields.no_verbatim, ['true']);
  assert.equal(b.file.name, 'audio.wav');
  assert.equal(b.file.type, 'audio/wav');
  assert.equal(b.wav.sampleRate, 16000);
  assert.equal(b.wav.channels, 1);
  assert.equal(b.wav.bits, 16);
  assert.equal(b.wav.actualData, b.wav.dataBytes);
  assert.deepEqual(ev.finals, [text]);
});

test('an error message from the server mid-session falls back to batch', { skip: NO_FFMPEG }, async () => {
  mock.reset({ errorAfterOpen: 'quota_exceeded' });
  useSource(sine(1.5));
  const s = voice.startVoice(settings());
  const ev = record(s);
  await waitUntil(() => ev.states.includes('done') || ev.states.includes('error'), 6000, 'session end');
  assert.equal(await s.stop(), 'batch 48000 bytes');
  assert.deepEqual(ev.errors, []);
  assert.equal(mock.batch.length, 1);
});

test('when realtime and batch both fail the error names both', { skip: NO_FFMPEG }, async () => {
  mock.reset({ rejectUpgrade: 401 });
  process.env.ELEVENLABS_API_KEY = 'wrong-key';
  useSource(sine(1.5));
  const s = voice.startVoice(settings());
  const ev = record(s);
  await waitUntil(() => ev.states.includes('error'), 6000, 'error state');
  assert.equal(await s.stop(), '');
  assert.equal(ev.errors.length, 1);
  assert.match(ev.errors[0].message, /ElevenLabs HTTP 401: Invalid API key/);
  assert.match(ev.errors[0].message, /realtime:/);
  assert.deepEqual(ev.finals, []);
});

test('an automatic commit crossing the final one: the last segment is still collected', { skip: NO_FFMPEG }, async () => {
  mock.reset({ crossedCommit: true });
  // Pretend every utterance is long enough for the crossing to be possible.
  voice.setVoiceTimingsForTests({ autoCommitRiskMs: 0 });
  useSource(sine(5, { re: true }));
  const s = voice.startVoice(settings());
  const ev = record(s);
  await waitUntil(() => ev.texts.length > 0, 4000, 'live text');
  assert.equal(await s.stop(), 'hello world how are you');
});

test('short utterances do not wait for a crossed commit', { skip: NO_FFMPEG }, async () => {
  mock.reset({ crossedCommit: true });
  useSource(sine(5, { re: true }));
  const s = voice.startVoice(settings());
  const ev = record(s);
  await waitUntil(() => ev.texts.length > 0, 4000, 'live text');
  const t0 = Date.now();
  assert.equal(await s.stop(), 'hello world');
  assert.ok(Date.now() - t0 < 500);
});

test('socket stuck connecting (e.g. a proxy blocking upgrades): batch after the open wait', { skip: NO_FFMPEG }, async () => {
  mock.reset({ upgradeDelayMs: 5000 });
  voice.setVoiceTimingsForTests({ openWaitMs: 400 });
  useSource(sine(3, { re: true }));
  const s = voice.startVoice(settings());
  const ev = record(s);
  await waitUntil(() => ev.states.includes('listening'), 3000, 'listening');
  await sleep(600);
  const t0 = Date.now();
  const text = await s.stop();
  const ms = Date.now() - t0;
  assert.equal(text, `batch ${mock.batch[0].wav.dataBytes} bytes`);
  assert.ok(ms >= 350 && ms < 1500, `stop took ${ms} ms`);
  assert.deepEqual(ev.errors, []);
  assert.equal(mock.sessions.length, 0, 'the socket never opened');
  mock.dropAll();
});

test('realtime server that never answers the commit: stop() keeps the partial text', { skip: NO_FFMPEG }, async () => {
  mock.reset({ ignoreCommit: true });
  voice.setVoiceTimingsForTests({ finalizeMs: 800, stopDeadlineMs: 2500 });
  useSource(sine(5, { re: true }));
  const s = voice.startVoice(settings());
  const ev = record(s);
  await waitUntil(() => ev.texts.includes('hello'), 4000, 'partial');
  const t0 = Date.now();
  const text = await s.stop();
  const ms = Date.now() - t0;
  assert.equal(text, 'hello');
  assert.ok(ms >= 700 && ms < 2000, `stop took ${ms} ms`);
  assert.deepEqual(ev.errors, []);
  assert.equal(mock.batch.length, 0);
});

test('silent server and hanging batch: stop() still resolves by the deadline', { skip: NO_FFMPEG }, async () => {
  mock.reset({ silent: true, batchHang: true });
  voice.setVoiceTimingsForTests({ finalizeMs: 800, stopDeadlineMs: 2000 });
  useSource(sine(5, { re: true }));
  const s = voice.startVoice(settings());
  const ev = record(s);
  await waitUntil(() => ev.states.includes('listening'), 3000, 'listening');
  await sleep(500);
  const t0 = Date.now();
  const text = await s.stop();
  const ms = Date.now() - t0;
  assert.equal(text, '');
  assert.ok(ms < 2600, `stop took ${ms} ms`);
  assert.equal(ev.errors.length, 1);
  assert.match(ev.errors[0].message, /timed out/);
  assert.equal(ev.states.at(-1), 'error');
  mock.dropAll();
});

test('dead network: stop() resolves within the default deadline', { skip: NO_FFMPEG, timeout: 15000 }, async () => {
  const hole = await blackhole();
  try {
    process.env.CODING_ELEVENLABS_BASE = hole.base;
    useSource(sine(15, { re: true }));
    const s = voice.startVoice(settings());
    const ev = record(s);
    await waitUntil(() => ev.states.includes('listening'), 3000, 'listening');
    await sleep(400);
    const t0 = Date.now();
    const text = await s.stop();
    const ms = Date.now() - t0;
    assert.equal(text, '');
    assert.ok(ms < 8000, `stop took ${ms} ms`);
    assert.equal(ev.errors.length, 1);
    assert.match(ev.errors[0].message, /timed out/);
    assert.equal(ev.states.at(-1), 'error');
  } finally {
    await hole.close();
  }
});

// ---- Batch providers ----------------------------------------------------------------------------

test('batch mode: no socket, scribe_v3 falls back to scribe_v2 on a model error', { skip: NO_FFMPEG }, async () => {
  mock.reset({ rejectModels: ['scribe_v3'] });
  useSource(sine(1.5));
  const s = voice.startVoice(settings({ realtime: false }));
  const ev = record(s);
  await waitUntil(() => ev.states.includes('done') || ev.states.includes('error'), 6000, 'session end');
  assert.equal(await s.stop(), 'batch 48000 bytes');
  assert.equal(mock.upgrades.length, 0);
  assert.deepEqual(
    mock.batch.map((b) => b.fields.model_id[0]),
    ['scribe_v3', 'scribe_v2'],
  );
  assert.deepEqual(ev.texts, [], 'batch mode has no live text');
  assert.deepEqual(ev.finals, ['batch 48000 bytes']);
});

test('an explicit model is used as is, without fallback', { skip: NO_FFMPEG }, async () => {
  mock.reset({ rejectModels: ['scribe_custom'] });
  useSource(sine(1.5));
  const s = voice.startVoice(settings({ realtime: false, model: 'scribe_custom' }));
  const ev = record(s);
  await waitUntil(() => ev.states.includes('error'), 6000, 'error');
  assert.equal(mock.batch.length, 1);
  assert.match(ev.errors[0].message, /HTTP 400: Model scribe_custom does not exist/);
});

test('OpenAI batch: model fallback and the right language field per model', { skip: NO_FFMPEG }, async () => {
  mock.reset({ rejectModels: ['gpt-transcribe'] });
  process.env.OPENAI_API_KEY = KEY;
  try {
    useSource(sine(1.5));
    const s = voice.startVoice({ provider: 'openai', realtime: true, language: 'de' });
    const ev = record(s);
    await waitUntil(() => ev.states.includes('done') || ev.states.includes('error'), 6000, 'session end');
    assert.deepEqual(ev.errors, []);
    assert.equal(await s.stop(), 'batch 48000 bytes');
    assert.equal(mock.upgrades.length, 0, 'OpenAI never opens a realtime socket');
    const [first, second] = mock.batch;
    assert.equal(first.path, '/v1/audio/transcriptions');
    assert.equal(first.headers.authorization, `Bearer ${KEY}`);
    assert.deepEqual(first.fields.model, ['gpt-transcribe']);
    assert.deepEqual(first.fields['languages[]'], ['de']);
    assert.equal(first.fields.language, undefined);
    assert.deepEqual(first.fields.response_format, ['json']);
    assert.deepEqual(second.fields.model, ['gpt-4o-mini-transcribe']);
    assert.deepEqual(second.fields.language, ['de']);
    assert.equal(second.fields['languages[]'], undefined);
    assert.equal(second.file.name, 'audio.wav');
    assert.equal(second.wav.dataBytes, 48000);
  } finally {
    delete process.env.OPENAI_API_KEY;
  }
});

// ---- Recorder failures and lifecycle ------------------------------------------------------------

test('missing recorder binary: clear error with install hint', async () => {
  voice.setRecorderCommandForTests('/nonexistent/bin/ffmpeg', sine(1));
  const s = voice.startVoice(settings());
  const ev = record(s);
  await waitUntil(() => ev.states.includes('error'), 3000, 'error');
  assert.equal(await s.stop(), '');
  assert.equal(ev.errors.length, 1);
  assert.match(ev.errors[0].message, /Audio recorder not found: \/nonexistent\/bin\/ffmpeg/);
  const hint = process.platform === 'darwin' ? /brew install ffmpeg/ : process.platform === 'win32' ? /winget/ : /apt install ffmpeg/;
  assert.match(ev.errors[0].message, hint);
  assert.deepEqual(ev.states, ['starting', 'error']);
});

test('recorder that never delivers audio fails fast with the microphone hint', async () => {
  voice.setVoiceTimingsForTests({ firstDataMs: 600 });
  voice.setRecorderCommandForTests(process.execPath, ['-e', 'setTimeout(() => {}, 20000)']);
  const t0 = Date.now();
  const s = voice.startVoice(settings());
  const ev = record(s);
  await waitUntil(() => ev.states.includes('error'), 3000, 'error');
  assert.ok(Date.now() - t0 < 1500);
  assert.match(ev.errors[0].message, /No audio from the microphone after 0.6 s/);
  if (process.platform === 'darwin') assert.match(ev.errors[0].message, /Privacy & Security → Microphone/);
  assert.equal(await s.stop(), '');
});

test('recorder that exits before any audio reports its stderr', { skip: NO_FFMPEG }, async () => {
  useSource(['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'lavfi', '-i', 'nosuchfilter=x', '-f', 's16le', '-']);
  const s = voice.startVoice(settings());
  const ev = record(s);
  await waitUntil(() => ev.states.includes('error'), 3000, 'error');
  assert.match(ev.errors[0].message, /exited \(code \d+\) before capturing any audio: .*nosuchfilter/i);
});

test('a microphone delivering only digital zeros is reported', { skip: NO_FFMPEG }, async () => {
  useSource(['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', '5', '-f', 's16le', '-']);
  const s = voice.startVoice(settings());
  const ev = record(s);
  await waitUntil(() => ev.states.includes('error'), 3000, 'error');
  assert.match(ev.errors[0].message, /only silence/);
  if (process.platform === 'darwin') assert.match(ev.errors[0].message, /Microphone/);
});

test('missing API key fails before recording', async () => {
  delete process.env.ELEVENLABS_API_KEY;
  const s = voice.startVoice(settings());
  const ev = record(s);
  await waitUntil(() => ev.states.includes('error'), 2000, 'error');
  assert.match(ev.errors[0].message, /No ElevenLabs API key.*ELEVENLABS_API_KEY/);
  assert.equal(mock.upgrades.length, 0);
});

test('cancel() stops everything and emits nothing more', { skip: NO_FFMPEG }, async () => {
  useSource(sine(10, { re: true }));
  const s = voice.startVoice(settings());
  const ev = record(s);
  await waitUntil(() => ev.texts.length > 0, 4000, 'live text');
  const pending = s.stop(); // stop then cancel: the pending stop resolves '' at once
  s.cancel();
  assert.equal(await pending, '');
  const counts = [ev.states.length, ev.texts.length, ev.levels.length, ev.finals.length];
  await sleep(400);
  assert.deepEqual([ev.states.length, ev.texts.length, ev.levels.length, ev.finals.length], counts);
  assert.deepEqual(ev.errors, []);
  await waitUntil(() => mock.sessions[0].closed, 2000, 'socket closed');
  assert.equal(await s.stop(), '');
});

test('stop() right after start resolves with nothing', async () => {
  const s = voice.startVoice(settings());
  const ev = record(s);
  assert.equal(await s.stop(), '');
  assert.deepEqual(ev.finals, ['']);
  assert.equal(ev.states.at(-1), 'done');
  await sleep(200);
  assert.equal(mock.upgrades.length, 0);
});

// ---- Doctor -------------------------------------------------------------------------------------

test('voiceDoctor reports recorder, key and endpoint without recording', async () => {
  const good = await voice.voiceDoctor(settings());
  assert.equal(good.ok, true, good.lines.join('\n'));
  assert.ok(good.lines.some((l) => /✓ recorder: test override/.test(l)));
  assert.ok(good.lines.some((l) => /✓ API key: ELEVENLABS_API_KEY/.test(l)));
  assert.ok(good.lines.some((l) => /✓ ElevenLabs API reachable: .*HTTP 200.*key accepted/.test(l)));
  assert.equal(mock.gets.at(-1).headers['xi-api-key'], KEY);

  process.env.ELEVENLABS_API_KEY = 'nope';
  const rejected = await voice.voiceDoctor(settings());
  assert.equal(rejected.ok, false);
  assert.ok(rejected.lines.some((l) => /✗ ElevenLabs API rejected the key.*Invalid API key/.test(l)), rejected.lines.join('\n'));

  delete process.env.ELEVENLABS_API_KEY;
  process.env.CODING_ELEVENLABS_BASE = 'http://127.0.0.1:9'; // discard port: connection refused
  const offline = await voice.voiceDoctor(settings());
  assert.equal(offline.ok, false);
  assert.ok(offline.lines.some((l) => /✗ API key: missing/.test(l)));
  assert.ok(offline.lines.some((l) => /✗ cannot reach ElevenLabs API/.test(l)), offline.lines.join('\n'));

  process.env.OPENAI_API_KEY = KEY;
  const oa = await voice.voiceDoctor({ provider: 'openai', realtime: false });
  assert.equal(oa.ok, true, oa.lines.join('\n'));
  assert.equal(mock.gets.at(-1).headers.authorization, `Bearer ${KEY}`);
  delete process.env.OPENAI_API_KEY;
});

// ---- Region blocks and the voice proxy ----------------------------------------------------------

/**
 * A forward proxy that sends everything to 127.0.0.1, whatever host was asked for, and logs that host.
 * undici tunnels https/wss targets with CONNECT and sends plain-http ones (the mocks) in absolute form,
 * WebSocket upgrades included, so all three are handled.
 */
async function forwardProxy() {
  const hosts = [];
  const sockets = new Set();
  const track = (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
    s.on('error', () => {});
    return s;
  };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url);
    hosts.push(u.host);
    const up = http.request({ host: '127.0.0.1', port: u.port, method: req.method, path: u.pathname + u.search, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    up.on('error', () => res.destroy());
    req.pipe(up);
  });
  server.on('connection', track);
  const splice = (client, port, first, head) => {
    const up = track(
      net.connect(port, '127.0.0.1', () => {
        if (first) up.write(first);
        if (head.length) up.write(head);
        up.pipe(client);
        client.pipe(up);
      }),
    );
    up.on('error', () => client.destroy());
    client.on('error', () => up.destroy());
  };
  server.on('connect', (req, client, head) => {
    hosts.push(req.url);
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    splice(client, Number(req.url.split(':').pop()), '', head);
  });
  server.on('upgrade', (req, client, head) => {
    const u = new URL(req.url);
    hosts.push(u.host);
    const lines = [`${req.method} ${u.pathname}${u.search} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
    splice(client, Number(u.port), lines.join('\r\n') + '\r\n\r\n', head);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    hosts,
    close: () => {
      for (const s of sockets) s.destroy();
      return new Promise((r) => server.close(r));
    },
  };
}

test('an HTML page in an error body becomes its title', () => {
  assert.equal(errorDetail('<!DOCTYPE html>\n<html><head><title>Access restricted | ElevenLabs</title></head><body>…</body></html>'), 'an HTML page "Access restricted | ElevenLabs"');
  assert.equal(errorDetail('<html><body>no title</body></html>'), 'an HTML page instead of an API response');
  assert.equal(errorDetail('{"detail":{"status":"quota_exceeded","message":"Quota exceeded"}}'), 'Quota exceeded (quota_exceeded)');
  assert.match(redirectMessage('ElevenLabs', 302, 'https://geo-restriction.elevenlabs.io/'), /^ElevenLabs is not available from this network: it redirects to geo-restriction\.elevenlabs\.io\. .*\/voice → Proxy/);
  assert.equal(redirectMessage('ElevenLabs', 301, 'https://example.com/moved'), 'ElevenLabs HTTP 301: redirects to https://example.com/moved');
});

test('a region block in batch mode is reported as such, without following it to the HTML page', { skip: NO_FFMPEG }, async () => {
  mock.reset({ geoRedirect: true });
  useSource(sine(1));
  const s = voice.startVoice(settings({ realtime: false }));
  const ev = record(s);
  await waitUntil(() => ev.states.includes('error') || ev.states.includes('done'), 6000, 'session end');
  assert.equal(await s.stop(), '');
  assert.equal(ev.errors.length, 1);
  const msg = ev.errors[0].message;
  assert.match(msg, /^ElevenLabs is not available from this network: it redirects to 127\.0\.0\.1:\d+\. Send voice through a proxy: \/voice → Proxy\.$/);
  assert.equal(mock.batch.length, 0, 'the 302 came before the upload was read');
  assert.equal(mock.geoPageHits, 0, 'the redirect is not followed');
});

test('a region block in realtime mode gives one message, not two', { skip: NO_FFMPEG }, async () => {
  mock.reset({ geoRedirect: true });
  useSource(sine(1.5, { re: true }));
  const s = voice.startVoice(settings());
  const ev = record(s);
  await waitUntil(() => ev.states.includes('listening') || ev.errors.length > 0, 3000, 'listening');
  await sleep(500);
  await s.stop();
  assert.equal(mock.upgrades.length, 1);
  assert.equal(ev.errors.length, 1);
  assert.match(ev.errors[0].message, /^ElevenLabs is not available from this network/);
  assert.doesNotMatch(ev.errors[0].message, /realtime|<|DOCTYPE/i);
  assert.equal(mock.geoPageHits, 0);
});

test('voiceDoctor reports a region block instead of "reachable"', async () => {
  mock.reset({ geoRedirect: true });
  const r = await voice.voiceDoctor(settings());
  assert.equal(r.ok, false, r.lines.join('\n'));
  assert.ok(r.lines.includes('  proxy: global (none)'), r.lines.join('\n'));
  assert.ok(r.lines.some((l) => /^✗ ElevenLabs is not available from this network: it redirects to 127\.0\.0\.1:\d+\. Send voice through a proxy: \/voice → Proxy\.$/.test(l)), r.lines.join('\n'));
  assert.ok(!r.lines.some((l) => /reachable/.test(l)), r.lines.join('\n'));
  assert.equal(mock.geoPageHits, 0);
});

test('file: references can name a variable in an env file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'coding-ref-'));
  try {
    writeFileSync(join(dir, 'proxy.env'), '# comment\nOTHER=1\nexport PROXY_URL="http://u:p@127.0.0.1:3128"\nQUOTED=\'single\'\nEMPTY=\n');
    writeFileSync(join(dir, 'key#prod'), 'whole-file\n');
    const f = join(dir, 'proxy.env');
    assert.equal(resolveSecret(`file:${f}#PROXY_URL`), 'http://u:p@127.0.0.1:3128');
    assert.equal(resolveSecret(`file:${f}#QUOTED`), 'single');
    assert.equal(resolveSecret(`file:${f}#OTHER`), '1');
    assert.equal(resolveSecret(`file:${f}#EMPTY`), undefined);
    assert.equal(resolveSecret(`file:${f}#MISSING`), undefined);
    assert.equal(resolveSecret(`file:${join(dir, 'key#prod')}`), 'whole-file', 'a file with # in its name is read whole');
    assert.equal(resolveSecret(`file:${f}`)?.split('\n')[0], '# comment');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveVoiceProxy: URLs, direct, references, and what is refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'coding-proxy-'));
  try {
    writeFileSync(join(dir, 'proxy.env'), 'CLAUDE_PROXY_URL="socks5://127.0.0.1:1080"\nBAD=ftp://x\n');
    const env = join(dir, 'proxy.env');
    assert.deepEqual(voice.resolveVoiceProxy({}), {});
    assert.deepEqual(voice.resolveVoiceProxy({ proxy: '  ' }), {});
    assert.deepEqual(voice.resolveVoiceProxy({ proxy: 'direct' }), { proxy: 'direct' });
    assert.deepEqual(voice.resolveVoiceProxy({ proxy: 'http://h:8080' }), { proxy: 'http://h:8080' });
    assert.deepEqual(voice.resolveVoiceProxy({ proxy: `file:${env}#CLAUDE_PROXY_URL` }), { proxy: 'socks5://127.0.0.1:1080' });
    process.env.MY_STT_PROXY = 'http://127.0.0.1:3128';
    assert.deepEqual(voice.resolveVoiceProxy({ proxy: '$MY_STT_PROXY' }), { proxy: 'http://127.0.0.1:3128' });
    delete process.env.MY_STT_PROXY;
    assert.deepEqual(voice.resolveVoiceProxy({ proxy: '$MY_STT_PROXY' }), { error: 'voice.proxy ($MY_STT_PROXY) is empty or missing' });
    assert.deepEqual(voice.resolveVoiceProxy({ proxy: `file:${env}#NOPE` }), { error: `voice.proxy (file:${env}#NOPE) is empty or missing` });
    assert.deepEqual(voice.resolveVoiceProxy({ proxy: `file:${env}#BAD` }), { error: `voice.proxy (file:${env}#BAD) is not a proxy URL (http://, https://, socks5://)` });
    assert.deepEqual(voice.resolveVoiceProxy({ proxy: 'proxy.local:3128' }), { error: 'voice.proxy is not a proxy URL (http://, https://, socks5://)' });
    assert.equal(voice.voiceProxyLabel({ proxy: 'http://user:secret@h:8080' }), 'http://***:***@h:8080');
    assert.equal(voice.voiceProxyLabel({ proxy: `file:${env}#CLAUDE_PROXY_URL` }), `file:${env}#CLAUDE_PROXY_URL`);
    assert.equal(voice.voiceProxyLabel({}), 'global (none)');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('voice.proxy carries the socket, the upload and the check; nothing goes direct', { skip: NO_FFMPEG }, async () => {
  const proxy = await forwardProxy();
  const dir = mkdtempSync(join(tmpdir(), 'coding-proxy-'));
  // A host that does not resolve: only a request that goes through the proxy can reach the mock.
  const port = new URL(mock.base).port;
  process.env.CODING_ELEVENLABS_BASE = `http://stt.invalid:${port}`;
  try {
    writeFileSync(join(dir, 'proxy.env'), `export CLAUDE_PROXY_URL="${proxy.url}"\n`);
    const ref = `file:${join(dir, 'proxy.env')}#CLAUDE_PROXY_URL`;

    useSource(sine(3, { re: true }));
    const live = voice.startVoice(settings({ proxy: ref }));
    const ev = record(live);
    await waitUntil(() => ev.texts.length > 0, 5000, 'live text through the proxy');
    const text = await live.stop();
    assert.deepEqual(ev.errors, []);
    assert.equal(text, 'hello world');
    assert.equal(mock.sessions.length, 1);

    useSource(sine(1));
    const batch = voice.startVoice(settings({ proxy: ref, realtime: false }));
    const bev = record(batch);
    await waitUntil(() => bev.states.includes('done') || bev.states.includes('error'), 6000, 'batch through the proxy');
    assert.deepEqual(bev.errors, []);
    assert.equal(await batch.stop(), 'batch 32000 bytes');

    const doc = await voice.voiceDoctor(settings({ proxy: ref }));
    assert.equal(doc.ok, true, doc.lines.join('\n'));
    assert.ok(doc.lines.includes(`  proxy: ${ref}`), doc.lines.join('\n'));
    assert.ok(doc.lines.some((l) => /✓ ElevenLabs API reachable: .*HTTP 200.*key accepted/.test(l)), doc.lines.join('\n'));

    assert.ok(proxy.hosts.length >= 3, `through the proxy: ${proxy.hosts.join(', ')}`);
    assert.ok(proxy.hosts.every((h) => h === `stt.invalid:${port}`), proxy.hosts.join(', '));
  } finally {
    rmSync(dir, { recursive: true, force: true });
    await proxy.close();
  }
});

test('a voice.proxy that resolves to nothing stops before recording or sending', async () => {
  const s = voice.startVoice(settings({ proxy: 'file:/nonexistent/proxy.env#CLAUDE_PROXY_URL' }));
  const ev = record(s);
  await waitUntil(() => ev.states.includes('error'), 3000, 'the error');
  assert.equal(await s.stop(), '');
  assert.equal(ev.errors.length, 1);
  assert.equal(ev.errors[0].message, 'voice.proxy (file:/nonexistent/proxy.env#CLAUDE_PROXY_URL) is empty or missing. Fix it in /voice → Proxy.');
  assert.ok(!ev.states.includes('listening'));
  assert.equal(mock.upgrades.length + mock.batch.length, 0);

  const doc = await voice.voiceDoctor(settings({ proxy: 'file:/nonexistent/proxy.env#CLAUDE_PROXY_URL' }));
  assert.equal(doc.ok, false);
  assert.ok(doc.lines.includes('✗ voice.proxy (file:/nonexistent/proxy.env#CLAUDE_PROXY_URL) is empty or missing; nothing was sent'), doc.lines.join('\n'));
  assert.equal(mock.gets.length, 0);
});
