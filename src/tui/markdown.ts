// Markdown → ANSI lines for the terminal. marked supplies tokens only; all layout (wrapping,
// lists, quotes, tables, code) happens here on styled runs, so widths are measured on plain text
// and every output line opens and closes its own styles (nothing leaks across a line break).
import { Lexer, getDefaults, type Token, type Tokens } from 'marked';
import { bold, graphemes, italic, link, strike, theme, underline, width as textWidthAnsi } from './ansi.js';
import { SYM } from './symbols.js';
import { detectLanguage, highlightLines, paintSeg, resolveLanguage, sanitizeControls, type HlSeg } from './highlight.js';

// ---- Styled runs ------------------------------------------------------------

const BOLD = 1;
const ITALIC = 2;
const STRIKE = 4;
const CODE = 8;
const LINK = 16;
const MUTED = 32;
const FAINT = 64;
const HEAD = 128; // h1/h2 accent

/** A piece of inline text: style flags plus an optional OSC 8 target. */
interface Run {
  t: string;
  f: number;
  u?: string;
}

const ASCII_RE = /^[\x20-\x7e]*$/;
function textWidth(s: string): number {
  return ASCII_RE.test(s) ? s.length : textWidthAnsi(s);
}

function push(out: Run[], t: string, f: number, u?: string): void {
  if (!t) return;
  const last = out[out.length - 1];
  if (last && last.f === f && last.u === u) last.t += t;
  else out.push(u ? { t, f, u } : { t, f });
}

function paint(t: string, f: number): string {
  // Bold/italic on spaces is invisible; skipping it keeps the escape noise down.
  if (!f || !t || (!(f & (LINK | STRIKE)) && !/\S/.test(t))) return t;
  let s = t;
  if (f & CODE) s = theme.code(s);
  else if (f & LINK) s = theme.link(s);
  else if (f & HEAD) s = theme.heading(s);
  else if (f & FAINT) s = theme.faint(s);
  else if (f & MUTED) s = theme.muted(s);
  // theme.heading is already bold; only code/links inside a heading need it added.
  if (f & BOLD && (!(f & HEAD) || f & (CODE | LINK))) s = bold(s);
  if (f & ITALIC) s = italic(s);
  if (f & STRIKE) s = strike(s);
  if ((f & (LINK | CODE)) === (LINK | CODE)) s = underline(s);
  return s;
}

/** Paint one wrapped line; consecutive runs with the same target share one OSC 8 hyperlink. */
function paintRuns(runs: Run[]): string {
  let out = '';
  for (let i = 0; i < runs.length; ) {
    const u = runs[i].u;
    let s = '';
    let j = i;
    for (; j < runs.length && runs[j].u === u; j++) s += paint(runs[j].t, runs[j].f);
    out += u ? link(s, u) : s;
    i = j;
  }
  return out;
}

function runsText(runs: Run[]): string {
  let s = '';
  for (const r of runs) s += r.t;
  return s;
}

/** Widest line of a run sequence (explicit '\n' starts a new line). */
function naturalWidth(runs: Run[]): number {
  let max = 0;
  let cur = 0;
  for (const r of runs) {
    const parts = r.t.split('\n');
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) {
        max = Math.max(max, cur);
        cur = 0;
      }
      cur += textWidth(parts[i]);
    }
  }
  return Math.max(max, cur);
}

/** Drop leading/trailing whitespace (and hard breaks) of a run sequence. */
function trimRuns(runs: Run[]): Run[] {
  while (runs.length && !runs[0].t.replace(/^[ \n]+/, '')) runs.shift();
  while (runs.length && !runs[runs.length - 1].t.replace(/[ \n]+$/, '')) runs.pop();
  if (runs.length) {
    runs[0] = { ...runs[0], t: runs[0].t.replace(/^[ \n]+/, '') };
    const n = runs.length - 1;
    runs[n] = { ...runs[n], t: runs[n].t.replace(/[ \n]+$/, '') };
  }
  return runs;
}

// ---- Wrapping ---------------------------------------------------------------

// Han, kana, Hangul and full-width forms can break between any two characters.
const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]/u;
// Minimal kinsoku: these never start a line…
const NO_BREAK_BEFORE = new Set([...'、。，．：；？！）］｝〉》」』】〕〗〙〛ー・…‥々ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ,.;:!?)]}%']);
// …and these never end one.
const NO_BREAK_AFTER = new Set([...'（［｛〈《「『【〔〖〘〚']);
const TOKEN_RE = /\n| +|[^ \n]+/g;

