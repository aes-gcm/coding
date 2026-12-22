// McpManager against real fixture servers: stdio (McpServer and low-level Server), Streamable HTTP and legacy SSE.
// Run: node scripts/build-test.mjs src/mcp/manager.ts && node --test test/mcp.test.mjs
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { getEventListeners } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
// Logs go to $CODING_HOME/logs; paths are fixed when the module loads, so set it first.
const home = mkdtempSync(join(tmpdir(), 'coding-mcp-test-'));
process.env.CODING_HOME = home;
const MANAGER = join(root, 'build-test', 'mcp', 'manager.js');
const { McpManager, qualifyToolName, ToolNameRegistry, normalizeInputSchema, expandVars } = await import(pathToFileURL(MANAGER).href);
const { startHttpFixture } = await import('./fixtures/mcp-http.mjs');

const BASIC = join(here, 'fixtures', 'mcp-basic.mjs');
const LOW = join(here, 'fixtures', 'mcp-lowlevel.mjs');
const CRASH = join(here, 'fixtures', 'mcp-crash.mjs');
const LONG_NAME = 'a_really_long_tool_name_that_goes_on_and_on_well_past_the_sixty_four_char_limit';
const PNG_PREFIX = 'iVBORw0KGgo';

const stdio = (file, ...args) => ({ command: process.execPath, args: [file, ...args] });
const text = (res) => res.content.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
const statusOf = (mgr, name) => mgr.status().find((s) => s.name === name);
const json = async (p) => JSON.parse(text(await p));

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

