// Tool calls a model writes as markup in its reasoning or answer (DeepSeek's DSML and older format) become
// real calls: before, such a turn ended without an answer, as if the user had stopped it.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractMarkupCalls, salvageMarkupCalls } from '../build-test/agent/markup-calls.js';

const known = new Set(['Bash', 'ListSessions', 'Read']);

describe('markup calls', () => {
  test('DSML as DeepSeek sent it through a gateway, inside its reasoning', () => {
    const text = 'Let me check ListSessions.\n\n<｜DSML｜ calls>\n<｜DSML｜ invoke name="ListSessions">\n\n</｜DSML｜ invoke>\n</｜DSML｜ calls>';
    const r = extractMarkupCalls(text, known);
    assert.deepEqual(r.calls, [{ name: 'ListSessions', input: {} }]);
    assert.equal(r.rest, 'Let me check ListSessions.');
  });

  test('DSML parameters: strings as written, string="false" as JSON, several calls', () => {
    const text = [
      '<｜DSML｜function_calls>',
      '<｜DSML｜invoke name="Bash">',
      '<｜DSML｜parameter name="command" string="true">ssh host \'cat a.py\' && echo "1 < 2"</｜DSML｜parameter>',
      '<｜DSML｜parameter name="timeout" string="false">60000</｜DSML｜parameter>',
      '</｜DSML｜invoke>',
      '<｜DSML｜invoke name="Read">',
      '<｜DSML｜parameter name="file_path" string="true">/tmp/x</｜DSML｜parameter>',
      '<｜DSML｜parameter name="limit">20</｜DSML｜parameter>',
      '</｜DSML｜invoke>',
      '</｜DSML｜function_calls>',
    ].join('\n');
    assert.deepEqual(extractMarkupCalls(text, known).calls, [
      { name: 'Bash', input: { command: 'ssh host \'cat a.py\' && echo "1 < 2"', timeout: 60000 } },
      { name: 'Read', input: { file_path: '/tmp/x', limit: 20 } },
    ]);
  });

  test('the older DeepSeek format, with and without the "function" prefix', () => {
    const v3 = '<｜tool▁calls▁begin｜><｜tool▁call▁begin｜>function<｜tool▁sep｜>Bash\n```json\n{"command":"ls"}\n```<｜tool▁call▁end｜><｜tool▁calls▁end｜>';
    assert.deepEqual(extractMarkupCalls(v3, known).calls, [{ name: 'Bash', input: { command: 'ls' } }]);
    const v31 = 'ok <｜tool▁calls▁begin｜><｜tool▁call▁begin｜>Read<｜tool▁sep｜>{"file_path":"/a"}<｜tool▁call▁end｜><｜tool▁calls▁end｜>';
    const r = extractMarkupCalls(v31, known);
    assert.deepEqual(r.calls, [{ name: 'Read', input: { file_path: '/a' } }]);
    assert.equal(r.rest, 'ok');
  });

  test('unknown tools and prose about the format are left alone', () => {
    const t = 'Use <｜DSML｜ calls><｜DSML｜ invoke name="Nope"></｜DSML｜ invoke></｜DSML｜ calls> like this.';
    assert.deepEqual(extractMarkupCalls(t, known), { calls: [], rest: t });
    assert.deepEqual(extractMarkupCalls('plain text', known), { calls: [], rest: 'plain text' });
  });

  test('salvage: real calls with ids; the shown text loses the markup, the replayed original does not', () => {
    const original = { type: 'thinking', thinking: 'x <｜DSML｜ calls><｜DSML｜ invoke name="Bash"><｜DSML｜ parameter name="command" string="true">pwd</｜DSML｜ parameter></｜DSML｜ invoke></｜DSML｜ calls>' };
    const parts = [{ type: 'thinking', text: original.thinking, format: 'anthropic', model: 'm', replay: original }];
    const calls = salvageMarkupCalls(parts, known);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].type, 'tool_call');
    assert.match(calls[0].id, /^call_[a-z0-9]+$/);
    assert.deepEqual([calls[0].name, calls[0].input], ['Bash', { command: 'pwd' }]);
    assert.equal(parts[0].text, 'x');
    assert.match(parts[0].replay.thinking, /DSML/);
  });
});

// ---- The agent loop: a reasoning-only answer with a call in it runs the call --------------------

describe('a turn whose only output is a call in the reasoning', () => {
  const requests = [];
  let server;
  let s;
  const events = [];
  before(async () => {
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        const j = JSON.parse(body || '{}');
        const msgs = j.messages ?? [];
        const sys = String(msgs.find((m) => m.role === 'system')?.content ?? '');
        const last = msgs[msgs.length - 1] ?? {};
        const text = (m) => (typeof m.content === 'string' ? m.content : (m.content ?? []).map((c) => c.text ?? '').join(''));
        requests.push({ last: last.role, text: text(last) });
        const delta = /name conversations/i.test(sys)
          ? { role: 'assistant', content: '{"title":"T","confident":true}' }
          : last.role === 'tool'
            ? { role: 'assistant', content: `Done: ${text(last).trim()}` }
            : { role: 'assistant', content: '', reasoning_content: 'I should run it.\n\n<｜DSML｜ calls>\n<｜DSML｜ invoke name="Bash">\n<｜DSML｜ parameter name="command" string="true">echo salvaged-ok</｜DSML｜ parameter>\n<｜DSML｜ parameter name="description" string="true">Echo</｜DSML｜ parameter>\n</｜DSML｜ invoke>\n</｜DSML｜ calls>' };
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta, finish_reason: 'stop' }] })}\n\n`);
        res.end('data: [DONE]\n\n');
      });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    writeFileSync(join(process.env.CODING_HOME, 'settings.json'), JSON.stringify({
      providers: { p: { format: 'chat', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'k' } },
      groups: { G: { provider: 'p', models: { m: { id: 'm-1', reasoning: true } } } },
      model: 'G/m',
      titles: { enabled: false },
    }));
    const { Session } = await import('../build-test/agent/session.js');
    s = await Session.create({ cwd: mkdtempSync(join(tmpdir(), 'markup-')), ui: { onEvent: (e) => events.push(e) }, live: false });
  });
  after(async () => {
    await s?.close();
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  });

  test('the call runs and the model answers', async () => {
    await s.submit({ text: 'ты агент 2', display: 'ты агент 2', images: [] });
    const ran = events.find((e) => e.type === 'tool_end' && e.call.name === 'Bash');
    assert.ok(ran, 'Bash ran');
    assert.equal(ran.call.input.command, 'echo salvaged-ok');
    assert.equal(requests.at(-1).last, 'tool');
    const answer = [...events].reverse().find((e) => e.type === 'assistant');
    assert.match(answer.message.parts.find((p) => p.type === 'text').text, /^Done: salvaged-ok/);
  });
});