/**
 * Greedy word wrap of styled runs to `w` columns (`first` for the first line). Breaks at spaces and
 * between CJK characters, hard-breaks words longer than a line, drops spaces at break points and
 * honours explicit '\n'. Every returned line fits its width.
 */
function wrapRuns(runs: Run[], w: number, first = w): Run[][] {
  const lines: Run[][] = [];
  let line: Run[] = [];
  let lineW = 0;
  let max = first;
  let word: Run[] = [];
  let wordW = 0;
  let sp: Run[] = [];
  let spW = 0;
  let breakNext = false; // previous grapheme was CJK: a break may follow it
  let glueNext = false; // previous grapheme was CJK opening punctuation: no break may follow it

  const newLine = () => {
    lines.push(line);
    line = [];
    lineW = 0;
    max = w;
  };
  const place = () => {
    if (!word.length) return;
    if (lineW + spW + wordW <= max) {
      for (const s of sp) push(line, s.t, s.f, s.u);
      for (const p of word) push(line, p.t, p.f, p.u);
      lineW += spW + wordW;
    } else if (wordW <= (lineW > 0 ? w : max)) {
      if (lineW > 0) newLine();
      for (const p of word) push(line, p.t, p.f, p.u);
      lineW = wordW;
    } else {
      // Longer than a whole line: start it on a fresh line so it reads as one block.
      if (lineW > 0) newLine();
      for (const p of word) {
        const ascii = ASCII_RE.test(p.t);
        for (let g of ascii ? p.t : graphemes(p.t)) {
          let gw = ascii ? 1 : textWidthAnsi(g);
          if (lineW + gw > max && (lineW > 0 || max < w)) newLine();
          if (gw > max) {
            // Only possible below 2 columns: a wide glyph cannot fit at all.
            g = '…';
            gw = 1;
          }
          push(line, g, p.f, p.u);
          lineW += gw;
        }
      }
    }
    word = [];
    wordW = 0;
    sp = [];
    spW = 0;
  };

  for (const r of runs) {
    const t = r.t;
    if (!t) continue;
    TOKEN_RE.lastIndex = 0;
    for (let m = TOKEN_RE.exec(t); m; m = TOKEN_RE.exec(t)) {
      const s = m[0];
      if (s === '\n') {
        place();
        sp = [];
        spW = 0;
        newLine();
        breakNext = glueNext = false;
      } else if (s.charCodeAt(0) === 32) {
        place();
        push(sp, s, r.f, r.u);
        spW += s.length;
        breakNext = glueNext = false;
      } else if (ASCII_RE.test(s)) {
        if (breakNext && !glueNext && !NO_BREAK_BEFORE.has(s[0])) place();
        push(word, s, r.f, r.u);
        wordW += s.length;
        breakNext = glueNext = false;
      } else {
        for (const g of graphemes(s)) {
          const cjk = CJK_RE.test(g);
          if ((cjk || breakNext) && !glueNext && !NO_BREAK_BEFORE.has(g)) place();
          push(word, g, r.f, r.u);
          wordW += textWidthAnsi(g);
          glueNext = NO_BREAK_AFTER.has(g);
          breakNext = cjk && !glueNext;
        }
      }
    }
  }
  place();
  if (line.length || !lines.length) lines.push(line);
  return lines;
}

// ---- Inline tokens ----------------------------------------------------------

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', ensp: '\u2002', emsp: '\u2003', thinsp: '\u2009',
  copy: '©', reg: '®', trade: '™', hellip: '…', mdash: '—', ndash: '–', minus: '−',
  lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„', laquo: '«', raquo: '»', lsaquo: '‹', rsaquo: '›',
  bull: '•', middot: '·', times: '×', divide: '÷', deg: '°', plusmn: '±', para: '¶', sect: '§', dagger: '†', Dagger: '‡',
  permil: '‰', prime: '′', Prime: '″', larr: '←', rarr: '→', uarr: '↑', darr: '↓', harr: '↔', lArr: '⇐', rArr: '⇒',
  hArr: '⇔', le: '≤', ge: '≥', ne: '≠', asymp: '≈', equiv: '≡', infin: '∞', sum: '∑', prod: '∏', radic: '√',
  part: '∂', nabla: '∇', isin: '∈', notin: '∉', cap: '∩', cup: '∪', and: '∧', or: '∨', not: '¬', forall: '∀',
  exist: '∃', empty: '∅', euro: '€', pound: '£', yen: '¥', cent: '¢', curren: '¤', frac12: '½', frac14: '¼',
  frac34: '¾', sup1: '¹', sup2: '²', sup3: '³', micro: 'µ', iexcl: '¡', iquest: '¿', check: '✓', cross: '✗',
  star: '☆', starf: '★', hearts: '♥', alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', theta: 'θ',
  lambda: 'λ', mu: 'μ', pi: 'π', sigma: 'σ', tau: 'τ', phi: 'φ', omega: 'ω', Delta: 'Δ', Sigma: 'Σ', Omega: 'Ω',
};

