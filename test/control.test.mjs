// The control channel of an open session: who may connect, the conversation as a client sees it while it happens,
// and what a client may do (prompts, answers to the agent's questions, stop, model and mode).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { existsSync, mkdtempSync, readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawn } from 'node:child_process';
import { Session } from '../build-test/agent/session.js';
import { loadConfig } from '../build-test/config/config.js';
import { ControlClient } from '../build-test/control/client.js';
import { applyMessage, prepend } from '../build-test/control/mirror.js';
import { newEndpoint, readEndpoint, removeEndpoint, saveEndpoint, sweepEndpoints } from '../build-test/control/endpoint.js';
import { ViewLog } from '../build-test/control/view.js';
import { Asks, checkAnswer } from '../build-test/agent/asks.js';
import { closed } from './acl.mjs';

const WIN = process.platform === 'win32';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await pred();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(10);
  }
}
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/** An OpenAI-style model whose answers a test scripts; `gate` holds a stream open between two pieces. */
class Model {
  requests = [];
  script = [];
  async listen() {
    this.server = http.createServer((req, res) => {
      let b = '';
      req.on('data', (d) => (b += d));
      req.on('end', () => void this.answer(JSON.parse(b), res));
    });
    await new Promise((r) => this.server.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${this.server.address().port}/v1`;
  }
  close() {
    this.server.closeAllConnections?.();
    return new Promise((r) => this.server.close(r));
  }
  async answer(j, res) {
    this.requests.push(j);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    const steps = this.script.shift() ?? [{ text: 'OK.' }];
    let calls = 0;
    for (const s of steps) {
      if (s.gate) await s.gate;
      if (s.text) chunk({ content: s.text });
      if (s.think) chunk({ reasoning_content: s.think });
      if (s.call) chunk({ tool_calls: [{ index: calls++, id: s.id ?? 'call_0', type: 'function', function: { name: s.call, arguments: JSON.stringify(s.args ?? {}) } }] });
    }
    chunk({}, calls ? 'tool_calls' : 'stop');
    res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`);
    res.end('data: [DONE]\n\n');
  }
}
const gate = () => {
  let open;
  const p = new Promise((r) => (open = r));
  return [p, open];
};

/** A connected client that keeps its copy the way the page does. */
async function join_(id) {
  const c = { m: null, log: [], closed: false, broken: false };
  c.api = await ControlClient.connect(id, {
    onMessage: (msg) => {
      c.log.push(msg);
      const next = applyMessage(c.m, msg);
      if (!next) c.broken = true;
      else c.m = next;
    },
    onClose: () => (c.closed = true),
  });
  c.req = (m, p = {}) => c.api.request(m, p);
  c.last = (k) => c.m.items.findLast((x) => x.k === k);
  return c;
}
/** What a client built up equals what a new one is given. */
async function same(c, id) {
  await sleep(150);
  const fresh = await join_(id);
  assert.ok(!c.broken, 'no message was missed');
  assert.deepEqual(c.m.items.slice(-fresh.m.items.length), fresh.m.items);
  assert.deepEqual(c.m.state, fresh.m.state);
  fresh.api.close();
}

const model = new Model();
const events = [];
const prompts = { permission: [], ask: [], plan: [] };
let s;
let dir;
const user = (t, images = []) => ({ text: t, display: t, images });
// The terminal's prompts: each stays open until the test answers it, or its signal says it was answered elsewhere.
const prompt = (list, cancelled) => (what, signal) =>
  new Promise((resolve) => {
    const p = { what, resolve, closed: false };
    signal.addEventListener('abort', () => ((p.closed = true), resolve(cancelled)), { once: true });
    list.push(p);
  });

