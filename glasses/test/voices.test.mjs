// Every service that writes down speech.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setUp, stand, wait } from './stand.mjs';

let st;
before(async () => { st = await stand(); });
after(async () => { await st.close(); });

const VOICES = { elevenlabs: 'keys', soniox: 'keys', deepgram: 'keys', assemblyai: 'keys', google: 'google', openai: 'openai', groq: 'groq', mistral: 'mistral' };
for (const id of Object.keys(VOICES)) test(`${id} writes down speech${['groq', 'mistral'].includes(id) ? '' : ' while one speaks, and whole when the line breaks'}`, async () => {
  const s = setUp('anthropic', 'claude-sonnet-5-6');
  s.keys = { [id]: `made-up-${id}-key` };
  s.voice = { with: 'auto', language: '', words: ['Claude Code', 'x'.repeat(80)], mic: 'glasses', pause: 2 };
  const g = await st.open({ kept: { settings: s } }), sockets = st.s.sockets.length;
  await g.ask('tell me about Rome', 1.2);
  await g.shows(/You asked: tell me about Rome/);
  const live = !['groq', 'mistral'].includes(id);
  assert.equal(st.s.sockets.length - sockets, live ? 1 : 0);
  if (live) {
    const c = st.s.sockets.at(-1), sent = Math.round(1.3 * 32000);
    assert.ok(c.bytes >= sent * (id === 'openai' ? 1.5 : 1) - 3200, `all of the sound arrived: ${c.bytes}`);
    await g.until(() => true); await wait(100);
    assert.ok(c.closed, 'the line is closed');
    // The line breaks in the middle: the same recording goes whole.
    st.s.drop = 9000;
    const u = st.s.uploads.length;
    await g.ask('the whole recording', 1.2);
    await g.shows(/You asked: the whole recording/, 9000);
    st.s.drop = 0;
    assert.ok(st.s.uploads.length > u);
  } else assert.ok(st.s.uploads.at(-1).wav);
  await g.clean();
  await g.close();
});

test('ElevenLabs is not served in this network: it says so, and where to go', async () => {
  const s = setUp('anthropic', 'claude-sonnet-5-6', { keys: { elevenlabs: 'made-up-key-1234' } });
  const g = await st.open({ kept: { settings: s } });
  st.s.refuse.set('api.elevenlabs.io', { redirect: true });
  await g.ask('hello');
  await g.shows(/ElevenLabs is not available from this network/);
  st.s.refuse.delete('api.elevenlabs.io');
  // The recording is still there.
  await wait(700);
  await g.act('tap');
  await g.shows(/You asked: hello/);
  await g.close();
});