async function waitUntil(pred, ms, what) {
  const end = Date.now() + ms;
  while (!(await pred())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

after(() => rmSync(home, { recursive: true, force: true }));

describe('tool names', () => {
  test('sanitized to [A-Za-z0-9_-] with the mcp__server__tool shape', () => {
    assert.equal(qualifyToolName('github', 'create_issue'), 'mcp__github__create_issue');
    assert.equal(qualifyToolName('my server', 'do.it/now!'), 'mcp__my_server__do_it_now_');
    assert.equal(qualifyToolName('cua-driver', 'left-click'), 'mcp__cua-driver__left-click');
  });

  test('long names are cut to 64 with a hash, keeping the server prefix', () => {
    const a = qualifyToolName('munim-computer-use', 'x'.repeat(80) + 'a');
    const b = qualifyToolName('munim-computer-use', 'x'.repeat(80) + 'b');
    for (const n of [a, b]) {
      assert.equal(n.length, 64);
      assert.match(n, /^mcp__munim-computer-use__x+_[0-9a-f]{6}$/);
    }
    assert.notEqual(a, b);
    const huge = qualifyToolName('s'.repeat(100), 't.'.repeat(100));
    assert.ok(huge.length <= 64);
    assert.match(huge, /^[A-Za-z0-9_-]+$/);
  });

  test('registry: collisions get numeric suffixes, names are stable and map back', () => {
    const r = new ToolNameRegistry();
    assert.deepEqual([r.assign('a.b', 'run'), r.assign('a_b', 'run'), r.assign('a b', 'run')], ['mcp__a_b__run', 'mcp__a_b__run_2', 'mcp__a_b__run_3']);
    assert.equal(r.assign('a_b', 'run'), 'mcp__a_b__run_2');
    assert.equal(r.assign('a.b', 'run'), 'mcp__a_b__run');
    assert.deepEqual(r.lookup('mcp__a_b__run_2'), { server: 'a_b', tool: 'run' });
    assert.equal(r.lookup('mcp__nope__x'), undefined);
    // A suffix on a name that is already 64 long still fits.
    const n1 = r.assign('srv', 'a.' + 'z'.repeat(52));
    const n2 = r.assign('srv', 'a_' + 'z'.repeat(52));
    assert.equal(n1.length, 64);
    assert.equal(n2.length, 64);
    assert.ok(n2.endsWith('_2'));
    assert.notEqual(n1, n2);
  });
});

describe('input schemas', () => {
  test('always an object schema with properties', () => {
    assert.deepEqual(normalizeInputSchema(undefined, '').schema, { type: 'object', properties: {} });
    assert.deepEqual(normalizeInputSchema({ properties: { a: { type: 'string' } } }, '').schema, { properties: { a: { type: 'string' } }, type: 'object' });
    assert.deepEqual(normalizeInputSchema({ type: 'object' }, 'd'), { schema: { type: 'object', properties: {} }, description: 'd' });
  });

  test('top-level oneOf (discriminated union) is flattened', () => {
    const { schema, description } = normalizeInputSchema(
      {
        oneOf: [
          { type: 'object', properties: { action: { const: 'click' }, x: { type: 'number' } }, required: ['action', 'x'] },
          { type: 'object', properties: { action: { const: 'type' }, text: { type: 'string' } }, required: ['action', 'text'] },
        ],
      },
      'Act.',
    );
    assert.equal(schema.oneOf, undefined);
    assert.equal(schema.type, 'object');
    assert.deepEqual(Object.keys(schema.properties).sort(), ['action', 'text', 'x']);
    assert.deepEqual(schema.properties.action, { enum: ['click', 'type'], type: 'string' });
    assert.deepEqual(schema.required, ['action']);
    assert.equal(description, 'Act.\n\nArguments must match exactly one of these forms:\n1. action="click"; required: action, x\n2. action="type"; required: action, text');
  });

  test('allOf requirements all apply; anyOf variants may be $refs', () => {
    const all = normalizeInputSchema({ allOf: [{ properties: { a: { type: 'string' } }, required: ['a'] }, { properties: { b: { type: 'number' } }, required: ['b'] }] }, '');
    assert.equal(all.schema.allOf, undefined);
    assert.deepEqual(all.schema.required, ['a', 'b']);
    assert.equal(all.description, '');
    const any = normalizeInputSchema(
      {
        $defs: { A: { properties: { p: { type: 'string' } }, required: ['p', 'q'] }, B: { properties: { q: { type: 'string' } }, required: ['q'] } },
        anyOf: [{ $ref: '#/$defs/A' }, { $ref: '#/$defs/B' }],
      },
      '',
    );
    assert.equal(any.schema.anyOf, undefined);
    assert.deepEqual(Object.keys(any.schema.properties).sort(), ['p', 'q']);
    assert.deepEqual(any.schema.required, ['q']);
    assert.ok(any.schema.$defs, 'definitions stay for nested references');
    assert.match(any.description, /^Arguments must match at least one of these forms:\n1\. required: p, q\n2\. required: q$/);
  });

  test('conflicting property definitions become a property-level anyOf; a root $ref is inlined', () => {
    const { schema } = normalizeInputSchema({ oneOf: [{ properties: { v: { type: 'string' } } }, { properties: { v: { type: 'number' } } }] }, '');
    assert.deepEqual(schema.properties.v, { anyOf: [{ type: 'string' }, { type: 'number' }] });
    assert.equal(schema.required, undefined);
    const inlined = normalizeInputSchema({ $ref: '#/definitions/Args', definitions: { Args: { type: 'object', properties: { n: { type: 'integer' } }, required: ['n'] } } }, '').schema;
    assert.equal(inlined.$ref, undefined);
    assert.equal(inlined.type, 'object');
    assert.deepEqual(inlined.required, ['n']);
  });

  test('the root definition of a property wins over variant definitions', () => {
    const { schema } = normalizeInputSchema(
      {
        type: 'object',
        properties: { mode: { type: 'string', description: 'Mode' } },
        required: ['mode'],
        oneOf: [{ properties: { mode: { const: 'a' }, x: { type: 'number' } } }, { properties: { mode: { const: 'b' } } }],
      },
      '',
    );
    assert.deepEqual(schema.properties.mode, { type: 'string', description: 'Mode', enum: ['a', 'b'] });
    assert.deepEqual(schema.required, ['mode']);
  });
});

test('expandVars: ${VAR}, ${VAR:-default}, $VAR; unset is empty', () => {
  const env = { A: 'x', EMPTY: '' };
  assert.equal(expandVars('${A}/$A/${B}/${B:-def}/${EMPTY:-d2}/$1/$/a$', env), 'x/x//def/d2/$1/$/a$');
});

describe('stdio server', () => {
  let mgr;
  let changes = 0;
  before(async () => {
    process.env.MCP_TEST_ARG = 'from-env';
    process.env.MCP_TEST_SECRET = 's3cret';
    mgr = new McpManager(
      {
        basic: {
          command: process.execPath,
          args: [BASIC, '--arg=${MCP_TEST_ARG}', '--stdout-noise'],
          env: { FROM_SECRET: 'env:MCP_TEST_SECRET', EXPANDED: '${MCP_TEST_ARG}-x', MISSING: 'env:MCP_TEST_UNSET_VAR' },
          cwd: here,
        },
      },
      { cwd: root, onChange: () => changes++ },
    );
    assert.equal(statusOf(mgr, 'basic').state, 'connecting');
    await mgr.start();
  });
  after(() => mgr.close());

  test('connects and reports status', () => {
    const s = statusOf(mgr, 'basic');
    assert.equal(s.state, 'connected', s.error);
    assert.equal(s.transport, 'stdio');
    assert.deepEqual(s.serverInfo, { name: 'basic-fixture', version: '1.2.3' });
    assert.equal(s.instructions, 'Use echo to test things.');
    assert.equal(s.toolCount, mgr.tools().length);
    assert.equal(s.error, undefined);
    assert.deepEqual(mgr.instructions(), [{ server: 'basic', text: 'Use echo to test things.' }]);
    assert.ok(changes >= 2, 'onChange for connecting and connected');
  });

  test('lists tools with qualified names, schemas and annotations', () => {
    const tools = mgr.tools();
    assert.deepEqual(tools.slice(0, 3).map((t) => t.qualifiedName), ['mcp__basic__echo', 'mcp__basic__screenshot', 'mcp__basic__big_image']);
    const echo = tools.find((t) => t.name === 'echo');
    assert.equal(echo.server, 'basic');
    assert.equal(echo.description, 'Echo the text back');
    assert.equal(echo.inputSchema.type, 'object');
    assert.deepEqual(echo.inputSchema.required, ['text']);
    assert.equal(echo.readOnly, true);
    assert.equal(echo.destructive, false);
    const fail = tools.find((t) => t.name === 'fail');
    assert.equal(fail.readOnly, false);
    assert.equal(fail.destructive, true);
    assert.deepEqual(tools.find((t) => t.name === 'pids').inputSchema, { type: 'object', properties: {} });
    assert.ok(mgr.hasTool('mcp__basic__echo'));
    assert.ok(!mgr.hasTool('mcp__basic__nope'));
  });

  test('calls a tool', async () => {
    assert.deepEqual(await mgr.callTool('mcp__basic__echo', { text: 'hi' }), { content: [{ type: 'text', text: 'echo: hi' }], isError: false });
  });

  test('image content becomes an ImagePart', async () => {
    const res = await mgr.callTool('mcp__basic__screenshot', {});
    assert.equal(res.isError, false);
    assert.deepEqual(res.content[0], { type: 'text', text: 'here it is' });
    assert.equal(res.content[1].type, 'image');
    assert.equal(res.content[1].mediaType, 'image/png');
    assert.ok(res.content[1].data.startsWith(PNG_PREFIX));
  });

  test('a multi-MB result (one long line) arrives intact and quickly', async () => {
    const t0 = Date.now();
    const res = await mgr.callTool('mcp__basic__big_image', { mb: 12 });
    const img = res.content[0];
    assert.equal(img.type, 'image');
    assert.equal(img.mediaType, 'image/png');
    assert.equal(Buffer.from(img.data, 'base64').length, 12 * 1024 * 1024);
    assert.ok(Date.now() - t0 < 5000, `took ${Date.now() - t0}ms`);
  });

  test('tool errors come back as results, not exceptions', async () => {
    assert.deepEqual(await mgr.callTool('mcp__basic__fail', {}), { content: [{ type: 'text', text: 'it broke' }], isError: true });
    const thrown = await mgr.callTool('mcp__basic__throws', {});
    assert.equal(thrown.isError, true);
    assert.match(text(thrown), /kaboom/);
    const invalid = await mgr.callTool('mcp__basic__echo', { text: 42 });
    assert.equal(invalid.isError, true);
    assert.match(text(invalid), /validation/i);
    const unknown = await mgr.callTool('mcp__basic__nope', {});
    assert.deepEqual(unknown, { content: [{ type: 'text', text: 'Unknown MCP tool: mcp__basic__nope' }], isError: true });
  });

  test('env (process.env + config, ${VAR}, env:NAME), args and cwd reach the server', async () => {
    const out = await json(mgr.callTool('mcp__basic__env', { name: 'FROM_SECRET' }));
    assert.equal(out.value, 's3cret');
    assert.deepEqual(out.argv, ['--arg=from-env', '--stdout-noise']);
    assert.equal(out.cwd, here);
    assert.equal((await json(mgr.callTool('mcp__basic__env', { name: 'EXPANDED' }))).value, 'from-env-x');
    assert.equal((await json(mgr.callTool('mcp__basic__env', { name: 'MISSING' }))).value, null);
    assert.equal((await json(mgr.callTool('mcp__basic__env', { name: 'MCP_TEST_SECRET' }))).value, 's3cret', 'full process.env is inherited');
  });

  test('many calls in parallel', async () => {
    const results = await Promise.all(Array.from({ length: 40 }, (_, i) => mgr.callTool('mcp__basic__echo', { text: `n${i}` })));
    results.forEach((r, i) => assert.equal(text(r), `echo: n${i}`));
  });

  test('abort rejects, cancels on the server, and leaves no listeners on a reused signal', async () => {
    const ac = new AbortController();
    // One long-lived signal (an agent turn) across many calls must not accumulate abort listeners.
    for (let i = 0; i < 15; i++) await mgr.callTool('mcp__basic__echo', { text: 'x' }, { signal: ac.signal });
    assert.equal(getEventListeners(ac.signal, 'abort').length, 0);
    const before = (await json(mgr.callTool('mcp__basic__stats', {}))).cancelled;
    const pending = mgr.callTool('mcp__basic__slow', { ms: 10_000 }, { signal: ac.signal });
    setTimeout(() => ac.abort(), 100);
    await assert.rejects(pending, (err) => err.name === 'AbortError');
    await waitUntil(async () => (await json(mgr.callTool('mcp__basic__stats', {}))).cancelled === before + 1, 3000, 'server-side cancellation');
    await assert.rejects(mgr.callTool('mcp__basic__echo', { text: 'x' }, { signal: ac.signal }), (err) => err.name === 'AbortError');
    assert.equal(getEventListeners(ac.signal, 'abort').length, 0);
    assert.equal(statusOf(mgr, 'basic').state, 'connected');
  });

  test('a call timeout is an error result and the server stays usable', async () => {
    const t0 = Date.now();
    const res = await mgr.callTool('mcp__basic__slow', { ms: 5000 }, { timeoutMs: 200 });
    assert.equal(res.isError, true);
    assert.equal(text(res), "MCP tool 'slow' on server 'basic' timed out after 200ms.");
    assert.ok(Date.now() - t0 < 2000);
    assert.equal(text(await mgr.callTool('mcp__basic__echo', { text: 'alive' })), 'echo: alive');
  });

  test('tools/list_changed refreshes the tools and calls onChange', async () => {
    const before = changes;
    assert.ok(!mgr.hasTool('mcp__basic__dyn'));
    await mgr.callTool('mcp__basic__add_tool', { name: 'dyn' });
    await waitUntil(() => mgr.hasTool('mcp__basic__dyn'), 3000, 'the new tool');
    // It is told a moment later, once for several changes.
    await waitUntil(() => changes > before, 3000, 'onChange');
    assert.equal(mgr.tools().at(-1).qualifiedName, 'mcp__basic__dyn');
    assert.equal(text(await mgr.callTool('mcp__basic__dyn', {})), 'dyn works');
  });

  test('prompts', async () => {
    assert.deepEqual(await mgr.listPrompts(), [
      { server: 'basic', name: 'greet', description: 'Greet someone', arguments: [{ name: 'name', required: true, description: 'Who to greet' }] },
    ]);
    assert.equal(await mgr.getPrompt('basic', 'greet', { name: 'Ada' }), 'Hello, Ada!\n\nNice to meet you.');
    await assert.rejects(mgr.getPrompt('basic', 'nope', {}), /MCP prompt 'nope' on server 'basic' failed/);
    await assert.rejects(mgr.getPrompt('ghost', 'greet', {}), /Unknown MCP server/);
  });

  test('stderr and stray stdout lines go to the server log', async () => {
    assert.equal(mgr.logFile('basic'), join(home, 'logs', 'mcp-basic.log'));
    await waitUntil(() => /ignored non-JSON-RPC stdout line: this is not JSON-RPC/.test(readFileSync(mgr.logFile('basic'), 'utf8')), 2000, 'log lines');
    assert.match(readFileSync(mgr.logFile('basic'), 'utf8'), /basic fixture starting/);
  });

  test('the log rotates at 5 MB while the server keeps writing', async () => {
    const log = mgr.logFile('basic');
    assert.equal(text(await mgr.callTool('mcp__basic__stderr', { kb: 6 * 1024 })), 'written');
    await waitUntil(() => existsSync(`${log}.1`) && statSync(`${log}.1`).size > 5 * 1024 * 1024, 5000, 'the rotated log');
    await waitUntil(() => existsSync(log) && statSync(log).size > 0, 5000, 'the new log');
    assert.ok(statSync(log).size < 2 * 1024 * 1024, `new log is ${statSync(log).size} bytes`);
  });
});

describe('crash and automatic restart', () => {
  test('a crash keeps the tools listed, reaps the process group, and the next call restarts the server once', async () => {
    let changes = 0;
    const mgr = new McpManager({ crashy: stdio(BASIC, '--child') }, { cwd: root, onChange: () => changes++ });
    try {
      await mgr.start();
      const { pid, child } = await json(mgr.callTool('mcp__crashy__pids', {}));
      assert.ok(alive(pid) && alive(child));
      const before = changes;
      const res = await mgr.callTool('mcp__crashy__crash', {});
      assert.equal(res.isError, true);
      assert.equal(
        text(res),
        `MCP server 'crashy' stopped during the call: server process exited with code 3 (stderr: basic fixture starting (pid ${pid}) | crashing on purpose). ` +
          'It will be restarted automatically on the next call to one of its tools.',
      );
      const s = statusOf(mgr, 'crashy');
      assert.equal(s.state, 'failed');
      assert.match(s.error, /^Server process exited with code 3 \(stderr: .*crashing on purpose\)\. It will be restarted on the next tool call\.$/);
      assert.ok(changes > before);
      assert.ok(mgr.hasTool('mcp__crashy__echo'), 'tools stay listed until the restart attempt');
      assert.ok(s.toolCount > 0);
      await waitUntil(() => !alive(child) && !alive(pid), 5000, 'the orphaned grandchild to be killed');
      const again = await mgr.callTool('mcp__crashy__echo', { text: 'back' });
      assert.equal(again.isError, false);
      assert.match(again.content[0].text, /^\[MCP server 'crashy' was restarted automatically after it stopped: server process exited with code 3 .*State from before the restart is gone\.\]$/);
      assert.deepEqual(again.content[1], { type: 'text', text: 'echo: back' });
      assert.equal(statusOf(mgr, 'crashy').state, 'connected');
      assert.deepEqual((await mgr.callTool('mcp__crashy__echo', { text: 'x' })).content, [{ type: 'text', text: 'echo: x' }]);
    } finally {
      await mgr.close();
    }
  });

  test('when the automatic restart fails the tools are withdrawn; reconnect() recovers', async () => {
    const marker = join(home, 'started-once');
    const mgr = new McpManager({ once: stdio(BASIC, `--fail-if-exists=${marker}`) }, { cwd: root });
    try {
      await mgr.start();
      assert.equal(statusOf(mgr, 'once').state, 'connected');
      assert.equal((await mgr.callTool('mcp__once__crash', {})).isError, true);
      const res = await mgr.callTool('mcp__once__echo', { text: 'x' });
      assert.equal(res.isError, true);
      assert.match(text(res), /^MCP server 'once' stopped and an automatic restart failed: Server exited during startup \(exit code 2\)\nrefusing to start twice\n\(log: .*\)\. The user can check it with \/mcp\.$/);
      const s = statusOf(mgr, 'once');
      assert.equal(s.state, 'failed');
      assert.equal(s.toolCount, 0);
      assert.ok(!mgr.hasTool('mcp__once__echo'));
      assert.deepEqual(mgr.tools(), []);
      assert.match(text(await mgr.callTool('mcp__once__echo', { text: 'x' })), /^MCP server 'once' is not connected: Server exited during startup/);
      rmSync(marker);
      await mgr.reconnect('once');
      assert.equal(statusOf(mgr, 'once').state, 'connected');
      assert.equal(text(await mgr.callTool('mcp__once__echo', { text: 'y' })), 'echo: y');
    } finally {
      await mgr.close();
    }
  });
});

describe('startup failures and timeouts', () => {
  test('a server that exits at startup fails with its stderr and the log path', async () => {
    const mgr = new McpManager({ broken: stdio(CRASH) }, { cwd: root });
    try {
      await mgr.start();
      const s = statusOf(mgr, 'broken');
      assert.equal(s.state, 'failed');
      assert.equal(s.error, `Server exited during startup (exit code 1)\nboom: MISSING_API_KEY is not set\n(log: ${join(home, 'logs', 'mcp-broken.log')})`);
      assert.deepEqual(mgr.tools(), []);
      assert.equal((await mgr.callTool('mcp__broken__anything', {})).isError, true);
      await waitUntil(() => readFileSync(mgr.logFile('broken'), 'utf8').includes('MISSING_API_KEY'), 2000, 'stderr in the log');
    } finally {
      await mgr.close();
    }
  });

  test('missing command, missing cwd, unknown transport, disabled', async () => {
    const mgr = new McpManager(
      {
        nocmd: { command: 'definitely-not-a-command-xyz' },
        badcwd: { command: process.execPath, args: [BASIC], cwd: '/definitely/not/here' },
        weird: { type: 'ws', url: 'ws://localhost:1' },
        off: { command: process.execPath, args: [BASIC], disabled: true },
      },
      { cwd: root },
    );
    try {
      await mgr.start();
      assert.match(statusOf(mgr, 'nocmd').error, /^Command not found: definitely-not-a-command-xyz/);
      // resolve(): on Windows the same folder is C:\definitely\not\here.
      assert.ok(statusOf(mgr, 'badcwd').error.startsWith(`Working directory does not exist: ${resolve('/definitely/not/here')}`), statusOf(mgr, 'badcwd').error);
      assert.match(statusOf(mgr, 'weird').error, /^Unsupported transport type 'ws'/);
      assert.deepEqual(statusOf(mgr, 'off'), { name: 'off', state: 'disabled', toolCount: 0, transport: 'stdio' });
      assert.match(text(await mgr.callTool('mcp__off__echo', {})), /Unknown MCP tool/);
      await mgr.reconnect('off');
      assert.equal(statusOf(mgr, 'off').state, 'disabled');
    } finally {
      await mgr.close();
    }
  });

  test('start() returns at its timeout; slow servers connect in the background and call onChange', async () => {
    let changes = 0;
    const mgr = new McpManager({ slow: stdio(BASIC, '--slow-start=1500') }, { cwd: root, onChange: () => changes++ });
    try {
      const t0 = Date.now();
      await mgr.start({ timeoutMs: 200 });
      assert.ok(Date.now() - t0 < 1000);
      assert.equal(statusOf(mgr, 'slow').state, 'connecting');
      assert.deepEqual(mgr.tools(), []);
      const seen = changes;
      await waitUntil(() => statusOf(mgr, 'slow').state === 'connected', 10_000, 'the background connection');
      assert.ok(changes > seen);
      assert.ok(mgr.hasTool('mcp__slow__echo'));
    } finally {
      await mgr.close();
    }
  });

  test('a call made while its server is reconnecting waits for the connection', async () => {
    const mgr = new McpManager({ late: stdio(BASIC, '--slow-start=600') }, { cwd: root });
    try {
      await mgr.start();
      assert.equal(statusOf(mgr, 'late').state, 'connected');
      const reconnecting = mgr.reconnect('late');
      assert.equal(statusOf(mgr, 'late').state, 'connecting');
      assert.ok(!mgr.hasTool('mcp__late__echo'));
      const t0 = Date.now();
      assert.equal(text(await mgr.callTool('mcp__late__echo', { text: 'patience' })), 'echo: patience');
      assert.ok(Date.now() - t0 >= 400, 'waited for the slow start');
      await reconnecting;
      assert.equal(statusOf(mgr, 'late').state, 'connected');
    } finally {
      await mgr.close();
    }
  });

  test('the connection timeout kills the server', async () => {
    const mgr = new McpManager({ hang: { ...stdio(BASIC, '--slow-start=20000'), timeoutMs: 400 } }, { cwd: root });
    try {
      const t0 = Date.now();
      await mgr.start();
      assert.ok(Date.now() - t0 < 5000);
      const s = statusOf(mgr, 'hang');
      assert.equal(s.state, 'failed');
      assert.match(s.error, /^Timed out after 400ms waiting for the server to start\nbasic fixture starting/);
      const pid = Number(/basic fixture starting \(pid (\d+)\)/.exec(s.error)?.[1]);
      assert.ok(pid > 0);
      await waitUntil(() => !alive(pid), 3000, 'the server to be killed');
    } finally {
      await mgr.close();
    }
  });
});

describe('low-level server', () => {
  let mgr;
  before(async () => {
    mgr = new McpManager({ low: stdio(LOW) }, { cwd: root });
    await mgr.start();
  });
  after(() => mgr.close());

  test('paginated tools/list, odd names, schemas without a type', () => {
    const tools = mgr.tools();
    assert.deepEqual(tools.map((t) => t.name), ['pick', 'my.tool name!', LONG_NAME, 'no_type', 'mix', 'structured', 'rpc_error']);
    assert.equal(tools.find((t) => t.name === 'my.tool name!').qualifiedName, 'mcp__low__my_tool_name_');
    const long = tools.find((t) => t.name === LONG_NAME).qualifiedName;
    assert.equal(long.length, 64);
    assert.match(long, /^mcp__low__a_really_long_tool_name.*_[0-9a-f]{6}$/);
    for (const t of tools) {
      assert.match(t.qualifiedName, /^[A-Za-z0-9_-]{1,64}$/);
      assert.equal(t.inputSchema.type, 'object');
      assert.equal(typeof t.inputSchema.properties, 'object');
    }
    assert.deepEqual(tools.find((t) => t.name === 'no_type').inputSchema, { properties: { a: { type: 'string' } }, type: 'object' });
    const mix = tools.find((t) => t.name === 'mix');
    assert.equal(mix.readOnly, true);
    assert.equal(mix.destructive, false, 'destructiveHint is meaningless for read-only tools');
  });

  test('a top-level oneOf is flattened and the original name and arguments are passed through', async () => {
    const pick = mgr.tools().find((t) => t.name === 'pick');
    for (const k of ['oneOf', 'anyOf', 'allOf']) assert.equal(pick.inputSchema[k], undefined);
    assert.deepEqual(pick.inputSchema.properties, {
      verbose: { type: 'boolean' },
      action: { enum: ['click', 'type'], type: 'string' },
      x: { type: 'number' },
      y: { type: 'number' },
      text: { type: 'string' },
    });
    assert.deepEqual(pick.inputSchema.required, ['action']);
    assert.equal(pick.description, 'Do one action.\n\nArguments must match exactly one of these forms:\n1. Click; action="click"; required: action, x, y\n2. action="type"; required: action, text');
    assert.deepEqual(await json(mgr.callTool(pick.qualifiedName, { action: 'type', text: 'hi' })), { action: 'type', text: 'hi' });
    assert.equal(text(await mgr.callTool('mcp__low__my_tool_name_', {})), "MCP server 'low' rejected the call to 'my.tool name!' (method not found): no tool my.tool name!");
  });

  test('every content type converts', async () => {
    const res = await mgr.callTool('mcp__low__mix', {});
    assert.equal(res.isError, false);
    assert.equal(res.content.length, 7);
    const [t, jpeg, audio, resText, resImg, resPdf, link] = res.content;
    assert.deepEqual(t, { type: 'text', text: 'mixed' });
    assert.equal(jpeg.type, 'image');
    assert.equal(jpeg.mediaType, 'image/jpeg', 'the bytes win over a wrong declared type');
    assert.equal(audio.text, '[audio omitted (audio/wav, 1 KB): audio output is not supported]');
    assert.deepEqual(resText, { type: 'text', text: 'resource text' });
    assert.equal(resImg.type, 'image');
    assert.equal(resImg.mediaType, 'image/png');
    assert.equal(resPdf.text, '[binary resource file:///doc.pdf omitted (application/pdf, 1 KB)]');
    assert.equal(link.text, '[resource link] big.log: file:///big.log — A big log');
  });

  test('structuredContent-only results become pretty JSON', async () => {
    const res = await mgr.callTool('mcp__low__structured', {});
    assert.equal(res.isError, false);
    assert.equal(text(res), JSON.stringify({ answer: 42, items: ['a', 'b'] }, null, 2));
  });

  test('JSON-RPC errors become isError results', async () => {
    assert.deepEqual(await mgr.callTool('mcp__low__rpc_error', {}), {
      content: [{ type: 'text', text: "MCP server 'low' rejected the call to 'rpc_error' (invalid params): x must be positive" }],
      isError: true,
    });
    assert.equal(statusOf(mgr, 'low').state, 'connected');
  });
});

test('servers whose names sanitize alike get distinct, correctly routed names', async () => {
  const mgr = new McpManager(
    {
      'dup.srv': { ...stdio(BASIC), env: { WHO: 'dot' } },
      dup_srv: { ...stdio(BASIC), env: { WHO: 'underscore' } },
    },
    { cwd: root },
  );
  try {
    await mgr.start();
    const envTools = mgr.tools().filter((t) => t.name === 'env');
    assert.deepEqual(envTools.map((t) => t.qualifiedName).sort(), ['mcp__dup_srv__env', 'mcp__dup_srv__env_2']);
    for (const t of envTools) {
      const who = (await json(mgr.callTool(t.qualifiedName, { name: 'WHO' }))).value;
      assert.equal(who, t.server === 'dup.srv' ? 'dot' : 'underscore');
    }
    const all = mgr.tools().map((t) => t.qualifiedName);
    assert.equal(new Set(all).size, all.length);
    assert.deepEqual([...new Set(mgr.tools().map((t) => t.server))], ['dup.srv', 'dup_srv'], 'ordered by server name');
  } finally {
    await mgr.close();
  }
});

describe('HTTP servers', () => {
  test('Streamable HTTP: tools, calls, images; an expired session is re-initialized transparently', async () => {
    const fx = await startHttpFixture();
    const mgr = new McpManager({ remote: { type: 'http', url: fx.url } }, { cwd: root });
    try {
      await mgr.start();
      const s = statusOf(mgr, 'remote');
      assert.equal(s.state, 'connected', s.error);
      assert.equal(s.transport, 'http');
      assert.deepEqual(s.serverInfo, { name: 'http-fixture', version: '2.0.0' });
      assert.deepEqual(mgr.instructions(), [{ server: 'remote', text: 'http-fixture instructions' }]);
      assert.deepEqual(mgr.tools().map((t) => t.qualifiedName), ['mcp__remote__echo', 'mcp__remote__screenshot']);
      assert.equal(text(await mgr.callTool('mcp__remote__echo', { text: 'yo' })), 'http echo: yo');
      const img = (await mgr.callTool('mcp__remote__screenshot', {})).content[0];
      assert.equal(img.type, 'image');
      assert.equal(img.mediaType, 'image/png');
      assert.ok(img.data.startsWith(PNG_PREFIX));
      const results = await Promise.all(Array.from({ length: 10 }, (_, i) => mgr.callTool('mcp__remote__echo', { text: `p${i}` })));
      results.forEach((r, i) => assert.equal(text(r), `http echo: p${i}`));
      fx.dropSessions();
      const again = await mgr.callTool('mcp__remote__echo', { text: 'again' });
      assert.equal(again.isError, false, text(again));
      assert.equal(text(again), 'http echo: again');
      assert.equal(statusOf(mgr, 'remote').state, 'connected');
    } finally {
      await mgr.close();
      await fx.close();
    }
  });

  test('type http falls back to SSE for legacy servers; type sse connects directly', async () => {
    const fx = await startHttpFixture({ mode: 'sse' });
    const mgr = new McpManager({ legacy: { type: 'http', url: fx.url }, direct: { type: 'sse', url: fx.url } }, { cwd: root });
    try {
      await mgr.start();
      for (const name of ['legacy', 'direct']) {
        const s = statusOf(mgr, name);
        assert.equal(s.state, 'connected', s.error);
        assert.equal(s.transport, 'sse');
        assert.equal(text(await mgr.callTool(`mcp__${name}__echo`, { text: name })), `http echo: ${name}`);
      }
      assert.match(readFileSync(mgr.logFile('legacy'), 'utf8'), /falling back to SSE/);
    } finally {
      await mgr.close();
      await fx.close();
    }
  });

  test('401 means needs-auth; headers support ${VAR} and env:NAME', async () => {
    const fx = await startHttpFixture({ token: 'tok123' });
    process.env.MCP_TEST_TOKEN = 'tok123';
    process.env.MCP_TEST_AUTH = 'Bearer tok123';
    const mgr = new McpManager(
      {
        noauth: { type: 'http', url: fx.url },
        legacyauth: { type: 'sse', url: fx.url },
        expanded: { type: 'http', url: fx.url, headers: { Authorization: 'Bearer ${MCP_TEST_TOKEN}' } },
        secret: { type: 'http', url: fx.url, headers: { Authorization: 'env:MCP_TEST_AUTH' } },
      },
      { cwd: root },
    );
    try {
      await mgr.start();
      for (const name of ['noauth', 'legacyauth']) {
        const s = statusOf(mgr, name);
        assert.equal(s.state, 'needs-auth', s.error);
        assert.match(s.error, /^Server requires authentication \(HTTP 401\)\. OAuth sign-in is not supported; add an Authorization header/);
      }
      assert.equal(statusOf(mgr, 'expanded').state, 'connected', statusOf(mgr, 'expanded').error);
      assert.equal(statusOf(mgr, 'secret').state, 'connected', statusOf(mgr, 'secret').error);
      assert.equal(text(await mgr.callTool('mcp__secret__echo', { text: 'ok' })), 'http echo: ok');
    } finally {
      await mgr.close();
      await fx.close();
    }
  });

  test('a server that goes away fails the call; one reconnect is tried on the next call', async () => {
    const fx = await startHttpFixture();
    const mgr = new McpManager({ flaky: { type: 'http', url: fx.url } }, { cwd: root });
    try {
      await mgr.start();
      assert.equal(statusOf(mgr, 'flaky').state, 'connected');
      await fx.close();
      const res = await mgr.callTool('mcp__flaky__echo', { text: 'x' });
      assert.equal(res.isError, true);
      assert.match(text(res), /^MCP server 'flaky' became unreachable: connection failed \(fetch failed: .*\)\. It will be reconnected automatically on the next call to one of its tools\.$/);
      assert.match(statusOf(mgr, 'flaky').error, /^Connection failed \(fetch failed: .*\)\. It will be reconnected on the next tool call\.$/);
      assert.equal(statusOf(mgr, 'flaky').state, 'failed');
      assert.ok(mgr.hasTool('mcp__flaky__echo'));
      const res2 = await mgr.callTool('mcp__flaky__echo', { text: 'x' });
      assert.match(text(res2), /^MCP server 'flaky' became unreachable and an automatic reconnect failed: Fetch failed: connect ECONNREFUSED/);
      assert.ok(!mgr.hasTool('mcp__flaky__echo'));
    } finally {
      await mgr.close();
    }
  });
});

describe('lifecycle', () => {
  test('setServers connects new, closes removed and reconnects changed servers', async () => {
    const mgr = new McpManager({ a: stdio(BASIC, '--name=a1') }, { cwd: root });
    try {
      await mgr.start();
      const a1 = (await json(mgr.callTool('mcp__a__pids', {}))).pid;
      assert.equal(statusOf(mgr, 'a').serverInfo.name, 'a1');
      await mgr.setServers({ a: stdio(BASIC, '--name=a2'), b: stdio(BASIC, '--name=b') });
      assert.equal(statusOf(mgr, 'a').serverInfo.name, 'a2');
      assert.equal(statusOf(mgr, 'b').state, 'connected');
      await waitUntil(() => !alive(a1), 3000, 'the replaced process to exit');
      const a2 = (await json(mgr.callTool('mcp__a__pids', {}))).pid;
      const b1 = (await json(mgr.callTool('mcp__b__pids', {}))).pid;
      // Same config with keys in another order: nothing restarts.
      await mgr.setServers({ a: stdio(BASIC, '--name=a2'), b: { args: [BASIC, '--name=b'], command: process.execPath } });
      assert.equal((await json(mgr.callTool('mcp__b__pids', {}))).pid, b1);
      await mgr.setServers({ b: { args: [BASIC, '--name=b'], command: process.execPath }, c: { ...stdio(BASIC), disabled: true } });
      assert.equal(statusOf(mgr, 'a'), undefined);
      assert.ok(!mgr.hasTool('mcp__a__echo'));
      assert.match(text(await mgr.callTool('mcp__a__echo', { text: 'x' })), /Unknown MCP tool/);
      await waitUntil(() => !alive(a2), 3000, 'the removed server to exit');
      assert.equal(statusOf(mgr, 'c').state, 'disabled');
      await mgr.reconnect('b');
      const b2 = (await json(mgr.callTool('mcp__b__pids', {}))).pid;
      assert.notEqual(b2, b1);
      await waitUntil(() => !alive(b1), 3000, 'the old process to exit');
      await assert.rejects(mgr.reconnect('nope'), /Unknown MCP server: nope/);
      // Re-adding a removed server gives its tools their old names back.
      await mgr.setServers({ a: stdio(BASIC), b: stdio(BASIC, '--name=b') });
      assert.ok(mgr.hasTool('mcp__a__echo'));
    } finally {
      await mgr.close();
    }
  });

  test('close() kills whole process groups, escalating to SIGKILL', async () => {
    const mgr = new McpManager({ tree: stdio(BASIC, '--stubborn-child') }, { cwd: root });
    await mgr.start();
    const { pid, child } = await json(mgr.callTool('mcp__tree__pids', {}));
    assert.ok(alive(pid) && alive(child));
    const t0 = Date.now();
    await mgr.close();
    assert.ok(Date.now() - t0 < 6000);
    assert.ok(!alive(pid), 'server is gone');
    assert.ok(!alive(child), 'the SIGTERM-ignoring grandchild is gone');
    assert.deepEqual(mgr.tools(), []);
    assert.equal(text(await mgr.callTool('mcp__tree__echo', { text: 'x' })), 'MCP servers have been shut down.');
    await mgr.close();
  });

  test('nothing reaches our own stdout/stderr: server output, warnings, unhandled rejections', () => {
    // Runs in a child process so its stdout/stderr can be checked; covers stdio, Streamable HTTP, SSE and failures.
    const script = `
      const { McpManager } = await import(${JSON.stringify(pathToFileURL(MANAGER).href)});
      const { startHttpFixture } = await import(${JSON.stringify(pathToFileURL(join(here, 'fixtures', 'mcp-http.mjs')).href)});
      const http = await startHttpFixture();
      const sse = await startHttpFixture({ mode: 'sse' });
      const locked = await startHttpFixture({ token: 't' });
      const mgr = new McpManager({
        noisy: { command: process.execPath, args: [${JSON.stringify(BASIC)}, '--stdout-noise'] },
        broken: { command: process.execPath, args: [${JSON.stringify(CRASH)}] },
        missing: { command: 'definitely-not-a-command-xyz' },
        nulled: null,
        http: { type: 'http', url: http.url },
        legacy: { type: 'http', url: sse.url },
        locked: { type: 'http', url: locked.url },
        down: { type: 'http', url: 'http://127.0.0.1:9/mcp' },
      }, { cwd: ${JSON.stringify(root)} });
      await mgr.start();
      const ac = new AbortController();
      for (let i = 0; i < 20; i++) await mgr.callTool('mcp__noisy__echo', { text: 'x' }, { signal: ac.signal });
      await mgr.callTool('mcp__http__echo', { text: 'x' }, { signal: ac.signal });
      await mgr.callTool('mcp__legacy__echo', { text: 'x' });
      await mgr.callTool('mcp__noisy__throws', {});
      await mgr.callTool('mcp__noisy__crash', {});
      await mgr.callTool('mcp__noisy__echo', { text: 'x' });
      const slow = mgr.callTool('mcp__noisy__slow', { ms: 5000 }, { signal: ac.signal }).catch(() => {});
      setTimeout(() => ac.abort(), 50);
      await slow;
      http.dropSessions();
      await mgr.callTool('mcp__http__echo', { text: 'x' });
      await http.close();
      await mgr.callTool('mcp__http__echo', { text: 'x' });
      await mgr.callTool('mcp__http__echo', { text: 'x' });
      const states = Object.fromEntries(mgr.status().map((s) => [s.name, s.state]));
      await mgr.close();
      await sse.close();
      await locked.close();
      // Report through a file descriptor the test can tell apart from stray output.
      (await import('node:fs')).writeSync(3, JSON.stringify(states));
    `;
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, CODING_HOME: home },
      stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
    });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stderr, '');
    assert.equal(res.stdout, '');
    assert.deepEqual(JSON.parse(res.output[3]), {
      broken: 'failed',
      down: 'failed',
      http: 'failed',
      legacy: 'connected',
      locked: 'needs-auth',
      missing: 'failed',
      noisy: 'connected',
      nulled: 'failed',
    });
  });
});
