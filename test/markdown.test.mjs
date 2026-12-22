// Tests for the Markdown renderer and syntax highlighter.
// Run: node scripts/build-test.mjs src/tui/markdown.ts src/tui/highlight.ts && node --test test/markdown.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import stringWidth from 'string-width';
import { renderMarkdown, renderMarkdownStream } from '../build-test/tui/markdown.js';
import { highlightCode, languageFromPath } from '../build-test/tui/highlight.js';
import { setTheme } from '../build-test/tui/ansi.js';
import { renderDiff, renderNotice } from '../build-test/tui/views.js';
import { SYM } from '../build-test/tui/symbols.js';

// Most checks below look at the full-color theme; the mono theme (the default) has its own block at the end.
setTheme('dark');

const ANSI_RE = /\x1b\[[0-9;:?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const strip = (s) => s.replace(ANSI_RE, '');
const plain = (src, w = 80) => renderMarkdown(src, w).map(strip);
const color = !process.env.NO_COLOR;
const WIDTHS = [20, 40, 80, 200];

/** Every line fits, no line contains a raw newline, no blank line at the edges or doubled. */
function assertLayout(src, w) {
  const lines = renderMarkdown(src, w);
  lines.forEach((l, i) => {
    assert.ok(!l.includes('\n'), `line ${i} contains a newline`);
    const lw = stringWidth(l);
    assert.ok(lw <= w, `width ${w}: line ${i} is ${lw} columns: ${JSON.stringify(strip(l))}`);
  });
  if (lines.length) {
    assert.notEqual(strip(lines[0]).trim(), '', `leading blank line at width ${w}`);
    assert.notEqual(strip(lines[lines.length - 1]).trim(), '', `trailing blank line at width ${w}`);
  }
  for (let i = 1; i < lines.length; i++) {
    assert.ok(lines[i] !== '' || lines[i - 1] !== '', `double blank line at ${i} (width ${w})`);
  }
  return lines;
}

const LONG_URL = 'https://example.com/a/really/long/path/that/keeps/going/and/going/forever?query=string&with=params#and-a-fragment';
const CJK = '中文测试：这是一个很长的中文句子，用来测试换行是否正确处理，不会把标点符号放在行首。日本語のテキストも「正しく」折り返されるべきです。한국어 문장도 잘 줄바꿈되어야 합니다.';
const EMOJI = 'Emoji 🎉🎉🎉 family 👨‍👩‍👧‍👦 flags 🇯🇵🇺🇸 skin 👍🏽 keycap 1️⃣ warning ⚠️ check ✅ done.';

const DOC = `# Refactoring the session store

I looked through \`src/store/chats.ts\` and the **persistence layer**. Here's what I found &amp; what I&#39;d change. The current design writes the *entire* history on every turn; see the [Node.js fs docs](https://nodejs.org/api/fs.html#fspromiseswritefilefile-data-options) for the atomic-rename pattern.

## Problems

1. **Full rewrites** on every message — O(n) per turn.
2. No locking, so two windows can ~~corrupt~~ clobber each other's writes.
3. Errors are swallowed:
   - \`ENOSPC\` is ignored entirely
   - \`EACCES\` surfaces as a generic "failed to save"
     - and the stack trace is lost
4. Timestamps use local time instead of UTC, which makes sorting across machines unreliable when users travel.

### Proposed plan

- [x] Append-only JSONL log per chat
- [ ] Compact the log when it exceeds 2× the live size

\`\`\`ts
export async function appendMessage(chatId: string, msg: Message): Promise<void> {
  const file = join(chatsDir(), \`\${chatId}.jsonl\`);
  // One line per message keeps appends atomic on POSIX for small writes.
  await appendFile(file, JSON.stringify(msg) + '\\n', { encoding: 'utf8', mode: 0o600 });
}
\`\`\`

| Approach | Write cost | Crash safety | Notes |
|:---------|:----------:|-------------:|-------|
| Rewrite whole file | O(n) | rename() is atomic | current behaviour |
| Append JSONL | O(1) | last line may be torn | skip torn lines on load |

> **Note:** compaction must run under the same lock as appends.
> - check the lock before compacting
>   - nested inside the quote
> - write to \`chat.jsonl.tmp\`, then \`rename()\`
>
> > A nested quote with \`code\`.

---

<details>
<summary>Raw HTML block</summary>
</details>

Setext heading
--------------

    indented code block
    with two lines

Visit <https://github.com/example/coding/issues/42>, www.example.com or me@example.com. Line one
soft-wrapped line two.  
Hard break above. Backslash break\\
below. Escapes: \\*not emphasis\\* and \\# not a heading. <kbd>Ctrl</kbd>+<kbd>C</kbd>.

![diagram](https://example.com/diagram.png)

[ref]: https://example.com/ref

${CJK}

${EMOJI}

10. ten
11. eleven
12. twelve
`;

const STRESS = [
  DOC,
  `${LONG_URL}\n\n[a link with a long target](${LONG_URL})\n\n\`${'x'.repeat(150)}\``,
  '```\n' + 'const veryLongLine = "' + 'y'.repeat(300) + '";\n\tindented\twith\ttabs\n' + CJK + '\n```',
  '```python\n' + 'def f():\n    return ' + '1 + '.repeat(80) + '1\n```',
  Array.from({ length: 9 }, (_, d) => '  '.repeat(d) + `- level ${d + 1} ${CJK.slice(0, 20)} ${LONG_URL}`).join('\n'),
  Array.from({ length: 7 }, (_, d) => '>'.repeat(d + 1) + ' quote depth ' + (d + 1) + ' ' + EMOJI).join('\n'),
  '| ' + Array.from({ length: 9 }, (_, i) => `col ${i}`).join(' | ') + ' |\n|' + '---|'.repeat(9) + '\n| ' + Array.from({ length: 9 }, () => 'some cell text here').join(' | ') + ' |',
  '| 名前 | 説明 | 絵文字 |\n|---|---|---|\n| テスト | これは長い説明文です。折り返しが必要になります。 | 🎉👍🏽 |\n| `code` | [link](https://example.com) | ✅ |',
  `# ${'Heading'.repeat(20)}\n\n###### ${CJK}`,
  `<div>\n${'<span>'.repeat(30)}\n</div>`,
  '998. a\n999. b\n1000. c\n1001. d',
  '- [ ] ' + 'task '.repeat(40) + '\n- [x] done',
  '1. outer\n   > quote in list with a long line that has to wrap around somewhere\n   > ```js\n   > const inQuoteInList = true;\n   > ```',
  'a\u0000b\u001b[31mred?\u0007 \r\nwindows line\rcarriage',
];

describe('layout invariants', () => {
  for (const w of WIDTHS) {
    test(`every line fits at width ${w}`, () => {
      for (const src of STRESS) assertLayout(src, w);
    });
  }

  test('tiny widths never overflow', () => {
    for (let w = 1; w < 20; w++) for (const src of STRESS) assertLayout(src, w);
  });

  test('empty and whitespace-only input render nothing', () => {
    assert.deepEqual(renderMarkdown('', 80), []);
    assert.deepEqual(renderMarkdown('\n\n  \n', 80), []);
    assert.deepEqual(renderMarkdownStream('', 80), { lines: [], stable: 0 });
  });

  test('exactly one blank line between top-level blocks', () => {
    assert.deepEqual(plain('para one\n\n\n\n# Head\npara two\n- item\n\n\n```\ncode\n```'), [
      'para one',
      '',
      'Head',
      '',
      'para two',
      '',
      '• item',
      '',
      '  code',
    ]);
  });

  test('control characters in the source cannot reach the terminal', () => {
    const lines = renderMarkdown('a\u001b[2Jb\u0007c `x\u001by`\n\n```\n\u001b]0;title\u0007\n```', 80);
    for (const l of lines) assert.ok(!/\x1b\[2J|\x1b\]0;|\x07c/.test(l), JSON.stringify(l));
    assert.match(strip(lines[0]), /a␛\[2Jb␇c x␛y/);
  });
});

describe('blocks', () => {
  test('headings drop # markers; h1/h2 accented, h3+ bold', () => {
    const lines = renderMarkdown('# One\n\n## Two\n\n### Three\n\n###### Six `code`', 80);
    assert.deepEqual(lines.map(strip), ['One', '', 'Two', '', 'Three', '', 'Six code']);
    if (color) {
      assert.match(lines[0], /\x1b\[1m/);
      assert.match(lines[0], /\x1b\[38;/); // accent color
      assert.match(lines[4], /\x1b\[1mThree/);
      assert.doesNotMatch(lines[4], /\x1b\[38;/);
    }
  });

  test('setext headings', () => {
    assert.deepEqual(plain('Title\n=====\n\nSub\n---'), ['Title', '', 'Sub']);
  });

  test('paragraphs wrap and soft breaks become spaces', () => {
    assert.deepEqual(plain('one two\nthree four five six seven', 15), ['one two three', 'four five six', 'seven']);
  });

  test('hard breaks: two trailing spaces and backslash', () => {
    assert.deepEqual(plain('a  \nb\\\nc\nd'), ['a', 'b', 'c d']);
  });

  test('inline styles: bold, italic, strike, code without backticks', () => {
    const [line] = renderMarkdown('**b** *i* ~~s~~ `c`', 80);
    assert.equal(strip(line), 'b i s c');
    if (color) {
      assert.match(line, /\x1b\[1mb\x1b\[22m/);
      assert.match(line, /\x1b\[3mi\x1b\[23m/);
      assert.match(line, /\x1b\[9ms\x1b\[29m/);
      assert.match(line, /\x1b\[38;[0-9;]+mc\x1b\[39m/);
    }
  });

  test('links: OSC 8, url suffix only when it differs, wrappable', () => {
    const [a] = renderMarkdown('[docs](https://x.dev/docs)', 80);
    assert.equal(strip(a), 'docs (https://x.dev/docs)');
    if (color) assert.ok(a.includes('\x1b]8;;https://x.dev/docs\x07'));
    assert.deepEqual(plain('<https://x.dev> and https://y.dev/a and www.z.dev and me@x.dev'), [
      'https://x.dev and https://y.dev/a and www.z.dev and me@x.dev',
    ]);
    assert.deepEqual(plain('[https://x.dev/](https://x.dev)'), ['https://x.dev/']);
    const lines = plain(`see [the docs](${LONG_URL}) now`, 40);
    assert.equal(lines[0], 'see the docs');
    assert.ok(lines.slice(1).join('').startsWith('(https://example.com/a/really'));
    assert.ok(lines.at(-1).endsWith(') now'));
  });

  test('relative links are styled but get no OSC 8', () => {
    const [l] = renderMarkdown('[readme](./README.md)', 80);
    assert.equal(strip(l), 'readme (./README.md)');
    assert.ok(!l.includes('\x1b]8;;./'));
  });

  test('images show alt text and target', () => {
    assert.deepEqual(plain('![a diagram](https://x.dev/d.png)'), ['a diagram (https://x.dev/d.png)']);
    // Badges: the image inside a link shows its alt text; only the link target is appended.
    const [badge] = renderMarkdown('[![CI](https://ci.dev/badge.svg)](https://ci.dev/run)', 80);
    assert.equal(strip(badge), 'CI (https://ci.dev/run)');
    if (color) assert.ok(!badge.includes('badge.svg'));
  });

  test('entities and escapes are decoded', () => {
    assert.deepEqual(plain('a &amp; b &#39;c&#39; &copy; &lt;tag&gt; &#x1F600; \\*x\\* \\_y\\_ `&amp;`'), [
      "a & b 'c' © <tag> 😀 *x* _y_ &amp;",
    ]);
  });

  test('fenced code: highlighted, indented 2, no fences, no background', () => {
    const lines = renderMarkdown('```js\nconst a = 1;\nif (a) {\n  go();\n}\n```', 80);
    assert.deepEqual(lines.map(strip), ['  const a = 1;', '  if (a) {', '    go();', '  }']);
    if (color) {
      assert.match(lines[0], /\x1b\[38;[0-9;]+mconst\x1b\[39m/);
      for (const l of lines) assert.doesNotMatch(l, /\x1b\[4[0-9;]*m/);
    }
  });

  test('indented code and long code lines hard-wrap with the 2-space indent', () => {
    assert.deepEqual(plain('    abcdefghijklmnopqrstuvwxyz', 12), ['  abcdefghij', '  klmnopqrst', '  uvwxyz']);
  });

  test('unknown languages render plain; tabs expand', () => {
    const lines = renderMarkdown('```brainfuck-ish\n++[>+<-]\n\ta\n```', 80);
    assert.deepEqual(lines.map(strip), ['  ++[>+<-]', '      a']);
    assert.equal(lines[0], '  ++[>+<-]');
  });

  test('untagged code is auto-detected only when it is clearly code', () => {
    const py = '```\nimport os\nfrom typing import List\n\nclass Foo:\n    def __init__(self, a: int) -> None:\n        self.a = a\n```';
    const tree = '```\nsrc/\n├── index.ts\n├── tui/\n│   └── markdown.ts\n└── README.md\n```';
    if (color) assert.match(renderMarkdown(py, 80).join('\n'), /\x1b\[38;/);
    assert.doesNotMatch(renderMarkdown(tree, 80).join('\n'), /\x1b\[/);
  });

  test('unterminated fence renders as code (streaming)', () => {
    const lines = renderMarkdown('Here:\n\n```python\ndef f(x):\n    return x', 80);
    assert.deepEqual(lines.map(strip), ['Here:', '', '  def f(x):', '      return x']);
    if (color) assert.match(lines[2], /\x1b\[38;[0-9;]+mdef\x1b\[39m/);
    // Just the opening fence: nothing to show yet, and no stray fence characters.
    assert.deepEqual(plain('Here:\n\n```py'), ['Here:']);
    // Closing it changes nothing about the lines already shown.
    assert.deepEqual(plain('Here:\n\n```python\ndef f(x):\n    return x\n```'), lines.map(strip));
  });

  test('bullet lists: glyph per level, 2-column nesting, hanging wrap', () => {
    const src = '- level one item that wraps onto another line\n  - level two\n    - level three\n      - level four';
    assert.deepEqual(plain(src, 30), [
      '• level one item that wraps',
      '  onto another line',
      '  ◦ level two',
      '    ▪ level three',
      '      ▪ level four',
    ]);
  });

  test('ordered lists keep their start number and align numbers', () => {
    assert.deepEqual(plain('7. seven\n8. eight\n9. nine\n10. ten that wraps here', 18), [
      ' 7. seven',
      ' 8. eight',
      ' 9. nine',
      '10. ten that wraps',
      '    here',
    ]);
    assert.deepEqual(plain('0. zero\n1. one'), ['0. zero', '1. one']);
  });

  test('task items use ballot boxes', () => {
    // ☑ is a colour emoji in Windows Terminal; Windows ticks with ✓.
    const t = SYM.ticked;
    assert.deepEqual(plain('- [ ] todo\n- [x] done\n\n1. [x] numbered'), ['☐ todo', `${t} done`, '', `1. ${t} numbered`]);
    assert.deepEqual(plain('- [ ] loose\n\n- [x] items'), ['☐ loose', '', `${t} items`]);
  });

  test('tight lists have no blank lines, loose lists keep one', () => {
    assert.deepEqual(plain('- a\n- b\n- c'), ['• a', '• b', '• c']);
    assert.deepEqual(plain('- a\n\n- b\n\n  second para\n- c'), ['• a', '', '• b', '', '  second para', '', '• c']);
  });

  test('code and paragraphs inside list items hang under the text', () => {
    assert.deepEqual(plain('1. Run:\n   ```sh\n   npm test\n   ```\n2. Done'), ['1. Run:', '     npm test', '2. Done']);
  });

  test('blockquotes: faint bar on every line, italic muted text, nesting', () => {
    const lines = renderMarkdown('> quoted text that is long enough to wrap\n>\n> > nested', 24);
    assert.deepEqual(lines.map(strip), ['│ quoted text that is', '│ long enough to wrap', '│', '│ │ nested']);
    if (color) {
      assert.match(lines[0], /\x1b\[3m/);
      assert.match(lines[0], /^\x1b\[38;[0-9;]+m│ \x1b\[39m/);
    }
  });

  test('nested lists and code inside blockquotes', () => {
    const lines = renderMarkdown('> Steps:\n> 1. first\n>    - sub item\n>      - deeper\n> 2. second\n>\n> ```js\n> x = 1\n> ```', 40);
    assert.deepEqual(lines.map(strip), [
      '│ Steps:',
      '│',
      '│ 1. first',
      '│    ◦ sub item',
      '│      ▪ deeper',
      '│ 2. second',
      '│',
      '│   x = 1',
    ]);
    if (color) assert.doesNotMatch(lines[7], /\x1b\[3m/); // code is not italicised
  });

  test('tables: box drawing, bold header, alignment', () => {
    const lines = renderMarkdown('| L | C | R |\n|:--|:-:|--:|\n| a | b | c |\n| long | x | 12345 |', 80);
    assert.deepEqual(lines.map(strip), [
      '┌──────┬───┬───────┐',
      '│ L    │ C │     R │',
      '├──────┼───┼───────┤',
      '│ a    │ b │     c │',
      '│ long │ x │ 12345 │',
      '└──────┴───┴───────┘',
    ]);
    if (color) assert.match(lines[1], /\x1b\[1mL\x1b\[22m/);
  });

  test('narrow tables shrink wide columns first and wrap cells', () => {
    const src = '| id | description | owner |\n|---|---|---|\n| 1 | a fairly long description of the work | sam |\n| 2 | short | alex |';
    const text = assertLayout(src, 40).map(strip);
    // Natural widths 2/38/5 need 55 columns; only the wide column gives up space.
    assert.deepEqual(text, [
      '┌────┬─────────────────────────┬───────┐',
      '│ id │ description             │ owner │',
      '├────┼─────────────────────────┼───────┤',
      '│ 1  │ a fairly long           │ sam   │',
      '│    │ description of the work │       │',
      '├────┼─────────────────────────┼───────┤',
      '│ 2  │ short                   │ alex  │',
      '└────┴─────────────────────────┴───────┘',
    ]);
    // Several wide columns share the shrinkage, none below 4 columns.
    const many = '| a | b | c |\n|---|---|---|\n| ' + ['x'.repeat(30), 'y'.repeat(50), 'z'.repeat(3)].join(' | ') + ' |';
    const top = strip(assertLayout(many, 40)[0]);
    assert.deepEqual(top.split('┬').map((s) => s.replace(/[┌┐]/g, '').length - 2), [14, 13, 3]);
  });

  test('columns never chop ordinary words; such tables fall back to key: value', () => {
    const src = '| Approach | Notes |\n|---|---|\n| Rewrite whole file | current behaviour |\n| SQLite | adds a native dependency |';
    // 30 columns leave 23 for cells: both wide columns shrink equally, words stay whole.
    assert.deepEqual(assertLayout(src, 30).map(strip), [
      '┌──────────────┬─────────────┐',
      '│ Approach     │ Notes       │',
      '├──────────────┼─────────────┤',
      '│ Rewrite      │ current     │',
      '│ whole file   │ behaviour   │',
      '├──────────────┼─────────────┤',
      '│ SQLite       │ adds a      │',
      '│              │ native      │',
      '│              │ dependency  │',
      '└──────────────┴─────────────┘',
    ]);
    // At 22 the two longest words (8 + 10) plus borders no longer fit: no "Approac/h" splits.
    const narrow = assertLayout(src, 22).map(strip);
    assert.deepEqual(narrow.slice(0, 3), ['Approach: Rewrite', '  whole file', 'Notes: current']);
    // Long unbreakable tokens (paths, URLs) are allowed to break inside a cell.
    const paths = assertLayout('| file | lines |\n|---|---|\n| src/very/long/path/to/some/module.ts | 120 |', 30).map(strip);
    assert.ok(paths[0].startsWith('┌'), 'still a table');
  });

  test('tables too wide for any column layout fall back to key: value', () => {
    const src = '| name | role | team | location |\n|---|---|---|---|\n| Ada | Engineer | Core | London |\n| Bo | Designer | Web | Paris |';
    const text = assertLayout(src, 20).map(strip);
    assert.deepEqual(text, [
      'name: Ada',
      'role: Engineer',
      'team: Core',
      'location: London',
      '─'.repeat(20),
      'name: Bo',
      'role: Designer',
      'team: Web',
      'location: Paris',
    ]);
  });

  test('horizontal rule spans the width', () => {
    for (const w of WIDTHS) assert.deepEqual(plain('---', w), ['─'.repeat(w)]);
  });

  test('raw HTML is shown muted, never dropped', () => {
    const lines = renderMarkdown('<div align="center">\n  <b>hi</b>\n</div>\n\nPress <kbd>Ctrl</kbd>.', 80);
    assert.deepEqual(lines.map(strip), ['<div align="center">', '  <b>hi</b>', '</div>', '', 'Press <kbd>Ctrl</kbd>.']);
    if (color) assert.match(lines[0], /\x1b\[38;/);
  });

  test('link definitions are not shown; references resolve', () => {
    assert.deepEqual(plain('See [the spec][s].\n\n[s]: https://spec.example.com'), ['See the spec (https://spec.example.com).']);
  });
});

describe('CJK and emoji', () => {
  test('CJK wraps between characters without leading punctuation', () => {
    for (const w of [20, 21, 33, 40]) {
      const lines = assertLayout(CJK, w).map(strip);
      assert.equal(lines.join('').replace(/ /g, ''), CJK.replace(/ /g, ''), 'no characters lost');
      for (const l of lines.slice(1)) assert.doesNotMatch(l, /^[、。，：；？！）」』】]/, `line starts with closing punctuation: ${l}`);
      // Breaks fall between characters, not only at spaces, so lines stay nearly full.
      for (const l of lines.slice(0, -1)) assert.ok(stringWidth(l) >= w - 6, `underfilled line ${JSON.stringify(l)} at ${w}`);
    }
  });

  test('mixed scripts break between CJK and Latin', () => {
    assert.deepEqual(plain('使用English单词混合', 10), ['使用', 'English单', '词混合']);
  });

  test('emoji keep their graphemes intact', () => {
    const lines = assertLayout(EMOJI, 20).map(strip);
    const joined = lines.join(' ');
    for (const e of ['👨‍👩‍👧‍👦', '🇯🇵', '👍🏽', '1️⃣', '⚠️']) assert.ok(joined.includes(e), `missing ${e}`);
  });
});

describe('streaming', () => {
  function checkStream(doc, w, chunks) {
    const final = renderMarkdown(doc, w);
    let prev = 0;
    for (const end of chunks) {
      const prefix = doc.slice(0, end);
      const { lines, stable } = renderMarkdownStream(prefix, w);
      assert.ok(stable >= prev, `stable decreased ${prev} -> ${stable} at ${end}: ${JSON.stringify(prefix.slice(-30))}`);
      assert.ok(stable <= lines.length);
      for (let i = 0; i < stable; i++) {
        assert.equal(lines[i], final[i], `stable line ${i} differs from the final render at offset ${end}`);
      }
      assert.deepEqual(lines, renderMarkdown(prefix, w), 'stream and plain render agree');
      prev = stable;
    }
    return prev;
  }

  // Reference definitions resolve document-wide (documented edge case), so this document has none.
  const STREAM_DOC = DOC.replace(/\[ref\]: .*\n/, '') + `
Intro paragraph
continues here
Setext Title
===

8. eight
9. nine

10. ten (loose list now)

Para before table
| a | b |
|---|:-:|
| 1 | 2 |

> quote line one
lazy continuation
> - item a
>   - item b

- a

  continued para in item

- b
- c
Final line without newline`;

  test('char by char: stable lines are a prefix of the final render', () => {
    const ends = Array.from({ length: STREAM_DOC.length }, (_, i) => i + 1);
    for (const w of [80, 20]) {
      const stable = checkStream(STREAM_DOC, w, ends);
      assert.ok(stable > 0);
    }
  });

  test('random chunk sizes on a long document', () => {
    let doc = '';
    for (let i = 0; doc.length < 30000; i++) doc += STREAM_DOC.replace('# Refactoring', `# Section ${i}`) + '\n\n';
    let seed = 42; // mulberry32: deterministic, well-distributed chunk sizes
    const rand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const ends = [];
    for (let end = 0; end < doc.length; ) ends.push((end = Math.min(doc.length, end + 1 + Math.floor(rand() * 80))));
    const final = renderMarkdown(doc, 100);
    assert.ok(checkStream(doc, 100, ends) > final.length * 0.9);
  });

  test('stable excludes the block still streaming and the one a partial line could change', () => {
    // "2" could still become "2." and continue the list, so the list is not final yet.
    assert.equal(renderMarkdownStream('1. a\n\n2', 80).stable, 0);
    assert.equal(renderMarkdownStream('1. a\n\n2\n', 80).stable, 1);
    // A partial delimiter row may or may not turn the line above into a table header.
    assert.equal(renderMarkdownStream('para\n| a |\n|-', 80).stable, 0);
    // A blank line closes paragraphs, headings, tables and quotes right away…
    const done = renderMarkdownStream('# Title\n\nBody text\n\nMore', 80);
    assert.deepEqual(done.lines.slice(0, done.stable).map(strip), ['Title', '', 'Body text']);
    assert.equal(renderMarkdownStream('# Title\n\nBody text\n\n', 80).stable, 3);
    // …but a list stays open until the next line shows it is not another item or indented content.
    assert.equal(renderMarkdownStream('- a\n- b\n\n', 80).stable, 0);
    assert.equal(renderMarkdownStream('- a\n- b\n\n  ', 80).stable, 0);
    assert.equal(renderMarkdownStream('- a\n- b\n\n-', 80).stable, 0);
    assert.equal(renderMarkdownStream('- a\n- b\n\nT', 80).stable, 2);
    // An open fence swallows blank lines; a closed one is done.
    assert.equal(renderMarkdownStream('```\ncode\n\n', 80).stable, 0);
    assert.equal(renderMarkdownStream('```\ncode\n```\n\n', 80).stable, 1);
  });

  test('stays fast on a 30k-character stream', () => {
    let doc = '';
    while (doc.length < 30000) doc += STREAM_DOC + '\n\n';
    doc += '```ts\n' + Array.from({ length: 300 }, (_, i) => `const v${i} = compute(${i}, "s"); // ${i}`).join('\n') + '\n```\n';
    const t0 = performance.now();
    let frames = 0;
    for (let end = 50; end <= doc.length; end += 50, frames++) renderMarkdownStream(doc.slice(0, end), 100);
    const per = (performance.now() - t0) / frames;
    assert.ok(per < 15, `average ${per.toFixed(2)} ms per frame`);
  });
});

describe('highlight', () => {
  test('highlightCode keeps text and newlines, colors keywords', () => {
    const code = 'const a = "x";\n// comment\nlet b = 1;\n';
    const out = highlightCode(code, 'ts');
    assert.equal(strip(out), code);
    assert.equal(out.split('\n').length, code.split('\n').length);
    if (color) assert.match(out, /\x1b\[38;[0-9;]+mconst\x1b\[39m/);
    assert.equal(highlightCode(code, 'ts'), out, 'cached result is stable');
  });

  test('no style spans a line break', () => {
    const out = highlightCode('/* a\n b */\nconst s = `x\ny`;', 'javascript');
    for (const line of out.split('\n')) {
      const opens = (line.match(/\x1b\[(?:38;[0-9;]+|3)m/g) ?? []).length;
      const closes = (line.match(/\x1b\[(?:39|23)m/g) ?? []).length;
      assert.equal(opens, closes, JSON.stringify(line));
    }
  });

  test('HTML entities from highlight.js are unescaped exactly once', () => {
    assert.equal(strip(highlightCode('a < b && c > "d" && \'e\' && &amp;', 'js')), 'a < b && c > "d" && \'e\' && &amp;');
    assert.equal(strip(highlightCode('<p class="x">&amp;</p>', 'html')), '<p class="x">&amp;</p>');
  });

  test('unknown or missing language returns the code unchanged', () => {
    assert.equal(highlightCode('a <b> & c', 'nonexistent-lang'), 'a <b> & c');
    assert.equal(highlightCode('a <b> & c'), 'a <b> & c');
  });

  test('every curated language highlights without throwing', () => {
    const langs = ['js', 'ts', 'jsx', 'tsx', 'python', 'bash', 'sh', 'shell', 'json', 'yaml', 'ini', 'toml', 'go', 'rust', 'java', 'kotlin', 'swift', 'c', 'cpp', 'csharp', 'ruby', 'php', 'sql', 'xml', 'html', 'css', 'scss', 'markdown', 'diff', 'dockerfile', 'makefile', 'lua', 'plaintext'];
    for (const l of langs) {
      const out = highlightCode('x = 1 # "s" // c\nif (a) { b(); }', l);
      assert.equal(strip(out), 'x = 1 # "s" // c\nif (a) { b(); }', l);
    }
  });

  test('diff additions and deletions are colored', () => {
    const out = highlightCode('-old\n+new\n context', 'diff').split('\n');
    if (color) {
      assert.match(out[0], /\x1b\[38;/);
      assert.match(out[1], /\x1b\[38;/);
      assert.notEqual(out[0].slice(0, 12), out[1].slice(0, 12));
    }
  });

  test('languageFromPath', () => {
    const cases = {
      'src/a.tsx': 'typescript',
      'a.ts': 'typescript',
      'x/y.mjs': 'javascript',
      'main.py': 'python',
      'run.sh': 'bash',
      'conf.yml': 'yaml',
      'Cargo.toml': 'ini',
      'main.go': 'go',
      'lib.rs': 'rust',
      'A.java': 'java',
      'b.kt': 'kotlin',
      'c.swift': 'swift',
      'd.c': 'c',
      'e.hpp': 'cpp',
      'f.cs': 'csharp',
      'g.rb': 'ruby',
      'h.php': 'php',
      'q.sql': 'sql',
      'index.html': 'xml',
      's.css': 'css',
      's.scss': 'scss',
      'README.md': 'markdown',
      'x.diff': 'diff',
      Dockerfile: 'dockerfile',
      'Dockerfile.dev': 'dockerfile',
      Makefile: 'makefile',
      'init.lua': 'lua',
      'C:\\proj\\SRC\\Main.PY': 'python',
      '.env.local': 'ini',
      '.zshrc': 'bash',
      'notes.txt': 'plaintext',
      'LICENSE': undefined,
      'data.unknownext': undefined,
    };
    for (const [p, lang] of Object.entries(cases)) assert.equal(languageFromPath(p), lang, p);
  });
});

describe('mono theme', () => {
  // Any 38;… / 48;… sequence is an RGB or 256-color value; mono uses none. 31/32/33 are the
  // terminal's own red/green/yellow, kept for errors, success and running only.
  const RGB = /\x1b\[(38|48);/;
  test('markdown, code and diffs carry no fixed colors', { skip: !color }, () => {
    setTheme('mono');
    try {
      const md = ['# Title', '', 'Some **bold**, *italic*, `code` and a [link](https://x.y).', '', '> quote', '', '- [x] done', '- [ ] todo', '', '| a | b |', '|---|---|', '| 1 | 2 |', '', '```ts', 'const x: number = 1; // note', 'function f() { return "s"; }', '```'].join('\n');
      for (const l of renderMarkdown(md, 60)) assert.doesNotMatch(l, RGB, JSON.stringify(l));
      for (const l of renderDiff('a.ts', '@@ -1,2 +1,2 @@\n const a = 1;\n-const b = 2;\n+const b = 3;', 60, 50)) assert.doesNotMatch(l, RGB, JSON.stringify(l));
      for (const l of highlightCode('def f(x):\n    return "y"  # c', 'python').split('\n')) assert.doesNotMatch(l, RGB);
    } finally {
      setTheme('dark');
    }
  });
  test('weight carries the hierarchy: bold keywords and added lines, dim comments and removed lines', { skip: !color }, () => {
    setTheme('mono');
    try {
      const hl = highlightCode('const x = 1; // note', 'typescript');
      assert.match(hl, /\x1b\[1mconst\x1b\[22m/);
      assert.match(hl, /\x1b\[2m\x1b\[3m\/\/ note/);
      const d = renderDiff('a.ts', '@@ -1,2 +1,2 @@\n const a = 1;\n-const b = 2;\n+const b = 3;', 60, 50);
      const del = d.find((l) => strip(l).includes('- const b = 2'));
      const add = d.find((l) => strip(l).includes('+ const b = 3'));
      assert.ok(del && del.startsWith('\x1b[2m') && !del.includes('\x1b[1m'), `removed line is dim as a whole: ${JSON.stringify(del)}`);
      assert.ok(add && add.startsWith('\x1b[1m'), `added line has a bold gutter: ${JSON.stringify(add)}`);
    } finally {
      setTheme('dark');
    }
  });
  test('notices: only the glyph is green, the text stays plain', { skip: !color }, () => {
    setTheme('mono');
    try {
      const [, line] = renderNotice({ kind: 'notice', level: 'success', text: 'Saved' }, 40);
      assert.equal(line, '\x1b[32m⎿ \x1b[39mSaved');
      const [, err] = renderNotice({ kind: 'notice', level: 'error', text: 'Failed' }, 40);
      assert.match(err, /\x1b\[31m/);
    } finally {
      setTheme('dark');
    }
  });
});
