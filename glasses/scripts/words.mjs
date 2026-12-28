// Makes the word lists of the silent keyboard (src/silent/words) from open lists. Only needed to make them anew:
//
//   node scripts/words.mjs <folder>
//
// The folder holds <language>.txt from https://github.com/hermitdave/FrequencyWords (content/2018, 50k; ja from 2016; zh_cn as zh.txt),
// cedict.gz (CC-CEDICT, https://www.mdbg.net) and jm/*.json (jmdict-eng-common, https://github.com/scriptin/jmdict-simplified).
// All three are under CC BY-SA 4.0, and so are the lists made of them: see src/silent/words/README.md.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

const dir = process.argv[2], out = new URL('../src/silent/words/', import.meta.url).pathname, MOST = 14000;
const read = (l) => readFileSync(join(dir, `${l}.txt`), 'utf8').split('\n').map((x) => x.trim().split(' ')[0]).filter(Boolean);
const write = (l, w) => { writeFileSync(join(out, `${l}.txt`), w.join('\n')); console.log(l, w.length, w.slice(0, 8).join(' ')); };

const LETTERS = { ru: /^[а-яё-]+$/, uk: /^[а-щьюяґєії'’-]+$/, en: /^[a-z]+$/, es: /^[a-záéíóúüñ]+$/, fr: /^[a-zàâæçéèêëîïôœùûüÿ-]+$/, de: /^[a-zäöüß]+$/, it: /^[a-zàèéìíòóùú]+$/, pt: /^[a-záàâãçéêíóôõúü-]+$/, pl: /^[a-ząćęłńóśźż]+$/, tr: /^[a-zçğıöşüâî]+$/, ko: /^[가-힣]+$/ };
// Single letters that are no words, though the subtitles are full of them.
const ONE = { ru: 'авиксоуя', uk: 'авеєзійоуя', en: 'ai', es: 'aeouy', fr: 'aày', de: '', it: 'aeioè', pt: 'aeoàéó', pl: 'aiouwz', tr: 'o', ko: null };
for (const l of Object.keys(LETTERS)) {
  let w = read(l).filter((x) => (LETTERS[l].test(x) && !/^-|-$/.test(x) && (x.length > 1 || ONE[l] === null || ONE[l].includes(x))));
  if (l === 'en') {
    // The list takes them apart: "don" and "'t".
    const short = "i'm it's don't that's you're what's i'll can't he's i've she's let's didn't there's we're they're isn't doesn't i'd won't couldn't wasn't who's you've where's how's we'll you'll haven't wouldn't shouldn't aren't weren't hasn't we've here's it'll he'll she'll they've they'll you'd".split(' ');
    const no = new Set(['don', 'didn', 'doesn', 'isn', 'wasn', 'couldn', 'wouldn', 'shouldn', 'aren', 'weren', 'hasn', 'haven', 'll', 've', 're', 'ain']);
    w = w.filter((x) => !no.has(x));
    short.forEach((s, i) => w.splice(12 + i * 9, 0, s));
  }
  if (l === 'fr') ["c'est", "j'ai", "n'est", "qu'il", "d'un", "l'on", "qu'est-ce", "s'il", "d'accord", "aujourd'hui", "c'était", "j'étais", "n'ai", "qu'elle", "d'une", "l'a", "t'as", "m'a", "n'a", "jusqu'à", "quelqu'un", "l'eau", "l'heure", "l'hôtel", "l'aéroport"].forEach((s, i) => w.splice(8 + i * 14, 0, s));
  write(l, [...new Set(w)].slice(0, MOST));
}

// Chinese: the word and its sound, as one types it.
const sound = new Map();
for (const l of gunzipSync(readFileSync(join(dir, 'cedict.gz'))).toString('utf8').split('\n')) {
  const m = /^\S+ (\S+) \[([^\]]+)\] \/(.*)\//.exec(l);
  if (!m || /^[A-Z]/.test(m[2]) || /^(surname|old variant|variant of|used in)/.test(m[3])) continue;
  const p = m[2].toLowerCase().replace(/u:/g, 'v').replace(/[\d\s]/g, '');
  if (/^[a-z]+$/.test(p)) (sound.get(m[1]) ?? sound.set(m[1], new Set()).get(m[1])).add(p);
}
write('zh', read('zh').filter((w) => sound.has(w)).flatMap((w) => [...sound.get(w)].slice(0, 2).map((p) => `${w} ${p}`)).slice(0, MOST));

// Japanese: the word and its reading in Latin letters.
const KANA = { あ: 'a', い: 'i', う: 'u', え: 'e', お: 'o', か: 'ka', き: 'ki', く: 'ku', け: 'ke', こ: 'ko', が: 'ga', ぎ: 'gi', ぐ: 'gu', げ: 'ge', ご: 'go', さ: 'sa', し: 'shi', す: 'su', せ: 'se', そ: 'so', ざ: 'za', じ: 'ji', ず: 'zu', ぜ: 'ze', ぞ: 'zo', た: 'ta', ち: 'chi', つ: 'tsu', て: 'te', と: 'to', だ: 'da', ぢ: 'ji', づ: 'zu', で: 'de', ど: 'do', な: 'na', に: 'ni', ぬ: 'nu', ね: 'ne', の: 'no', は: 'ha', ひ: 'hi', ふ: 'fu', へ: 'he', ほ: 'ho', ば: 'ba', び: 'bi', ぶ: 'bu', べ: 'be', ぼ: 'bo', ぱ: 'pa', ぴ: 'pi', ぷ: 'pu', ぺ: 'pe', ぽ: 'po', ま: 'ma', み: 'mi', む: 'mu', め: 'me', も: 'mo', や: 'ya', ゆ: 'yu', よ: 'yo', ら: 'ra', り: 'ri', る: 'ru', れ: 're', ろ: 'ro', わ: 'wa', を: 'o', ん: 'n', ぁ: 'a', ぃ: 'i', ぅ: 'u', ぇ: 'e', ぉ: 'o', ゔ: 'vu' };
function romaji(s) {
  const k = [...s].map((c) => { const n = c.charCodeAt(0); return n >= 0x30a1 && n <= 0x30f6 ? String.fromCharCode(n - 0x60) : c; });
  let o = '';
  for (let i = 0; i < k.length; i++) {
    const c = k[i], y = { ゃ: 'a', ゅ: 'u', ょ: 'o' }[k[i + 1]];
    if (c === 'ー') continue;
    if (c === 'っ') { const n = KANA[k[i + 1]]; if (n) o += n.startsWith('ch') ? 't' : n[0]; continue; }
    if (!KANA[c]) return null;
    if (y) { const b = KANA[c]; o += /^(shi|chi|ji)$/.test(b) ? b.slice(0, -1) + y : `${b.slice(0, -1)}y${y}`; i++; } else o += KANA[c];
  }
  return /^[a-z]+$/.test(o) ? o : null;
}
const reading = new Map();
const jm = JSON.parse(readFileSync(join(dir, 'jm', readdirSync(join(dir, 'jm')).find((f) => f.endsWith('.json'))), 'utf8'));
for (const w of jm.words) for (const k of w.kanji) if (k.common && !reading.has(k.text)) { const r = w.kana.find((x) => x.appliesToKanji.includes('*') || x.appliesToKanji.includes(k.text)); if (r) reading.set(k.text, r.text); }
// What the lists of dictionaries do not have, and everybody says.
const EXTRA = '今日 きょう|明日 あした|昨日 きのう|行きたい いきたい|行く いく|行き いき|食べたい たべたい|食べる たべる|教えて おしえて|ください ください|どこ どこ|いくら いくら|何時 なんじ|天気 てんき|近く ちかく|駅 えき|ありがとう ありがとう|こんにちは こんにちは|翻訳して ほんやくして|見せて みせて|書いて かいて|どうやって どうやって|意味 いみ|予約 よやく|電車 でんしゃ|お店 おみせ|美味しい おいしい'.split('|').map((x) => x.split(' '));
const ja = [...EXTRA, ...read('ja').map((w) => [w, /^[\u3040-\u30ffー]+$/.test(w) ? w : reading.get(w)])].filter(([, r]) => r).map(([w, r]) => [w, romaji(r)]).filter(([, r]) => r);
write('ja', [...new Map(ja.map(([w, r]) => [w, `${w} ${r}`])).values()].slice(0, MOST));
