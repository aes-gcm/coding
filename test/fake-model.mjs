// A model service that a test scripts, in the format of OpenAI's chat completions. Rules answer by what the user wrote last:
// each has the goes of one turn (a go ends with tool calls or with the answer). For tests, and to try the macOS app:
//   node test/fake-model.mjs <port>
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const textOf = (m) => (typeof m.content === 'string' ? m.content : (m.content ?? []).map((c) => c.text ?? '').join(' '));

export class FakeModel {
  requests = [];
  /** @param rules [{ when: RegExp, goes: Step[][] }]; Step: { text, think, call, args, wait, slow, gate } */
  constructor(rules = []) {
    this.rules = rules;
  }
  async listen(port = 0) {
    this.server = http.createServer((q, r) => {
      let b = '';
      q.on('data', (d) => (b += d));
      q.on('end', () => {
        if (q.url.endsWith('/models')) return r.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: this.models ?? [{ id: 'fast-1' }, { id: 'smart-2' }] }));
        this.answer(JSON.parse(b), r).catch(() => r.destroy());
      });
    });
    await new Promise((ok) => this.server.listen(port, '127.0.0.1', ok));
    this.url = `http://127.0.0.1:${this.server.address().port}/v1`;
    return this.url;
  }
  close() {
    this.server.closeAllConnections?.();
    return new Promise((ok) => this.server.close(ok));
  }
  async answer(j, r) {
    this.requests.push(j);
    // Only users write by themselves; results of tools come in messages of their own.
    const at = j.messages.findLastIndex((m) => m.role === 'user');
    const said = at < 0 ? '' : textOf(j.messages[at]);
    const go = j.messages.slice(at + 1).filter((m) => m.role === 'assistant').length;
    const rule = this.rules.find((x) => x.when.test(said));
    const goes = typeof rule?.goes === 'function' ? rule.goes(said, j) : rule?.goes;
    const steps = goes?.[go] ?? [{ text: 'OK.' }];
    r.writeHead(200, { 'content-type': 'text/event-stream' });
    const chunk = (delta, finish = null) => r.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    let calls = 0;
    for (const s of steps) {
      if (s.wait) await sleep(s.wait);
      if (s.gate) await s.gate();
      for (const [key, field] of [['think', 'reasoning_content'], ['text', 'content']]) {
        if (!s[key]) continue;
        for (const w of s.slow ? s[key].match(/\S+\s*|\s+/g) : [s[key]]) {
          if (r.destroyed) return;
          chunk({ [field]: w });
          if (s.slow) await sleep(s.slow);
        }
      }
      if (s.call) chunk({ tool_calls: [{ index: calls++, id: `call_${Math.random().toString(36).slice(2)}`, type: 'function', function: { name: s.call, arguments: JSON.stringify(s.args ?? {}) } }] });
    }
    chunk({}, calls ? 'tool_calls' : 'stop');
    r.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [], usage: { prompt_tokens: 21_000, completion_tokens: 50, total_tokens: 21_050 } })}\n\n`);
    r.end('data: [DONE]\n\n');
  }
  /** Settings that use this service. */
  settings(more = {}) {
    return {
      providers: { fake: { format: 'chat', name: 'Fake', baseUrl: this.url, apiKey: 'k-1234567890' } },
      groups: { Fake: { provider: 'fake', models: { fast: { id: 'fast-1', name: 'Fast One', vision: true, reasoning: 'openai', efforts: ['low', 'medium', 'high'], price: { input: 1, output: 4 } }, smart: { id: 'smart-2', name: 'Smart Two', context: 200000 } } } },
      model: 'Fake/fast',
      titles: { enabled: false },
      ...more,
    };
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(await new FakeModel().listen(Number(process.argv[2]) || 0));
