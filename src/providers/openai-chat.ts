// OpenAI Chat Completions adapter, tolerant of the many "OpenAI-compatible" dialects
// (DeepSeek, GLM, Kimi, Qwen, OpenRouter, Ollama, vLLM...).
import OpenAI from 'openai';
import type { ModelRequest, ModelResponse, Part, Message, Usage } from '../core/types.js';
import type { ResolvedModel } from '../config/models.js';
import { mapEffort, computeCost } from '../config/models.js';
import { classifyError, limitToolImages, sanitizeHistory, safeParseJson, toolResultText, type Provider, ProviderError } from './base.js';
import type { FetchFn } from '../net/http.js';
import { modelsOf, type ModelInfo } from '../config/discovery.js';

type Obj = Record<string, any>;

function host(baseUrl?: string): string {
  try {
    return baseUrl ? new URL(baseUrl).hostname : 'api.openai.com';
  } catch {
    return '';
  }
}

export class ChatProvider implements Provider {
  private client: OpenAI;
  private host: string;
  constructor(private model: ResolvedModel, apiKey: string | undefined, fetchFn: FetchFn) {
    this.host = host(model.provider.baseUrl);
    this.client = new OpenAI({
      apiKey: apiKey ?? 'missing-key',
      baseURL: (model.provider.baseUrl ?? 'https://api.openai.com/v1').replace(/\/+$/, ''),
      fetch: fetchFn as never,
      maxRetries: 0,
      timeout: model.provider.timeoutMs ?? 900_000,
      defaultHeaders: model.provider.headers,
    });
  }

  async listModels(): Promise<ModelInfo[]> {
    const listing: Array<Record<string, unknown>> = [];
    for await (const m of this.client.models.list()) listing.push(m as unknown as Record<string, unknown>);
    return modelsOf(listing, () => this.client.get<Record<string, unknown>>('/model-options'));
  }

  private get dialect(): 'openai' | 'openrouter' | 'zai' | 'deepseek' | 'moonshot' | 'qwen' | 'generic' {
    const h = this.host;
    const id = this.model.id.toLowerCase();
    if (h === 'api.openai.com') return 'openai';
    if (h.includes('openrouter')) return 'openrouter';
    if (h.includes('z.ai') || h.includes('bigmodel')) return 'zai';
    if (h.includes('deepseek')) return 'deepseek';
    if (h.includes('moonshot') || h.includes('kimi')) return 'moonshot';
    if (h.includes('dashscope') || h.includes('aliyuncs') || id.startsWith('qwen')) return 'qwen';
    return 'generic';
  }

  buildBody(req: ModelRequest): Obj {
    const m = this.model;
    const dialect = this.dialect;
    const body: Obj = {
      model: m.id,
      messages: toChatMessages(req.system, limitToolImages(sanitizeHistory(req.messages), m.vision), m, dialect),
      stream: true,
      stream_options: { include_usage: true },
    };
    if (req.tools.length) {
      body.tools = req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
    }
    if (dialect !== 'openai') {
      body.max_tokens = Math.min(m.maxOutput, req.maxOutputTokens ?? 32_000);
    } else if (req.maxOutputTokens) {
      body.max_completion_tokens = req.maxOutputTokens;
    }
    const level = mapEffort(req.effort, m);
    switch (m.reasoning) {
      case 'openai':
        if (level !== null) body.reasoning_effort = level;
        break;
      case 'openrouter':
        body.reasoning = level === null || level === 'none' ? { enabled: false } : { effort: level };
        break;
      case 'thinking-toggle':
        if (dialect === 'qwen') {
          body.enable_thinking = level !== null && level !== 'none';
        } else {
          body.thinking = { type: level === null || level === 'none' ? 'disabled' : 'enabled' };
          if (level && level !== 'none' && m.efforts.length > 1) body.reasoning_effort = level;
        }
        break;
      default:
        break;
    }
    if (dialect === 'zai' && req.tools.length) body.tool_stream = true;
    if (req.cacheKey && (dialect === 'openai' || dialect === 'moonshot')) body.prompt_cache_key = req.cacheKey;
    Object.assign(body, m.params);
    return body;
  }

  async stream(req: ModelRequest): Promise<ModelResponse> {
    const body = this.buildBody(req);
    try {
      return await this.run(body, req);
    } catch (err) {
      const e = classifyError(err, req.signal);
      // Some servers reject stream_options; retry once without it.
      if (e instanceof ProviderError && e.status === 400 && body.stream_options && /stream_options|include_usage/i.test(e.message)) {
        delete body.stream_options;
        return await this.run(body, req).catch((err2) => {
          throw classifyError(err2, req.signal);
        });
      }
      throw e;
    }
  }

