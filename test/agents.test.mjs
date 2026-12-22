// Sub-agents and their watch windows: an agent the main model waits on survives an interrupt and a new
// message (it goes on in the background), the main model stops it with StopAgent, a watch window
// registers itself while open, and the read-only check that plan-mode agents rely on.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { isReadOnlyCommand, shellCommands } from '../build-test/agent/permissions.js';
import { registerViewer, unregisterViewer, liveViewer } from '../build-test/store/runs.js';
import { watchArgv } from '../build-test/agent/windows.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, ms, what) {
  const end = Date.now() + ms;
  while (!(await pred())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(20);
  }
}

describe('read-only shell commands (plan mode and read-only agents)', () => {
  test('quoted | ; > are data, not shell syntax', () => {
    // The command an explore agent was refused: a quoted alternation split into three "commands".
    assert.equal(isReadOnlyCommand(`cd /Users/me && find . -maxdepth 3 -type d -name .git 2>/dev/null | grep -v -E 'Library|node_modules|\\.Trash'`), true);
    assert.equal(isReadOnlyCommand(`grep -E "a|b" f`), true);
    assert.equal(isReadOnlyCommand(`echo 'a; rm -rf /'`), true);
    assert.equal(isReadOnlyCommand(`grep foo\\|bar f`), true);
    assert.deepEqual(shellCommands(`grep -E 'a|b' f | head -3`), [['grep', '-E', 'a|b', 'f'], ['head', '-3']]);
  });
  test('harmless redirections pass, writes do not', () => {
    for (const c of ['ls 2>&1 | head', 'ls &>/dev/null', 'ls >/dev/null 2>&1', 'ls >&2', 'wc -l < file.txt', 'ls # > note']) assert.equal(isReadOnlyCommand(c), true, c);
    for (const c of ['echo hi > out.txt', 'ls >> log', 'ls >& out', 'cat <<EOF\nx\nEOF', 'sort -o out f', 'tree -o out', "awk '{print > \"f\"}' x"]) assert.equal(isReadOnlyCommand(c), false, c);
  });
  test('substitutions, chained writers and commands run by others are refused', () => {
    for (const c of ['cat $(which node)', 'echo "$(rm x)"', 'echo `rm x`', 'cat <(rm -rf x)', 'ls; rm x', 'ls & rm x', 'ls && git push', 'env rm -rf x', 'sudo ls', 'tee x', 'find . -delete', 'find . -exec rm {} +', 'git branch -D x', 'sed -i s/a/b/ f', "it's"]) {
      assert.equal(isReadOnlyCommand(c), false, c);
    }
    for (const c of ['FOO=1 ls -la', 'env', 'git status && git log --oneline -5', 'sed -n 1,5p f', 'head -40 "my file"']) assert.equal(isReadOnlyCommand(c), true, c);
  });
});

describe('watch windows', () => {
  test('a window registers itself while open; a dead or replaced one does not count', async () => {
    const id = 'viewtest01';
    assert.equal(liveViewer(id), null);
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
    try {
      registerViewer(id, { pid: child.pid, tty: '/dev/ttys999', started: Date.now() });
      assert.deepEqual(liveViewer(id)?.tty, '/dev/ttys999');
      unregisterViewer(id, process.pid); // another window's exit leaves this registration alone
      assert.equal(liveViewer(id)?.pid, child.pid);
      child.kill();
      await until(() => child.exitCode !== null || child.signalCode !== null, 3000, 'the window process to exit');
      assert.equal(liveViewer(id), null, 'a window whose process is gone is closed');
      unregisterViewer(id, child.pid);
      assert.equal(liveViewer(id), null);
    } finally {
      child.kill();
    }
  });
  test('a new window runs coding itself, with CODING_HOME, which it does not inherit', () => {
    const argv = watchArgv('abc123');
    // Windows has no `env`: the value goes on coding's own command line (--env, taken off before anything loads).
    const home = process.platform === 'win32' ? argv.slice(2, 4) : argv.slice(0, 2);
    const cli = process.platform === 'win32' ? argv.slice(0, 2) : argv.slice(2, 4);
    assert.deepEqual(home, [process.platform === 'win32' ? '--env' : 'env', `CODING_HOME=${process.env.CODING_HOME}`]);
    assert.deepEqual(argv.slice(-3), ['watch', 'abc123', '--window']);
    // The package's launcher, never the script that asked (here the test file): a window running the
    // caller's script would open the next window, and that one the next.
    assert.equal(cli[0], process.execPath);
    assert.equal(cli[1], join(process.cwd(), 'bin', 'coding.js'));
    assert.ok(!argv.includes(process.argv[1]));
  });
});

// ---- A session with a scripted model -------------------------------------------------------------

