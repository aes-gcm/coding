// The bridge for agents outside coding (Claude Code…): who is calling, peers and their inboxes, the
// `coding sessions | read | send | inbox | bridge` commands, and a live session that answers a message
// from Claude Code by itself and can write to it, list it and read its conversation.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { identifyCaller, listPeers, peerState, setListening, sendMail, takeMail, findTarget, nameSlug, readPeer, savePeer, deliver, mailId } from '../build-test/store/live.js';
import { itemsFromClaude, renderItems, toolLine } from '../build-test/bridge/read.js';
import { bridgeCommand } from '../build-test/cli/bridge.js';
import { listLive as bridgeSessions } from '../build-test/store/live.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, ms, what) {
  const end = Date.now() + ms;
  while (!(await pred())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(20);
  }
}

// A fake Claude Code: its environment, and a config dir holding its transcript.
const claudeDir = mkdtempSync(join(tmpdir(), 'claude-config-'));
const SID = '7f3a9c21-0b4d-4e8f-9a6b-1c2d3e4f5a6b';
mkdirSync(join(claudeDir, 'projects', '-work-app'), { recursive: true });
const ts = (m) => new Date(Date.now() - m * 60_000).toISOString();
writeFileSync(join(claudeDir, 'projects', '-work-app', `${SID}.jsonl`), [
  { type: 'summary', summary: 'x' },
  { type: 'user', timestamp: ts(5), message: { role: 'user', content: 'Refactor the parser<system-reminder>secret harness text</system-reminder>' } },
  { type: 'assistant', timestamp: ts(4), message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'Looking at the parser.' }] } },
  { type: 'assistant', timestamp: ts(4), message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test', description: 'Run tests' } }] } },
  { type: 'user', timestamp: ts(4), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } },
  { type: 'assistant', timestamp: ts(3), isSidechain: true, message: { role: 'assistant', content: [{ type: 'text', text: 'SIDECHAIN TEXT' }] } },
  { type: 'user', timestamp: ts(3), isMeta: true, message: { role: 'user', content: 'META TEXT' } },
  { type: 'assistant', timestamp: ts(2), message: { role: 'assistant', content: [{ type: 'text', text: 'The parser is refactored.' }] } },
].map((o) => JSON.stringify(o)).join('\n') + '\n');

const ccEnv = (sid = SID) => ({ CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: sid, CLAUDE_PID: String(process.pid), CLAUDE_CONFIG_DIR: claudeDir });

function io(env, cwd = '/work/app', tty = false) {
  const out = [];
  const err = [];
  return { out, err, io: { out: (s) => out.push(s), err: (s) => err.push(s), stdin: async () => null, env, cwd, tty }, text: () => out.join('\n'), errors: () => err.join('\n') };
}