before(async () => {
  const baseUrl = await model.listen();
  writeFileSync(join(process.env.CODING_HOME, 'settings.json'), JSON.stringify({
    providers: { p: { format: 'chat', baseUrl, apiKey: 'k' } },
    groups: { G: { provider: 'p', models: { m: { id: 'm-1', name: 'Model One', vision: true }, n: { id: 'n-1', name: 'Model Two' } } } },
    model: 'G/m',
    titles: { enabled: false },
  }));
  dir = mkdtempSync(join(tmpdir(), 'control-'));
  mkdirSync(join(dir, '.coding', 'commands'), { recursive: true });
  writeFileSync(join(dir, '.coding', 'commands', 'greet.md'), '---\ndescription: Say hello\n---\nSay hello to $ARGUMENTS');
  s = await Session.create({
    cwd: dir,
    ui: {
      onEvent: (e) => events.push(e),
      requestPermission: prompt(prompts.permission, { action: 'deny' }),
      ask: prompt(prompts.ask, null),
      approvePlan: prompt(prompts.plan, { approved: false }),
    },
  });
  await until(() => readEndpoint(s.live.id), 3000, 'the channel');
});
after(async () => {
  await s?.close();
  await model.close();
});
const idle = () => until(() => !s.busy, 5000, 'the turn to end');

describe('who may connect', () => {
  const raw = (first) =>
    new Promise((resolve) => {
      const sock = net.connect(readEndpoint(s.live.id).path);
      let got = '';
      sock.on('data', (d) => (got += d));
      sock.on('error', () => {});
      sock.on('close', () => resolve(got));
      sock.on('connect', () => sock.write(first));
    });

  test('only the user can read the address and token', () => {
    const home = process.env.CODING_HOME;
    if (WIN) return closed([join(home, 'control'), join(home, 'control', `${s.live.id}.json`)]);
    const mode = (f) => statSync(f).mode & 0o777;
    assert.equal(mode(join(home, 'control')), 0o700);
    assert.equal(mode(join(home, 'control', `${s.live.id}.json`)), 0o600);
    assert.equal(mode(readEndpoint(s.live.id).path), 0o600);
  });

  test('without the token a connection is closed and learns nothing', async () => {
    const token = readEndpoint(s.live.id).token;
    assert.equal(await raw('{"t":"hello","v":1}\n'), '');
    assert.equal(await raw(`{"t":"hello","v":1,"token":"${'0'.repeat(token.length)}"}\n`), '');
    assert.equal(await raw(`{"t":"req","id":1,"m":"submit","p":{"text":"hi"},"token":"${token}"}\n`), '', 'nothing before hello');
    assert.equal(await raw('not json\n'), '');
    assert.equal(await raw('x'.repeat(5000)), '', 'a long first line is not kept');
    assert.equal(model.requests.length, 0);
  });

  test('a session id cannot name a file elsewhere', async () => {
    assert.equal(readEndpoint('../settings'), null);
    await assert.rejects(ControlClient.connect('nobody', { onMessage() {} }), /cannot be controlled/);
  });

  test('a path too long for a socket gets a private folder instead', { skip: WIN && 'pipes have no path' }, async () => {
    const e = newEndpoint('x'.repeat(120));
    assert.ok(Buffer.byteLength(e.path) <= 100, e.path);
    assert.equal(statSync(dirname(e.path)).mode & 0o777, 0o700);
    removeEndpoint('x'.repeat(120), e);
    assert.ok(!existsSync(dirname(e.path)));
  });

  test('what a killed session left is removed, what a running one uses is not', async () => {
    const child = spawn(process.execPath, ['-e', '0']);
    await new Promise((r) => child.on('exit', r));
    const e = newEndpoint('deadsession');
    saveEndpoint('deadsession', { ...e, pid: child.pid });
    if (!WIN) writeFileSync(e.path, '');
    sweepEndpoints();
    assert.equal(readEndpoint('deadsession'), null);
    assert.ok(WIN || !existsSync(e.path));
    assert.ok(readEndpoint(s.live.id));
  });
});

