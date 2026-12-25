// The macOS app's side of coding: its engine, sessions without a terminal in processes of their own, and that the app and
// the terminal share everything: settings, chats, and one live session per chat.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Engine } from '../build-test/window/engine.js';
import { keepDoor, openInApp, runningApp } from '../build-test/window/door.js';
import { addCommand, newest, ownFolder, standalone } from '../build-test/window/place.js';
import { changeServer, changeSetting, readSettings } from '../build-test/window/settings.js';
import { readEnv, shellEnv } from '../build-test/window/shell-env.js';
import { Session } from '../build-test/agent/session.js';
import { loadConfig, saveGlobal } from '../build-test/config/config.js';
import { applyMessage } from '../build-test/control/mirror.js';
import { shellText, splitShells } from '../build-test/control/view.js';
import { builtinCommands } from '../build-test/tui/commands.js';
import { ChatStore, listChats } from '../build-test/store/chats.js';
import { listLive, stopSession } from '../build-test/store/live.js';
import { RemoteHost } from '../build-test/remote/host.js';
import * as remoteStore from '../build-test/remote/store.js';
import { current, launcherOf } from '../build-test/update/installed.js';
import { FakeModel } from './fake-model.mjs';

const WIN = process.platform === 'win32';
const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const HOME = process.env.CODING_HOME;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, what, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await pred();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(20);
  }
}

const gates = new Map();
const gate = (name) => () => new Promise((r) => gates.set(name, r));
const model = new FakeModel([
  { when: /^write/, goes: () => [[{ text: 'I write it.' }, { call: 'Write', args: { file_path: join(work, 'note.txt'), content: 'one\n' } }], [{ text: 'Written.' }]] },
  { when: /^change/, goes: () => [[{ call: 'Read', args: { file_path: join(work, 'note.txt') } }], [{ call: 'Write', args: { file_path: join(work, 'note.txt'), content: 'two\n' } }], [{ text: 'Changed.' }]] },
  { when: /^run/, goes: [[{ call: 'Bash', args: { command: 'touch made-by-agent && echo hello', description: 'Say hello' } }], [{ text: 'It said hello.' }]] },
  { when: /^wait/, goes: [[{ text: 'Working. ' }, { gate: gate('wait') }, { text: 'Done.' }]] },
]);
const work = realpathSync(mkdtempSync(join(tmpdir(), 'window-work-')));
const cli = () => [process.execPath, join(REPO, 'build-test', 'main.js')];

/** The app: an engine, and a copy of every session that is watched. */
class App {
  log = [];
  mirrors = new Map();
  constructor(o = {}) {
    this.engine = new Engine({
      version: 'test', cli, door: false, openWindow: (...a) => (this.windows.push(a), { ok: true, how: 'test window' }), ...o,
      send: (m) => {
        this.log.push(JSON.parse(JSON.stringify(m)));
        if (m.t === 's') this.mirrors.set(m.sid, applyMessage(this.mirrors.get(m.sid) ?? null, JSON.parse(JSON.stringify(m.m))));
      },
    });
  }
  windows = [];
  ask = (m, p = {}) => this.engine.handle(m, p);
  session = (sid, m, p = {}) => this.ask('session', { sid, m, p });
  async show(sid) {
    await until(() => this.ask('watch', { sid }).then(() => true, () => false), 'the session to be shown');
    return sid;
  }
  state = (sid) => this.mirrors.get(sid)?.state;
  items = (sid, k) => this.mirrors.get(sid)?.items.filter((x) => !k || x.k === k) ?? [];
  idle = (sid) => until(() => this.state(sid) && !this.state(sid).busy, 'the turn to end');
  last = (t) => this.log.findLast((m) => m.t === t);
  async job(m, p) {
    const { job } = await this.ask(m, p);
    return until(() => this.log.find((x) => x.t === 'job' && x.id === job && x.done), `${m} to end`);
  }
}

let app;
before(async () => {
  await model.listen();
  mkdirSync(join(work, '.coding', 'commands'), { recursive: true });
  writeFileSync(join(work, '.coding', 'commands', 'greet.md'), '---\ndescription: Say hello\nargument-hint: <name>\n---\nSay hello to $ARGUMENTS');
  writeFileSync(join(work, 'readme.md'), 'x');
  // As the terminal left it, with something in it that this version does not know.
  writeFileSync(join(HOME, 'settings.json'), JSON.stringify({ ...model.settings(), future: { a: [1] }, ui: { theme: 'mono', newer: true } }));
  app = new App();
  await app.engine.start();
});
after(async () => {
  for (const g of gates.values()) g();
  for (const r of listLive()) if (r.pid !== process.pid) await stopSession(r);
  app?.engine.stop();
  await model.close();
  rmSync(work, { recursive: true, force: true });
});