describe('who is calling', () => {
  test('Claude Code is one peer per session, named claude-code, claude-code-2…', () => {
    const a = identifyCaller({ cwd: '/work/app', env: ccEnv() });
    assert.equal(a.name, 'claude-code');
    assert.equal(a.agent, 'Claude Code');
    assert.equal(a.pid, process.pid);
    assert.equal(a.transcript, join(claudeDir, 'projects', '-work-app', `${SID}.jsonl`));
    assert.equal(identifyCaller({ cwd: '/work/app', env: ccEnv() }).id, a.id, 'the same session keeps its peer');
    assert.equal(identifyCaller({ cwd: '/work/app', env: ccEnv() }).name, 'claude-code');
    const b = identifyCaller({ cwd: '/work/b', env: { ...ccEnv('11111111-2222-3333-4444-555555555555'), CLAUDE_PID: String(process.ppid) } });
    assert.equal(b.name, 'claude-code-2', 'another Claude Code window');
    assert.notEqual(b.id, a.id);
  });

  test('a new chat in the same Claude Code window keeps the address, and so its mail', () => {
    const a = identifyCaller({ cwd: '/work/app', env: ccEnv() });
    const n = identifyCaller({ cwd: '/work/app', env: ccEnv('22222222-2222-3333-4444-555555555555') });
    assert.deepEqual([n.id, n.name, n.sessionId, n.transcript], [a.id, 'claude-code', '22222222-2222-3333-4444-555555555555', undefined]);
    const back = identifyCaller({ cwd: '/work/app', env: ccEnv() });
    assert.deepEqual([back.id, back.sessionId, back.transcript], [a.id, SID, a.transcript], 'and the first chat again');
  });

  test('a Claude Code opened after the old one closed takes over its address in that folder', () => {
    savePeer({ id: 'cc-oldchat00001', name: 'lead', agent: 'Claude Code', cwd: '/work/old', pid: 3999998, sessionId: 'old', seen: Date.now() - 5000 });
    deliver({ id: mailId(), from: { id: 'sx', name: 'worker', cwd: '/w' }, to: 'cc-oldchat00001', text: 'late answer', ts: Date.now(), replyTo: 'm1', status: 'done' });
    const elsewhere = identifyCaller({ cwd: '/work/other', env: { ...ccEnv('44444444-2222-3333-4444-555555555555'), CLAUDE_PID: '3999996' }, save: false });
    assert.notEqual(elsewhere.id, 'cc-oldchat00001', 'not from another folder');
    const n = identifyCaller({ cwd: '/work/old', env: { ...ccEnv('33333333-2222-3333-4444-555555555555'), CLAUDE_PID: '3999997' } });
    assert.deepEqual([n.id, n.name], ['cc-oldchat00001', 'lead']);
    assert.deepEqual(takeMail(n.id).map((m) => m.text), ['late answer']);
  });

  test('--as gives Claude Code one mailbox whatever the chat or window', async () => {
    const x = identifyCaller({ cwd: '/work/app', env: ccEnv('55555555-2222-3333-4444-555555555555'), as: 'coordinator' });
    const y = identifyCaller({ cwd: '/work/z', env: { ...ccEnv('66666666-2222-3333-4444-555555555555'), CLAUDE_PID: String(process.ppid) }, as: 'Coordinator' });
    assert.deepEqual([x.id, x.name, x.agent], ['x-coordinator', 'coordinator', 'Claude Code']);
    assert.deepEqual([y.id, y.name, y.sessionId], ['x-coordinator', 'coordinator', '66666666-2222-3333-4444-555555555555']);
    const g = io(ccEnv('66666666-2222-3333-4444-555555555555'));
    await bridgeCommand('bridge', ['--as', 'coordinator'], g.io);
    assert.match(g.text(), /coding inbox --wait --as coordinator/);
    assert.match(g.text(), /Your address stays when the user switches chats/);
  });

  test('anything else is named by --as, or "agent"', () => {
    assert.equal(identifyCaller({ cwd: '/x', env: {}, as: 'Codex' }).name, 'codex');
    assert.equal(identifyCaller({ cwd: '/x', env: {} }).name, 'agent');
    assert.equal(identifyCaller({ cwd: '/x', env: {} }).agent, 'external agent');
  });

  test('a person in a terminal is the user, not an agent; looking around registers nobody', async () => {
    const u = identifyCaller({ cwd: '/home', env: {}, tty: true, save: false });
    assert.deepEqual([u.name, u.agent], ['user', 'user (terminal)']);
    assert.equal(readPeer(u.id), null);
    for (const cmd of ['bridge', 'sessions', 'read']) {
      const c = io({}, '/home', true);
      await bridgeCommand(cmd, cmd === 'read' ? ['nobody'] : ['--as', 'lookie'], c.io);
    }
    assert.equal(readPeer('x-lookie'), null);
    assert.equal(readPeer('x-user'), null);
    const c = io({}, '/home', true);
    await bridgeCommand('sessions', [], c.io);
    assert.match(c.text(), /You will be @user \(user \(terminal\)\) once you send a message or read your inbox\./);
    await bridgeCommand('inbox', [], io({}, '/home', true).io);
    assert.equal(readPeer('x-user')?.agent, 'user (terminal)', 'reading the inbox needs an address');
  });

  test('addresses stay Latin, whatever the spelling', () => {
    assert.equal(nameSlug('  Claude   Code '), 'claude-code');
    assert.equal(nameSlug('@claude_code'), 'claude_code');
    assert.equal(nameSlug('Агент 3'), '3');
  });

  test('a peer is listening while its inbox waiter runs, offline once its process is gone', async () => {
    const me = identifyCaller({ cwd: '/x', env: {}, as: 'waiter' });
    assert.equal(peerState(me), 'online');
    setListening(me.id, process.pid);
    assert.equal(peerState(listPeers().find((p) => p.id === me.id)), 'listening');
    setListening(me.id, undefined);
    assert.equal(peerState(listPeers().find((p) => p.id === me.id)), 'online');
    const child = spawn(process.execPath, ['-e', '0']);
    await new Promise((r) => child.on('exit', r));
    assert.equal(peerState({ ...me, pid: child.pid }), 'offline');
  });

  test('mail between peers; a match leaves the rest in the inbox', () => {
    const a = identifyCaller({ cwd: '/x', env: {}, as: 'alpha' });
    const b = identifyCaller({ cwd: '/y', env: {}, as: 'beta' });
    assert.equal(findTarget('@beta').rec.id, b.id);
    const r1 = sendMail(a, 'beta', 'one');
    const r2 = sendMail(a, 'beta', 'two');
    assert.ok(r1.ok && r2.ok);
    assert.deepEqual(takeMail(b.id, { match: (m) => m.id === r2.mailId }).map((m) => m.text), ['two']);
    assert.deepEqual(takeMail(b.id).map((m) => [m.text, m.from.name, m.from.agent]), [['one', 'alpha', 'external agent']]);
    assert.deepEqual(takeMail(b.id), []);
    assert.match(sendMail(a, 'nobody', 'x').error, /No open session "nobody"/);
  });
});