describe('the conversation, live', () => {
  test('a prompt from a client runs in the session; text and commands arrive as they happen', async () => {
    const c = await join_(s.live.id);
    assert.equal(c.m.state.busy, false);
    assert.equal(c.m.state.model.title, 'G › Model One via p');
    const [g, open] = gate();
    model.script.push(
      [{ text: 'Let me ' }, { gate: g, text: 'look.' }, { call: 'Bash', args: { command: 'echo one; echo two', description: 'Print' } }],
      [{ text: 'It printed two lines.' }],
    );
    assert.deepEqual(await c.req('submit', { text: 'run it' }), { queued: false });
    await until(() => c.last('assistant')?.text === 'Let me ', 3000, 'the first words');
    assert.equal(c.last('assistant').live, true);
    // The state comes in a message of its own, right after the words.
    await until(() => c.m.state.busy && c.m.state.phase === 'responding', 3000, 'the state');
    assert.ok(events.some((e) => e.type === 'user' && e.message.parts[0].text === 'run it'), 'the terminal shows the prompt too');

    // Someone who connects now sees the words so far, and the rest as it comes.
    const late = await join_(s.live.id);
    assert.equal(late.last('assistant').text, 'Let me ');
    open();
    await until(() => c.last('turn'), 5000, 'the end of the turn');
    await same(c, s.live.id);
    await same(late, s.live.id);
    late.api.close();
    assert.deepEqual(c.m.items.map((x) => x.k), ['user', 'assistant', 'tool', 'assistant', 'turn']);
    const tool = c.last('tool');
    assert.deepEqual([tool.title, tool.status, tool.preview.text], ['Bash(echo one; echo two)', 'done', 'one\ntwo']);
    assert.match((await c.req('detail', { id: tool.id })).text, /one\ntwo/);
    assert.equal((await c.req('detail', { id: tool.id })).input.command, 'echo one; echo two');
    assert.equal(c.m.state.busy, false);
    assert.equal(c.m.state.phase, undefined);
    c.api.close();
  });

  test('calls with the same id in two answers stay two items', async () => {
    const c = await join_(s.live.id);
    const before = c.m.items.filter((x) => x.k === 'tool').length;
    model.script.push([{ call: 'Bash', args: { command: 'echo first' } }], [{ call: 'Bash', args: { command: 'echo second' } }], [{ text: 'Done.' }]);
    await c.req('submit', { text: 'twice' });
    await until(() => c.last('assistant')?.text === 'Done.', 5000, 'the answer');
    const tools = c.m.items.filter((x) => x.k === 'tool').slice(before);
    assert.deepEqual(tools.map((t) => t.preview.text), ['first', 'second']);
    await same(c, s.live.id);
    c.api.close();
  });

  test('a prompt typed in the terminal shows on the client', async () => {
    const c = await join_(s.live.id);
    model.script.push([{ think: 'Hmm, ' }, { think: 'well. '.repeat(200) }, { text: 'Hi.' }]);
    await s.submit(user('typed here'));
    await until(() => c.last('assistant')?.text === 'Hi.', 3000, 'the answer');
    assert.equal(c.last('user').text, 'typed here');
    const t = c.last('thinking');
    assert.ok(t.more && t.text.length <= 400, 'long reasoning is cut');
    assert.equal((await c.req('detail', { id: t.id })).text, 'Hmm, ' + 'well. '.repeat(200));
    await same(c, s.live.id);
    c.api.close();
  });

  test('live output of a command, then stop: waiting messages come back to who stopped it', async () => {
    const c = await join_(s.live.id);
    model.script.push([{ call: 'Bash', args: { command: 'echo started; sleep 20' } }]);
    await c.req('submit', { text: 'wait' });
    await until(() => /started/.test(c.last('tool')?.progress ?? ''), 5000, 'live output');
    assert.deepEqual(await c.req('submit', { text: 'and then this' }), { queued: true });
    await until(() => c.m.state.queued.length === 1, 1000, 'the queue');
    const t0 = Date.now();
    assert.deepEqual(await c.req('interrupt'), { queued: ['and then this'] });
    await until(() => c.last('turn')?.interrupted, 5000, 'the stop');
    assert.ok(Date.now() - t0 < 4000);
    await until(() => !c.m.state.queued.length, 1000, 'the empty queue');
    assert.equal(c.last('tool').status, 'error');
    await idle();
    await same(c, s.live.id);
    c.api.close();
  });
});

