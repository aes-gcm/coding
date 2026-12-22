// The Bash tool keeps a command's output bounded: a command that prints without end must not take coding
// down (one string of hundreds of megabytes passes the engine's limit and the error kills the process).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BashTool, OutputBuffer, shells } from '../build-test/tools/bash.js';
import { defaultConfig } from '../build-test/config/config.js';

const text = (r) => r.content.map((c) => c.text ?? '').join('');

function run(command, extra = {}) {
  const host = { config: defaultConfig(), cwd: mkdtempSync(join(tmpdir(), 'bash-')) };
  const progress = [];
  return BashTool.run({ command, ...extra }, { host, signal: new AbortController().signal, progress: (p) => progress.push(p) }).then((r) => ({ r, progress }));
}

describe('command output stays bounded', () => {
  test('the buffer keeps the start and the end and counts the middle', () => {
    const b = new OutputBuffer(10, 10);
    for (let i = 0; i < 1000; i++) b.push(Buffer.from('abcdefghij'));
    assert.equal(b.dropped, 10_000 - 20);
    assert.match(b.text(), /^abcdefghij\n\n… \[10K characters of output dropped here: only the first and last 10 characters are kept\] …\n\nabcdefghij$/);
    assert.equal(b.last(5), 'fghij');
    const small = new OutputBuffer(10, 10);
    small.push('hello ');
    small.push('world');
    assert.equal(small.text(), 'hello world');
    assert.equal(small.dropped, 0);
  });

  test('a character split between two chunks is not broken', () => {
    const b = new OutputBuffer();
    const bytes = Buffer.from('привет');
    b.push(bytes.subarray(0, 3));
    b.push(bytes.subarray(3));
    assert.equal(b.text(), 'привет');
  });

  test('a command that prints megabytes: the start and end come back, the middle is dropped, coding keeps running', async () => {
    const { r, progress } = await run(`printf 'FIRST-LINE\\n'; head -c 6000000 /dev/zero | tr '\\0' 'x'; printf '\\nLAST-LINE\\n'`);
    assert.ok(!r.isError, text(r));
    const t = text(r);
    assert.match(t, /^FIRST-LINE/);
    assert.match(t, /LAST-LINE\n?/);
    assert.ok(t.length < 40_000, `the model gets a clipped text (${t.length})`);
    const file = t.match(/its first and last 1\.0M characters are saved to (\S+);/)?.[1];
    assert.ok(file, t.slice(-400));
    const size = statSync(file).size;
    assert.ok(size > 2_000_000 && size < 2_200_000, `the file holds the start and the end only (${size})`);
    assert.ok(progress.length > 0 && progress.every((p) => p.length <= 4000));
  });

  test('a background command keeps only its recent output', async () => {
    const { r } = await run(`head -c 12000000 /dev/zero | tr '\\0' 'y'; printf 'DONE'`, { run_in_background: true });
    const id = text(r).match(/background shell (\S+) /)[1];
    const sh = shells.get(id);
    const end = Date.now() + 20_000;
    while (sh.running && Date.now() < end) await new Promise((res) => setTimeout(res, 50));
    assert.equal(sh.running, false);
    assert.ok(sh.output.length <= 4 * 1024 * 1024, `bounded (${sh.output.length})`);
    assert.ok(sh.output.endsWith('DONE'));
  });
});
