// What models write, taken apart once: the phone makes headings and tables of it (phone/text.ts), the glasses lines (glass/plain.ts).

export type Inline = { kind: 'text' | 'code' | 'bold' | 'italic' | 'math'; text: string } | { kind: 'link'; text: string; url: string };
export type Block =
  | { kind: 'text'; inline: Inline[] }
  | { kind: 'heading'; level: number; inline: Inline[] }
  | { kind: 'item'; mark: string; depth: number; inline: Inline[] }
  | { kind: 'quote'; inline: Inline[] }
  | { kind: 'code'; text: string; language: string }
  | { kind: 'math'; text: string }
  | { kind: 'table'; head: Inline[][]; rows: Inline[][][] }
  | { kind: 'line' };

const PART = /(`+)([\s\S]*?[^`])\1(?!`)|\\\((.+?)\\\)|\$([^\s$](?:[^$\n]*[^\s$])?)\$(?!\d)|!?\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)|\*\*(?=\S)([\s\S]*?\S)\*\*|__(?=\S)([\s\S]*?\S)__|(?<![\w*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?!\w)|(?<![\w_])_(?=[^\s_])([^_\n]*?[^\s_])_(?!\w)|~~(?=\S)([\s\S]*?\S)~~|<(https?:\/\/[^\s>]+)>/g;

export function inline(s: string): Inline[] {
  const out: Inline[] = [];
  let at = 0;
  const plain = (t: string) => { if (t) out.push({ kind: 'text', text: t.replace(/\\([\\`*_{}[\]()#+\-.!|~$>])/g, '$1').replace(/<br\s*\/?>/gi, '\n').replace(/<\/?(?:b|i|u|em|strong|sub|sup|span|p|div)(?:\s[^>]*)?>/gi, '').replace(/&(amp|lt|gt|quot|nbsp|#39);/g, (_, e: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ', '#39': "'" })[e]!) }); };
  for (const m of s.matchAll(PART)) {
    // A price is no formula.
    if (m[4] !== undefined && !/[\\^_={}]|^[a-zA-Z]$/.test(m[4])) continue;
    plain(s.slice(at, m.index));
    at = m.index + m[0].length;
    if (m[2] !== undefined) out.push({ kind: 'code', text: m[2].trim() });
    else if (m[3] ?? m[4]) out.push({ kind: 'math', text: (m[3] ?? m[4])! });
    else if (m[6] !== undefined) out.push({ kind: 'link', text: m[5] || m[6], url: m[6] });
    else if (m[7] ?? m[8]) out.push({ kind: 'bold', text: flat(inline((m[7] ?? m[8])!)) });
    else if (m[9] ?? m[10]) out.push({ kind: 'italic', text: flat(inline((m[9] ?? m[10])!)) });
    else if (m[11] !== undefined) plain(m[11]);
    else if (m[12]) out.push({ kind: 'link', text: m[12], url: m[12] });
  }
  plain(s.slice(at));
  return out;
}
export const flat = (i: readonly Inline[]): string => i.map((x) => x.text).join('');

const cells = (l: string): string[] => l.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim());

export function blocks(source: string): Block[] {
  const out: Block[] = [], lines = source.replace(/\r\n?/g, '\n').split('\n');
  let para: string[] = [];
  const end = () => { if (para.length) out.push({ kind: 'text', inline: inline(para.join('\n')) }); para = []; };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    let m: RegExpExecArray | null;
    if ((m = /^\s*(`{3,}|~{3,})\s*([\w+-]*)/.exec(l))) {
      end();
      const body: string[] = [];
      while (++i < lines.length && !lines[i].trim().startsWith(m[1])) body.push(lines[i]);
      out.push({ kind: 'code', text: body.join('\n'), language: m[2] });
    } else if ((m = /^\s*(\$\$|\\\[)(.*)$/.exec(l))) {
      end();
      const close = m[1] === '$$' ? '$$' : '\\]', body: string[] = [];
      let rest = m[2];
      while (!rest.includes(close) && i + 1 < lines.length) { body.push(rest); rest = lines[++i]; }
      body.push(rest.split(close)[0]);
      out.push({ kind: 'math', text: body.join(' ').trim() });
    } else if (l.includes('|') && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$/.test(lines[i + 1] ?? '')) {
      end();
      const head = cells(l).map(inline), rows: Inline[][][] = [];
      i++;
      while (lines[i + 1]?.includes('|') && lines[i + 1].trim()) rows.push(cells(lines[++i]).map(inline));
      out.push({ kind: 'table', head, rows });
    } else if (!l.trim()) end();
    else if ((m = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(l))) { end(); out.push({ kind: 'heading', level: m[1].length, inline: inline(m[2]) }); }
    else if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(l)) { end(); out.push({ kind: 'line' }); }
    else if ((m = /^(\s*)([-*+•]|\d{1,3}[.)])\s+(.*)$/.exec(l))) {
      end();
      const body = [m[3]], deep = m[1].replace(/\t/g, '    ').length;
      while (lines[i + 1]?.trim() && /^\s{2,}\S/.test(lines[i + 1]) && !/^\s*([-*+•]|\d{1,3}[.)])\s+/.test(lines[i + 1]) && !/^\s*(`{3}|\|)/.test(lines[i + 1])) body.push(lines[++i].trim());
      const task = /^\[([ xX])\]\s+/.exec(body[0]);
      if (task) body[0] = `${task[1] === ' ' ? '☐' : '✓'} ${body[0].slice(task[0].length)}`;
      out.push({ kind: 'item', mark: /\d/.test(m[2]) ? m[2].replace(')', '.') : '•', depth: Math.min(3, Math.floor((deep + 1) / 2)), inline: inline(body.join(' ')) });
    } else if ((m = /^\s{0,3}>\s?(.*)$/.exec(l))) {
      end();
      const body = [m[1]];
      while (/^\s{0,3}>/.test(lines[i + 1] ?? '')) body.push(lines[++i].replace(/^\s{0,3}>\s?/, ''));
      out.push({ kind: 'quote', inline: inline(body.join('\n')) });
    } else para.push(l.trim());
  }
  end();
  return out;
}