  private async run(body: Obj, req: ModelRequest): Promise<ModelResponse> {
    const emit = req.onEvent ?? (() => {});
    const stream = (await this.client.chat.completions.create(body as never, { signal: req.signal })) as unknown as AsyncIterable<Obj>;
    let text = '';
    let thinking = '';
    let reasoningDetails: Obj[] | undefined;
    const calls = new Map<number, { id: string; name: string; args: string; started: boolean }>();
    let finish: string | undefined;
    let rawUsage: Obj | undefined;
    // Inline <think>...</think> handling for servers without a reasoning parser.
    let thinkState: 'unknown' | 'inside' | 'outside' = 'unknown';
    let pending = '';

    const pushContent = (chunk: string) => {
      if (thinkState === 'outside') {
        text += chunk;
        emit({ type: 'text_delta', text: chunk });
        return;
      }
      pending += chunk;
      if (thinkState === 'unknown') {
        const trimmed = pending.trimStart();
        if (trimmed.length < 7 && '<think>'.startsWith(trimmed)) return; // wait for more
        if (trimmed.startsWith('<think>')) {
          thinkState = 'inside';
          pending = trimmed.slice(7);
          emit({ type: 'thinking_start' });
        } else {
          thinkState = 'outside';
          const t = pending;
          pending = '';
          text += t;
          emit({ type: 'text_delta', text: t });
          return;
        }
      }
      if (thinkState === 'inside') {
        const end = pending.indexOf('</think>');
        if (end === -1) {
          // keep a small tail in case the closing tag is split
          const safe = pending.length > 8 ? pending.slice(0, -8) : '';
          if (safe) {
            thinking += safe;
            emit({ type: 'thinking_delta', text: safe });
            pending = pending.slice(safe.length);
          }
          return;
        }
        const t = pending.slice(0, end);
        if (t) {
          thinking += t;
          emit({ type: 'thinking_delta', text: t });
        }
        const rest = pending.slice(end + 8).replace(/^\s+/, '');
        pending = '';
        thinkState = 'outside';
        if (rest) {
          text += rest;
          emit({ type: 'text_delta', text: rest });
        }
      }
    };

    let sawThinking = false;
    for await (const chunk of stream) {
      if (chunk.usage) rawUsage = chunk.usage;
      if (chunk.error) throw new ProviderError(chunk.error.message ?? 'stream error', { retryable: true });
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      const d = choice.delta ?? {};
      const r = d.reasoning_content ?? d.reasoning ?? (this.model.interleaved ? d[this.model.interleaved] : undefined);
      if (typeof r === 'string' && r) {
        if (!sawThinking) {
          sawThinking = true;
          emit({ type: 'thinking_start' });
        }
        thinking += r;
        emit({ type: 'thinking_delta', text: r });
      }
      if (Array.isArray(d.reasoning_details)) {
        reasoningDetails ??= [];
        for (const rd of d.reasoning_details) mergeReasoningDetail(reasoningDetails, rd);
      }
      if (typeof d.content === 'string' && d.content) pushContent(d.content);
      if (Array.isArray(d.tool_calls)) {
        for (const tc of d.tool_calls) {
          const idx = typeof tc.index === 'number' ? tc.index : calls.size;
          let c = calls.get(idx);
          if (!c) {
            c = { id: tc.id ?? '', name: '', args: '', started: false };
            calls.set(idx, c);
          }
          if (tc.id && !c.id) c.id = tc.id;
          if (tc.function?.name) c.name += c.started ? '' : tc.function.name;
          if (!c.started && c.name) {
            if (!c.id) c.id = `call_${Math.random().toString(36).slice(2, 12)}`;
            c.started = true;
            emit({ type: 'tool_call_start', id: c.id, name: c.name });
          }
          const a = tc.function?.arguments;
          if (a !== undefined && a !== null) {
            const piece = typeof a === 'string' ? a : JSON.stringify(a);
            c.args += piece;
            if (c.started) emit({ type: 'tool_call_delta', id: c.id, partialJson: piece });
          }
        }
      }
      if (choice.finish_reason) finish = choice.finish_reason;
    }
    // Flush an unterminated <think> buffer.
    if (pending) {
      if ((thinkState as string) === 'inside') thinking += pending;
      else {
        text += pending;
        emit({ type: 'text_delta', text: pending });
      }
    }

    const parts: Part[] = [];
    if (thinking || reasoningDetails) {
      parts.push({
        type: 'thinking',
        text: thinking || (reasoningDetails ?? []).map((x) => x.text ?? x.summary ?? '').join(''),
        format: 'chat',
        model: this.model.id,
        replay: { reasoning: thinking, details: reasoningDetails },
      });
    }
    if (text) parts.push({ type: 'text', text });
    for (const [, c] of [...calls.entries()].sort((a, b) => a[0] - b[0])) {
      if (!c.name) continue;
      const parsed = safeParseJson(c.args);
      parts.push({ type: 'tool_call', id: c.id, name: c.name, input: parsed.ok ? parsed.value : {}, ...(parsed.ok ? {} : { rawInput: c.args }) });
      emit({ type: 'tool_call_end', id: c.id });
    }

    const usage = parseChatUsage(rawUsage);
    usage.cost = typeof rawUsage?.cost === 'number' && rawUsage.cost > 0 ? rawUsage.cost : computeCost(usage, this.model);
    emit({ type: 'usage', usage });
    const hasCalls = parts.some((p) => p.type === 'tool_call');
    return {
      parts,
      usage,
      stopReason: hasCalls ? 'tool_use' : finish === 'length' ? 'max_tokens' : finish === 'content_filter' ? 'refusal' : 'end',
      stopDetail: finish,
    };
  }
}

