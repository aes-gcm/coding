// OpenAI's older chat completions, which nearly everybody else speaks: OpenRouter, DeepSeek, Groq, Mistral, Together, and any
// address of one's own. They differ in how they want to be asked for thoughts, and how they send them.
import type { Json, Piece, Question, Talker, Wanted, Way } from './ask.ts';
import { Failure, reason } from '../core/http.ts';
import { t } from '../words/index.ts';

function thinking(q: Question, w: Way): Json {
  if (w.think > 0) return {};
  const off = q.effort === 'off';
  switch (q.service.id) {
    case 'openrouter': return { reasoning: off ? { enabled: false } : { effort: q.effort } };
    case 'deepseek': return off ? { thinking: { type: 'disabled' } } : { reasoning_effort: q.effort === 'medium' ? 'high' : q.effort };
    case 'groq': return { reasoning_effort: off ? (/qwen/.test(q.model) ? 'none' : 'low') : q.effort, reasoning_format: 'parsed' };
    case 'mistral': return { reasoning_effort: /large/.test(q.model) ? (off ? 'low' : q.effort) : off || q.effort === 'low' ? 'none' : 'high' };
    default: return { reasoning_effort: off ? 'none' : q.effort };
  }
}
/** The service's own search, where it can stand beside functions. */
const search = (q: Question): Json[] => (q.service.id === 'openrouter' ? [{ type: 'openrouter:web_search', parameters: { max_results: 5 } }] : q.service.id === 'groq' && /gpt-oss/.test(q.model) ? [{ type: 'browser_search' }] : []);
export const searchesItself = (service: string, model: string): boolean => service === 'openrouter' || (service === 'groq' && /gpt-oss/.test(model));