/** Decode named and numeric character references (marked leaves named ones encoded). */
function decodeEntities(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{1,31}));/g, (m, dec?: string, hex?: string, name?: string) => {
    if (name) return ENTITIES[name] ?? m;
    const cp = dec ? parseInt(dec, 10) : parseInt(hex!, 16);
    if (cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return '\ufffd';
    return sanitizeControls(String.fromCodePoint(cp));
  });
}

/** Markdown soft line breaks and runs of whitespace render as one space. */
function softText(s: string): string {
  return s.replace(/[ \t\n]+/g, ' ');
}

function cleanUrl(href: string): string {
  return href.replace(/[\x00-\x1f\x7f-\x9f]/g, '').replace(/ /g, '%20');
}

/** True when showing the URL next to the text would only repeat it. */
function sameTarget(text: string, href: string): boolean {
  const norm = (s: string) =>
    s
      .trim()
      .replace(/^mailto:/i, '')
      .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
      .replace(/^www\./i, '')
      .replace(/\/+$/, '')
      .toLowerCase();
  return norm(text) === norm(href);
}

function renderLink(text: Token[] | undefined, fallback: string, hrefIn: string, f: number, out: Run[]): void {
  const href = cleanUrl(hrefIn);
  // OSC 8 only makes sense for absolute URLs; relative ones and anchors are just styled.
  const u = /^[a-z][a-z0-9+.-]*:/i.test(href) ? href : undefined;
  const label: Run[] = [];
  inline(text, f | LINK, label, u);
  if (!runsText(label).trim()) {
    label.length = 0;
    push(label, fallback || href, f | LINK, u);
  }
  for (const r of label) push(out, r.t, r.f, r.u);
  if (href && !sameTarget(runsText(label), href)) {
    const sf = FAINT | (f & (ITALIC | STRIKE));
    push(out, ' ', f);
    push(out, '(', sf);
    push(out, href, sf, u);
    push(out, ')', sf);
  }
}

/** Flatten inline tokens into styled runs. */
function inline(tokens: Token[] | undefined, f: number, out: Run[], u?: string): void {
  if (!tokens) return;
  for (const tok of tokens) {
    switch (tok.type) {
      case 'text': {
        const t = tok as Tokens.Text;
        // `raw` keeps entities intact (marked pre-decodes only numeric ones in `text`).
        if (t.tokens?.length) inline(t.tokens, f, out, u);
        else push(out, softText(decodeEntities(t.raw ?? t.text)), f, u);
        break;
      }
      case 'escape':
        push(out, (tok as Tokens.Escape).text, f, u);
        break;
      case 'strong':
        inline((tok as Tokens.Strong).tokens, f | BOLD, out, u);
        break;
      case 'em':
        // Toggle, so emphasis still shows inside italic blockquotes.
        inline((tok as Tokens.Em).tokens, f ^ ITALIC, out, u);
        break;
      case 'del':
        inline((tok as Tokens.Del).tokens, f | STRIKE, out, u);
        break;
      case 'codespan':
        push(out, (tok as Tokens.Codespan).text.replace(/\t/g, ' '), f | CODE, u);
        break;
      case 'br':
        push(out, '\n', f, u);
        break;
      // Inside a link label (badges like [![CI](ci.svg)](https://ci)) nested links and images
      // show only their text, so the outer link stays the single target.
      case 'link': {
        const l = tok as Tokens.Link;
        if (f & LINK) inline(l.tokens, f, out, u);
        else renderLink(l.tokens, l.text, l.href, f, out);
        break;
      }
      case 'image': {
        const img = tok as Tokens.Image;
        if (f & LINK) push(out, softText(decodeEntities(img.text)) || 'image', f, u);
        else renderLink(img.tokens, img.text || 'image', img.href, f, out);
        break;
      }
      case 'html':
        push(out, softText((tok as Tokens.Tag).text ?? tok.raw), f | MUTED, u);
        break;
      case 'checkbox':
        break; // drawn by the list item as its marker
      default: {
        const g = tok as Tokens.Generic;
        if (Array.isArray(g.tokens)) inline(g.tokens, f, out, u);
        else push(out, softText(decodeEntities(g.raw ?? '')), f, u);
      }
    }
  }
}

