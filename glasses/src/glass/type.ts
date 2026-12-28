// Text as the firmware sets it: one font, 27 pixels a line, and what the font lacks disappears without a word. So every string is
// cleaned, measured and broken here, and the glasses only show it.
import { getAdvW, getTextWidth } from '@evenrealities/pretext';

export const LINE = 27;
export const width = (s: string): number => getTextWidth(s);

const known = new Map<number, boolean>();
export const has = (cp: number): boolean => {
  let k = known.get(cp);
  if (k === undefined) known.set(cp, (k = getAdvW(cp) > 0));
  return k;
};

/** What reads the same and is there. */
const INSTEAD: Record<string, string> = {
  '✓': '√', '✔': '√', '✅': '√', '☑': '√', '✗': '×', '✘': '×', '❌': '×', '✖': '×', '❎': '×', '⏎': '↵', '₽': 'руб.', '₴': 'грн', '₹': 'Rs', '₺': 'TL', '₿': 'BTC', '₸': 'тг', '₫': 'đ', '฿': 'THB', '₪': 'ILS',
  '\u00a0': ' ', '\u202f': ' ', '\u2009': ' ', '\u2007': ' ', '\u2002': ' ', '\u2003': ' ', '\u200a': ' ', '\u2011': '-', '\u2010': '-', '‒': '–', '―': '—', '⁃': '•', '‣': '•', '▪': '•', '◦': '○', '∙': '·', '⋅': '·', '・': '・',
  '➜': '→', '➔': '→', '➡': '→', '⬅': '←', '⬆': '↑', '⬇': '↓', '⟶': '→', '⟵': '←', '⇐': '←', '⟹': '⇒', '↦': '→', '⭐': '★', '🌟': '★', '⚠': '!', '❗': '!', '❓': '?', '❤': '♥', '⩽': '≤', '⩾': '≥', '≅': '≈', '≃': '≈', '∼': '~', '−': '-',
  '⁄': '/', '∕': '/', '′': "'", '″': '"', '‛': "'", '‟': '"', '¨': '"', '´': "'", 'µ': 'μ', '…': '...', 'ﬁ': 'fi', 'ﬂ': 'fl', 'ﬀ': 'ff', '№': '№', '⅓': '1/3', '⅔': '2/3', '⅕': '1/5', '⅖': '2/5', '⅗': '3/5', '⅘': '4/5', '⅙': '1/6', '⅚': '5/6', '⅜': '3/8', '⅝': '5/8', '⅞': '7/8',
};

const CLUSTERS = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

/** Only what the font has. Letters lose an accent rather than themselves. */
export function clean(s: string): string {
  let out = '';
  for (const c of s.normalize('NFC').replace(/\r\n?/g, '\n').replace(/\t/g, '  ')) {
    const cp = c.codePointAt(0)!;
    if (c === '\n') { out += c; continue; }
    if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) continue;
    if (has(cp)) { out += c; continue; }
    const other = INSTEAD[c];
    if (other !== undefined) { for (const o of other) if (has(o.codePointAt(0)!)) out += o; continue; }
    for (const p of c.normalize('NFKD')) if (has(p.codePointAt(0)!)) out += p;
  }
  return out;
}

/** The share of letters that the font lacks: such a text has to be drawn. */
export function lost(s: string): number {
  let all = 0, gone = 0;
  for (const c of s) if (/\p{L}|\p{M}/u.test(c)) { all++; if (!has(c.codePointAt(0)!) && ![...c.normalize('NFKD')].some((p) => has(p.codePointAt(0)!))) gone++; }
  return all ? gone / all : 0;
}

/** Characters as people count them. */
export const letters = (s: string): string[] => (CLUSTERS ? Array.from(CLUSTERS.segment(s), (x) => x.segment) : [...s]);

const WIDE = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/;
/** These do not begin a line, and those do not end one. */
const NOT_FIRST = /^[,.!?;:%)\]}»”’、。，．・：；？！ー～…）」』】〉》々ぁぃぅぇぉっゃゅょァィゥェォッャュョ]/, NOT_LAST = /[(\[{«“‘（「『【〈《]$/;

/** The places where a line may end: after spaces and hyphens, and between the characters of Chinese and Japanese. */
function pieces(line: string): string[] {
  const out: string[] = [];
  let now = '';
  const push = () => { if (now) out.push(now); now = ''; };
  for (const c of line) {
    if (c === ' ') { now += c; push(); continue; }
    if (WIDE.test(c)) {
      if (NOT_FIRST.test(c) && !now && out.length) { out[out.length - 1] += c; continue; }
      if (now && !NOT_LAST.test(now) && !NOT_FIRST.test(c)) push();
      now += c;
      if (!NOT_LAST.test(c)) push();
      continue;
    }
    if (NOT_FIRST.test(c) && !now && out.length && !out[out.length - 1].endsWith(' ')) { out[out.length - 1] += c; continue; }
    now += c;
    if ((c === '-' || c === '–' || c === '—' || c === '/') && now.length > 1) push();
  }
  push();
  return out;
}

/** Breaks into lines no wider than `w`. Words that are wider than a line are broken where it ends. `w` may differ by line. */
export function wrap(text: string, w: number | ((line: number) => number)): string[] {
  const at = typeof w === 'number' ? () => w : w, lines: string[] = [];
  for (const para of text.split('\n')) {
    let now = '';
    const indent = /^( *(?:[•○·–-] |\d{1,3}[.)] )?)/.exec(para)![1], hang = indent.trim() ? ' '.repeat(Math.max(1, Math.round(width(indent) / width(' ')))) : indent;
    const next = () => { lines.push(now.trimEnd()); now = hang; };
    for (let p of pieces(para)) {
      if (width((now + p).trimEnd()) <= at(lines.length)) { now += p; continue; }
      if (now.trim()) next();
      while (width((now + p).trimEnd()) > at(lines.length)) {
        const cs = [...p];
        let n = cs.length - 1;
        while (n > 1 && width(now + cs.slice(0, n).join('')) > at(lines.length)) n--;
        now += cs.slice(0, n).join('');
        p = cs.slice(n).join('');
        next();
      }
      now += p;
    }
    lines.push(now.trimEnd());
  }
  return lines;
}

/** One line, cut at a word when it has to be, with the dots that say so. */
export function fit(s: string, w: number): string {
  const one = s.replace(/\s+/g, ' ').trim();
  if (width(one) <= w) return one;
  const cs = [...one], dots = '…', end = has(dots.codePointAt(0)!) ? dots : '...';
  let n = cs.length;
  while (n > 0 && width(cs.slice(0, n).join('').trimEnd() + end) > w) n--;
  const short = cs.slice(0, n).join(''), space = short.lastIndexOf(' ');
  return (space > n * 0.6 ? short.slice(0, space) : short).replace(/[\s,.;:–—-]+$/, '') + end;
}

/** `left` and `right` at the two ends of a line of this width, held apart by spaces: there is no other way to align. */
export function apart(left: string, right: string, w: number): string {
  if (!right) return left;
  const l = left && fit(left, w - width(right) - 20), gap = w - width(l) - width(right);
  return l + ' '.repeat(Math.max(1, Math.round(gap / width(' ')))) + right;
}

const enc = new TextEncoder();
export const bytes = (s: string): number => enc.encode(s).length;

/** No longer than so many bytes: the system's menu takes 32, a row of a list 63. */
export function fitBytes(s: string, most: number): string {
  if (bytes(s) <= most) return s;
  const cs = [...s];
  while (cs.length && bytes(cs.join('')) > most - 3) cs.pop();
  return cs.join('').trimEnd() + (has(0x2026) ? '…' : '...');
}
