// What a model writes, as elements of the page. Never as HTML: every word goes in as text. Nothing in it is loaded.
import { type Block, type Inline, blocks } from '../core/markdown.ts';
import { formula } from '../glass/plain.ts';
import { h } from './dom.ts';

const part = (i: Inline): Node | string => {
  switch (i.kind) {
    case 'text': return i.text;
    case 'bold': return h('strong', null, i.text);
    case 'italic': return h('em', null, i.text);
    case 'code': return h('code', null, i.text);
    case 'math': return h('span', { class: 'math' }, formula(i.text));
    // The Even app opens no other browser: the address is there to be held and copied.
    case 'link': return i.text === i.url ? h('span', { class: 'link' }, i.url) : h('span', { class: 'link' }, i.text, h('small', null, ` ${i.url.replace(/^https?:\/\//, '')}`));
  }
};
const all = (l: Inline[]) => l.map(part);

function one(b: Block): HTMLElement {
  switch (b.kind) {
    case 'text': return h('p', null, all(b.inline));
    case 'heading': return h(b.level < 3 ? 'h3' : 'h4', null, all(b.inline));
    case 'item': return h('div', { class: `item deep${b.depth}` }, h('i', null, b.mark), h('span', null, all(b.inline)));
    case 'quote': return h('blockquote', null, all(b.inline));
    case 'code': return h('pre', null, b.text);
    case 'math': return h('p', { class: 'math' }, formula(b.text));
    case 'line': return h('hr', null);
    case 'table': return h('div', { class: 'table' }, h('table', null, h('tr', null, b.head.map((c) => h('th', null, all(c)))), b.rows.map((r) => h('tr', null, r.map((c) => h('td', null, all(c)))))));
  }
}
export const written = (source: string): HTMLElement[] => blocks(source).map(one);