describe('sending', () => {
  test('the same request sent again after a lost connection runs once', async () => {
    const c = await join_(s.live.id);
    const n = model.requests.length;
    model.script.push([{ text: 'Once.' }]);
    await c.req('submit', { text: 'only once', key: 'k1' });
    c.api.close();
    const d = await join_(s.live.id);
    assert.deepEqual(await d.req('submit', { text: 'only once', key: 'k1' }), { queued: false });
    await idle();
    await sleep(100);
    assert.equal(model.requests.length, n + 1);
    d.api.close();
  });

  test('a photo sent while the agent works reaches the model', async () => {
    const c = await join_(s.live.id);
    const [g, open] = gate();
    model.script.push([{ text: 'Working' }, { gate: g, call: 'Bash', args: { command: 'echo x' } }], [{ text: 'I see it.' }]);
    await c.req('submit', { text: 'start' });
    await until(() => c.last('assistant')?.text === 'Working', 3000, 'the turn');
    assert.deepEqual(await c.req('submit', { text: 'look at this', images: [{ mediaType: 'image/png', data: PNG }] }), { queued: true });
    open();
    await until(() => c.last('assistant')?.text === 'I see it.', 5000, 'the answer');
    const sent = JSON.stringify(model.requests.at(-1).messages.at(-1));
    assert.match(sent, /look at this/);
    assert.ok(sent.includes(PNG), 'the image is in the request');
    const u = c.last('user');
    assert.deepEqual([u.text, u.images], ['look at this', 1]);
    assert.equal((await c.req('detail', { id: u.id })).images[0].data, PNG);
    await idle();
    await same(c, s.live.id);
    c.api.close();
  });

  test('commands: custom ones run, unknown ones are refused, a path is just text', async () => {
    const c = await join_(s.live.id);
    assert.deepEqual(await c.req('commands'), [{ name: 'greet', description: 'Say hello' }]);
    await c.req('submit', { text: '/greet Ann' });
    await until(() => /Say hello to Ann/.test(JSON.stringify(model.requests.at(-1).messages.at(-1))), 3000, 'the command text');
    await idle();
    await until(() => c.last('user').text === '/greet Ann', 1000, 'the command as typed');
    await assert.rejects(c.req('submit', { text: '/nonsense' }), /Unknown command \/nonsense/);
    await assert.rejects(c.req('submit', { text: '  ' }), /empty/);
    await c.req('submit', { text: '/etc/hosts is odd' });
    await idle();
    await until(() => c.last('user').text === '/etc/hosts is odd', 1000, 'the text');
    c.api.close();
  });

  test('bad requests are refused and change nothing', async () => {
    const c = await join_(s.live.id);
    await assert.rejects(c.req('toString'), /Unknown request/);
    await assert.rejects(c.req('submit', { text: 5 }), /text must be text/);
    await assert.rejects(c.req('submit', { text: 'x', images: [{ mediaType: 'text/html', data: 'aGk=' }] }), /Image 1 is not/);
    await assert.rejects(c.req('mode', { mode: 'root' }), /mode must be one of/);
    await assert.rejects(c.req('model', { ref: 'G/none' }), /Unknown model/);
    await assert.rejects(c.req('effort', { effort: 'huge' }), /effort/);
    await assert.rejects(c.req('stopAgent', { id: 'x' }), /not running/);
    await assert.rejects(c.req('detail', { id: 'zzz' }), /No such item/);
    assert.deepEqual([s.mode, s.model.ref], ['auto', 'G/m']);
    c.api.close();
  });
});

describe('settings', () => {
  test('model, mode and title change in the session and show on every client', async () => {
    const [a, b] = [await join_(s.live.id), await join_(s.live.id)];
    assert.deepEqual((await a.req('models')).map((m) => [m.ref, m.name]), [['G/m', 'Model One'], ['G/n', 'Model Two']]);
    await a.req('model', { ref: 'G/n' });
    await a.req('mode', { mode: 'ask' });
    await a.req('rename', { title: 'Мой чат' });
    await until(() => b.m.state.model.ref === 'G/n' && b.m.state.mode === 'ask' && b.m.state.title === 'Мой чат', 2000, 'the change');
    assert.equal(s.meta.title, 'Мой чат');
    // Chosen from the phone too, it is what the next session starts with.
    const next = () => { const c = loadConfig(process.env.CODING_HOME).config; return [c.model, c.effort]; };
    assert.equal(next()[0], 'G/n');
    await a.req('model', { ref: 'G/m' });
    assert.equal(next()[0], 'G/m');
    if (a.m.state.efforts.length) {
      const was = a.m.state.effort, other = a.m.state.efforts.find((e) => e !== was);
      assert.equal((await a.req('effort', { effort: other })).effort, other);
      assert.deepEqual(next(), ['G/m', other]);
      await a.req('effort', { effort: was });
    }
    await same(b, s.live.id);
    a.api.close();
    b.api.close();
  });
});

