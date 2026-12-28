// What a model writes, as lines that read well on the glasses: no marks of Markdown, tables as short lists, formulas as text.
import { type Block, type Inline, blocks } from '../core/markdown.ts';
import { BYTES, LINES, NARROW, WIDE } from './page.ts';
import { bytes, clean, lost, width, wrap } from './type.ts';

const UP: Record<string, string> = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹' }, DOWN: Record<string, string> = { '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉' };
const SIGNS: Record<string, string> = { times: '×', cdot: '·', div: '÷', pm: '±', le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', infty: '∞', to: '→', rightarrow: '→', Rightarrow: '⇒', leftarrow: '←', sum: '∑', prod: '∏', int: '∫', partial: '∂', degree: '°', circ: '°', alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', theta: 'θ', lambda: 'λ', mu: 'μ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', phi: 'φ', omega: 'ω', Delta: 'Δ', Sigma: 'Σ', Omega: 'Ω', ldots: '...', dots: '...', cdots: '...', in: '∈', quad: ' ', qquad: ' ', left: '', right: '', displaystyle: '', '%': '%', '$': '$', '&': '&', ',': ' ', ';': ' ', '!': '', ' ': ' ' };

/** LaTeX, as one would type it. */
export function formula(s: string): string {
  let x = s.replace(/\\(?:text|mathrm|mathbf|mathit|operatorname|textbf)\{([^{}]*)\}/g, '$1').replace(/\\begin\{[^}]*\}|\\end\{[^}]*\}/g, '').replace(/\\\\/g, '; ').replace(/&/g, '');
  for (let i = 0; i < 6; i++) x = x.replace(/\\d?t?frac\{([^{}]*)\}\{([^{}]*)\}/g, (_, a: string, b: string) => `${/^[\w.]+$/.test(a) ? a : `(${a})`}/${/^[\w.]+$/.test(b) ? b : `(${b})`}`).replace(/\\sqrt\{([^{}]*)\}/g, (_, a: string) => (/^[\w.]+$/.test(a) ? `√${a}` : `√(${a})`));
  x = x.replace(/\^\{?\\circ\}?/g, '°').replace(/\\([a-zA-Z]+|[%$&,;! ])/g, (_, n: string) => SIGNS[n] ?? n);
  x = x.replace(/\^\{([^{}]*)\}|\^(\S)/g, (_, a?: string, b?: string) => { const p = (a ?? b)!; return [...p].every((c) => UP[c]) ? [...p].map((c) => UP[c]).join('') : `^${p.length > 1 ? `(${p})` : p}`; });
  x = x.replace(/_\{([^{}]*)\}|_(\S)/g, (_, a?: string, b?: string) => { const p = (a ?? b)!; return [...p].every((c) => DOWN[c]) ? [...p].map((c) => DOWN[c]).join('') : `_${p}`; });
  return x.replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
}
const words = (i: Inline[]): string => i.map((x) => (x.kind === 'math' ? formula(x.text) : x.text)).join('');

function lines(b: Block): string[] {
  switch (b.kind) {
    case 'text': case 'quote': return words(b.inline).split('\n');
    case 'heading': return [words(b.inline).replace(/:$/, '')];
    case 'item': return [`${'   '.repeat(b.depth)}${b.mark} ${words(b.inline)}`];
    case 'code': return b.text.split('\n').map((l) => l.replace(/\t/g, '  '));
    case 'math': return [formula(b.text)];
    case 'line': return ['───'];
    case 'table': {
      // Two columns are pairs. More become a line for each row, with the names of the columns where a number alone says nothing.
      const head = b.head.map(words), rows = b.rows.map((r) => r.map(words));
      if (head.length <= 2) return rows.map((r) => `• ${r.filter(Boolean).join(': ')}`);
      return rows.map((r) => `• ${r[0]}: ${r.slice(1).map((c, i) => (c && head[i + 1] && /^[\d\s.,%+-]+$/.test(c) ? `${head[i + 1].toLowerCase()} ${c}` : c)).filter(Boolean).join(', ')}`);
    }
  }
}

/** Everything in lines of text, with an empty one between paragraphs, but not inside a list. */
export function plain(source: string): string {
  const out: string[] = [];
  let before: Block['kind'] | null = null;
  for (const b of blocks(source)) {
    if (before && !(before === 'item' && b.kind === 'item') && before !== 'heading') out.push('');
    out.push(...lines(b));
    before = b.kind;
  }
  return clean(out.join('\n')).replace(/\n{3,}/g, '\n\n').trim();
}

export interface Sheet { text: string; /** Lines that are left free at the top, for what is drawn there. */ from: number }
/** Pages of whole lines. The first may have less room: a picture stands beside it, or a number above it. A page that was full once
 *  never changes: what comes later only makes more of them. */
export function sheets(text: string, first: { narrow?: boolean; from?: number } = {}): Sheet[] {
  if (!text) return first.narrow || first.from ? [{ text: '', from: first.from ?? 0 }] : [];
  const from = first.from ?? 0, top = LINES - from;
  const all = wrap(text, (n) => (first.narrow && n < top ? NARROW : WIDE)), out: Sheet[] = [];
  let page: string[] = [], size = 0;
  const end = () => { while (page.length && !page[page.length - 1]) page.pop(); if (page.length || !out.length) out.push({ text: page.join('\n'), from: out.length ? 0 : from }); [page, size] = [[], 0]; };
  for (const l of all) {
    if (!page.length && !l && out.length) continue;
    const n = bytes(l) + 1;
    if (page.length === (out.length ? LINES : top) || size + n > BYTES) { end(); if (!l) continue; }
    page.push(l);
    size += n;
  }
  end();
  return out;
}

/** Must the phone write it as a picture? */
export const needsDrawing = (text: string): boolean => lost(text) > 0.25;
export { width };