describe('reading conversations', () => {
  test('a Claude Code transcript: the main thread, without harness text, thinking or tool results', () => {
    const lines = readFileLines(join(claudeDir, 'projects', '-work-app', `${SID}.jsonl`));
    const items = itemsFromClaude(lines);
    assert.deepEqual(items.map((i) => [i.role, i.kind, i.text]), [
      ['user', 'text', 'Refactor the parser'],
      ['assistant', 'text', 'Looking at the parser.'],
      ['assistant', 'tool', 'Bash: npm test'],
      ['assistant', 'text', 'The parser is refactored.'],
    ]);
    const shown = renderItems(items);
    assert.match(shown, /── user · \d\d:\d\d\nRefactor the parser\n── assistant · \d\d:\d\d\nLooking at the parser\.\n  → Bash: npm test\nThe parser is refactored\./);
    assert.match(renderItems(items, { last: 1 }), /^\(1 earlier entry; --last N shows more\)\n── assistant/);
  });

  test('slash commands keep their name and arguments', () => {
    const items = itemsFromClaude([{ type: 'user', message: { content: '<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>src/</command-args>' } }]);
    assert.equal(items[0].text, '/review src/');
  });

  test('long answers and long runs of tool calls are shortened unless --full', () => {
    const items = [
      { role: 'user', kind: 'text', text: 'go' },
      ...Array.from({ length: 9 }, (_, i) => ({ role: 'assistant', kind: 'tool', text: `Read: f${i}` })),
      { role: 'assistant', kind: 'text', text: 'x'.repeat(3500) },
    ];
    const short = renderItems(items);
    assert.match(short, /→ Read: f0\n {2}→ Read: f1\n {2}→ … 4 more tool calls\n {2}→ Read: f6/);
    assert.match(short, /… \(500 more characters; --full shows everything\)/);
    const full = renderItems(items, { full: true });
    assert.ok(full.includes('Read: f4') && !full.includes('more characters'));
    assert.equal(toolLine('Edit', { file_path: '/a/b.ts', old_string: 'x' }), 'Edit: /a/b.ts');
  });
});

function readFileLines(f) {
  return readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
}

// ---- A live coding session with a scripted model -------------------------------------------------

const REPORT = 'Report: ' + Array.from({ length: 60 }, (_, i) => `item${i} checked fine`).join(', ') + '.';
const RESULTS = 'Results: ' + Array.from({ length: 60 }, (_, i) => `row${i} passed`).join(', ') + '.';

