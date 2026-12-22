// Core logic: input parsing, prompt editor, permissions, context limits, chat replay, titles, proxies.
// Run: node scripts/build-test.mjs && node --test test/core.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { KeyParser } from '../build-test/tui/terminal.js';
import { Editor } from '../build-test/tui/editor.js';
import { decide, isReadOnlyCommand, suggestRule } from '../build-test/agent/permissions.js';
import { effectiveLimit, compactTrigger, planTruncation, stripThinkingReplay } from '../build-test/agent/compact.js';
import { replay } from '../build-test/store/chats.js';
import { parseTitle } from '../build-test/agent/titles.js';
import { isLoopbackUrl } from '../build-test/net/http.js';
import { defaultConfig } from '../build-test/config/config.js';

function parse(chunks, delay = 5) {
  return new Promise((resolve) => {
    const out = [];
    const p = new KeyParser((e) => out.push(e), delay);
    for (const c of chunks) p.feed(c);
    setTimeout(() => resolve(out), delay * 4);
  });
}

describe('KeyParser', () => {
  test('bracketed paste arrives as one event, even split across chunks', async () => {
    const ev = await parse(['\x1b[200~line1\nli', 'ne2\x1b[2', '01~x']);
    assert.equal(ev[0].type, 'paste');
    assert.equal(ev[0].text, 'line1\nline2');
    assert.equal(ev[1].type, 'key');
    assert.equal(ev[1].key.text, 'x');
  });
  test('lone escape is a key after the timeout; arrows and shift+tab decode', async () => {
    const ev = await parse(['\x1b']);
    assert.equal(ev[0].key.name, 'escape');
    const ev2 = await parse(['\x1b[A\x1b[Z']);
    assert.equal(ev2[0].key.name, 'up');
    assert.equal(ev2[1].key.name, 'tab');
    assert.equal(ev2[1].key.shift, true);
  });
  test('kitty CSI-u: shift+enter and ctrl+c', async () => {
    const ev = await parse(['\x1b[13;2u\x1b[99;5u']);
    assert.equal(ev[0].key.name, 'enter');
    assert.equal(ev[0].key.shift, true);
    assert.equal(ev[1].key.name, 'c');
    assert.equal(ev[1].key.ctrl, true);
  });
  test('control bytes', async () => {
    const ev = await parse(['\x03\x0f\x7f\r']);
    assert.deepEqual(ev.map((e) => [e.key.name, e.key.ctrl]), [['c', true], ['o', true], ['backspace', false], ['enter', false]]);
  });
});