describe('what the agent asks', () => {
  const ask = async (c, script, kind) => {
    model.script.push(script, [{ text: 'Went on.' }]);
    await c.req('submit', { text: 'go' });
    return until(() => c.m.state.asks.find((a) => a.kind === kind), 5000, 'the question');
  };

  test('a permission given on the client closes the prompt in the terminal, and the other way round', async () => {
    s.setMode('ask');
    const c = await join_(s.live.id);
    const file = join(dir, 'made.txt');
    const bash = [{ call: 'Bash', args: { command: `touch "${file.replaceAll('\\', '/')}"`, description: 'Make a file' } }];
    let a = await ask(c, bash, 'permission');
    assert.deepEqual([a.tool, a.description], ['Bash', 'Make a file']);
    assert.ok(!existsSync(file), 'nothing runs before the answer');
    await c.req('answer', { id: a.id, value: { action: 'allow' } });
    await idle();
    assert.ok(existsSync(file));
    assert.ok(prompts.permission.at(-1).closed, 'the prompt in the terminal closed');
    await until(() => !c.m.state.asks.length, 1000, 'the question to go');

    a = await ask(c, bash, 'permission');
    prompts.permission.at(-1).resolve({ action: 'deny' });
    await idle();
    await until(() => !c.m.state.asks.length, 1000, 'the question to go');
    await assert.rejects(c.req('answer', { id: a.id, value: { action: 'allow' } }), /already answered/);
    assert.ok(!prompts.permission.at(-1).closed);
    model.script.length = 0;

    a = await ask(c, bash, 'permission');
    await assert.rejects(c.req('answer', { id: a.id, value: { action: 'sure' } }), /Expected action/);
    await c.req('answer', { id: a.id, value: { action: 'deny', feedback: 'use another name' } });
    await idle();
    assert.match(JSON.stringify(model.requests.at(-1).messages.at(-1)), /said: use another name/);

    a = await ask(c, bash, 'permission');
    await c.req('interrupt');
    await idle();
    await until(() => !c.m.state.asks.length, 1000, 'a stop to close it');
    model.script.length = 0;
    await same(c, s.live.id);
    c.api.close();
    s.setMode('auto');
  });

  test('a question', async () => {
    const c = await join_(s.live.id);
    const questions = [{ question: 'Which color?', header: 'Color', options: [{ label: 'Red' }, { label: 'Blue' }] }];
    let a = await ask(c, [{ call: 'AskUserQuestion', args: { questions } }], 'question');
    assert.equal(a.questions[0].options[1].label, 'Blue');
    await assert.rejects(c.req('answer', { id: a.id, value: { answers: {} } }), /No answer to "Which color\?"/);
    await c.req('answer', { id: a.id, value: { answers: { 'Which color?': 'Blue' } } });
    await idle();
    assert.ok(prompts.ask.at(-1).closed);
    assert.match(JSON.stringify(model.requests.at(-1).messages.at(-1)), /Blue/);
    c.api.close();
  });

  test('a plan', async () => {
    s.setMode('plan');
    const c = await join_(s.live.id);
    const a = await ask(c, [{ call: 'ExitPlanMode', args: { plan: '1. Do it' } }], 'plan');
    assert.equal(a.plan, '1. Do it');
    await c.req('answer', { id: a.id, value: { approved: true, mode: 'ask' } });
    await idle();
    assert.equal(s.mode, 'ask');
    s.setMode('auto');
    c.api.close();
  });

  test('a turn stopped before the prompt opened asks nobody', async () => {
    const asks = new Asks(() => {});
    const ac = new AbortController();
    ac.abort();
    assert.equal(await asks.run({ kind: 'plan', plan: '' }, ac.signal, 'cancelled', () => assert.fail('asked')), 'cancelled');
    assert.deepEqual(asks.list(), []);
    assert.throws(() => checkAnswer({ kind: 'plan', plan: '' }, 'yes'), /Expected approved/);
    assert.equal(checkAnswer({ kind: 'question', questions: [] }, { answers: null }), null);
  });
});