describe('sessions in windows', () => {
  let sid;
  test('the app starts with what the terminal has set up, and asks nothing', () => {
    const m = app.last('ready');
    assert.equal(m.settings.model, 'Fake/fast');
    assert.deepEqual(m.settings.models.map((x) => x.name), ['Fast One', 'Smart Two']);
    assert.equal(m.settings.providers[0].apiKey.state, 'set');
    assert.ok(!JSON.stringify(m).includes('k-1234567890'), 'the key itself stays here');
  });

  test('a new one in a folder: writes a file, asks first, and is in a process of its own', async () => {
    const info = await app.ask('folder', { cwd: work });
    assert.deepEqual([info.model, info.mode, info.commands.map((c) => [c.name, c.args])], ['Fake/fast', 'auto', [['greet', '<name>']]]);
    ({ sid } = await app.ask('open', { cwd: work, mode: 'ask', effort: 'low', text: 'write a note' }));
    await app.show(sid);
    const ask = await until(() => app.state(sid)?.asks[0], 'the question');
    assert.deepEqual([ask.kind, ask.tool, ask.diff.created], ['permission', 'Write', true]);
    assert.ok(!existsSync(join(work, 'note.txt')));
    assert.deepEqual([app.state(sid).mode, app.state(sid).effort], ['ask', 'low']);
    assert.notEqual(app.state(sid).pid, process.pid);
    assert.equal(app.engine.hub.sessions()[0].place, 'app');
    await app.session(sid, 'answer', { id: ask.id, value: { action: 'allow' } });
    await app.idle(sid);
    assert.equal(readFileSync(join(work, 'note.txt'), 'utf8'), 'one\n');
    assert.equal(app.items(sid, 'assistant').at(-1).text, 'Written.');
    assert.ok(app.state(sid).cost > 0);
    assert.equal(loadConfig(HOME).config.effort, 'low', 'what was chosen last is what the next one starts with');
  });

  test('!command: the output is shown while it comes, and reaches the agent with the next message', async () => {
    const { code } = await app.session(sid, 'shell', { command: 'echo out; exit 3' });
    assert.equal(code, 3);
    const it = await until(() => app.items(sid, 'tool').find((x) => x.title === 'Bash(echo out; exit 3)' && x.status === 'error'), 'the command');
    assert.deepEqual([it.preview.text, it.preview.exitCode], ['out', 3]);
    const n = app.items(sid, 'tool').length;
    await app.session(sid, 'mode', { mode: 'auto' });
    await app.session(sid, 'submit', { text: 'hello' });
    await app.idle(sid);
    await until(() => app.items(sid, 'assistant').at(-1)?.text === 'OK.', 'the answer');
    assert.equal(app.items(sid, 'tool').length, n, 'it is not shown twice');
    assert.equal(app.items(sid, 'user').at(-1).text, 'hello');
    assert.match(JSON.stringify(model.requests.at(-1).messages.at(-1)), /<bash-input>echo out; exit 3/);
  });

  test('a running command of the user can be stopped', async () => {
    const run = app.session(sid, 'shell', { command: 'sleep 30' });
    await until(() => app.state(sid).shell, 'the command to run');
    await app.session(sid, 'interrupt');
    assert.notEqual((await run).code, 0);
    await until(() => !app.state(sid).shell, 'its end');
  });

  test('back to an earlier message, together with the files', async () => {
    await app.session(sid, 'submit', { text: 'change it' });
    await until(() => app.items(sid, 'assistant').at(-1)?.text === 'Changed.', 'the change');
    await app.idle(sid);
    assert.equal(readFileSync(join(work, 'note.txt'), 'utf8'), 'two\n');
    const points = await app.session(sid, 'rewindPoints');
    assert.deepEqual(points.map((x) => [x.text, x.files]), [['write a note', 1], ['hello', 1], ['change it', 1]]);
    const said = app.items(sid, 'user').at(-1);
    assert.equal(said.mid, points.at(-1).id, 'a message in the window is a place to go back to');
    const r = await app.session(sid, 'rewind', { id: said.mid, code: true, conversation: true });
    assert.deepEqual([r.restored, r.prompt], [[join(work, 'note.txt')], 'change it']);
    assert.equal(readFileSync(join(work, 'note.txt'), 'utf8'), 'one\n');
    await until(() => app.items(sid, 'user').at(-1).text === 'hello', 'the shorter conversation');
    assert.ok(app.items(sid, 'tool').some((x) => x.title === 'Bash(echo out; exit 3)'), 'the user\'s command is a step also when the chat is read anew');
  });

  test('everything about it: context, cost, model; and the chat as a file', async () => {
    const i = await app.session(sid, 'info');
    assert.ok(i.context.limit > 0 && i.usage.output > 0 && i.priced && i.prompts >= 2);
    assert.equal(i.model.id, 'fast-1');
    const x = await app.session(sid, 'export');
    assert.match(x.text, /## User\n\nwrite a note/);
    assert.match(x.name, /\.md$/);
  });

  test('an agent at work outlives the engine, and is there again for the next one', async () => {
    await app.session(sid, 'submit', { text: 'wait for it' });
    await until(() => gates.has('wait'), 'the work');
    const second = new App();
    app.engine.stop();
    await second.engine.start();
    app = second;
    await app.show(sid);
    assert.equal(app.state(sid).busy, true);
    gates.get('wait')();
    await app.idle(sid);
    assert.equal(app.items(sid, 'assistant').at(-1).text, 'Working. Done.');
  });

  test('one that falls over says so, and its chat goes on in a new one', async () => {
    // A child of this engine.
    const { sid: mine } = await app.ask('open', { cwd: work, text: 'hello' });
    await app.show(mine);
    await app.idle(mine);
    const { chatId, pid } = app.state(mine);
    process.kill(pid, 'SIGKILL');
    const e = await until(() => app.log.find((m) => m.t === 'ended' && m.sid === mine), 'the news');
    assert.match(e.why, /SIGKILL/);
    await until(() => !app.engine.hub.sessions().some((s) => s.sid === mine), 'the list');
    const again = await app.ask('open', { chat: chatId, text: 'hello again' });
    await app.show(again.sid);
    await until(() => app.items(again.sid, 'user').length === 2, 'the message');
    assert.deepEqual(app.items(again.sid, 'user').map((x) => x.text), ['hello', 'hello again']);
    await app.ask('close', { sid: again.sid });
    const c = await until(() => app.log.find((m) => m.t === 'ended' && m.sid === again.sid), 'its end');
    assert.equal(c.why, undefined, 'closed on purpose: nothing to explain');
  });

  test('a session that cannot start says why', async () => {
    await assert.rejects(app.ask('open', { cwd: work, model: 'Nope/none' }), /Model "Nope\/none" is not configured/);
    saveGlobal({ model: 'Fake/fast' });
    await assert.rejects(app.ask('open', { cwd: '/does/not/exist' }), /There is no folder/);
  });

  test('without an app an idle session ends by itself', { skip: WIN }, async () => {
    const { startHosted } = await import('../build-test/window/session.js');
    const h = await startHosted({ version: 'test', cwd: work, attended: () => false, aloneMs: 200 });
    await Promise.race([h.ended, sleep(4000).then(() => assert.fail('it is still there'))]);
  });
});

// A session as a terminal has it, in this process.
const ui = { onEvent() {}, requestPermission: (_r, s) => new Promise((r) => s.addEventListener('abort', () => r({ action: 'deny' }), { once: true })), ask: async () => null, approvePlan: async () => ({ approved: false }) };

describe('one chat, one session, in the terminal or in the app', () => {
  test('one that rests and is not looked at becomes a saved chat; one that is shown or works stays', async () => {
    const app = new App({ restMs: 1500 });
    await app.engine.start();
    try {
      const open = async (text) => (await app.ask('open', { cwd: work, text })).sid;
      const shown = await app.show(await open('hello'));
      const works = await open('wait here');
      const rests = await open('hello again');
      await until(() => !app.engine.hub.sessions().some((s) => s.sid === rests), 'the resting one to end');
      const left = app.engine.hub.sessions().map((s) => s.sid);
      assert.ok(left.includes(shown) && left.includes(works), 'the others stay');
      assert.ok(!app.log.some((m) => m.t === 'ended' && m.sid === rests && m.why), 'nothing went wrong');
      gates.get('wait')?.();
      await app.ask('close', { sid: works });
      await app.ask('close', { sid: shown });
    } finally {
      app.engine.stop();
    }
  });

  test('begun in the terminal: the app shows that very session and writes into it', async () => {
    const t = await Session.create({ cwd: work, ui });
    await t.submit({ text: 'hello from the terminal', display: 'hello from the terminal', images: [] });
    const { sid } = await app.ask('open', { chat: t.meta.id, text: 'and from the window' });
    assert.equal(sid, t.live.id, 'no second one');
    await until(() => t.userPrompts().length === 2 && !t.busy, 'the message in the terminal');
    assert.equal(listLive().filter((r) => r.chatId === t.meta.id).length, 1);
    // Closed there, it goes on here with everything.
    const id = t.meta.id;
    await t.close();
    const again = await until(() => app.ask('open', { chat: id }).then((r) => r.sid !== t.live.id && r, () => null), 'the chat here');
    await app.show(again.sid);
    assert.deepEqual(app.items(again.sid, 'user').map((x) => x.text), ['hello from the terminal', 'and from the window']);
    // And back: the terminal takes it from the window, which rests.
    const back = await Session.create({ cwd: work, ui, resume: id });
    assert.equal(back.meta.id, id, 'the same chat and not a copy');
    assert.deepEqual(back.notices, []);
    assert.equal(back.userPrompts().length, 2);
    assert.equal(listLive().filter((r) => r.chatId === id).length, 1);
    await until(() => app.engine.hub.sidOfChat(id) === back.live.id, 'the window to know the new one');
    await back.close();
  });

  test('one that is at work in the window is not torn away', async () => {
    gates.delete('wait');
    const { sid } = await app.ask('open', { cwd: work, text: 'wait here' });
    await app.show(sid);
    await until(() => gates.has('wait'), 'the work');
    await assert.rejects(Session.create({ cwd: work, ui, resume: app.state(sid).chatId }), /at work in the coding app/);
    gates.get('wait')();
    await app.idle(sid);
    await app.ask('close', { sid });
  });

  test('a change of files made in the window is taken back in the terminal', async () => {
    rmSync(join(work, 'note.txt'), { force: true });
    const { sid } = await app.ask('open', { cwd: work, text: 'write it again' });
    await app.show(sid);
    await until(() => app.items(sid, 'assistant').at(-1)?.text === 'Written.', 'the file');
    await app.idle(sid);
    const t = await Session.create({ cwd: work, ui, resume: app.state(sid).chatId });
    const [point] = t.rewindPoints();
    assert.equal(point.files, 1);
    t.rewind(point.id, { code: true, conversation: true });
    assert.ok(!existsSync(join(work, 'note.txt')));
    await t.close();
  });

  test('a session of the terminal comes here when it is asked to', async () => {
    // In a process of its own, like a real one: it is stopped by a signal.
    const p = spawn(process.execPath, ['--input-type=module', '-e', `
      const { Session } = await import(${JSON.stringify(join(REPO, 'build-test/agent/session.js'))});
      const ui = { onEvent() {} };
      const s = await Session.create({ cwd: ${JSON.stringify(work)}, ui });
      await s.submit({ text: 'typed in a terminal', display: 'typed in a terminal', images: [] });
      process.on('SIGTERM', () => s.close().then(() => process.exit(0)));
      setInterval(() => {}, 1000);
      console.log(s.live.id);`], { stdio: ['ignore', 'pipe', 'inherit'] });
    const theirs = await new Promise((r) => p.stdout.on('data', (d) => r(String(d).trim())));
    await until(() => app.engine.hub.snapshot(theirs), 'the session in the list');
    const { sid } = await app.ask('here', { sid: theirs });
    assert.notEqual(sid, theirs);
    await app.show(sid);
    assert.deepEqual([app.items(sid, 'user').map((x) => x.text), app.engine.hub.sessions().find((s) => s.sid === sid).place], [['typed in a terminal'], 'app']);
    await app.ask('close', { sid });
  });

  test('saved chats: renamed, found, exported, deleted; and the list says when it changed', async () => {
    const [c] = (await app.ask('chats')).chats;
    const before = listChats().find((x) => x.id === c.id);
    writeFileSync(join(HOME, 'chats', c.id, 'meta.json'), JSON.stringify({ ...before, newer: 'kept' }));
    app.log.length = 0;
    await app.ask('rename', { chat: c.id, title: 'Кошки' });
    const now = JSON.parse(readFileSync(join(HOME, 'chats', c.id, 'meta.json'), 'utf8'));
    assert.deepEqual([now.title, now.titleLocked, now.updated, now.newer], ['Кошки', true, before.updated, 'kept']);
    await until(() => app.last('chats'), 'the news');
    assert.equal((await app.ask('chats', { q: 'кошки' })).chats[0].id, c.id);
    assert.match((await app.ask('export', { chat: c.id })).text, /^# Кошки/);
    await app.ask('delete', { chat: c.id });
    assert.equal(ChatStore.open(c.id), undefined);
    // One that is open in a window goes together with its session; one in a terminal stays.
    const { sid } = await app.ask('open', { cwd: work, text: 'hello' });
    await app.show(sid);
    await until(() => app.items(sid, 'assistant').length, 'the answer');
    await app.idle(sid);
    const { chatId } = app.state(sid);
    await app.ask('delete', { chat: chatId });
    assert.equal(ChatStore.open(chatId), undefined);
    const t = await Session.create({ cwd: work, ui });
    await t.submit({ text: 'hello', display: 'hello', images: [] });
    await until(() => app.engine.hub.sidOfChat(t.meta.id), 'the session');
    await assert.rejects(app.ask('delete', { chat: t.meta.id }), /open on the computer/);
    await t.close();
  });
});

describe('settings are the same file', () => {
  const raw = () => JSON.parse(readFileSync(join(HOME, 'settings.json'), 'utf8'));

  test('one value changes, the rest stays, also what is not known here', async () => {
    await app.ask('set', { path: 'compact.threshold', value: 80 });
    await app.ask('set', { path: 'webSearch.keys.serper', value: ' abc-1234567 ' });
    await app.ask('set', { path: 'voice.terms', value: ['Кошки'] });
    let s = raw();
    assert.deepEqual([s.compact, s.webSearch, s.future, s.ui.newer], [{ threshold: 80 }, { keys: { serper: 'abc-1234567' } }, { a: [1] }, true]);
    assert.equal(readSettings().webSearch.keys.serper.shown, 'abc-…4567');
    await app.ask('set', { path: 'webSearch.keys.serper', value: '' });
    assert.equal(raw().webSearch.keys, undefined);
    for (const [path, value] of [['mode', 'wild'], ['nothing.here', 1], ['compact.threshold', 1000], ['effort', null], ['__proto__.x', 1]]) assert.throws(() => changeSetting(path, value), undefined, path);
    if (!WIN) assert.equal(statSync(join(HOME, 'settings.json')).mode & 0o777, 0o600);
  });

  test('a change in the terminal is seen in the window, and one in the window by a session in the terminal', async () => {
    app.log.length = 0;
    saveGlobal({ mode: 'plan' });
    await until(() => app.last('settings')?.settings.mode === 'plan', 'the news');
    const t = await Session.create({ cwd: work, ui });
    await until(() => app.engine.hub.snapshot(t.live.id), 'the session');
    await app.ask('addProvider', { address: `${model.url}/`, name: 'Второй' });
    await app.ask('providerModels', { key: 'provider' });
    await app.ask('addModels', { key: 'provider', ids: ['smart-2', 'org/smart-2'] });
    await until(() => t.config.groups['Второй'], 'the terminal to know the new models');
    assert.deepEqual(Object.keys(t.config.groups['Второй'].models), ['smart-2', 'smart-2-2']);
    t.setModel('Второй/smart-2');
    await t.close();
    await app.ask('changeGroup', { name: 'Второй', rename: 'Second', remove: ['smart-2-2'] });
    assert.deepEqual(Object.keys(raw().groups), ['Fake', 'Second']);
    await app.ask('changeGroup', { name: 'Second', delete: true });
    await app.ask('removeProvider', { key: 'provider' });
    assert.deepEqual([Object.keys(raw().groups), Object.keys(raw().providers)], [['Fake'], ['fake']]);
    await app.ask('set', { path: 'mode', value: 'auto' });
  });

  test('MCP servers: added from a line, turned off, removed', async () => {
    assert.deepEqual(await app.ask('serverFrom', { line: 'npx -y @modelcontextprotocol/server-github' }), { name: 'github', address: false });
    await app.ask('addServer', { name: 'github', line: 'npx -y "a b"' });
    assert.deepEqual(raw().mcpServers.github, { command: 'npx', args: ['-y', 'a b'] });
    await app.ask('changeServer', { name: 'github', disabled: true });
    assert.equal(readSettings().mcp[0].disabled, true);
    assert.throws(() => changeServer('a b', { command: 'x' }), /letters/);
    await app.ask('changeServer', { name: 'github', remove: true });
    assert.deepEqual(raw().mcpServers, {});
  });

  test('the first start: a provider, its models, and one of them is the usual one', async () => {
    const keep = readFileSync(join(HOME, 'settings.json'), 'utf8');
    writeFileSync(join(HOME, 'settings.json'), '{}');
    assert.deepEqual(readSettings().models, []);
    const { key } = await app.ask('addProvider', { address: model.url, apiKey: 'k' });
    assert.equal(key, 'local');
    const { models } = await app.ask('providerModels', { key });
    assert.deepEqual(models.map((m) => m.id), ['fast-1', 'smart-2']);
    const { refs } = await app.ask('addModels', { key, ids: ['smart-2'] });
    assert.deepEqual([refs, loadConfig(work).config.model], [['local/smart-2'], 'local/smart-2']);
    // The terminal starts with it and has nothing to ask.
    const t = await Session.create({ cwd: work, ui });
    assert.equal(t.model.id, 'smart-2');
    await t.close();
    await assert.rejects(app.ask('addProvider', { address: 'example' }), /not an address/);
    writeFileSync(join(HOME, 'settings.json'), keep);
  });
});

describe('a folder', () => {
  test('files for @, what was written before, instructions, uncommitted changes', async () => {
    assert.ok((await app.ask('files', { cwd: work, q: 'read' })).includes('readme.md'));
    const h = await app.ask('history', { cwd: work });
    assert.ok(h.some((x) => x.text === 'write a note' && x.cwd === work));
    const f = await app.ask('instructions', { cwd: work });
    assert.ok(f.more.some((x) => x.path === join(work, 'AGENTS.md') && !x.exists));
    await app.ask('createInstructions', { path: join(work, 'AGENTS.md') });
    assert.ok(existsSync(join(work, 'AGENTS.md')));
    await assert.rejects(app.ask('createInstructions', { path: join(work, 'other.md') }), /instructions/);
    await assert.rejects(app.ask('diff', { cwd: work }), /git repository/);
    const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: work, stdio: 'ignore' });
    git('init', '-q');
    git('add', 'readme.md');
    git('commit', '-qm', 'x');
    writeFileSync(join(work, 'readme.md'), 'y\nz\n');
    writeFileSync(join(work, 'новый файл.txt'), '1');
    const d = await app.ask('diff', { cwd: work });
    assert.deepEqual(d.files.map((x) => [x.path, x.status, x.added, x.removed]), [['readme.md', 'changed', 2, 1]]);
    assert.match(d.files[0].diff, /^@@[\s\S]*\+z/);
    assert.ok(d.untracked.includes('новый файл.txt'));
  });

  test('the user\'s own commands in a message', () => {
    const t = `Look${'\n'}${shellText('ls', 'a\nb', 0)}`;
    assert.deepEqual(splitShells(t), { text: 'Look', shells: [{ command: 'ls', output: 'a\nb', code: 0 }] });
    assert.deepEqual(splitShells('plain'), { text: 'plain', shells: [] });
    assert.equal(splitShells(shellText('x', '', null)).shells[0].code, null);
  });
});