function inlineRuns(tokens: Token[] | undefined, f: number): Run[] {
  const out: Run[] = [];
  inline(tokens, f, out);
  return trimRuns(out);
}

// ---- Blocks -----------------------------------------------------------------

interface Ctx {
  /** Inline flags inherited by text (blockquotes add italic + muted). */
  base: number;
  /** Enclosing list depth, for bullet glyphs. */
  depth: number;
}
const ROOT: Ctx = { base: 0, depth: 0 };

function wrapPaint(runs: Run[], w: number): string[] {
  return runs.length ? wrapRuns(runs, w).map(paintRuns) : [];
}

function expandTabs(s: string, tab = 4): string {
  if (!s.includes('\t')) return s;
  return s
    .split('\n')
    .map((line) => {
      let out = '';
      for (const ch of line) out += ch === '\t' ? ' '.repeat(tab - (out.length % tab)) : ch;
      return out;
    })
    .join('\n');
}

/** Source text shown verbatim but wrapped (HTML blocks, unknown tokens). */
function rawLines(text: string, w: number, f: number): string[] {
  const src = expandTabs(text.replace(/^(?:[ \t]*\n)+/, '').trimEnd());
  if (!src) return [];
  const out: string[] = [];
  for (const line of src.split('\n')) {
    if (!line.trim()) out.push('');
    else for (const l of wrapRuns([{ t: line.trimEnd(), f }], w)) out.push(paintRuns(l));
  }
  return out;
}