/** Programs that people run themselves write their thoughts into the answer, between <think> and </think>. */
export class Thoughts {
  #place: 'start' | 'inside' | 'outside' = 'start';
  #held = '';
  take(s: string): Piece[] {
    this.#held += s;
    const out: Piece[] = [], put = (kind: 'text' | 'thought', text: string) => { if (text) out.push({ kind, text }); };
    if (this.#place === 'start') {
      const head = this.#held.trimStart();
      if (head.startsWith('<think>')) [this.#place, this.#held] = ['inside', head.slice(7)]; else if ('<think>'.startsWith(head)) return out; else this.#place = 'outside';
    }
    if (this.#place === 'inside') {
      const end = this.#held.indexOf('</think>');
      if (end >= 0) { put('thought', this.#held.slice(0, end)); [this.#place, this.#held] = ['outside', this.#held.slice(end + 8).trimStart()]; }
      else { let keep = 0; for (let n = 7; n > 0; n--) if (this.#held.endsWith('</think>'.slice(0, n))) { keep = n; break; } put('thought', this.#held.slice(0, this.#held.length - keep)); this.#held = this.#held.slice(this.#held.length - keep); }
    }
    if (this.#place === 'outside') { put('text', this.#held); this.#held = ''; }
    return out;
  }
  end(): Piece[] { const s = this.#held; this.#held = ''; return s ? [{ kind: this.#place === 'inside' ? 'thought' : 'text', text: s }] : []; }
}

export const chat: Talker = {
  ways: () => 2,
  request(q, w) {
    const messages: Json[] = [{ role: 'system', content: q.system }], deep = q.service.id === 'deepseek';
    for (const x of q.turns) {
      if (x.who === 'model') { if (x.text) messages.push({ role: 'assistant', content: x.text, ...(deep ? { reasoning_content: x.thoughts ?? '' } : {}) }); continue; }
      messages.push({ role: 'user', content: x.photos?.length ? [...x.photos.map((p) => ({ type: 'image_url', image_url: { url: p } })), ...(x.text ? [{ type: 'text', text: x.text }] : [])] : x.text });
    }
    for (const g of q.goes) { messages.push(...g.raw); for (const c of g.calls) messages.push({ role: 'tool', tool_call_id: c.id, content: c.output || '-' }); }
    const body: Json = { model: q.model, stream: true, messages, ...thinking(q, w) };
    const tools: Json[] = w.tools ? q.tools.map((o) => ({ type: 'function', function: { name: o.name, description: o.about, parameters: o.input } })) : [];
    if (w.search) tools.push(...search(q));
    if (tools.length) body.tools = tools;
    return { path: '/chat/completions', headers: { authorization: `Bearer ${q.key}` }, body };
  },
  async *read(all): AsyncGenerator<Piece> {
    const calls: (Wanted & { at: number })[] = [], thoughts = new Thoughts(), details: Json[] = [], parts: Json[] = [];
    let text = '', deep = '', why = '', name = '';
    const out = function* (p: Piece[]) { for (const x of p) { if (x.kind === 'text') text += x.text; if (x.kind === 'thought') deep += x.text; yield x; } };
    for await (const j of all) {
      if (j.error) throw new Failure('refused', reason(j) || t('brokeOff'));
      const c = j.choices?.[0];
      if (!c) continue;
      const d = c.delta ?? c.message ?? {};
      const thought = d.reasoning_content ?? d.reasoning;
      if (typeof thought === 'string' && thought) { deep += thought; name = d.reasoning_content !== undefined ? 'reasoning_content' : 'reasoning'; yield { kind: 'thought', text: thought }; }
      if (Array.isArray(d.reasoning_details)) details.push(...d.reasoning_details);
      if (typeof d.content === 'string') yield* out(thoughts.take(d.content));
      else if (Array.isArray(d.content)) for (const x of d.content as Json[]) {
        // Mistral: thoughts and text as parts of the content.
        parts.push(x);
        if (x.type === 'thinking') { const s = (x.thinking ?? []).map((y: Json) => y.text ?? '').join(''); if (s) { deep += s; yield { kind: 'thought', text: s }; } } else if (x.text) yield* out([{ kind: 'text', text: x.text }]);
      }
      for (const [i, x] of ((d.tool_calls ?? []) as Json[]).entries()) {
        // Most send a call in parts with a number; some send it at once and without one.
        const at = x.index ?? (x.id ? calls.length : i);
        let k = calls.find((y) => y.at === at);
        if (!k || (x.id && k.id && x.id !== k.id && x.function?.name)) calls.push((k = { at: k ? calls.length + 100 : at, id: x.id ?? `call_${calls.length + 1}`, name: '', input: '' }));
        if (x.function?.name && !k.name) k.name = x.function.name;
        if (x.function?.arguments !== undefined) k.input += typeof x.function.arguments === 'string' ? x.function.arguments : JSON.stringify(x.function.arguments);
      }
      for (const a of (d.annotations ?? []) as Json[]) if (a.url_citation?.url) yield { kind: 'source', title: String(a.url_citation.title ?? ''), url: a.url_citation.url };
      if (d.executed_tools?.length) yield { kind: 'doing', what: 'search', text: '' };
      if (c.finish_reason) why = c.finish_reason;
    }
    yield* out(thoughts.end());
    // Not everybody says why it ends.
    if (!why && !text && !calls.length) return;
    const real = calls.filter((c) => c.name);
    const said: Json = { role: 'assistant', content: parts.some((p) => p.type === 'thinking') ? [{ type: 'thinking', thinking: [{ type: 'text', text: deep }] }, ...(text ? [{ type: 'text', text }] : [])] : text || null };
    if (real.length) said.tool_calls = real.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.input || '{}' } }));
    if (name && deep) said[name] = deep;
    if (details.length) said.reasoning_details = details;
    yield { kind: 'end', why: real.length ? 'calls' : why === 'length' ? 'cut' : why === 'content_filter' ? 'refused' : 'done', raw: [said], calls: real.map(({ id, name, input }) => ({ id, name, input })) };
  },
};
