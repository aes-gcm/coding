// Computer use: screenshots in tool results (models without image input, old screenshots) and the
// computer-use server mode that follows the model.
// Run: node scripts/build-test.mjs && node --import ./test/setup.mjs --test test/computer.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

const { limitToolImages, KEEP_TOOL_IMAGES } = await import('../build-test/providers/base.js');
const { AnthropicProvider } = await import('../build-test/providers/anthropic.js');
const { ChatProvider } = await import('../build-test/providers/openai-chat.js');
const { ResponsesProvider } = await import('../build-test/providers/openai-responses.js');
const { resolveModel } = await import('../build-test/config/models.js');
const { defaultConfig, deepMerge } = await import('../build-test/config/config.js');
const { serversForModel, isViewTool, withView, viewOf, withComputerTips, explainRefusal, COMPUTER_TIPS } = await import('../build-test/agent/session.js');

const PNG = 'iVBORw0KGgo=';
/** A computer-use history: one observation per step, each answered with a screenshot. */
function history(steps) {
  const ms = [{ role: 'user', parts: [{ type: 'text', text: 'like my last video' }] }];
  for (let i = 0; i < steps; i++) {
    ms.push({ role: 'assistant', parts: [{ type: 'tool_call', id: `c${i}`, name: 'mcp__computer__computer', input: {} }] });
    ms.push({ role: 'user', parts: [{ type: 'tool_result', callId: `c${i}`, name: 'mcp__computer__computer', content: [{ type: 'text', text: `view ${i}` }, { type: 'image', mediaType: 'image/png', data: PNG }] }] });
  }
  return ms;
}
const images = (ms) => ms.flatMap((m) => m.parts).filter((p) => p.type === 'tool_result').flatMap((p) => p.content).filter((c) => c.type === 'image').length;

describe('screenshots in tool results', () => {
  test('a model without image input gets a note instead of every one', () => {
    const out = limitToolImages(history(4), false);
    assert.equal(images(out), 0);
    const texts = out.flatMap((m) => m.parts).filter((p) => p.type === 'tool_result').flatMap((p) => p.content.map((c) => c.text));
    assert.ok(texts.includes('view 3'), 'the text of the result stays');
    assert.equal(texts.filter((t) => /no image input/.test(t)).length, 4);
  });

  test('a model with image input keeps the latest ones, dropping older ones in batches', () => {
    assert.equal(KEEP_TOOL_IMAGES, 3);
    const kept = (n) => images(limitToolImages(history(n), true));
    assert.deepEqual([1, 3, 4, 5, 6, 7, 8, 9, 10].map(kept), [1, 3, 4, 5, 3, 4, 5, 3, 4]);
    // The newest screenshots are the ones kept.
    const out = limitToolImages(history(6), true);
    const last = out.at(-1).parts[0].content;
    assert.equal(last[1].type, 'image');
    assert.match(out[2].parts[0].content[1].text, /earlier screenshot removed/);
  });

  test('a history without screenshots is passed through as is', () => {
    const ms = [{ role: 'user', parts: [{ type: 'text', text: 'hi' }] }];
    assert.equal(limitToolImages(ms, false), ms);
    const h = history(2);
    assert.equal(limitToolImages(h, true), h);
  });

  const cfg = deepMerge(defaultConfig(), {
    providers: {
      a: { format: 'anthropic', baseUrl: 'https://a.example' },
      c: { format: 'chat', baseUrl: 'https://c.example/v1' },
      r: { format: 'responses', baseUrl: 'https://r.example/v1' },
    },
    groups: {
      A: { provider: 'a', models: { text: { id: 'text-1', vision: false }, eyes: { id: 'eyes-1', vision: true } } },
      C: { provider: 'c', models: { text: { id: 'text-1', vision: false } } },
      R: { provider: 'r', models: { text: { id: 'text-1', vision: false } } },
    },
  });
  const req = { system: 's', messages: history(2), tools: [], effort: 'high' };
  const bodies = {
    anthropic: () => new AnthropicProvider(resolveModel(cfg, 'A/text'), 'k', fetch).buildBody(req),
    chat: () => new ChatProvider(resolveModel(cfg, 'C/text'), 'k', fetch).buildBody(req),
    responses: () => new ResponsesProvider(resolveModel(cfg, 'R/text'), 'k', fetch).buildBody(req),
  };
  for (const [format, body] of Object.entries(bodies)) {
    test(`no image reaches a text-only model (${format} format)`, () => {
      const s = JSON.stringify(body());
      assert.ok(!s.includes(PNG), 'no image data in the request');
      assert.ok(!/attached below/.test(s), 'nothing claims an image is attached');
      assert.match(s, /no image input/);
    });
  }
  test('a model with image input still gets its screenshots', () => {
    const s = JSON.stringify(new AnthropicProvider(resolveModel(cfg, 'A/eyes'), 'k', fetch).buildBody(req));
    assert.equal(s.split(PNG).length - 1, 2);
  });
});