describe('the list itself', () => {
  test('earlier items come in pages, and only for the conversation they belong to', async () => {
    const c = await join_(s.live.id);
    const total = c.m.start + c.m.items.length;
    const h = await c.req('history', { epoch: c.m.epoch, before: 5, limit: 3 });
    assert.deepEqual([h.start, h.items.length], [2, 3]);
    await assert.rejects(c.req('history', { epoch: 'old', before: 5 }), /has changed/);
    const cut = { ...c.m, start: 5, items: (await c.req('history', { epoch: c.m.epoch, before: total, limit: 200 })).items.slice(5) };
    const all = prepend(prepend(cut, h), await c.req('history', { epoch: c.m.epoch, before: 2 }));
    assert.equal(all.start, 0);
    assert.equal(all.items.length, total);
    assert.equal(new Set(all.items.map((x) => x.id)).size, total);
    c.api.close();
  });

  test('rewind and a new chat replace the conversation', async () => {
    const c = await join_(s.live.id);
    const first = c.m.epoch;
    const point = s.rewindPoints()[1];
    s.rewind(point.id, { code: false, conversation: true });
    await until(() => c.m.epoch !== first, 1000, 'the new list');
    assert.ok(!c.m.items.some((x) => x.k === 'user' && x.text === point.text));
    await same(c, s.live.id);
    s.newChat();
    await until(() => c.m.items.length === 0 && c.m.state.title === 'New chat', 1000, 'the empty chat');
    await c.req('submit', { text: 'fresh start' });
    await idle();
    await same(c, s.live.id);
    c.api.close();
  });

  test('a chat opened again shows the same conversation', async () => {
    const log = new ViewLog(() => s.tools(), () => ({ cwd: s.cwd }));
    log.rebuild(s.display);
    const c = await join_(s.live.id);
    const strip = (x) => x.filter((i) => i.k !== 'turn').map((i) => [i.k, i.text ?? i.title]);
    assert.deepEqual(strip(log.slice(0)), strip(c.m.items));
    c.api.close();
  });

  test('a cut never splits an emoji; a missed message is noticed', () => {
    const log = new ViewLog(() => [], () => ({ cwd: '/' }));
    log.event({ type: 'user', source: 'prompt', message: { id: 'a', role: 'user', ts: 1, parts: [{ type: 'text', text: 'x'.repeat(19_999) + '😀' }] } });
    assert.equal(log.slice(0)[0].text, 'x'.repeat(19_999));
    const m = { epoch: 'e', state: {}, start: 0, items: [{ k: 'assistant', id: '1', ts: 1, text: 'ab' }] };
    assert.equal(applyMessage(m, { t: 'view', epoch: 'e', deltas: [{ id: '1', at: 3, text: 'd' }] }), null);
    assert.equal(applyMessage(m, { t: 'view', epoch: 'e', deltas: [{ id: '1', at: 2, text: 'c' }] }).items[0].text, 'abc');
    assert.equal(applyMessage(m, { t: 'view', epoch: 'other', put: [] }), null);
  });

  test('a request that starts the answer again does not repeat the text', () => {
    const log = new ViewLog(() => [], () => ({ cwd: '/' }));
    log.event({ type: 'text_delta', text: 'Half an ans' });
    log.take();
    log.event({ type: 'retry', attempt: 1, delayMs: 1, error: 'x' });
    log.event({ type: 'text_delta', text: 'Whole.' });
    const { put, deltas } = log.take();
    assert.deepEqual([put.map((x) => x.text), deltas], [['Whole.'], []]);
  });
});

test('closing the session disconnects clients and leaves nothing behind', async () => {
  const c = await join_(s.live.id);
  const e = readEndpoint(s.live.id);
  await s.close();
  await until(() => c.closed, 2000, 'the disconnect');
  await assert.rejects(c.req('models'), /closed/);
  assert.equal(readEndpoint(s.live.id), null);
  assert.ok(WIN || !existsSync(e.path));
  assert.deepEqual(readdirSync(join(process.env.CODING_HOME, 'control')), []);
});