/**
 * OpenAI chat-format mock. The main model starts an agent on "start agent" and calls StopAgent on "stop the
 * agent"; the sub-agent (its system prompt has "# Your role") runs `sleep` and then reports.
 */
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
    const last = msgs[msgs.length - 1] ?? {};
    const text = (m) => (typeof m.content === 'string' ? m.content : (m.content ?? []).map((c) => c.text ?? '').join(''));
    const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
    const sub = sys.includes('# Your role');
    this.requests.push({ sub, last: last.role, text: text(last), user: lastUser ? text(lastUser) : '', all: msgs.map(text).join('\n') });
    const call = (name, args) => this.sse(res, [{ delta: { role: 'assistant', content: '', tool_calls: [{ index: 0, id: `call_${name}_${this.requests.length}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish: 'tool_calls' }]);
    const say = (t) => this.sse(res, [{ delta: { role: 'assistant', content: t }, finish: 'stop' }]);
    if (/name conversations/i.test(sys)) return say('{"title":"Agents","confident":true}');
    if (sub) return last.role === 'tool' ? say('Survey done: 3 files.') : call('Bash', { command: `sleep ${this.agentSeconds}`, description: 'Slow survey step' });
    if (last.role === 'user' && /start agent/.test(text(last))) return call('Agent', { description: 'Slow survey', prompt: 'Survey slowly.' });
    if (last.role === 'user' && /stop the agent/.test(text(last))) return call('StopAgent', {});
    return say('OK.');
  }
  sse(res, chunks) {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const c of chunks) res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: c.delta, finish_reason: c.finish ?? null }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`);
    res.end('data: [DONE]\n\n');
  }
}

describe('an agent the main model waits on', () => {
  const model = new Model();
  let s;
  const events = [];
  before(async () => {
    const baseUrl = await model.listen();
    writeFileSync(join(process.env.CODING_HOME, 'settings.json'), JSON.stringify({
      providers: { p: { format: 'chat', baseUrl, apiKey: 'k' } },
      groups: { G: { provider: 'p', models: { m: { id: 'm-1' } } } },
      model: 'G/m',
      titles: { enabled: false },
    }));
    const { Session } = await import('../build-test/agent/session.js');
    s = await Session.create({ cwd: mkdtempSync(join(tmpdir(), 'agents-')), ui: { onEvent: (e) => events.push(e) }, live: false });
  });
  after(async () => {
    s?.subagents.cancelAll();
    await model.close();
  });
  const user = (t) => ({ text: t, display: t, images: [] });
  const toolResults = () => s.agent.messages.flatMap((m) => m.parts).filter((p) => p.type === 'tool_result');

  test('Esc stops the main model, not the agent; its result arrives later', async () => {
    model.agentSeconds = 2;
    const turn = s.submit(user('start agent'));
    await until(() => s.subagents.foreground().length === 1, 5000, 'the agent to start');
    const id = s.subagents.list()[0].id;
    s.interrupt();
    await turn;
    assert.equal(s.subagents.running.size, 1, 'the agent keeps working');
    assert.equal(s.subagents.foreground().length, 0, 'nobody waits on it any more');
    const r = toolResults().at(-1);
    assert.equal(r.name, 'Agent');
    assert.match(r.content[0].text, new RegExp(`keeps working in the background.*StopAgent with id "${id}"`, 's'));
    // The agent finishes by itself and its result starts a new turn of the main model.
    await until(() => model.requests.some((q) => !q.sub && q.user.includes(`[Background agent "Slow survey" (${id}) finished]`)), 8000, 'the delivered result');
    assert.ok(model.requests.some((q) => !q.sub && q.user.includes('Survey done: 3 files.')));
    await until(() => !s.agent.busy, 5000, 'the follow-up turn');
  });

  test('a message reaches the main model at once; it stops the agent with StopAgent', async () => {
    model.agentSeconds = 30;
    const turn = s.submit(user('start agent'));
    await until(() => s.subagents.foreground().length === 1, 5000, 'the agent to start');
    const id = s.subagents.list()[0].id;
    const t0 = Date.now();
    s.queue(user('stop the agent'));
    await until(() => s.subagents.running.size === 0, 8000, 'the agent to stop');
    assert.ok(Date.now() - t0 < 5000, 'stopped long before its 30 s sleep would end');
    await turn;
    await until(() => !s.agent.busy, 8000, 'the turns to settle');
    const stop = toolResults().find((p) => p.name === 'StopAgent');
    assert.ok(stop && !stop.isError, JSON.stringify(stop));
    assert.match(stop.content[0].text, new RegExp(`Stopped agent "Slow survey" \\(${id}\\)`));
    const asked = model.requests.find((q) => !q.sub && q.last === 'user' && q.text.includes('stop the agent'));
    assert.ok(asked, 'the main model saw the message while the agent still ran');
    assert.match(asked.all, /keeps working in the background/);
    const { readRun } = await import('../build-test/store/runs.js');
    assert.equal(readRun(id)?.status, 'cancelled');
  });

  test('StopAgent with nothing running, and sub-agents cannot stop agents', async () => {
    assert.deepEqual(s.subagents.stop(), { ok: false, text: 'No agents are running.' });
    assert.ok(s.baseTools().some((t) => t.name === 'StopAgent'));
    const general = s.agentDefs.find((d) => d.name === 'general');
    assert.ok(!s.subagents.toolsFor(general).some((t) => t.name === 'StopAgent' || t.name === 'Agent'));
  });
});
