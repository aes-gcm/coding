// Does every language have every word, and does it fit on the glasses? node scripts/words-check.mjs [language …]
import { readdirSync } from 'node:fs';
import { bytes, clean, width, wrap } from '../src/glass/type.ts';
import { WIDE } from '../src/glass/page.ts';
const { en } = await import('../src/words/en.ts'), want = process.argv.slice(2), bad = [];
const files = readdirSync(new URL('../src/words', import.meta.url)).filter((f) => /^[a-z]{2}\.ts$/.test(f)).map((f) => f.slice(0, 2)).filter((l) => !want.length || want.includes(l));
/** The system's menu: 32 bytes. Rows of a list: 63 bytes. Rows of the keyboard: half the width. Beside the voice: 248 pixels. */
const MENU = ['prompter', 'newChat', 'chats', 'writeSilently', 'picture', 'model', 'language'], ROWS = ['withoutMaterial', 'byVoice', 'allow', 'deny', 'always', 'onGlasses', 'onPhone', 'takePhoto', 'fromAlbum', 'drawSomething', 'lastPicture', 'whatIsThis', 'older', 'menu', 'automatic', ...MENU], KEYS = ['otherWord', 'finishWord', 'space', 'erase', 'send', 'digits', 'letters', 'spell'];
const ONE = { letGo: 244, tapToSend: 244, tapAgain: 300, holdAndSpeak: 520, speak: 520, writingDown: 440, drawing: 440, lookingAt: 440, nextTitle: 520 }, TWO = ['setUpOnPhone'], THREE = ['prompterListens', 'prompterHold', 'heardNothing', 'typeOnPhone', 'lookAtPhone', 'noChats', 'noVoiceKey', 'noMic', 'noNetwork', 'tooLong'];
for (const l of files) {
  const w = (await import(`../src/words/${l}.ts`))[l], no = (k, s) => bad.push(`${l}.${k}: ${s}   "${w[k]}"`);
  if (!w) { bad.push(`${l}.ts must export "${l}"`); continue; }
  for (const k of Object.keys(en)) {
    if (typeof w[k] !== 'string' || !w[k].trim()) { bad.push(`${l}.${k} is missing`); continue; }
    const holes = (s) => [...s.matchAll(/\{\w+\}/g)].map((m) => m[0]).sort().join();
    if (holes(en[k]) !== holes(w[k])) no(k, `needs ${holes(en[k]) || 'no {…}'}`);
  }
  for (const k of Object.keys(w)) if (!(k in en)) no(k, 'is not in English');
  for (const k of [...ROWS, ...KEYS, ...Object.keys(ONE), ...TWO, ...THREE]) if (w[k] && clean(w[k]) !== w[k].normalize('NFC')) no(k, `the glasses would show "${clean(w[k])}"`);
  for (const k of MENU) if (bytes(w[k] ?? '') > 32) no(k, `${bytes(w[k])} bytes, 32 are allowed`);
  for (const k of [...ROWS, ...KEYS]) if (bytes(w[k] ?? '') > 63) no(k, `${bytes(w[k])} bytes, 63 are allowed`);
  for (const k of ROWS) if (width(w[k] ?? '') > WIDE - 24) no(k, `${width(w[k])} pixels, ${WIDE - 24} are there`);
  for (const k of KEYS) if (width(w[k] ?? '') > 236) no(k, `${width(w[k])} pixels, 236 are there`);
  for (const [k, n] of Object.entries(ONE)) if (width(w[k] ?? '') > n) no(k, `${width(w[k])} pixels, ${n} are there`);
  for (const k of TWO) if (wrap(w[k] ?? '', WIDE).length > 2) no(k, 'more than two lines');
  for (const k of THREE) if (wrap(w[k] ?? '', WIDE).length > 4) no(k, 'more than four lines');
}
console.log(bad.length ? bad.join('\n') : `${files.join(' ')}: every word is there and fits`);
process.exit(bad.length ? 1 : 0);
