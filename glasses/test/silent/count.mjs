// How many gestures does a letter take on the keyboards for the glasses? A swipe moves the focus by one row, a tap chooses.
//   node test/silent/count.mjs
import { readFileSync } from 'node:fs';
import { groupsOf } from '../../src/silent/board.ts';
import * as P from './phrases.mjs';
const dir = new URL('../../src/silent/words', import.meta.url).pathname, ABC = { ru: 'абвгдеёжзийклмнопрстуфхцчшщъыьэюя', en: 'abcdefghijklmnopqrstuvwxyz' };
const words = (l, n) => readFileSync(`${dir}/${l}.txt`, 'utf8').split('\n').filter((w) => w && [...w].every((c) => ABC[l].includes(c))).slice(0, n).map((w) => [w, 1]);
const typed = (l) => P[l].map((s) => s.split(' '));
const letters = (ph) => ph.reduce((n, p) => n + p.join(' ').length + 1, 0); // with spaces, and one for sending

// 1. Every letter a row of its own.
function single(l) {
  const rows = [...ABC[l].slice(0, ABC[l].length >> 1), ' ', '<', '!', ...ABC[l].slice(ABC[l].length >> 1)];
  let g = 0;
  for (const p of typed(l)) { let at = rows.indexOf(' '); for (const c of p.join(' ') + '!') { const to = rows.indexOf(c); g += Math.abs(to - at) + 1; at = to; } }
  return g;
}
// 2. First the group, then the letter in it: two pages.
function twice(l, G) {
  const size = Math.ceil(ABC[l].length / G), groups = Array.from({ length: G }, (_, i) => ABC[l].slice(i * size, i * size + size)); groups.splice(G >> 1, 0, ' ');
  let g = 0;
  for (const p of typed(l)) for (const c of p.join(' ')) { const i = groups.findIndex((x) => x.includes(c)); g += Math.abs(i - (G >> 1)) + 1; if (c !== ' ') g += groups[i].indexOf(c) + 1; }
  return g + P[l].length * 3;
}
// 3. Groups, one tap for a letter, and a dictionary that knows the word. `rows`: what is in the list, from the top.
function tables(l, dict, groups) {
  const of = {}; groups.forEach((s, i) => { for (const c of s) of[c] = i; });
  const exact = new Map(), begins = new Map();
  for (const [w, c] of dict) { const k = [...w].map((x) => of[x]).join(''); (exact.get(k) ?? exact.set(k, []).get(k)).push(w); for (let i = 1; i < k.length; i++) { const b = k.slice(0, i); const e = begins.get(b) ?? begins.set(b, []).get(b); if (e.length < 4) e.push(w); } }
  return { of, exact, begins };
}
function grouped(l, dict, groups, rows, finish) {
  const { of, exact, begins } = tables(l, dict, groups), row = (x) => rows.indexOf(x);
  let g = 0, first = 0, all = 0, unknown = 0;
  for (const p of typed(l)) {
    let at = row('space');
    const go = (to) => { g += Math.abs(row(to) - at) + 1; at = row(to); };
    for (const w of p) {
      all++;
      const k = [...w].map((x) => of[x]).join('');
      const rank = exact.get(k)?.indexOf(w) ?? -1;
      if (rank < 0) unknown++; else if (rank === 0) first++;
      // The cheapest way: all letters, or some of them and "finish", which writes the likely longer word.
      let best = null;
      const cost = (n, how) => { let c = 0, a = at; const s = (to) => { c += Math.abs(row(to) - a) + 1; a = row(to); }; for (let i = 0; i < n; i++) s(of[w[i]]); if (how === 'space') { for (let r = 0; r < Math.max(0, rank); r++) s('other'); s('space'); } else { s('finish'); for (let r = 0; r < how; r++) s('other'); } return [c, a]; };
      if (rank >= 0) best = cost(w.length, 'space'); else best = [cost(w.length, 'space')[0] + 6, row('space')];
      if (finish) for (let n = 1; n < w.length; n++) { const r = begins.get(k.slice(0, n))?.indexOf(w) ?? -1; if (r >= 0 && r < 3) { const c = cost(n, r); if (c[0] < best[0]) best = c; } }
      g += best[0]; at = best[1];
    }
    go('send');
  }
  return { g, first: first / all, unknown };
}
const split = (abc, cuts) => { const o = []; let a = 0; for (const c of [...cuts, abc.length]) { o.push(abc.slice(a, c)); a = c; } return o; };
const arrange = (G, extra) => { const r = Array.from({ length: G }, (_, i) => i), m = Math.ceil(G / 2); return [...extra.top, ...r.slice(0, m), ...extra.mid, ...r.slice(m), ...extra.end]; };
function best(l, G, extra, finish) {
  const abc = ABC[l], small = words(l, 6000), full = words(l, 30000), rows = arrange(G, extra);
  let cuts = Array.from({ length: G - 1 }, (_, i) => Math.round(((i + 1) * abc.length) / G)), score = grouped(l, small, split(abc, cuts), rows, finish).g;
  for (let better = true; better;) { better = false; for (let i = 0; i < cuts.length; i++) for (const d of [-1, 1]) { const c = [...cuts]; c[i] += d; if (c[i] <= (c[i - 1] ?? 0) || c[i] >= (c[i + 1] ?? abc.length)) continue; const s = grouped(l, small, split(abc, c), rows, finish).g; if (s < score) { score = s; cuts = c; better = true; } } }
  return { cuts: split(abc, cuts), rows, ...grouped(l, full, split(abc, cuts), rows, finish) };
}
// 4. Three gestures, three groups: up, tap, down. No list at all.
function direct(l) { const t = best(l, 3, { top: ['other'], mid: ['space'], end: ['send'] }, false); let g = 0; const { of, exact } = tables(l, words(l, 30000), t.cuts); for (const p of typed(l)) { for (const w of p) { const r = exact.get([...w].map((x) => of[x]).join(''))?.indexOf(w) ?? 20; g += w.length + 2 + r; } g += 2; } return g; }