describe('computer-use server mode', () => {
  const cua = (args, backend = 'cua-driver') =>
    deepMerge(defaultConfig(), { computerUse: { backend }, mcpServers: { computer: { command: '/bin/cua-driver', args }, other: { command: 'x' } } });
  test('Cua Driver runs text-only for a model without image input, with screenshots otherwise', () => {
    assert.deepEqual(serversForModel(cua(['mcp']), { vision: false }).computer.args, ['mcp', '--text-only']);
    assert.deepEqual(serversForModel(cua(['mcp', '--text-only']), { vision: true }).computer.args, ['mcp']);
    const c = cua(['mcp']);
    assert.equal(serversForModel(c, { vision: true }), c.mcpServers, 'unchanged when it already fits');
    assert.deepEqual(serversForModel(c, { vision: false }).other, { command: 'x' }, 'other servers untouched');
  });
  test('other backends and hand-written servers are left alone', () => {
    for (const c of [cua(['mcp'], 'munim'), cua(['mcp', '--text-only'], 'cua-driver-text'), cua(['serve']), deepMerge(defaultConfig(), { computerUse: { backend: 'cua-driver' } })]) {
      assert.equal(serversForModel(c, { vision: !c.mcpServers.computer?.args?.includes('--text-only') }), c.mcpServers);
      assert.equal(serversForModel(c, { vision: false }).computer?.args?.join(' ') ?? '', c.mcpServers.computer?.args?.join(' ') ?? '');
    }
  });
});

describe('Cua screenshot-mode views', () => {
  // The schema shape of Cua Driver's packed `computer` tool (trimmed).
  const computer = { name: 'computer', inputSchema: { type: 'object', properties: { view: { type: 'integer' }, actions: { type: 'array' }, query: { type: 'string' } } } };
  test('only the computer tool with views is adapted', () => {
    assert.ok(isViewTool(computer));
    assert.ok(!isViewTool({ ...computer, name: 'apps' }));
    assert.ok(!isViewTool({ name: 'computer', inputSchema: { type: 'object', properties: { actions: {} } } }));
    assert.ok(!isViewTool({ name: 'computer' }));
  });
  test('a batch of actions without a view gets the latest one the model was shown', () => {
    const click = { actions: [{ click: { point: [933, 15] } }] };
    assert.deepEqual(withView(click, 2), { ...click, view: 2 });
    assert.deepEqual(withView({ ...click, view: 1 }, 2), { ...click, view: 1 }, 'a named view is kept (the driver refuses a stale one)');
    assert.deepEqual(withView({ query: 'Save' }, 2), { query: 'Save' }, 'observing needs no view');
    assert.deepEqual(withView({ actions: [] }, 2), { actions: [] });
    assert.deepEqual(withView(click, undefined), click, 'nothing seen yet');
  });
  test('the view number is read from the result text, the last one winning', () => {
    const r = (...texts) => ({ content: [...texts.map((text) => ({ type: 'text', text })), { type: 'image', mediaType: 'image/png', data: 'x' }] });
    assert.equal(viewOf(r('Windows in authorized app: {}', 'Current view 1 · window 94842. Check the outcome before claiming success.')), 1);
    assert.equal(viewOf(r('stale or missing view', 'Current view 12 · window 7. Plan stopped.')), 12);
    assert.equal(viewOf(r('Selected Firefox (pid 58109). Observe it with computer({}).')), undefined);
  });
});

