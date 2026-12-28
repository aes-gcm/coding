// Gemini in its own words: only there its search works together with functions, and its signatures have a place.
import type { Json, Piece, Talker, Wanted } from './ask.ts';
import { parse, photo } from './ask.ts';
import { Failure, reason } from '../core/http.ts';
import { t } from '../words/index.ts';

const BUDGET = { off: 0, low: 1024, medium: 8192, high: 24576 };

export const gemini: Talker = {
  ways: () => 3,
  request(q, w) {
    const contents: Json[] = q.turns.map((x) => ({ role: x.who === 'user' ? 'user' : 'model', parts: [...(x.photos ?? []).map((p) => { const { type, data } = photo(p); return { inlineData: { mimeType: type, data } }; }), ...(x.text ? [{ text: x.text }] : [])] })).filter((c) => c.parts.length);
    for (const g of q.goes) {
      contents.push({ role: 'model', parts: g.raw });
      if (g.calls.length) contents.push({ role: 'user', parts: g.calls.map((c) => ({ functionResponse: { ...(c.id.startsWith('call-') ? {} : { id: c.id }), name: c.name, response: c.failed ? { error: c.output } : { result: c.output || '-' } } })) });
    }
    const body: Json = { systemInstruction: { parts: [{ text: q.system }] }, contents };
    if (w.think === 0) body.generationConfig = { thinkingConfig: { thinkingLevel: q.effort === 'off' ? 'minimal' : q.effort, includeThoughts: q.effort !== 'off' } };
    // Gemini 2.5 counts tokens; a model that knows no "minimal" gets the least it knows.
    else if (w.think === 1) body.generationConfig = { thinkingConfig: /gemini-2/.test(q.model) ? { thinkingBudget: BUDGET[q.effort], includeThoughts: q.effort !== 'off' } : { thinkingLevel: 'low' } };
    const tools: Json[] = [];
    if (w.search) tools.push({ googleSearch: {} });
    if (w.tools && q.tools.length) tools.push({ functionDeclarations: q.tools.map((o) => ({ name: o.name, description: o.about, parametersJsonSchema: o.input })) });
    if (tools.length) body.tools = tools;
    if (tools.length > 1) body.toolConfig = { includeServerSideToolInvocations: true };
    return { path: `/models/${encodeURIComponent(q.model)}:streamGenerateContent?alt=sse`, headers: { 'x-goog-api-key': q.key }, body };
  },
  async *read(all): AsyncGenerator<Piece> {
    const raw: Json[] = [], calls: Wanted[] = [], seen = new Set<string>();
    let why = '';
    for await (const j of all) {
      if (j.error) throw new Failure('refused', reason(j) || t('brokeOff'));
      if (j.promptFeedback?.blockReason) why = 'SAFETY';
      const c = j.candidates?.[0];
      for (const p of (c?.content?.parts ?? []) as Json[]) {
        // Every part goes back as it is; only plain texts that follow each other may become one.
        const last = raw[raw.length - 1];
        if (last && typeof p.text === 'string' && typeof last.text === 'string' && !p.thoughtSignature && !last.thoughtSignature && !!p.thought === !!last.thought && Object.keys(p).every((k) => k === 'text' || k === 'thought')) last.text += p.text; else raw.push(structuredClone(p));
        if (typeof p.text === 'string' && p.text) yield { kind: p.thought ? 'thought' : 'text', text: p.text };
        if (p.functionCall) calls.push({ id: p.functionCall.id ?? `call-${calls.length + 1}`, name: p.functionCall.name, input: JSON.stringify(p.functionCall.args ?? {}) });
        if (p.toolCall) { const s = parse(JSON.stringify(p.toolCall)); yield { kind: 'doing', what: 'search', text: String(s.args?.queries?.[0] ?? s.args?.query ?? '') }; }
      }
      const g = c?.groundingMetadata;
      if (g?.webSearchQueries?.length && !seen.has('q')) { seen.add('q'); yield { kind: 'doing', what: 'search', text: String(g.webSearchQueries[0]) }; }
      for (const k of g?.groundingChunks ?? []) if (k.web?.uri && !seen.has(k.web.uri)) { seen.add(k.web.uri); yield { kind: 'source', title: String(k.web.title ?? ''), url: /^[\w.-]+\.\w+$/.test(k.web.title ?? '') ? k.web.title : k.web.uri }; }
      if (c?.finishReason) why = c.finishReason;
    }
    if (!why) return;
    yield { kind: 'end', why: calls.length ? 'calls' : why === 'MAX_TOKENS' ? 'cut' : why === 'STOP' ? 'done' : 'refused', raw, calls };
  },
};
