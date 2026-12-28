// OpenAI's Responses; xAI speaks the same.
import type { Json, Piece, Talker, Wanted } from './ask.ts';
import { labels } from './ask.ts';
import { Failure, reason } from '../core/http.ts';
import { t } from '../words/index.ts';

export const responses: Talker = {
  ways: () => 3,
  request(q, w) {
    const xai = q.service.id === 'xai', input: Json[] = [{ role: xai ? 'system' : 'developer', content: q.system }];
    for (const x of q.turns) {
      if (x.who === 'model') { if (x.text) input.push({ role: 'assistant', content: x.text }); continue; }
      input.push({ role: 'user', content: [...(x.photos ?? []).map((p) => ({ type: 'input_image', image_url: p, detail: 'auto' })), ...(x.text ? [{ type: 'input_text', text: x.text }] : [])] });
    }
    for (const g of q.goes) {
      input.push(...g.raw);
      for (const c of g.calls) input.push({ type: 'function_call_output', call_id: c.id, output: c.output || '-' });
      for (const a of g.approvals ?? []) input.push({ type: 'mcp_approval_response', approval_request_id: a.id, approve: a.yes });
    }
    const body: Json = { model: q.model, stream: true, store: false, input };
    if (w.think === 0) body.reasoning = { effort: q.effort === 'off' ? 'none' : q.effort, ...(q.effort === 'off' ? {} : { summary: 'auto' }) };
    else if (w.think === 1) body.reasoning = { effort: q.effort === 'off' ? 'low' : q.effort };
    const tools: Json[] = w.tools ? q.tools.map((o) => ({ type: 'function', name: o.name, description: o.about, parameters: o.input, strict: false })) : [];
    if (w.search) tools.push({ type: 'web_search' });
    const names = labels(q.servers);
    if (w.tools) q.servers.forEach((s, i) => tools.push({ type: 'mcp', server_label: names[i], server_url: s.address, ...(s.key ? { authorization: s.key } : {}), ...(xai ? {} : { require_approval: q.careful ? { never: { read_only: true } } : 'never' }) }));
    if (tools.length) body.tools = tools;
    return { path: '/responses', headers: { authorization: `Bearer ${q.key}` }, body };
  },
  async *read(all): AsyncGenerator<Piece> {
    const raw: Json[] = [], calls: Wanted[] = [];
    let end: 'done' | 'cut' | null = null, asked = false, refused = false, parts = 0;
    for await (const j of all) {
      switch (j.type) {
        case 'error': case 'response.failed': throw new Failure('refused', reason(j.response ?? j) || t('brokeOff'));
        case 'response.output_text.delta': yield { kind: 'text', text: j.delta }; break;
        case 'response.refusal.delta': refused = true; yield { kind: 'text', text: j.delta }; break;
        case 'response.reasoning_summary_part.added': if (parts++) yield { kind: 'thought', text: '\n\n' }; break;
        case 'response.reasoning_summary_text.delta': case 'response.reasoning_text.delta': yield { kind: 'thought', text: j.delta }; break;
        case 'response.output_text.annotation.added': if (j.annotation?.url) yield { kind: 'source', title: String(j.annotation.title ?? ''), url: j.annotation.url }; break;
        case 'response.output_item.added': if (j.item?.type === 'web_search_call') yield { kind: 'doing', what: 'search', text: '' }; else if (j.item?.type === 'mcp_call') yield { kind: 'doing', what: 'server', text: String(j.item.name ?? '') }; break;
        case 'response.output_item.done': {
          const i = j.item as Json;
          raw.push(i);
          if (i.type === 'function_call') calls.push({ id: i.call_id, name: i.name, input: i.arguments ?? '' });
          if (i.type === 'web_search_call') { const s = i.action?.queries?.[0] ?? i.action?.query; if (s) yield { kind: 'doing', what: 'search', text: String(s) }; }
          if (i.type === 'mcp_approval_request') { asked = true; yield { kind: 'approval', id: i.id, name: i.name, input: i.arguments ?? '' }; }
          break;
        }
        case 'response.incomplete': end = 'cut'; break;
        case 'response.completed': end = 'done'; break;
        default:
      }
    }
    if (!end) return;
    yield { kind: 'end', why: calls.length ? 'calls' : asked ? 'again' : end === 'cut' ? 'cut' : refused ? 'refused' : 'done', raw, calls };
  },
};