describe('phones', () => {
  test('a new session from a phone opens in the app when it runs, and in a terminal otherwise', { skip: process.platform !== 'darwin' && 'macOS only' }, async () => {
    const config = await remoteStore.newRemote({ site: 'https://coding.test.workers.dev/Zx81kQp0secretpath7Rw2/', relayKey: 'k'.repeat(64), ips: '*', name: 'Mac' });
    const windows = [];
    const host = new RemoteHost(config, { version: 't', uplink: () => ({ start() {}, stop() {}, send() {}, kick() {} }), openWindow: (...a) => (windows.push(a), { ok: false, how: 'no window in tests' }), app: (o, cwd) => openInApp({ cwd, args: ['--model', 'Fake/smart'], env: { CODING_SPAWN: o.spawn } }) });
    await host.start();
    try {
      assert.equal(runningApp(), null);
      await assert.rejects(host.handle({ }, 'open', { cwd: work }), /No terminal window/);
      assert.equal(windows.length, 1);
      const withDoor = new App({ door: true });
      await withDoor.engine.start();
      assert.equal(runningApp().pid, process.pid);
      const { sid } = await host.handle({}, 'open', { cwd: work });
      assert.equal(windows.length, 1, 'no terminal');
      assert.equal((await until(() => withDoor.last('opened'), 'the app to be told')).sid, sid);
      assert.equal(withDoor.engine.hub.record(sid).place, 'app');
      await withDoor.ask('close', { sid });
      withDoor.engine.stop();
      assert.equal(runningApp(), null, 'it says goodbye');
    } finally {
      host.stop();
    }
  });

  test('what is asked at the door is taken once, and nothing old', async () => {
    mkdirSync(join(HOME, 'mailbox', 'app'), { recursive: true });
    writeFileSync(join(HOME, 'mailbox', 'app', 'old.json'), JSON.stringify({ cwd: work, args: [], env: {} }));
    const got = [];
    const end = keepDoor('t', (r) => got.push(r));
    writeFileSync(join(HOME, 'mailbox', 'app', 'bad.json'), '{');
    if (process.platform === 'darwin') assert.equal(openInApp({ cwd: '/a', args: ['--resume', 'x'], env: { CODING_SPAWN: 't' } }), true);
    else writeFileSync(join(HOME, 'mailbox', 'app', 'new.json'), JSON.stringify({ cwd: '/a', args: ['--resume', 'x'], env: { CODING_SPAWN: 't' } }));
    await until(() => got.length, 'the request');
    await sleep(100);
    end();
    assert.deepEqual(got, [{ cwd: '/a', args: ['--resume', 'x'], env: { CODING_SPAWN: 't' } }]);
    assert.deepEqual(readdirSync(join(HOME, 'mailbox', 'app')), []);
  });

  test('link, devices, off and on, with the same files as the command', async () => {
    assert.deepEqual(await app.ask('remote'), { set: false });
    await assert.rejects(app.ask('remoteLink'), /not set up/);
    const calls = [];
    const a = new App({ service: { install: (argv) => { calls.push(argv); remoteStore.saveStatus({ pid: process.pid, version: 't', started: 1, connected: true, since: 2, phones: 0 }); }, remove: () => { calls.push('off'); remoteStore.clearStatus(); } } });
    const invite = Buffer.from(JSON.stringify(['https://coding.test.workers.dev/Zx81kQp0secretpath7Rw2/', 'k'.repeat(64), '1.2.3.4'])).toString('base64url');
    assert.match((await a.job('remoteJoin', { code: 'nonsense' })).error, /not a code/);
    assert.equal((await a.job('remoteJoin', { code: invite })).error, undefined);
    assert.deepEqual(calls[0].slice(-2), ['remote', 'run']);
    const r = await a.ask('remote');
    assert.deepEqual([r.set, r.on, r.connected, r.ips, r.devices], [true, true, true, '1.2.3.4', []]);
    assert.match((await a.ask('remoteLink')).url, /#p=/);
    assert.equal((await a.ask('remoteInvite')).code, invite);
    remoteStore.putDevice({ id: 'd'.repeat(22), name: 'iPhone app', key: 'k', credentialId: 'c', passkey: 'p', added: 1, seen: 1 });
    assert.deepEqual((await a.ask('remote')).devices.map((d) => d.name), ['iPhone app']);
    await a.ask('remoteRevoke', { id: 'd'.repeat(22) });
    await a.job('remoteOff');
    assert.deepEqual([(await a.ask('remote')).on, calls.at(-1)], [false, 'off']);
    assert.match((await a.ask('remoteLog'))[0].what, /Turned off/);
    a.engine.stop();
  });
});

describe('the installation', { skip: WIN }, () => {
  const place = mkdtempSync(join(tmpdir(), 'window-place-'));
  const program = (v) => `if (process.argv[2] === '--version') console.log('${v}'); else console.log('running ${v}');\n`;
  const bundle = (v) => {
    const d = join(place, `bundle-${v}`);
    mkdirSync(join(d, 'bin'), { recursive: true });
    writeFileSync(join(d, 'package.json'), '{"type":"module"}');
    writeFileSync(join(d, 'bin', 'coding.js'), program(v), { mode: 0o755 });
    return d;
  };
  before(() => Object.assign(process.env, { CODING_INSTALL_ROOT: join(place, 'share'), CODING_INSTALL_BIN: join(place, 'bin') }));
  after(() => {
    delete process.env.CODING_INSTALL_ROOT;
    delete process.env.CODING_INSTALL_BIN;
    rmSync(place, { recursive: true, force: true });
  });

  test('the app uses its own coding, or the installed one when that is newer', async () => {
    const root = join(place, 'share');
    await assert.rejects(standalone('test', bundle('0.3.0')), /not a release/);
    assert.deepEqual(newest('0.3.0', bundle('0.3.0')), { argv: [process.execPath, join(place, 'bundle-0.3.0', 'bin', 'coding.js')], version: '0.3.0' });
    // The app came first: the command and the background process get an installation that does not need the app.
    await standalone('0.3.0', bundle('0.3.0'));
    assert.equal(current(root), '0.3.0');
    assert.match(execFileSync(process.execPath, [launcherOf(root)], { encoding: 'utf8' }), /running 0\.3\.0/);
    // An update, or install.sh, brings a newer one; an older app leaves it alone and uses it.
    await standalone('0.3.1', bundle('0.3.1'));
    assert.equal(newest('0.3.0', bundle('0.3.0')).version, '0.3.1');
    await standalone('0.3.0', bundle('0.3.0'));
    assert.equal(current(root), '0.3.1');
  });

  test('the command `coding` is the one that install.sh makes', async () => {
    // Its folder is on the PATH, so that no profile of the user is changed.
    const had = process.env.PATH;
    process.env.PATH = `${join(place, 'bin')}:${had}`;
    try {
      const r = await addCommand('0.3.1');
      assert.equal(r.path, join(place, 'bin', 'coding'));
      assert.match(execFileSync(r.path, { encoding: 'utf8' }), /running 0\.3\.1/);
      assert.ok(!readFileSync(r.path, 'utf8').includes('.app/'));
    } finally {
      process.env.PATH = had;
    }
  });

  test('its own files are found from any of them', () => assert.equal(ownFolder(), REPO));
});

describe('what the shell knows', { skip: WIN }, () => {
  test('variables come from the login shell, whatever else its profile prints', async () => {
    const home = mkdtempSync(join(tmpdir(), 'window-shell-'));
    writeFileSync(join(home, '.profile'), 'echo Welcome!\nexport FROM_PROFILE="a b"\nexport PATH="/my/tools:$PATH"\n');
    const had = process.env.HOME;
    process.env.HOME = home;
    try {
      const env = await shellEnv('/bin/sh');
      assert.equal(env.FROM_PROFILE, 'a b');
      assert.match(env.PATH, /\/my\/tools/);
      assert.ok(!('CODING_LINES' in env) && !('PWD' in env));
    } finally {
      process.env.HOME = had;
    }
    assert.equal(readEnv('nothing'), null);
    assert.equal(await shellEnv('/does/not/exist'), null);
  });

  // Whoever keeps their chats elsewhere has said so in their profile, and only the shell reads that.
  for (const [how, profile] of [['in the profile', (h) => `export CODING_HOME="${h}/elsewhere"\n`], ['in a file that the profile reads', (h) => `. "${h}/more.sh"\n`]]) {
    test(`a CODING_HOME that is set ${how} is where the app looks, too`, async () => {
      const home = realpathSync(mkdtempSync(join(tmpdir(), 'window-home-')));
      writeFileSync(join(home, '.profile'), profile(home));
      writeFileSync(join(home, 'more.sh'), `export CODING_HOME="${home}/elsewhere"\n`);
      mkdirSync(join(home, 'elsewhere'));
      writeFileSync(join(home, 'elsewhere', 'settings.json'), JSON.stringify(model.settings()));
      const { CODING_HOME: _, CODING_KEEP_ENVIRONMENT: __, ...env } = process.env;
      const child = spawn(process.execPath, [join(REPO, 'build-test', 'main.js'), '--window-engine'], { stdio: ['pipe', 'pipe', 'ignore'], env: { ...env, HOME: home, SHELL: '/bin/sh', CODING_NO_UPDATE: '1', CODING_INSTALL_ROOT: join(home, 'share') } });
      const got = [];
      let rest = '';
      child.stdout.on('data', (d) => {
        const lines = (rest + d).split('\n');
        rest = lines.pop();
        for (const l of lines) got.push(JSON.parse(l));
      });
      try {
        const ready = await until(() => got.find((m) => m.t === 'ready' && m.settings.home === join(home, 'elsewhere')), 'the right home');
        assert.equal(ready.settings.model, 'Fake/fast');
        child.stdin.write(`${JSON.stringify({ t: 'req', id: 7, m: 'chats', p: {} })}\n`);
        assert.equal((await until(() => got.find((m) => m.t === 'res' && m.id === 7), 'an answer')).ok, true);
        if (how === 'in the profile') assert.equal(got.filter((m) => m.t === 'ready').length, 1, 'the wrong one is never shown');
        child.stdin.end();
        await until(() => child.exitCode !== null, 'the end of both');
      } finally {
        child.kill();
      }
    });
  }
});

test('every command of the terminal has its place in the window', { skip: !existsSync(join(REPO, 'mac', 'App')) }, () => {
  const known = readFileSync(join(REPO, 'mac', 'App', 'Core', 'Commands.swift'), 'utf8');
  const doc = readFileSync(join(REPO, 'docs', 'MACOS.md'), 'utf8');
  for (const c of builtinCommands()) assert.ok(new RegExp(`case ${c.name}\\b|"${c.name}"`).test(known) || doc.includes(`\`/${c.name}\``), `/${c.name} is neither in Commands.swift nor explained in docs/MACOS.md`);
});