// 5. The rows in every order that keeps the groups in the order of the alphabet.
function orders(l, G, finish) {
  const extra = finish ? ['space', 'finish', 'other'] : ['space', 'other'], small = words(l, 6000);
  const cuts = best(l, G, { top: ['send', 'other'], mid: finish ? ['finish', 'space'] : ['space'], end: ['delete'] }, finish).cuts;
  let found = null;
  const put = (rows, left) => {
    if (!left.length) { const all = [...rows, 'delete', 'send'], r = grouped(l, small, cuts, all, finish).g; if (!found || r < found.g) found = { g: r, rows: all }; return; }
    for (let i = 0; i <= rows.length; i++) put([...rows.slice(0, i), left[0], ...rows.slice(i)], left.slice(1));
  };
  put(Array.from({ length: G }, (_, i) => i), extra);
  return { cuts, rows: found.rows, ...grouped(l, words(l, 30000), cuts, found.rows, finish) };
}
for (const l of ['ru', 'en']) {
  const n = letters(typed(l)), say = (name, g, more = '') => console.log(`${l}  ${name.padEnd(44)} ${(g / n).toFixed(2)} gestures a letter ${more}`);
  console.log(`${l}: ${P[l].length} phrases, ${n} letters with spaces`);
  say('every letter a row', single(l)); say('6 groups, then the letter', twice(l, 6)); say('three gestures, three groups', direct(l));
  for (const [name, extra, fin] of [['space in the middle', { top: ['send', 'other'], mid: ['space'], end: ['delete'] }, false], ['and "finish the word"', { top: ['send', 'other'], mid: ['finish', 'space'], end: ['delete'] }, true]]) for (const G of [3, 4, 5, 6]) { const r = best(l, G, extra, fin); say(`${G} groups, ${name}`, r.g, `first guess ${(r.first * 100).toFixed(0)} %, unknown ${r.unknown}, ${r.cuts.join(' ')}`); }
  const [g, at] = groupsOf(l), built = ['other', 'finish', ...g.map((_, i) => i).slice(0, at), 'space', ...g.map((_, i) => i).slice(at), 'delete', 'send'], b = grouped(l, words(l, 30000), g, built, true);
  say('AS IT IS BUILT', b.g, `first guess ${(b.first * 100).toFixed(0)} %, unknown ${b.unknown}, ${built.map((x) => (typeof x === 'number' ? g[x] : x)).join(' | ')}`);
  for (const fin of [false, true]) for (const G of [4, 5, 6]) { const r = orders(l, G, fin); say(`${G} groups, best order${fin ? ', finish' : ''}`, r.g, `first guess ${(r.first * 100).toFixed(0)} %, ${r.rows.map((x) => (typeof x === 'number' ? r.cuts[x] : x)).join(' | ')}`); }
}