/** Fences that are still open while streaming: no closing fence line yet. */
function isOpenFence(tok: Tokens.Code): boolean {
  if (tok.codeBlockStyle === 'indented') return false;
  const raw = tok.raw.trimEnd();
  const m = /^ {0,3}(`{3,}|~{3,})/.exec(raw);
  if (!m) return false;
  const nl = raw.lastIndexOf('\n');
  if (nl < 0) return true;
  const last = raw.slice(nl + 1).trim();
  return !(last.length >= m[1].length && last === m[1][0].repeat(last.length));
}

/** Hard-wrap highlighted runs at exactly `w` columns, painting each piece separately. */
function hardWrapSegs(segs: HlSeg[], w: number): string[] {
  let total = 0;
  for (const s of segs) total += textWidth(s.t);
  if (total <= w) {
    let s = '';
    for (const g of segs) s += paintSeg(g.t, g.k);
    return [s];
  }
  const out: string[] = [];
  let cur = '';
  let curW = 0;
  for (const seg of segs) {
    let t = seg.t;
    if (ASCII_RE.test(t)) {
      while (t) {
        if (curW >= w) {
          out.push(cur);
          cur = '';
          curW = 0;
        }
        const take = Math.min(t.length, w - curW);
        cur += paintSeg(t.slice(0, take), seg.k);
        curW += take;
        t = t.slice(take);
      }
      continue;
    }
    let chunk = '';
    for (let g of graphemes(t)) {
      let gw = textWidthAnsi(g);
      if (curW + gw > w && curW > 0) {
        out.push(cur + paintSeg(chunk, seg.k));
        cur = chunk = '';
        curW = 0;
      }
      if (gw > w) {
        g = '…';
        gw = 1;
      }
      chunk += g;
      curW += gw;
    }
    cur += paintSeg(chunk, seg.k);
  }
  out.push(cur);
  return out;
}

function renderCode(tok: Tokens.Code, w: number): string[] {
  // Blank edge lines and trailing spaces are invisible noise that would still wrap; tabs would
  // break column math.
  const code = expandTabs(tok.text ?? '')
    .replace(/[ \t]+$/gm, '')
    .replace(/^\n+/, '')
    .replace(/\n+$/, '');
  if (!code) return [];
  const open = isOpenFence(tok);
  let lang = resolveLanguage(tok.lang);
  if (!lang && !tok.lang?.trim()) {
    // Untagged: guess only from complete lines and only for blocks long enough to judge.
    const sample = open ? code.slice(0, code.lastIndexOf('\n') + 1) : code + '\n';
    if ((sample.match(/\n/g)?.length ?? 0) > 3) lang = detectLanguage(sample);
  }
  let lines: HlSeg[][];
  const nl = code.lastIndexOf('\n');
  if (open && lang && nl > 0) {
    // While a fence streams, the complete lines stay cached and only the partial last line is
    // highlighted each frame (on its own; it gets full context once its newline arrives).
    lines = [...highlightLines(code.slice(0, nl), lang), ...highlightLines(code.slice(nl + 1), lang)];
  } else {
    lines = highlightLines(code, lang);
  }
  const indent = w >= 3 ? '  ' : '';
  const inner = w - indent.length;
  const out: string[] = [];
  for (const segs of lines) for (const l of hardWrapSegs(segs, inner)) out.push(l ? indent + l : '');
  return out;
}

function renderHeading(tok: Tokens.Heading, w: number, ctx: Ctx): string[] {
  return wrapPaint(inlineRuns(tok.tokens, ctx.base | (tok.depth <= 2 ? HEAD | BOLD : BOLD)), w);
}

function renderQuote(tok: Tokens.Blockquote, w: number, ctx: Ctx): string[] {
  const inner: Ctx = { base: ctx.base | ITALIC | MUTED, depth: ctx.depth };
  if (w < 4) return renderBlocks(tok.tokens, w, inner);
  const bar = theme.faint('│ ');
  const barOnly = theme.faint('│');
  return renderBlocks(tok.tokens, w - 2, inner).map((l) => (l ? bar + l : barOnly));
}

const BULLETS = ['•', '◦', '▪'];

function renderList(tok: Tokens.List, w: number, ctx: Ctx): string[] {
  const depth = ctx.depth + 1;
  const child: Ctx = { base: ctx.base, depth };
  const start = tok.ordered && typeof tok.start === 'number' ? tok.start : 1;
  const numW = tok.ordered ? String(start + tok.items.length - 1).length : 0;
  const out: string[] = [];
  tok.items.forEach((item, i) => {
    let marker: string;
    let mw: number;
    if (tok.ordered) {
      // Right-align numbers so the item texts line up.
      const label = `${start + i}.`;
      marker = ' '.repeat(Math.max(0, numW + 1 - label.length)) + theme.muted(label);
      mw = Math.max(numW + 1, label.length) + 1;
    } else {
      marker = theme.muted(BULLETS[Math.min(depth, BULLETS.length) - 1]);
      mw = 2;
    }
    if (item.task) {
      const box = item.checked ? theme.accent(SYM.ticked) : theme.muted('☐');
      if (tok.ordered) {
        marker += ' ' + box;
        mw += 2;
      } else marker = box;
    }
    if (i > 0 && tok.loose) out.push('');
    const blocks = item.tokens.filter((t) => t.type !== 'checkbox');
    if (w - mw < 4) {
      // Too narrow to indent: marker on its own line, content below at full width.
      out.push(theme.muted('•'), ...renderBlocks(blocks, w, child, tok.loose));
      return;
    }
    const body = renderBlocks(blocks, w - mw, child, tok.loose);
    const pad = ' '.repeat(mw);
    out.push(body.length && body[0] ? marker + ' ' + body[0] : marker);
    for (let k = 1; k < body.length; k++) out.push(body[k] ? pad + body[k] : '');
  });
  return out;
}

// ---- Tables -----------------------------------------------------------------

const TABLE_MIN_COL = 4;
// Words up to this long must fit their column; longer ones (paths, URLs) may be broken anyway.
const TABLE_WORD_CAP = 12;
const CJK_SPLIT_RE = new RegExp(CJK_RE.source, 'gu');

/** Widest unbreakable word in a cell (CJK text breaks between characters). */
function longestWord(runs: Run[]): number {
  let max = 0;
  for (const word of runsText(runs).split(/[ \n]+/)) {
    if (!word) continue;
    if (CJK_RE.test(word)) {
      max = Math.max(max, 2);
      for (const p of word.split(CJK_SPLIT_RE)) max = Math.max(max, textWidth(p));
    } else max = Math.max(max, textWidth(word));
  }
  return max;
}

/**
 * Column widths that fit `avail`: natural widths when possible, otherwise the widest columns are
 * capped first (water-filling). No column goes below TABLE_MIN_COL or below its longest ordinary
 * word, since a table of words chopped mid-way reads worse than the key: value fallback.
 * Null when even those floors cannot fit.
 */
function fitColumns(nat: number[], words: number[], avail: number): number[] | null {
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
  if (sum(nat) <= avail) return nat.slice();
  const floor = nat.map((x, i) => Math.min(x, Math.max(TABLE_MIN_COL, Math.min(words[i], TABLE_WORD_CAP))));
  if (sum(floor) > avail) return null;
  const used = (cap: number) => nat.reduce((a, x, i) => a + Math.max(floor[i], Math.min(x, cap)), 0);
  let lo = 0;
  let hi = Math.max(...nat);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (used(mid) <= avail) lo = mid;
    else hi = mid - 1;
  }
  const widths = nat.map((x, i) => Math.max(floor[i], Math.min(x, lo)));
  let spare = avail - sum(widths);
  for (let i = 0; spare > 0 && i < widths.length; i++) {
    if (nat[i] > widths[i]) {
      widths[i]++;
      spare--;
    }
  }
  return widths;
}

function alignCell(s: string, sw: number, cw: number, align: 'center' | 'left' | 'right' | null): string {
  const gap = Math.max(0, cw - sw);
  if (align === 'right') return ' '.repeat(gap) + s;
  if (align === 'center') return ' '.repeat(gap >> 1) + s + ' '.repeat(gap - (gap >> 1));
  return s + ' '.repeat(gap);
}

function renderTable(tok: Tokens.Table, w: number, ctx: Ctx): string[] {
  const n = tok.header.length;
  if (!n) return [];
  const head = tok.header.map((c) => inlineRuns(c.tokens, ctx.base | BOLD));
  const rows = tok.rows.map((r) => Array.from({ length: n }, (_, i) => (r[i] ? inlineRuns(r[i].tokens, ctx.base) : [])));
  const nat = new Array<number>(n).fill(1);
  const words = new Array<number>(n).fill(1);
  for (const row of [head, ...rows]) {
    row.forEach((c, i) => {
      nat[i] = Math.max(nat[i], naturalWidth(c));
      words[i] = Math.max(words[i], longestWord(c));
    });
  }
  const widths = fitColumns(nat, words, w - (3 * n + 1));
  if (!widths) return renderTableVertical(head, rows, w, ctx.base);

  const rule = (l: string, m: string, r: string) => theme.border(l + widths.map((x) => '─'.repeat(x + 2)).join(m) + r);
  const bar = theme.border('│');
  const renderRow = (cells: Run[][]): string[] => {
    const wrapped = cells.map((c, i) => wrapRuns(c, widths[i]));
    const h = Math.max(...wrapped.map((x) => x.length));
    const lines: string[] = [];
    for (let k = 0; k < h; k++) {
      let s = bar;
      for (let i = 0; i < n; i++) {
        const l = wrapped[i][k] ?? [];
        s += ' ' + alignCell(paintRuns(l), naturalWidth(l), widths[i], tok.align[i] ?? null) + ' ' + bar;
      }
      lines.push(s);
    }
    return lines;
  };
  const out = [rule('┌', '┬', '┐'), ...renderRow(head)];
  const body = rows.map(renderRow);
  // Rows that wrap are hard to tell apart without separators; single-line rows do not need them.
  const separate = body.some((r) => r.length > 1);
  body.forEach((r, i) => {
    if (i === 0 || separate) out.push(rule('├', '┼', '┤'));
    out.push(...r);
  });
  out.push(rule('└', '┴', '┘'));
  return out;
}

/** Fallback for tables that cannot fit even with narrow columns: "key: value" lines per row. */
function renderTableVertical(head: Run[][], rows: Run[][][], w: number, base: number): string[] {
  const out: string[] = [];
  const hang = w > 8 ? 2 : 0;
  const entry = (key: Run[], value: Run[]) => {
    const runs = key.length ? [...key, { t: ': ', f: base }, ...value] : value;
    wrapRuns(runs, w - hang, w).forEach((l, k) => out.push((k ? ' '.repeat(hang) : '') + paintRuns(l)));
  };
  if (!rows.length) head.forEach((h) => entry(h, []));
  rows.forEach((row, r) => {
    if (r > 0) out.push(theme.border('─'.repeat(w)));
    row.forEach((cell, i) => entry(head[i], cell));
  });
  return out;
}

// ---- Block dispatch -----------------------------------------------------------

function renderBlock(tok: Token, w: number, ctx: Ctx): string[] {
  switch (tok.type) {
    case 'paragraph':
      return wrapPaint(inlineRuns((tok as Tokens.Paragraph).tokens, ctx.base), w);
    case 'text': {
      // Block-level text: the content of tight list items.
      const t = tok as Tokens.Text;
      const runs = t.tokens ? inlineRuns(t.tokens, ctx.base) : trimRuns([{ t: softText(decodeEntities(t.text)), f: ctx.base }]);
      return wrapPaint(runs, w);
    }
    case 'heading':
      return renderHeading(tok as Tokens.Heading, w, ctx);
    case 'code':
      return renderCode(tok as Tokens.Code, w);
    case 'blockquote':
      return renderQuote(tok as Tokens.Blockquote, w, ctx);
    case 'list':
      return renderList(tok as Tokens.List, w, ctx);
    case 'table':
      return renderTable(tok as Tokens.Table, w, ctx);
    case 'hr':
      return [theme.faint('─'.repeat(w))];
    case 'html':
      return rawLines((tok as Tokens.HTML).text ?? tok.raw, w, ctx.base | MUTED);
    case 'space':
    case 'def':
    case 'checkbox':
      return [];
    default:
      return rawLines(tok.raw ?? '', w, ctx.base);
  }
}

/** Render sibling blocks, separated by one blank line unless `gap` is false (tight list items). */
function renderBlocks(tokens: Token[], w: number, ctx: Ctx, gap = true): string[] {
  const out: string[] = [];
  for (const t of tokens) {
    const lines = renderBlock(t, w, ctx);
    if (!lines.length) continue;
    if (out.length && gap) out.push('');
    for (const l of lines) out.push(l);
  }
  return out;
}

// ---- Lexing, caching, streaming --------------------------------------------------

interface Lexed {
  /** Top-level tokens without `space` (defs stay: they matter for block boundaries). */
  blocks: Token[];
  /** Link definitions change how references render, so they are part of every cache key. */
  linksKey: string;
}

const LEX_OPTIONS = { ...getDefaults(), gfm: true, breaks: false, pedantic: false, silent: false };
const recentLex: [string, Lexed][] = [];

function lex(src: string): Lexed {
  for (const [k, v] of recentLex) if (k === src) return v;
  let lexed: Lexed;
  try {
    const tokens = new Lexer(LEX_OPTIONS).lex(src);
    const links = tokens.links ?? {};
    lexed = {
      blocks: tokens.filter((t) => t.type !== 'space'),
      linksKey: Object.keys(links).length ? JSON.stringify(links) : '',
    };
  } catch {
    // marked throws on internal errors; show the source rather than nothing.
    lexed = { blocks: [{ type: 'raw', raw: src }], linksKey: '' };
  }
  recentLex.unshift([src, lexed]);
  if (recentLex.length > 4) recentLex.pop();
  return lexed;
}

/** Small LRU bounded by entry count and by total characters. */
class Lru<V> {
  private map = new Map<string, { v: V; size: number }>();
  private total = 0;
  constructor(
    private maxEntries: number,
    private maxSize: number,
  ) {}
  get(key: string): V | undefined {
    const e = this.map.get(key);
    if (!e) return undefined;
    this.map.delete(key);
    this.map.set(key, e);
    return e.v;
  }
  set(key: string, v: V, size: number): void {
    const old = this.map.get(key);
    if (old) {
      this.total -= old.size;
      this.map.delete(key);
    }
    this.map.set(key, { v, size });
    this.total += size;
    while (this.map.size > this.maxEntries || (this.total > this.maxSize && this.map.size > 1)) {
      const first = this.map.keys().next().value as string;
      this.total -= this.map.get(first)!.size;
      this.map.delete(first);
    }
  }
  clear(): void {
    this.map.clear();
    this.total = 0;
  }
}

function linesSize(lines: string[]): number {
  let n = 0;
  for (const l of lines) n += l.length + 1;
  return n;
}

// Complete blocks are rendered once per (raw, width); the block still streaming changes every
// frame, so it goes to a tiny cache of its own instead of churning the big one.
const blockCache = new Lru<string[]>(5000, 8_000_000);
const tailCache = new Lru<string[]>(8, 2_000_000);
const docCache = new Lru<string[]>(256, 4_000_000);
let cacheTheme = theme;

function syncTheme(): void {
  if (cacheTheme === theme) return;
  blockCache.clear();
  tailCache.clear();
  docCache.clear();
  cacheTheme = theme;
}

function renderTop(tok: Token, w: number, linksKey: string, stable: boolean): string[] {
  const cache = stable ? blockCache : tailCache;
  const key = `${w}\0${linksKey}\0${tok.type}\0${tok.raw}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const lines = renderBlock(tok, w, ROOT);
  while (lines.length && !lines[0]) lines.shift();
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  cache.set(key, lines, key.length + linesSize(lines));
  return lines;
}

// HTML blocks of these kinds run until an end marker, even across blank lines.
const HTML_UNTIL_MARKER = /^ {0,3}<(?:!|\?|(?:script|pre|style|textarea)\b)/i;

/**
 * Whether a block followed by a blank line is finished, given the partial line typed after it.
 * Lists and indented code can continue past blank lines (another item, indented content), so they
 * are only finished once the partial line starts with something that cannot continue them.
 */
function closedAfterBlank(tok: Token, partial: string): boolean {
  switch (tok.type) {
    case 'paragraph':
    case 'heading':
    case 'hr':
    case 'table':
    case 'blockquote':
    case 'def':
      return true;
    case 'list':
      return partial !== '' && !/^[\s\-*+0-9]/.test(partial);
    case 'code': {
      const code = tok as Tokens.Code;
      if (code.codeBlockStyle === 'indented') return partial !== '' && !/^\s/.test(partial);
      return !isOpenFence(code);
    }
    case 'html':
      return !HTML_UNTIL_MARKER.test(tok.raw);
    default:
      return false;
  }
}

/**
 * How many leading blocks are final. Only complete lines can close a block: the partial last line
 * may still turn into something that re-shapes the block before it ("#" vs "#x", "|-" vs "|-x",
 * "2" vs "2." continuing a list). So the reference is the text without that partial line: its
 * blocks before the last were closed by later complete lines, and its last one is closed when a
 * blank line follows and the partial line cannot continue it. Each must also be unchanged in the
 * full text.
 */
function stableBlocks(src: string, blocks: Token[]): number {
  const nl = src.lastIndexOf('\n');
  if (nl < 0 || !blocks.length) return 0;
  const complete = src.slice(0, nl + 1);
  const partial = src.slice(nl + 1);
  const ref = partial ? lex(complete).blocks : blocks;
  let n = ref.length - 1;
  if (n >= 0 && /\n[ \t]*\n$/.test(complete) && closedAfterBlank(ref[n], partial)) n++;
  n = Math.min(n, blocks.length);
  let k = 0;
  while (k < n && ref[k].type === blocks[k].type && ref[k].raw.trimEnd() === blocks[k].raw.trimEnd()) k++;
  return k;
}

function clampWidth(width: number): number {
  if (Number.isNaN(width)) return 80;
  return Math.max(1, Math.min(4096, Math.floor(width)));
}

function render(input: string, width: number): { lines: string[]; stable: number } {
  syncTheme();
  const w = clampWidth(width);
  const src = sanitizeControls(input);
  if (!src.trim()) return { lines: [], stable: 0 };
  const { blocks, linksKey } = lex(src);
  const nStable = stableBlocks(src, blocks);
  const lines: string[] = [];
  let stable = 0;
  for (let i = 0; i < blocks.length; i++) {
    const out = renderTop(blocks[i], w, linksKey, i < nStable);
    if (out.length) {
      if (lines.length) lines.push('');
      for (const l of out) lines.push(l);
    }
    if (i < nStable) stable = lines.length;
  }
  return { lines, stable };
}

/** Render Markdown to terminal lines, each at most `width` columns wide. */
export function renderMarkdown(src: string, width: number): string[] {
  syncTheme();
  const key = `${clampWidth(width)}\0${src}`;
  const hit = docCache.get(key);
  if (hit) return hit.slice();
  const { lines } = render(src, width);
  docCache.set(key, lines, key.length + linesSize(lines));
  return lines.slice();
}

/**
 * Render a growing Markdown string. `stable` counts the leading lines that belong to finished
 * top-level blocks: they are byte-identical to the leading lines of the render of any longer text
 * that starts with `src` (at the same width and theme).
 *
 * Known edge case: a link reference definition (`[x]: url`) arriving later changes how an earlier
 * `[x]` renders, since Markdown resolves references document-wide.
 */
export function renderMarkdownStream(src: string, width: number): { lines: string[]; stable: number } {
  return render(src, width);
}