describe('Editor', () => {
  test('a large paste collapses to a placeholder that backspace removes whole', () => {
    const e = new Editor();
    e.insert('see ');
    const text = Array.from({ length: 12 }, (_, i) => `line ${i} with some content`).join('\n');
    e.insertPaste(text);
    assert.match(e.text, /^see \[Pasted text #1 \+\d+ lines\]$/);
    const x = e.expand();
    assert.equal(x.text, 'see ' + text);
    assert.equal(x.display, e.text);
    e.backspace();
    assert.equal(e.text, 'see ');
  });
  test('a short paste is inserted as text', () => {
    const e = new Editor();
    e.insertPaste('hello');
    assert.equal(e.text, 'hello');
  });
  test('undo restores the previous text', () => {
    const e = new Editor();
    e.insert('abc');
    e.deleteWordBack();
    assert.equal(e.text, '');
    e.undo();
    assert.equal(e.text, 'abc');
  });
  test('history navigation keeps the draft', () => {
    const e = new Editor();
    e.history = ['second', 'first'];
    e.insert('draft');
    e.historyPrev();
    assert.equal(e.text, 'second');
    e.historyPrev();
    assert.equal(e.text, 'first');
    e.historyNext();
    e.historyNext();
    assert.equal(e.text, 'draft');
  });
});

describe('permissions', () => {
  const tool = (name, kind, readOnly = false) => ({ name, kind, readOnly, description: '', parameters: {}, title: () => name, run: async () => ({ content: [] }) });
  const bash = tool('Bash', 'execute');
  const edit = tool('Edit', 'edit');
  const read = tool('Read', 'read', true);
  const st = { sessionAllow: [] };
  const rules = { allow: [], deny: [] };
  test('auto mode never asks', () => {
    assert.equal(decide(bash, { command: 'rm -rf build' }, 'auto', rules, st, '/p').action, 'allow');
    assert.equal(decide(edit, { file_path: 'a' }, 'auto', rules, st, '/p').action, 'allow');
  });
  test('ask mode asks for changes, not for reads', () => {
    assert.equal(decide(bash, { command: 'npm install' }, 'ask', rules, st, '/p').action, 'ask');
    assert.equal(decide(bash, { command: 'git status && ls -la' }, 'ask', rules, st, '/p').action, 'allow');
    assert.equal(decide(read, { file_path: 'a' }, 'ask', rules, st, '/p').action, 'allow');
  });
  test('plan mode denies changes', () => {
    assert.equal(decide(edit, { file_path: 'a' }, 'plan', rules, st, '/p').action, 'deny');
  });
  test('deny rules win even in auto mode; session rules allow', () => {
    assert.equal(decide(bash, { command: 'git push origin main' }, 'auto', { allow: [], deny: ['Bash(git push:*)'] }, st, '/p').action, 'deny');
    const r = suggestRule(bash, { command: 'npm test -- --watch' });
    assert.equal(r.rule, 'Bash(npm test:*)');
    assert.equal(decide(bash, { command: 'npm test' }, 'ask', rules, { sessionAllow: [r.rule] }, '/p').action, 'allow');
  });
  test('path rules match Windows paths (backslashes, any drive-letter case)', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
    const deny = { allow: [], deny: ['Edit(src/**)', 'Read(.env)'] };
    assert.equal(decide(edit, { file_path: 'C:\\p\\src\\a.ts' }, 'auto', deny, st, 'C:\\p').action, 'deny');
    assert.equal(decide(edit, { file_path: 'c:\\p\\src\\deep\\b.ts' }, 'auto', deny, st, 'C:\\p').action, 'deny');
    assert.equal(decide(edit, { file_path: 'src\\a.ts' }, 'auto', deny, st, 'C:\\p').action, 'deny');
    assert.equal(decide(read, { file_path: 'C:\\p\\.env' }, 'auto', deny, st, 'C:\\p').action, 'deny');
    assert.equal(decide(read, { file_path: 'C:\\p\\.ENV' }, 'auto', deny, st, 'C:\\p').action, 'deny', 'file names are case-insensitive');
    assert.equal(decide(edit, { file_path: 'C:\\p\\lib\\a.ts' }, 'auto', deny, st, 'C:\\p').action, 'allow');
    assert.equal(decide(read, { file_path: 'D:\\keys\\a.pem' }, 'auto', { allow: [], deny: ['Read(D:\\keys\\**)'] }, st, 'C:\\p').action, 'deny');
  });
  test('read-only command detection', () => {
    assert.equal(isReadOnlyCommand('grep -rn foo src | head'), true);
    assert.equal(isReadOnlyCommand('echo hi > file.txt'), false);
    assert.equal(isReadOnlyCommand('cat $(which node)'), false);
  });
});

describe('context limits', () => {
  const model = { context: 1_000_000, maxOutput: 128_000 };
  test('auto caps long-context models at 400K', () => {
    const c = defaultConfig();
    assert.equal(effectiveLimit(c, model), 400_000);
    assert.equal(compactTrigger(c, model), 360_000);
  });
  test('model window keeps room for the response', () => {
    const c = defaultConfig();
    c.compact.contextLimit = 'model';
    assert.equal(compactTrigger(c, model), Math.floor((1_000_000 - 32_000) * 0.9));
  });
  test('custom cap', () => {
    const c = defaultConfig();
    c.compact.contextLimit = 250_000;
    c.compact.threshold = 80;
    assert.equal(effectiveLimit(c, model), 250_000);
    assert.equal(compactTrigger(c, model), 200_000);
  });
  test('truncation prefers a turn start and keeps the last exchange', () => {
    const big = 'x'.repeat(4000);
    const msgs = [];
    for (let i = 0; i < 6; i++) {
      msgs.push({ id: 'u' + i, role: 'user', parts: [{ type: 'text', text: big }], ts: 0 });
      msgs.push({ id: 'a' + i, role: 'assistant', parts: [{ type: 'text', text: big }], ts: 0 });
    }
    const plan = planTruncation(msgs, 5000);
    assert.ok(plan);
    assert.equal(msgs[plan.index].role, 'user');
    assert.equal(plan.needsNote, false);
    assert.ok(plan.index <= msgs.length - 2);
  });
  test('thinking replay data is stripped after history edits', () => {
    const m = [{ id: 'a', role: 'assistant', parts: [{ type: 'thinking', text: 't', replay: { provider: 'anthropic', data: 'sig' } }, { type: 'text', text: 'x' }], ts: 0 }];
    const out = stripThinkingReplay(m);
    assert.equal(out[0].parts[0].replay, undefined);
    assert.equal(m[0].parts[0].replay.data, 'sig');
  });
});

describe('chat replay', () => {
  const msg = (id, role, text) => ({ t: 'msg', m: { id, role, parts: [{ type: 'text', text }], ts: 0 } });
  test('rewind before a compaction restores the original context', () => {
    const summary = { id: 's', role: 'user', parts: [{ type: 'text', text: 'summary' }], ts: 0 };
    const r = replay([
      msg('u1', 'user', 'one'),
      msg('a1', 'assistant', 'r1'),
      msg('u2', 'user', 'two'),
      msg('a2', 'assistant', 'r2'),
      { t: 'compact', ts: 0, summary, before: 1000, kind: 'summarize' },
      msg('u3', 'user', 'three'),
      msg('a3', 'assistant', 'r3'),
      { t: 'rewind', ts: 0, to: 'u2' },
      msg('u4', 'user', 'four'),
    ]);
    assert.deepEqual(r.context.map((m) => m.id), ['u1', 'a1', 'u4']);
    assert.deepEqual(r.display.map((m) => m.id), ['u1', 'a1', 'u4']);
    assert.equal(r.compactions.length, 0);
  });
  test('compaction replaces the context but keeps the display', () => {
    const summary = { id: 's', role: 'user', parts: [{ type: 'text', text: 'summary' }], ts: 0 };
    const r = replay([msg('u1', 'user', 'one'), msg('a1', 'assistant', 'r1'), { t: 'compact', ts: 0, summary, before: 10, kind: 'summarize' }, msg('u2', 'user', 'two')]);
    assert.deepEqual(r.context.map((m) => m.id), ['s', 'u2']);
    assert.deepEqual(r.display.map((m) => m.id), ['u1', 'a1', 'u2']);
  });
  test('truncation keeps a note and the tail', () => {
    const note = { id: 'n', role: 'user', parts: [{ type: 'text', text: 'note' }], ts: 0 };
    const r = replay([msg('u1', 'user', 'one'), msg('a1', 'assistant', 'r1'), msg('u2', 'user', 'two'), { t: 'truncate', ts: 0, keepFrom: 'u2', before: 10, note }]);
    assert.deepEqual(r.context.map((m) => m.id), ['n', 'u2']);
  });
});

describe('titles', () => {
  test('JSON reply', () => {
    assert.deepEqual(parseTitle('{"title": "Разработка Telegram-бота", "confident": true}'), { title: 'Разработка Telegram-бота', confident: true });
    assert.deepEqual(parseTitle('```json\n{"title":"Приветствие","confident":false}\n```'), { title: 'Приветствие', confident: false });
  });
  test('non-JSON replies give at most a provisional short title', () => {
    assert.deepEqual(parseTitle('# Fix login bug'), { title: 'Fix login bug', confident: false });
    assert.equal(parseTitle('Sure! Here is a long answer that is clearly not a title because it goes on and on for many words.'), null);
  });
});

describe('network', () => {
  test('loopback detection', () => {
    assert.equal(isLoopbackUrl('http://localhost:11434/v1'), true);
    assert.equal(isLoopbackUrl('http://127.0.0.1:8080'), true);
    assert.equal(isLoopbackUrl(new URL('http://[::1]:1234/x')), true);
    assert.equal(isLoopbackUrl('https://api.anthropic.com'), false);
  });
});
