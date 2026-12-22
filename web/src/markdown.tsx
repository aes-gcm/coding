// Markdown as elements, never as HTML: what the agent writes can hold anything, and none of it may run or load here.
import { lexer, type Token, type Tokens } from 'marked';
import type { ComponentChildren } from 'preact';
import { memo } from 'preact/compat';
import { Code } from './ui.js';

const ENTITIES: Record<string, string> = { '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&#39;': "'" };
const plain = (s: string) => s.replace(/&(?:lt|gt|amp|quot|#39);/g, (m) => ENTITIES[m]!);

function inline(tokens: Token[] | undefined): ComponentChildren {
  return tokens?.map((t, i) => {
    switch (t.type) {
      case 'strong':
        return <strong key={i}>{inline(t.tokens)}</strong>;
      case 'em':
        return <em key={i}>{inline(t.tokens)}</em>;
      case 'del':
        return <del key={i}>{inline(t.tokens)}</del>;
      case 'codespan':
        return <code key={i}>{plain(t.text as string)}</code>;
      case 'br':
        return <br key={i} />;
      case 'link': {
        const href = String(t.href);
        return /^https?:\/\//i.test(href) ? <a key={i} href={href} target="_blank" rel="noopener noreferrer">{inline(t.tokens)}</a> : <span key={i}>{inline(t.tokens)}</span>;
      }
      case 'image':
        // Loading it would tell its server that and where this is being read.
        return <span key={i} class="dim">[image: {(t.text as string) || String(t.href)}]</span>;
      case 'checkbox':
        return <span key={i}>{(t as { checked?: boolean }).checked ? '☑ ' : '☐ '}</span>;
      case 'escape':
        return t.text as string;
      default:
        return 'tokens' in t && t.tokens ? <span key={i}>{inline(t.tokens)}</span> : plain(String((t as { text?: string }).text ?? t.raw));
    }
  });
}

/** A paragraph that has not changed is not made again, however long the text under it grows. */
const Block = memo(({ t }: { t: Token }) => <>{block(t, 0)}</>, (a, b) => a.t.type === b.t.type && a.t.raw === b.t.raw);

function block(t: Token, i: number): ComponentChildren {
  switch (t.type) {
    case 'space':
    case 'def':
      return null;
    case 'heading': {
      const H = `h${Math.min(6, (t as Tokens.Heading).depth + 2)}` as 'h3';
      return <H key={i}>{inline(t.tokens)}</H>;
    }
    case 'code':
      return <Code key={i} text={t.text as string} />;
    case 'blockquote':
      return <blockquote key={i}>{t.tokens?.map(block)}</blockquote>;
    case 'hr':
      return <hr key={i} />;
    case 'list': {
      const l = t as Tokens.List;
      const items = l.items.map((x, j) => <li key={j}>{x.tokens.map(block)}</li>);
      return l.ordered ? <ol key={i} start={Number(l.start) || 1}>{items}</ol> : <ul key={i}>{items}</ul>;
    }
    case 'table': {
      const x = t as Tokens.Table;
      return (
        <div key={i} class="scroll">
          <table>
            <thead><tr>{x.header.map((c, j) => <th key={j}>{inline(c.tokens)}</th>)}</tr></thead>
            <tbody>{x.rows.map((r, j) => <tr key={j}>{r.map((c, k) => <td key={k}>{inline(c.tokens)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      );
    }
    case 'text':
      return <span key={i}>{t.tokens ? inline(t.tokens) : plain(t.text as string)}</span>;
    case 'paragraph':
      return <p key={i}>{inline(t.tokens)}</p>;
    default:
      return <p key={i}>{plain(t.raw)}</p>;
  }
}

export const Markdown = memo(({ text }: { text: string }) => {
  let tokens: Token[];
  try {
    tokens = lexer(text);
  } catch {
    return <p class="pre">{text}</p>;
  }
  return <div class="md">{tokens.filter((t) => t.type !== 'space' && t.type !== 'def').map((t, i) => <Block key={i} t={t} />)}</div>;
});
