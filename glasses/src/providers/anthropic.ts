// Anthropic's Messages, straight from a page (docs of December 2026).
import type { Json, Piece, Question, Talker, Wanted } from './ask.ts';
import { labels, parse, photo } from './ask.ts';
import { Failure, reason } from '../core/http.ts';
import { t } from '../words/index.ts';

const BUDGET = { off: 0, low: 2000, medium: 8000, high: 20000 };

export const anthropic: Talker = {
  // The newest models think as much as they find right and take an effort; older ones take a number of tokens; the oldest nothing.
  ways: () => 3,
  request(q, w) {
    const messages: Json[] = [];
    for (const x of q.turns) {
      const content: Json[] = [...(x.photos ?? []).map((p) => { const { type, data } = photo(p); return { type: 'image', source: { type: 'base64', media_type: type, data } }; }), ...(x.text ? [{ type: 'text', text: x.text }] : [])];
      if (content.length) messages.push({ role: x.who === 'user' ? 'user' : 'assistant', content });
    }
    for (const g of q.goes) {
      messages.push({ role: 'assistant', content: g.raw });
      if (g.calls.length) messages.push({ role: 'user', content: g.calls.map((c) => ({ type: 'tool_result', tool_use_id: c.id, content: c.output || '-', ...(c.failed ? { is_error: true } : {}) })) });
    }
    const body: Json = { model: q.model, stream: true, max_tokens: 16000, system: q.stable ? [{ type: 'text', text: q.system, cache_control: { type: 'ephemeral' } }] : q.system, messages }, betas: string[] = [];
    if (q.effort === 'off') { if (w.think === 0) body.thinking = { type: 'disabled' }; else if (w.think === 1) body.output_config = { effort: 'low' }; }
    else if (w.think === 0) { body.thinking = { type: 'adaptive', display: 'summarized' }; body.output_config = { effort: q.effort }; }
    else if (w.think === 1) { body.thinking = { type: 'enabled', budget_tokens: BUDGET[q.effort] }; body.max_tokens += BUDGET[q.effort]; }
    const tools: Json[] = w.tools ? q.tools.map((o) => ({ name: o.name, description: o.about, input_schema: o.input })) : [];
    if (w.search) tools.push({ type: 'web_search_20260318', name: 'web_search', max_uses: 5, allowed_callers: ['direct'] });
    const names = labels(q.servers);
    if (w.tools && q.servers.length) {
      betas.push('mcp-client-2026-11-21');
      body.mcp_servers = q.servers.map((s, i) => ({ type: 'url', url: s.address, name: names[i], ...(s.key ? { authorization_token: s.key } : {}) }));
      q.servers.forEach((_, i) => tools.push({ type: 'mcp_toolset', mcp_server_name: names[i] }));
    }
    if (tools.length) body.tools = tools;
    return { path: '/messages', headers: { 'x-api-key': q.key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true', ...(betas.length ? { 'anthropic-beta': betas.join(',') } : {}) }, body };
  },
  async *read(all, q: Question): AsyncGenerator<Piece> {
    // The blocks are put together again: they go back as they came.
    const raw: Json[] = [], inputs = new Map<number, string>(), at = new Map<number, Json>();
    let why = '';
    for await (const j of all) {
      if (j.type === 'error' || j.error) throw new Failure('refused', reason(j) || t('brokeOff'));
      if (j.type === 'content_block_start') {
        const b: Json = structuredClone(j.content_block);
        at.set(j.index, b); raw.push(b);
        if (b.type === 'text' && b.text) yield { kind: 'text', text: b.text };
        if (b.type === 'thinking' && b.thinking) yield { kind: 'thought', text: b.thinking };
        if (b.type === 'mcp_tool_use') yield { kind: 'doing', what: 'server', text: b.name };
        if (b.type === 'web_search_tool_result' && Array.isArray(b.content)) for (const r of b.content.slice(0, 6)) if (r.url) yield { kind: 'source', title: String(r.title ?? ''), url: r.url };
      } else if (j.type === 'content_block_delta') {
        const b = at.get(j.index), d = j.delta;
        if (!b) continue;
        if (d.type === 'text_delta') { b.text = (b.text ?? '') + d.text; yield { kind: 'text', text: d.text }; }
        else if (d.type === 'thinking_delta') { b.thinking = (b.thinking ?? '') + d.thinking; yield { kind: 'thought', text: d.thinking }; }
        else if (d.type === 'signature_delta') b.signature = d.signature;
        else if (d.type === 'input_json_delta') inputs.set(j.index, (inputs.get(j.index) ?? '') + d.partial_json);
        else if (d.type === 'citations_delta') (b.citations ??= []).push(d.citation);
      } else if (j.type === 'content_block_stop') {
        const b = at.get(j.index);
        if (b && inputs.has(j.index)) b.input = parse(inputs.get(j.index)!);
        if (b?.type === 'server_tool_use' && b.name === 'web_search') yield { kind: 'doing', what: 'search', text: String(b.input?.query ?? '') };
      } else if (j.type === 'message_delta' && j.delta?.stop_reason) why = j.delta.stop_reason;
    }
    const calls: Wanted[] = raw.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, input: JSON.stringify(b.input ?? {}) }));
    if (!why && !raw.length) return;
    void q;
    // Empty texts are refused when they come back.
    yield { kind: 'end', why: why === 'tool_use' || calls.length ? 'calls' : why === 'pause_turn' ? 'again' : why === 'max_tokens' ? 'cut' : why === 'refusal' ? 'refused' : 'done', raw: raw.filter((b) => b.type !== 'text' || b.text), calls };
  },
};