class Model {
  requests = [];
  async listen() {
    this.server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => this.answer(JSON.parse(body || '{}'), res));
    });
    await new Promise((r) => this.server.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${this.server.address().port}/v1`;
  }
  close() {
    this.server.closeAllConnections?.();
    return new Promise((r) => this.server.close(r));
  }
  answer(j, res) {
    const msgs = j.messages ?? [];
    const sys = String(msgs.find((m) => m.role === 'system')?.content ?? '');
    const text = (m) => (typeof m.content === 'string' ? m.content : (m.content ?? []).map((c) => c.text ?? '').join(''));
    const last = msgs[msgs.length - 1] ?? {};
    const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
    const u = lastUser ? text(lastUser) : '';
    this.requests.push({ last: last.role, text: text(last), user: u, all: msgs.map(text).join('\n') });
    const call = (name, args) => this.sse(res, [{ delta: { role: 'assistant', content: '', tool_calls: [{ index: 0, id: `call_${name}_${this.requests.length}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish: 'tool_calls' }]);
    const say = (t) => this.sse(res, [{ delta: { role: 'assistant', content: t }, finish: 'stop' }]);
    if (/name conversations/i.test(sys)) return say('{"title":"Bridge","confident":true}');
    if (last.role === 'tool') {
      if (/report twice/.test(u)) return say(REPORT);
      if (/start then report/.test(u)) return say(RESULTS);
      if (/Message from Claude Code/.test(u)) return say('Slow task done; and for Claude Code: the answer is 42.');
      return say(`Tool said: ${text(last).slice(0, 2000)}`);
    }
    if (/slow task/.test(u)) return call('Bash', { command: 'sleep 1.5', description: 'Slow step' });
    if (/report twice/.test(u)) return call('SendMessage', { to: 'claude-code', message: REPORT });
    if (/start then report/.test(u)) return call('SendMessage', { to: 'claude-code', message: 'Starting on it.' });
    if (/Message from Claude Code/.test(u)) return say('The answer is 42.');
    if (/tell claude/.test(u)) return call('SendMessage', { to: 'claude-code', message: 'Hello from coding' });
    if (/list sessions/.test(u)) return call('ListSessions', {});
    if (/read claude/.test(u)) return call('ReadSession', { session: 'claude-code' });
    if (/message yourself/.test(u)) return call('SendMessage', { to: this.self, message: 'hi me' });
    if (/ты агент 2/.test(u)) return call('RenameSession', { name: 'Агент 2' });
    return say('OK.');
  }
  sse(res, chunks) {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const c of chunks) res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: c.delta, finish_reason: c.finish ?? null }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`);
    res.end('data: [DONE]\n\n');
  }
}

describe('Claude Code and a live coding session', () => {
  const model = new Model();
  let s;
  let name;
  const events = [];
  const user = (t) => ({ text: t, display: t, images: [] });
  const cc = () => io(ccEnv());
  const toolResult = (tool) => {
    const e = [...events].reverse().find((x) => x.type === 'tool_end' && x.call.name === tool);
    return e && { isError: !!e.result.isError, content: e.result.content.map((c) => c.text ?? '').join('') };
  };
  before(async () => {
    const baseUrl = await model.listen();
    writeFileSync(join(process.env.CODING_HOME, 'settings.json'), JSON.stringify({
      providers: { p: { format: 'chat', baseUrl, apiKey: 'k' } },
      groups: { G: { provider: 'p', models: { m: { id: 'm-1' } } } },
      model: 'G/m',
      titles: { enabled: false },
    }));
    const { Session } = await import('../build-test/agent/session.js');
    s = await Session.create({ cwd: mkdtempSync(join(tmpdir(), 'bridge-')), ui: { onEvent: (e) => events.push(e) } });
    name = s.live.record.name;
    model.self = name;
  });
  after(async () => {
    await s?.close();
    await model.close();
  });

  test('coding sessions lists the session, and Claude Code itself', async () => {
    const c = cc();
    assert.equal(await bridgeCommand('sessions', [], c.io), 0);
    assert.match(c.text(), new RegExp(`Coding sessions\\n  coding session ${name} \\(id ${s.live.id}\\) · idle`));
    assert.match(c.text(), /Agents outside coding\n(?:.*\n)*? {2}Claude Code @claude-code · online · \/work\/app {2}← you/);
    const j = cc();
    await bridgeCommand('sessions', ['--json'], j.io);
    assert.equal(JSON.parse(j.text()).sessions[0].name, name);
  });

  test('send --wait: an idle session starts a turn, and its answer comes back by itself', async () => {
    const c = cc();
    const code = await bridgeCommand('send', [name, 'What', 'is', 'the', 'answer?', '--wait', '--timeout', '20'], c.io);
    assert.equal(code, 0, c.errors());
    assert.match(c.text(), new RegExp(`Sent to coding session ${name} \\(message m\\w+\\)\\. It is idle and starts on it now\\. Waiting for the answer…`));
    assert.match(c.text(), new RegExp(`── Answer from coding session @${name} to your message m\\w+ · \\d\\d:\\d\\d\\nThe answer is 42\\.`));
    const shown = events.find((e) => e.type === 'user' && e.source === 'mail');
    assert.equal(shown.message.display ?? shown.message.parts[0].text, 'Message from Claude Code @claude-code: What is the answer?');
    assert.ok(events.some((e) => e.type === 'notice' && e.text === 'Answer sent to Claude Code @claude-code'));
    const asked = model.requests.find((r) => /Message from Claude Code/.test(r.user));
    assert.match(asked.user, /Message from Claude Code \(@claude-code, an agent outside coding, working in \/work\/app\):\nWhat is the answer\?/);
    assert.match(asked.user, /Your final answer in this turn is sent back to @claude-code by itself/);
    const left = cc();
    await bridgeCommand('inbox', [], left.io);
    assert.equal(left.text(), 'No messages.', 'the answer was taken by send --wait');
  });

  test('a busy session takes the message between steps and answers once, when its turn ends', async () => {
    const turn = s.submit(user('do the slow task'));
    await until(() => events.some((e) => e.type === 'tool_start' && e.call.name === 'Bash'), 5000, 'the slow step');
    const c = cc();
    assert.equal(await bridgeCommand('send', [name, 'Status?'], c.io), 0);
    assert.match(c.text(), /It is working, so its agent reads your message between two steps\.\nWhen that turn ends, its answer comes to your inbox: coding inbox \(or wait with --wait\)\./);
    await turn;
    await until(() => takeMail(identifyCaller({ cwd: '/work/app', env: ccEnv() }).id, { peek: true }).length > 0, 5000, 'the answer');
    const inbox = cc();
    assert.equal(await bridgeCommand('inbox', [], inbox.io), 0);
    const answers = inbox.text().match(/── Answer from/g) ?? [];
    assert.equal(answers.length, 1);
    assert.match(inbox.text(), /\nThe answer is 42\.\n\(answer with: coding send \S+ "…"\)/);
    // It reached the model in the same turn, right after the slow step's result.
    const req = model.requests.find((r) => /Message from Claude Code[^]*Status\?/.test(r.text));
    assert.ok(req && /do the slow task/.test(req.all) && /\(no output\)|^$/m.test(req.all), 'the message came within the slow turn');
  });

  test('coding read shows the session: the message from Claude Code and the answer', async () => {
    const c = cc();
    assert.equal(await bridgeCommand('read', [name, '--last', '20'], c.io), 0, c.errors());
    assert.match(c.text(), /── user · \d\d:\d\d\nMessage from Claude Code @claude-code: What is the answer\?\n── assistant · \d\d:\d\d\nThe answer is 42\./);
    assert.match(c.text(), /do the slow task\n── assistant[^\n]*\n {2}→ Bash: sleep 1\.5/);
    const bad = cc();
    assert.equal(await bridgeCommand('read', ['nothing-here'], bad.io), 1);
    assert.match(bad.errors(), /No session, agent or chat "nothing-here"/);
  });

  test('the session lists Claude Code, writes to it and reads its conversation', async () => {
    await s.submit(user('list sessions'));
    const listed = toolResult('ListSessions').content;
    assert.match(listed, new RegExp(`^You are the coding session ${name} \\(id ${s.live.id}\\); it is not in this list\\.\nNo other coding sessions are open\\.`));
    assert.match(listed, /Agents outside coding[^\n]*\n(?:.*\n)*?- claude-code · Claude Code · not listening[^\n]* · \/work\/app · ReadSession can read its conversation/);

    await s.submit(user('message yourself'));
    const self = toolResult('SendMessage');
    assert.ok(self.isError);
    assert.match(self.content, new RegExp(`"${name}" is you: this session is ${name} \\(id ${s.live.id}\\)\\. Other sessions: none`));

    await s.submit(user('read claude'));
    const read = toolResult('ReadSession');
    assert.ok(!read.isError, read.content);
    assert.match(read.content, /^Claude Code @claude-code · online · \/work\/app\n\n── user[^\n]*\nRefactor the parser\n/);
    assert.ok(!read.content.includes('SIDECHAIN') && !read.content.includes('META') && !read.content.includes('secret harness'));

    // Claude Code listens; the session's message reaches it at once and wakes the waiter.
    const waiter = cc();
    const waiting = bridgeCommand('inbox', ['--wait', '--timeout', '20'], waiter.io);
    await until(() => peerState(listPeers().find((p) => p.name === 'claude-code')) === 'listening', 3000, 'the listener');
    await s.submit(user('tell claude'));
    assert.match(toolResult('SendMessage').content, /^Message delivered to claude-code \(Claude Code\)\. It is listening, so it sees the message now\./);
    assert.equal(await waiting, 0);
    assert.match(waiter.text(), new RegExp(`── Message from coding session @${name} · \\d\\d:\\d\\d · \\S+\\nHello from coding\\n\\(answer with: coding send ${name} "…"\\)`));
    assert.equal(peerState(listPeers().find((p) => p.name === 'claude-code')), 'online', 'no longer listening');
  });

  test('inbox --wait times out with exit code 2; bad options are errors', async () => {
    const c = cc();
    assert.equal(await bridgeCommand('inbox', ['--wait', '--timeout', '0.3'], c.io), 2);
    assert.equal(c.text(), 'No messages within 0.3s.');
    const e = cc();
    assert.equal(await bridgeCommand('send', [name], e.io), 1);
    assert.match(e.errors(), /the message is empty/);
    const u = cc();
    assert.equal(await bridgeCommand('inbox', ['--bogus'], u.io), 1);
    assert.match(u.errors(), /unknown option --bogus/);
  });

  test('coding bridge prints the guide with the caller filled in', async () => {
    const c = cc();
    assert.equal(await bridgeCommand('bridge', [], c.io), 0);
    assert.match(c.text(), /You are @claude-code \(Claude Code, \/work\/app\)\./);
    assert.match(c.text(), /run `coding inbox --wait` with run_in_background/);
    const other = io({});
    await bridgeCommand('bridge', ['--as', 'codex'], other.io);
    assert.match(other.text(), /coding send <session> "message" --as codex/);
  });

  test('the CLI runs end to end as a separate process', async () => {
    const out = await new Promise((resolve) => {
      const p = spawn(process.execPath, [join(process.cwd(), 'build-test', 'main.js'), 'send', name, '-'], { env: { ...process.env, ...ccEnv() }, stdio: ['pipe', 'pipe', 'pipe'] });
      let o = '';
      p.stdout.on('data', (d) => (o += d));
      p.stderr.on('data', (d) => (o += d));
      p.on('exit', (code) => resolve({ code, o }));
      p.stdin.end('Piped message\n');
    });
    assert.equal(out.code, 0, out.o);
    assert.match(out.o, /Sent to coding session/);
    await until(() => events.some((e) => e.type === 'user' && /Piped message/.test(e.message.display ?? e.message.parts[0]?.text ?? '')), 5000, 'the piped message');
    assert.ok(readdirSync(join(process.env.CODING_HOME, 'peers')).length >= 1);
  });
  test('a message typed in a terminal reaches the session as from the user', async () => {
    const c = io({}, '/home/me', true);
    assert.equal(await bridgeCommand('send', [name, 'hello from my shell'], c.io), 0, c.errors());
    await until(() => model.requests.some((r) => /hello from my shell/.test(r.user)), 5000, 'the message');
    const req = model.requests.find((r) => /hello from my shell/.test(r.user));
    assert.match(req.user, /^Message from the user, typed in a terminal with the coding command \(@user, in \/home\/me\):\nhello from my shell/);
    await until(() => !s.agent.busy, 5000, 'the turn to end');
  });

  test('"ты агент 2": the session names its chat; others see the name next to its Latin address', async () => {
    await until(() => !s.agent.busy, 5000, 'idle');
    await s.submit(user('ты агент 2'));
    const r = toolResult('RenameSession');
    assert.ok(!r.isError, r.content);
    assert.equal(r.content, `This chat is now called "Агент 2". Other sessions see that name next to your address ${name}, and write to you at ${name}.`);
    assert.equal(s.live.record.name, name, 'the address does not change');
    assert.equal(s.chat.meta.title, 'Агент 2');
    assert.ok(s.chat.meta.titleLocked);
    await until(() => listPeers && s.live.record.title === 'Агент 2', 3000, 'the registry to have the title');
    const c = cc();
    await bridgeCommand('sessions', [], c.io);
    assert.match(c.text(), new RegExp(`coding session ${name} \\(id \\w+\\) · \\w+ · [^\\n]* · chat "Агент 2"`));
    await s.submit(user('list sessions'));
    assert.match(toolResult('ListSessions').content, new RegExp(`^You are the coding session ${name} \\(id ${s.live.id}, chat "Агент 2"\\); it is not in this list\\.`));
    // Its messages carry the name, so whoever gets them knows which session wrote.
    const waiter = cc();
    await s.submit(user('tell claude'));
    await bridgeCommand('inbox', [], waiter.io);
    assert.match(waiter.text(), new RegExp(`── Message from coding session @${name} \\("Агент 2"\\)`));
  });
  test('two sessions cannot keep waking each other: past 20 messages they wait for the user', async () => {
    await until(() => !s.agent.busy, 5000, 'idle');
    const other = { id: 'fake0other', name: 'other', cwd: '/x', title: 'Агент 5' };
    for (let i = 1; i <= 21; i++) assert.ok(sendMail(other, s.live.id, `flood ${i}`).ok);
    await until(() => events.some((e) => e.type === 'notice' && /20 messages from other sessions arrived/.test(e.text)), 8000, 'the notice');
    await until(() => !s.agent.busy, 8000, 'idle again');
    await sleep(300);
    assert.ok(!model.requests.some((r) => /flood 21\b/.test(r.all)), 'the 21st did not wake the agent');
    const first = model.requests.find((r) => /flood 1\b/.test(r.user));
    assert.match(first.user, /^Message from session @other \(id fake0other, chat "Агент 5", \/x\):\nflood 1\n\n\(Reply with SendMessage to "fake0other" only when the message asks for something/);
    await s.submit(user('after the flood'));
    assert.ok(model.requests.some((r) => /after the flood/.test(r.user) && /flood 21\b/.test(r.user)), 'it came with the next prompt');
  });
  test('spawn opens a named session in a window, gives it the task and waits for its answer', async () => {
    const { Session } = await import('../build-test/agent/session.js');
    let opened;
    const openWindow = (cmd, title, cwd) => {
      const i = cmd.argv.indexOf('--name');
      opened = { cmd, title, cwd, name: i >= 0 ? cmd.argv[i + 1] : undefined };
      Object.assign(process.env, { CODING_SPAWN: cmd.env.CODING_SPAWN, CODING_SPAWNED_BY: cmd.env.CODING_SPAWNED_BY });
      opened.session = Session.create({ cwd, name: opened.name, ui: { onEvent: () => {} } });
      return { ok: true, how: 'test window' };
    };
    const dir = mkdtempSync(join(tmpdir(), 'spawn-'));
    const c = cc();
    const code = await bridgeCommand('spawn', ['--name', 'Агент 4', '--cwd', dir, 'what is the answer?', '--wait'], { ...c.io, openWindow });
    const worker = await opened.session;
    try {
      assert.equal(code, 0, c.errors());
      assert.equal(opened.title, 'Агент 4');
      assert.equal(opened.cwd, dir);
      assert.equal(opened.cmd.env.CODING_SPAWNED_BY, identifyCaller({ cwd: '/work/app', env: ccEnv() }).id);
      assert.ok(!process.env.CODING_SPAWN && !process.env.CODING_SPAWNED_BY, 'the markers are not inherited further');
      assert.equal(worker.chat.meta.title, 'Агент 4');
      assert.ok(worker.chat.meta.titleLocked);
      const wname = worker.live.record.name;
      assert.match(c.text(), new RegExp(`^Opened a new coding session in a test window on the user's screen: coding session ${wname} \\(id \\w+\\) · \\w+ · .* · chat "Агент 4" · .* · started by @claude-code$`, 'm'));
      assert.match(c.text(), /── Answer from coding session @\S+ \("Агент 4"\) to your message \w+/);
      assert.match(c.text(), /The answer is 42\./);
      const task = model.requests.find((r) => /what is the answer\?/.test(r.user));
      assert.match(task.user, new RegExp(`\\(You are the coding session @${wname}, chat "Агент 4"; @claude-code opened you in a terminal window on the user's screen to help with its work\\. Your final answer`));
      const l = cc();
      await bridgeCommand('sessions', [], l.io);
      assert.match(l.text(), /chat "Агент 4" .*started by @claude-code/);
      const n = cc();
      assert.equal(await bridgeCommand('spawn', ['--name', 'X', '--cwd', dir], { ...n.io, openWindow: () => ({ ok: false, how: 'no terminal found; run: coding' }) }), 1);
      assert.match(n.errors(), /could not open a terminal window \(no terminal found/);
      const t = cc();
      assert.equal(await bridgeCommand('spawn', ['--cwd', dir], { ...t.io, openWindow: () => ({ ok: true, how: 'test window' }), startTimeoutMs: 300 }), 1);
      assert.match(t.errors(), /a test window opened, but no session started in it within 0s/);
    } finally {
      await worker.close();
    }
  });

  test('close stops only sessions the caller spawned', async () => {
    const me = identifyCaller({ cwd: '/work/app', env: ccEnv() });
    const c = cc();
    assert.equal(await bridgeCommand('close', [name], c.io), 1);
    assert.match(c.errors(), new RegExp(`only closes sessions you started with coding spawn; ${name} was started by the user`));
    const live = new URL('../build-test/store/live.js', import.meta.url).href;
    const child = spawn(process.execPath, ['--input-type=module', '-e',
      `const { LiveSession } = await import(${JSON.stringify(live)}); new LiveSession(process.cwd(), { title: 'Worker', spawn: 't', spawnedBy: ${JSON.stringify(me.id)} }); setInterval(() => {}, 1000);`,
    ], { env: process.env, stdio: 'ignore', cwd: mkdtempSync(join(tmpdir(), 'worker-')) });
    try {
      await until(() => bridgeSessions().some((r) => r.pid === child.pid), 8000, 'the worker');
      const rec = bridgeSessions().find((r) => r.pid === child.pid);
      const d = cc();
      assert.equal(await bridgeCommand('close', [rec.name], d.io), 0, d.errors());
      assert.match(d.text(), new RegExp(`^Closed coding session ${rec.name} \\("Worker"\\)\\.`));
      assert.ok(!bridgeSessions().some((r) => r.id === rec.id));
      // The process has ended; this process may hear of it a moment later (on Windows it does not die of a signal).
      await until(() => (child.exitCode ?? child.signalCode) !== null, 3000, 'the worker to exit');
    } finally {
      child.kill('SIGKILL');
    }
  });
  test('an answer the agent already sent with SendMessage comes as one line, after that message', async () => {
    await until(() => !s.agent.busy, 5000, 'idle');
    await bridgeCommand('inbox', [], cc().io);
    const c = cc();
    assert.equal(await bridgeCommand('send', [name, 'report twice', '--wait', '--timeout', '20'], c.io), 0, c.errors());
    const out = c.text();
    assert.equal(out.split('item59 checked fine').length - 1, 1, 'the report comes once');
    assert.match(out, /── Answer from coding session @\S+.* to your message \w+ · \d\d:\d\d\n\(Its turn has ended\. Its answer is the message it sent you at \d\d:\d\d, so it is not repeated here\.\)/);
    assert.ok(out.indexOf('── Message from') < out.indexOf('Report: item0') && out.indexOf('Report: item0') < out.indexOf('Its turn has ended'), out);
    assert.match(model.requests.find((r) => /report twice/.test(r.user)).user, /do not also send it with SendMessage: it would reach them twice/);
    const d = cc();
    assert.equal(await bridgeCommand('send', [name, 'start then report', '--wait', '--timeout', '20'], d.io), 0, d.errors());
    assert.match(d.text(), /Starting on it\./);
    assert.match(d.text(), /Results: row0 passed.*row59 passed\./, 'a result that is new comes whole');
    const left = cc();
    await bridgeCommand('inbox', [], left.io);
    assert.equal(left.text(), 'No messages.');
  });
  describe('restart', () => {
    const liveUrl = new URL('../build-test/store/live.js', import.meta.url).href;
    const kids = [];
    const dir = mkdtempSync(join(tmpdir(), 'restart-'));
    // A stand-in for a coding process: it registers like one, and prints the mail it gets.
    function fake(chat, title, env = {}) {
      const code = `const { LiveSession } = await import(${JSON.stringify(liveUrl)});
const e = process.env;
const l = new LiveSession(process.cwd(), { chatId: ${JSON.stringify(chat)}, title: ${JSON.stringify(title)},
  ...(e.CODING_SPAWN ? { spawn: e.CODING_SPAWN } : {}), ...(e.CODING_SPAWNED_BY ? { spawnedBy: e.CODING_SPAWNED_BY } : {}),
  ...(e.CODING_ADDRESS ? { name: e.CODING_ADDRESS } : {}) });
l.onMail = (m) => process.stdout.write('MAIL:' + m.text + '\\n');
if (Number(e.BUSY_MS)) { l.update({ busy: true }); setTimeout(() => l.update({ busy: false }), Number(e.BUSY_MS)); }
setInterval(() => {}, 1000);`;
      const child = spawn(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'ignore'], cwd: dir });
      child.out = '';
      child.stdout.on('data', (d) => (child.out += d));
      kids.push(child);
      return child;
    }
    // What a window would start: the environment and chat from the command line.
    function reopen(argv) {
      const env = Object.fromEntries(argv.filter((a) => /^CODING_\w+=/.test(a)).map((a) => a.split(/=(.*)/s).slice(0, 2)));
      const at = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
      return fake(at('--resume') ?? 'fresh-chat', at('--name') ?? 'resumed', env);
    }
    const recOf = async (child) => {
      await until(() => bridgeSessions().some((r) => r.pid === child.pid), 8000, 'the session');
      return bridgeSessions().find((r) => r.pid === child.pid);
    };
    after(() => kids.forEach((k) => k.kill('SIGKILL')));
    let ChatStore, newChatMeta;
    before(async () => ({ ChatStore, newChatMeta } = await import('../build-test/store/chats.js')));
    // A chat with a message on disk, as a session that has talked leaves it.
    const savedChat = (title) => {
      const c = new ChatStore(newChatMeta(dir, 'G/m'));
      c.meta.title = title;
      c.append({ type: 'user', ts: Date.now(), message: { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }], ts: Date.now() } });
      return c.meta.id;
    };

    test("a session the user started comes back in its own window, with its chat, address and mail", async () => {
      const chatA = savedChat('Агент 7');
      const old = fake(chatA, 'Агент 7');
      const rec = await recOf(old);
      let next;
      const tabs = [];
      const c = cc();
      const code = await bridgeCommand('restart', [rec.name], {
        ...c.io,
        ttyOf: () => '/dev/ttys990',
        runInTab: (tty, argv, cwd) => {
          tabs.push({ tty, cwd });
          if (tabs.length === 1) return 'busy';
          deliver({ id: mailId(), from: { id: 'sz', name: 'late', cwd: '/w' }, to: rec.id, text: 'sent while it restarted', ts: Date.now() });
          next = reopen(argv);
          return 'ok';
        },
        openWindow: () => assert.fail('no new window'),
      });
      assert.equal(code, 0, c.errors());
      assert.deepEqual(tabs, [{ tty: '/dev/ttys990', cwd: rec.cwd }, { tty: '/dev/ttys990', cwd: rec.cwd }], 'it waits for the shell to come back');
      assert.notEqual(old.exitCode ?? old.signalCode, null, 'the old one stopped');
      const now = await recOf(next);
      assert.deepEqual([now.name, now.chatId], [rec.name, chatA]);
      assert.notEqual(now.id, rec.id);
      assert.match(c.text(), new RegExp(`^Restarted ${rec.name} \\("Агент 7"\\) in its own window: chat resumed, same address ${rec.name}, id ${now.id}\\.$`, 'm'));
      await until(() => /MAIL:sent while it restarted/.test(next.out), 5000, 'the moved mail');
    });

    test('a working session restarts when its turn ends; one from spawn gets a new window and stays spawned', async () => {
      const me = identifyCaller({ cwd: '/work/app', env: ccEnv() });
      const chatB = savedChat('Агент 8');
      const old = fake(chatB, 'Агент 8', { BUSY_MS: '1200', CODING_SPAWNED_BY: me.id });
      const rec = await recOf(old);
      await until(() => bridgeSessions().find((r) => r.id === rec.id)?.busy, 3000, 'busy');
      let next;
      const closed = [];
      const t0 = Date.now();
      const c = cc();
      const code = await bridgeCommand('restart', [rec.name], {
        ...c.io,
        ttyOf: () => '/dev/ttys991',
        runInTab: () => assert.fail('a spawned window has no shell to come back to'),
        openWindow: (cmd, title, cwd) => {
          assert.deepEqual([title, cwd], ['Агент 8', rec.cwd]);
          next = reopen(cmd.argv);
          return { ok: true, how: 'test window' };
        },
        closeWindow: (tty) => closed.push(tty),
      });
      assert.equal(code, 0, c.errors());
      assert.ok(Date.now() - t0 >= 900, 'it waited for the turn');
      assert.match(c.text(), /is working; it restarts when its turn ends \(--now interrupts it\)\./);
      assert.match(c.text(), /in a new test window: chat resumed, same address/);
      assert.deepEqual(closed, ['/dev/ttys991'], 'the old window is closed');
      const now = await recOf(next);
      assert.deepEqual([now.name, now.chatId, now.spawnedBy], [rec.name, chatB, me.id]);
    });

    test('a long turn: --timeout gives up and leaves it running, --now interrupts it', async () => {
      const chatC = savedChat('Агент 9');
      const old = fake(chatC, 'Агент 9', { BUSY_MS: '60000' });
      const rec = await recOf(old);
      await until(() => bridgeSessions().find((r) => r.id === rec.id)?.busy, 3000, 'busy');
      const c = cc();
      assert.equal(await bridgeCommand('restart', [rec.name, '--timeout', '1'], { ...c.io, ttyOf: () => undefined, openWindow: () => assert.fail('not restarted') }), 1);
      assert.match(c.errors(), /is still working after 1s; not restarted \(--now interrupts it\)\./);
      assert.equal(old.exitCode, null, 'still running');
      let next;
      const d = cc();
      assert.equal(await bridgeCommand('restart', [rec.name, '--now'], { ...d.io, ttyOf: () => undefined, openWindow: (cmd) => { next = reopen(cmd.argv); return { ok: true, how: 'test window' }; }, closeWindow: () => {} }), 0, d.errors());
      assert.equal((await recOf(next)).chatId, chatC);
    });

    test('a chat with no message yet is not on disk: it comes back as a new chat with the same name', async () => {
      const old = fake('never-saved', 'Агент 10');
      const rec = await recOf(old);
      let argv;
      const c = cc();
      assert.equal(await bridgeCommand('restart', [rec.name], { ...c.io, ttyOf: () => undefined, openWindow: (cmd) => { argv = cmd.argv; reopen(cmd.argv); return { ok: true, how: 'test window' }; }, closeWindow: () => {} }), 0, c.errors());
      assert.ok(!argv.includes('--resume'));
      assert.equal(argv[argv.indexOf('--name') + 1], 'Агент 10');
      assert.match(c.text(), /its chat had no messages yet, so it starts a new one named "Агент 10", same address/);
    });

    test('--all restarts every other session; the session running the command is left out', async () => {
      const c = cc();
      assert.equal(await bridgeCommand('restart', [name], c.io), 1);
      assert.match(c.errors(), new RegExp(`${name} is the session running this command; it cannot restart itself`));
      const before = bridgeSessions().filter((r) => r.pid !== process.pid);
      const started = [];
      const d = cc();
      const code = await bridgeCommand('restart', ['--all', '--now'], { ...d.io, ttyOf: () => undefined, openWindow: (cmd) => { started.push(reopen(cmd.argv)); return { ok: true, how: 'test window' }; }, closeWindow: () => {} });
      assert.equal(code, 0, d.errors());
      assert.equal(started.length, before.length);
      assert.equal((d.text().match(/^Restarted /gm) ?? []).length, before.length);
      assert.ok(bridgeSessions().some((r) => r.pid === process.pid), 'this one still runs');
      const e = cc();
      assert.equal(await bridgeCommand('restart', [], e.io), 1);
      assert.match(e.errors(), /which sessions\? Name them, or use --all/);
    });
  });
});
