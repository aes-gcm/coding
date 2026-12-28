// What nobody said is not sent, and what was said is answered without fuss.
import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';
import { same } from '../src/core/prompter.ts';
import { meant } from '../src/voice/meant.ts';
import { setUp, sound, stand, wait } from './stand.mjs';

let st;
before(async () => { st = await stand(); });
after(async () => { await st.close(); });

it('words that come out of silence are told from questions', () => {
  for (const s of ['Да.', 'Да, да.', 'Угу', 'Thank you.', 'you', 'Yes.', 'Субтитры сделал DimaTorzok', 'Продолжение следует...', 'Thanks for watching!', 'ご視聴ありがとうございました', '嗯。', '...', '']) assert.equal(meant(s, 900), false, s);
  for (const s of ['Погода', 'Почему?', 'Да, а сколько это стоит', 'Кто победил в войне 1822 года', 'и что дальше', 'who', 'なぜ', '谁赢了', 'нет, другой поезд']) assert.equal(meant(s, 900), true, s);
  assert.equal(meant('Да', 300, true), true, 'an answer to a question');
  assert.equal(meant('Да', 100, true), false, 'a knock on the glasses');
  assert.ok(same('450 евро, доставка 3 дня', 'Доставка 3 дня, 450 евро'));
  assert.ok(!same('450 евро', '420 евро'));
});

it('a "yes" out of nothing is not sent, and its page goes away by itself; after a question of the model it is', async () => {
  const g = await st.open({ kept: { settings: setUp() } }), sent = () => st.s.asked.filter((a) => a.way).length;
  st.s.answers = { trains: [{ text: 'Two trains go. Shall I look for the way back?' }] };
  await g.ask('Да.');
  await g.shows(/Nothing was heard/);
  assert.equal(sent(), 0);
  await g.shows(/Hold and speak/, 3500);
  await g.ask('trains');
  await g.shows(/way back\?/);
  await g.until(() => !document.querySelector('.composer .send u'));
  assert.match(st.s.asked.at(-1).system, /in a whisper[\s\S]*1812[\s\S]*Do not ask back[\s\S]*Do not repeat/);
  await wait(300);
  await g.ask('Да.');
  await g.shows(/> Да\./);
  assert.equal(sent(), 2);
  await g.clean();
  await g.close();
});

it('the prompter never shows the same again by itself, and "yes" is no news to it', async () => {
  let k = 0;
  st.s.hint = () => ['450 euros with delivery\nIn three days', 'With delivery 450 euros\nThree days', 'Ten percent off from two on'][k++] ?? '-';
  const g = await st.open({ kept: { settings: setUp() } }), says = async (t) => { st.s.heard = t; await g.speak(sound(1, 1.1), 1, 'other'); }, sent = () => st.s.asked.filter((a) => a.way).length;
  await g.system('Prompter');
  await g.pick('Without material');
  await g.until(() => window.host.mic);
  await says('how much is it');
  await g.shows(/^450 euros with delivery\nIn three days/);
  const n = sent();
  await says('yes');
  await wait(400);
  assert.equal(sent(), n);
  await says('so what does it cost');
  await wait(900);
  assert.equal(sent(), n + 1);
  assert.match(st.s.asked.at(-1).q, /Hints that were shown[^\n]*\n450 euros/);
  assert.match((await g.words()).main, /^450 euros with delivery\nIn three days/, 'the same in other words does not replace it');
  await says('and if I take three of them');
  await g.shows(/^Ten percent off/, 5000);
  await g.clean();
  await g.close();
});