function mergeReasoningDetail(list: Obj[], rd: Obj): void {
  const idx = typeof rd.index === 'number' ? rd.index : list.length;
  const cur = list[idx];
  if (!cur) {
    list[idx] = { ...rd };
    return;
  }
  for (const k of ['text', 'summary', 'data', 'signature']) {
    if (typeof rd[k] === 'string') cur[k] = (cur[k] ?? '') + rd[k];
  }
  for (const [k, v] of Object.entries(rd)) if (!(k in cur)) cur[k] = v;
}

export function parseChatUsage(u: Obj | undefined): Usage {
  if (!u) return { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0, cost: 0 };
  const prompt = u.prompt_tokens ?? u.input_tokens ?? 0;
  const cacheRead = u.prompt_tokens_details?.cached_tokens ?? u.prompt_cache_hit_tokens ?? u.cached_tokens ?? 0;
  const cacheWrite = u.prompt_tokens_details?.cache_write_tokens ?? u.cache_creation_input_tokens ?? u.prompt_tokens_details?.cache_creation_input_tokens ?? 0;
  return {
    input: Math.max(0, prompt - cacheRead - cacheWrite),
    cacheRead,
    cacheWrite,
    output: u.completion_tokens ?? u.output_tokens ?? 0,
    reasoning: u.completion_tokens_details?.reasoning_tokens ?? 0,
    cost: 0,
  };
}

function dataUrl(mediaType: string, data: string): string {
  return `data:${mediaType};base64,${data}`;
}

function toChatMessages(system: string, messages: Message[], model: ResolvedModel, dialect: string): Obj[] {
  const out: Obj[] = [];
  if (system) out.push({ role: 'system', content: system });
  const reasoningField = model.interleaved ?? (dialect === 'deepseek' || dialect === 'moonshot' || dialect === 'zai' ? 'reasoning_content' : undefined);
  for (const m of messages) {
    if (m.role === 'user') {
      const images: Obj[] = [];
      for (const p of m.parts) {
        if (p.type !== 'tool_result') continue;
        out.push({ role: 'tool', tool_call_id: p.callId, content: toolResultText(p) });
        for (const c of p.content) if (c.type === 'image' && model.vision) images.push({ type: 'image_url', image_url: { url: dataUrl(c.mediaType, c.data) } });
      }
      const content: Obj[] = [];
      if (images.length) content.push({ type: 'text', text: 'Images returned by the tool calls above:' }, ...images);
      for (const p of m.parts) {
        if (p.type === 'text' && p.text) content.push({ type: 'text', text: p.text });
        else if (p.type === 'image') {
          if (model.vision) content.push({ type: 'image_url', image_url: { url: dataUrl(p.mediaType, p.data) } });
          else content.push({ type: 'text', text: `[image ${p.name ?? ''} omitted: model has no vision]` });
        }
      }
      if (content.length) {
        const textOnly = content.every((c) => c.type === 'text');
        out.push({ role: 'user', content: textOnly ? content.map((c) => c.text).join('\n\n') : content });
      }
      continue;
    }
    const msg: Obj = { role: 'assistant', content: null };
    const texts: string[] = [];
    const toolCalls: Obj[] = [];
    let reasoning: string | undefined;
    let details: Obj[] | undefined;
    for (const p of m.parts) {
      if (p.type === 'text') texts.push(p.text);
      else if (p.type === 'tool_call') toolCalls.push({ id: p.id, type: 'function', function: { name: p.name, arguments: p.rawInput ?? JSON.stringify(p.input ?? {}) } });
      else if (p.type === 'thinking' && p.format === 'chat' && p.model === model.id) {
        const r = p.replay as { reasoning?: string; details?: Obj[] } | undefined;
        reasoning = (reasoning ?? '') + (r?.reasoning ?? p.text);
        if (r?.details) details = r.details;
      }
    }
    if (texts.length) msg.content = texts.join('\n\n');
    if (toolCalls.length) msg.tool_calls = toolCalls;
    if (reasoningField) msg[reasoningField] = reasoning ?? '';
    if (dialect === 'openrouter' && details) msg.reasoning_details = details;
    if (msg.content === null && !toolCalls.length) msg.content = '';
    out.push(msg);
  }
  return out;
}
