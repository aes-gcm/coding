// The prompter when people talk fast, and when something does not work.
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
  it('more is said before anything shows: the older question is taken back', async () => {
    st.s.hint = (q) => { const l = q.split('\n').filter((x) => x.startsWith('[')).at(-1) ?? ''; return /second/.test(l) ? 'About the second' : 'About the first'; };
    st.s.slowHint = 1500;
    const g = await start({ pick: 'Without material' });
    await says(g, 'this is the first question', 'other', 0.9);
    await says(g, 'and here is the second one', 'other', 0.9);
    st.s.slowHint = 0;
    await g.shows(/About the second/, 5000);
    assert.doesNotMatch(last().system, /The material/);
    await g.close();
  });

  it('no key for speech, a service that fails, a menu over it: it says so, and nobody is listened to unseen', async () => {
    st.s.hint = () => 'fine';
    const g = await st.open({ kept: { settings: { ...setUp('anthropic', 'claude-sonnet-5-6'), keys: {} }, ...sheet() } });
    await g.system('Prompter');
    await g.pick('Meeting');
    await g.shows(/Nobody can write down speech yet/);
    await g.close();
    const h = await start({});
    st.s.refuse.set('api.openai.com', { code: 401, body: { error: { message: 'revoked' } }, if: (p) => p.endsWith('/responses') });
    await says(h, 'how much is it', 'other');
    await h.shows(/did not accept the key/, 4000);
    st.s.refuse.delete('api.openai.com');
    await h.system('Chats');
    await h.until(() => window.host.mic === null, 2000);
    await h.close();
  });
});