describe('computer use in a session (fake Cua Driver)', async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { Session } = await import('../build-test/agent/session.js');
  writeFileSync(join(process.env.CODING_HOME, 'settings.json'), JSON.stringify({
    providers: { p: { format: 'chat', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k' } },
    groups: { G: { provider: 'p', models: { eyes: { id: 'eyes-1', vision: true }, blind: { id: 'blind-1', vision: false } } } },
    model: 'G/eyes',
    computerUse: { backend: 'cua-driver' },
    mcpServers: { computer: { command: 'cua-driver', args: ['mcp'] } },
  }));
  // Behaves like Cua Driver's screenshot-mode `computer` tool: every result names a new view, and a
  // batch of actions without the current view is refused.
  const started = [], restarted = [], received = [];
  let view = 0;
  const fake = {
    async start() {},
    tools: () => [{ server: 'computer', name: 'computer', qualifiedName: 'mcp__computer__computer', description: 'computer', inputSchema: { type: 'object', properties: { view: { type: 'integer' }, actions: { type: 'array' } } } }],
    async callTool(_n, args) {
      received.push(args);
      const ok = !args.actions || args.view === view;
      view++;
      return { content: [...(ok ? [] : [{ type: 'text', text: 'stale or missing view' }]), { type: 'text', text: `Current view ${view} · window 1.` }], isError: !ok };
    },
    instructions: () => [{ server: 'computer', text: 'Views are single-use.' }], status: () => [], async reconnect() {}, logFile: () => '', async close() {},
    async setServers(servers) { restarted.push(servers.computer.args); },
  };
  const s = await Session.create({ cwd: mkdtempSync(join(tmpdir(), 'cu-')), ui: { onEvent() {} }, live: false, mcpFactory: (config) => (started.push(config.mcpServers.computer.args), fake) });
  const tool = () => s.baseTools().find((t) => t.name === 'mcp__computer__computer');
  const signal = new AbortController().signal;

  test('a click without a view goes through with the view the model was shown', async () => {
    assert.deepEqual(started, [['mcp']], 'a model with image input gets the screenshot mode');
    await tool().run({}, { signal });
    const r = await tool().run({ actions: [{ click: { point: [933, 15] } }] }, { signal });
    assert.ok(!r.isError, JSON.stringify(r.content));
    assert.equal(received.at(-1).view, 1);
    // The tool list is rebuilt for every request; the latest view survives that.
    const r2 = await tool().run({ actions: [{ key: 'enter' }] }, { signal });
    assert.ok(!r2.isError);
    assert.equal(received.at(-1).view, 2);
  });
  test('the first request carries the server instructions and the computer-use tips', async () => {
    await new Promise((r) => setTimeout(r, 10));
    assert.match(s.agent.system, /## computer\nViews are single-use\.\n\nHow to act reliably:/);
  });
  test('switching to a model without image input restarts the driver text-only, and back', async () => {
    s.setModel('G/blind');
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(restarted.at(-1), ['mcp', '--text-only']);
    s.setModel('G/eyes');
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(restarted.at(-1), ['mcp']);
    const n = restarted.length;
    s.setModel('G/eyes');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(restarted.length, n, 'no restart when nothing changes');
  });
});

describe('computer-use guidance', () => {
  test('tips join the computer server instructions only while it runs', () => {
    const ins = [{ server: 'docs', text: 'Search first.' }, { server: 'computer', text: 'Views are single-use.\n' }];
    assert.equal(withComputerTips(ins, false), ins);
    const out = withComputerTips(ins, true);
    assert.equal(out[0], ins[0]);
    assert.equal(out[1].text, `Views are single-use.\n\n${COMPUTER_TIPS}`);
    assert.deepEqual(withComputerTips([], true), [{ server: 'computer', text: COMPUTER_TIPS }], 'a server without instructions still gets the tips');
  });
  test('a pixel click refused because the screen changed says what to do instead', () => {
    const refused = { isError: true, content: [{ type: 'text', text: '0 of 1 steps returned OK, 1 unattempted. No actions sent.' }, { type: 'text', text: 'Stopped before action 1: pixels changed.' }] };
    const r = explainRefusal(refused);
    assert.match(r.content.at(-1).text, /row or name/);
    const ok = { content: [{ type: 'text', text: 'Action 1: click ok' }] };
    assert.equal(explainRefusal(ok), ok);
    const other = { isError: true, content: [{ type: 'text', text: 'stale or missing view' }] };
    assert.equal(explainRefusal(other), other);
  });
});
