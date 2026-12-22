// OpenAI Responses API adapter (stateless: store=false, encrypted reasoning replayed verbatim).
import OpenAI from 'openai';
import type { ModelRequest, ModelResponse, Part, Message, Usage } from '../core/types.js';
import type { ResolvedModel } from '../config/models.js';
import { mapEffort, computeCost } from '../config/models.js';
import { classifyError, limitToolImages, sanitizeHistory, safeParseJson, type Provider, ProviderError } from './base.js';
import type { FetchFn } from '../net/http.js';
import { modelsOf, type ModelInfo } from '../config/discovery.js';

type Item = Record<string, any>;

let summaryUnsupported = false;

function isOfficialOpenAI(baseUrl?: string): boolean {
  if (!baseUrl) return true;
  try {
    return new URL(baseUrl).hostname === 'api.openai.com';
  } catch {
    return false;
  }
}

export class ResponsesProvider implements Provider {
  private client: OpenAI;
  private official: boolean;
  constructor(private model: ResolvedModel, apiKey: string | undefined, fetchFn: FetchFn) {
    this.official = isOfficialOpenAI(model.provider.baseUrl);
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

  buildBody(req: ModelRequest): Item {
    const m = this.model;
    const body: Item = {
      model: m.id,
      instructions: req.system,
      input: toResponsesInput(limitToolImages(sanitizeHistory(req.messages), m.vision), m),
      store: false,
      stream: true,
      parallel_tool_calls: true,
    };
    const tools: Item[] = req.tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters, strict: false }));
    if (req.nativeWebSearch && this.official) tools.push({ type: 'web_search' });
    if (tools.length) {
      body.tools = tools;
      body.tool_choice = 'auto';
    }
    if (m.reasoning === 'openai' || m.reasoning === 'openrouter') {
      const level = mapEffort(req.effort, m);
      if (level !== null) {
        body.reasoning = { effort: level, ...(summaryUnsupported ? {} : { summary: 'auto' }) };
        body.include = ['reasoning.encrypted_content'];
      }
    }
    if (req.cacheKey && this.official) body.prompt_cache_key = req.cacheKey;
    if (this.official) body.stream_options = { include_obfuscation: false };
    if (req.maxOutputTokens) body.max_output_tokens = req.maxOutputTokens;
    Object.assign(body, m.params);
    return body;
  }

  async stream(req: ModelRequest): Promise<ModelResponse> {
    const body = this.buildBody(req);
    try {
      return await this.run(body, req);
    } catch (err) {
      const e = classifyError(err, req.signal);
      // Reasoning summaries need a verified organization; retry once without them.
      if (e instanceof ProviderError && e.status === 400 && body.reasoning?.summary && /summar|verif/i.test(e.message)) {
        summaryUnsupported = true;
        delete body.reasoning.summary;
        return await this.run(body, req).catch((err2) => {
          throw classifyError(err2, req.signal);
        });
      }
      // Encrypted reasoning from another account/model refused: drop replayed reasoning once.
      if (e instanceof ProviderError && e.thinkingRejected) {
        body.input = (body.input as Item[]).filter((it) => it.type !== 'reasoning');
        return await this.run(body, req).catch((err2) => {
          throw classifyError(err2, req.signal);
        });
      }
      throw e;
    }
  }

  private async run(body: Item, req: ModelRequest): Promise<ModelResponse> {
    const emit = req.onEvent ?? (() => {});
    const stream = (await this.client.responses.create(body as never, { signal: req.signal })) as unknown as AsyncIterable<Item>;
    const items: Item[] = [];
    const callIdByItem = new Map<string, string>();
    const summarySeen = new Map<string, number>();
    let final: Item | undefined;

    for await (const ev of stream) {
      switch (ev.type) {
        case 'response.output_item.added': {
          const it = ev.item ?? {};
          if (it.type === 'function_call') {
            callIdByItem.set(it.id, it.call_id);
            emit({ type: 'tool_call_start', id: it.call_id, name: it.name });
          } else if (it.type === 'reasoning') {
            emit({ type: 'thinking_start' });
          } else if (it.type === 'web_search_call') {
            emit({ type: 'server_tool', summary: 'web search' });
          }
          break;
        }
        case 'response.output_text.delta':
          emit({ type: 'text_delta', text: ev.delta ?? '' });
          break;
        case 'response.refusal.delta':
          emit({ type: 'text_delta', text: ev.delta ?? '' });
          break;
        case 'response.reasoning_summary_text.delta':
        case 'response.reasoning_text.delta': {
          const key = `${ev.item_id}:${ev.summary_index ?? ev.content_index ?? 0}`;
          if (!summarySeen.has(key)) {
            if (summarySeen.size > 0) emit({ type: 'thinking_delta', text: '\n\n' });
            summarySeen.set(key, 1);
          }
          emit({ type: 'thinking_delta', text: ev.delta ?? '' });
          break;
        }
        case 'response.function_call_arguments.delta': {
          const callId = callIdByItem.get(ev.item_id);
          if (callId) emit({ type: 'tool_call_delta', id: callId, partialJson: ev.delta ?? '' });
          break;
        }
        case 'response.output_item.done': {
          const it = ev.item ?? {};
          items[ev.output_index ?? items.length] = it;
          if (it.type === 'function_call') emit({ type: 'tool_call_end', id: it.call_id });
          break;
        }
        case 'response.completed':
        case 'response.incomplete':
        case 'response.failed':
          final = ev.response;
          break;
        case 'error':
          throw new ProviderError(ev.message ?? ev.error?.message ?? 'stream error', {
            retryable: /rate|overload|server_error|internal/i.test(String(ev.code ?? ev.error?.code ?? '')),
            contextOverflow: /context_length|context window/i.test(String(ev.code ?? '') + (ev.message ?? '')),
          });
        default:
          break;
      }
    }

    if (final?.status === 'failed') {
      const err = final.error ?? {};
      throw new ProviderError(err.message ?? 'response failed', {
        retryable: /rate|overload|server_error/i.test(String(err.code ?? '')),
        contextOverflow: /context_length/i.test(String(err.code ?? '')),
      });
    }
    const output: Item[] = Array.isArray(final?.output) && final!.output.length ? final!.output : items.filter(Boolean);
    const parts = fromResponsesOutput(output, this.model);
    const u = final?.usage ?? {};
    const cached = u.input_tokens_details?.cached_tokens ?? 0;
    const written = u.input_tokens_details?.cache_write_tokens ?? 0;
    const usage: Usage = {
      input: Math.max(0, (u.input_tokens ?? 0) - cached - written),
      cacheRead: cached,
      cacheWrite: written,
      output: u.output_tokens ?? 0,
      reasoning: u.output_tokens_details?.reasoning_tokens ?? 0,
      cost: 0,
    };
    usage.cost = computeCost(usage, this.model);
    emit({ type: 'usage', usage });
    const hasCalls = parts.some((p) => p.type === 'tool_call');
    const reason = final?.incomplete_details?.reason;
    return {
      parts,
      usage,
      stopReason: hasCalls ? 'tool_use' : reason === 'max_output_tokens' ? 'max_tokens' : reason === 'content_filter' ? 'refusal' : 'end',
      stopDetail: reason,
    };
  }
}

function fromResponsesOutput(output: Item[], model: ResolvedModel): Part[] {
  const parts: Part[] = [];
  const replay = (item: Item) => {
    const { created_by: _c, ...rest } = item;
    return { format: 'responses' as const, model: model.id, item: rest };
  };
  for (const it of output) {
    switch (it.type) {
      case 'reasoning': {
        const summary = (it.summary ?? []).map((s: Item) => s.text ?? '').filter(Boolean).join('\n\n');
        const content = (it.content ?? []).map((c: Item) => c.text ?? '').filter(Boolean).join('\n\n');
        parts.push({ type: 'thinking', text: summary || content, format: 'responses', model: model.id, replay: replay(it).item });
        break;
      }
      case 'message': {
        const text = (it.content ?? [])
          .map((c: Item) => (c.type === 'output_text' ? c.text : c.type === 'refusal' ? c.refusal : ''))
          .join('');
        parts.push({ type: 'text', text, replay: replay(it) });
        break;
      }
      case 'function_call': {
        const parsed = safeParseJson(it.arguments ?? '');
        parts.push({
          type: 'tool_call',
          id: it.call_id,
          name: it.name,
          input: parsed.ok ? parsed.value : {},
          ...(parsed.ok ? {} : { rawInput: it.arguments }),
          replay: replay(it),
        });
        break;
      }
      default: {
        let summary: string | undefined;
        if (it.type === 'web_search_call') summary = `web search: ${it.action?.query ?? ''}`;
        parts.push({ type: 'provider', format: 'responses', model: model.id, item: replay(it).item, summary });
      }
    }
  }
  return parts;
}

function dataUrl(mediaType: string, data: string): string {
  return `data:${mediaType};base64,${data}`;
}

function toResponsesInput(messages: Message[], model: ResolvedModel): Item[] {
  const input: Item[] = [];
  for (const m of messages) {
    if (m.role === 'user') {
      const content: Item[] = [];
      for (const p of m.parts) {
        if (p.type === 'tool_result') {
          const hasImage = p.content.some((c) => c.type === 'image');
          const output = hasImage
            ? p.content.map((c) => (c.type === 'text' ? { type: 'input_text', text: c.text } : { type: 'input_image', image_url: dataUrl(c.mediaType, c.data) }))
            : p.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n') || '(no output)';
          input.push({ type: 'function_call_output', call_id: p.callId, output });
        } else if (p.type === 'text' && p.text) content.push({ type: 'input_text', text: p.text });
        else if (p.type === 'image') {
          if (model.vision) content.push({ type: 'input_image', image_url: dataUrl(p.mediaType, p.data) });
          else content.push({ type: 'input_text', text: `[image ${p.name ?? ''} omitted: model has no vision]` });
        }
      }
      if (content.length) input.push({ type: 'message', role: 'user', content });
      continue;
    }
    for (const p of m.parts) {
      if (p.type === 'thinking') {
        if (p.format === 'responses' && p.model === model.id && p.replay) input.push(p.replay as Item);
      } else if (p.type === 'text') {
        if (p.replay && p.replay.format === 'responses' && p.replay.model === model.id) input.push(p.replay.item as Item);
        else if (p.text) input.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: p.text }] });
      } else if (p.type === 'tool_call') {
        if (p.replay && p.replay.format === 'responses' && p.replay.model === model.id) input.push(p.replay.item as Item);
        else input.push({ type: 'function_call', call_id: p.id, name: p.name, arguments: p.rawInput ?? JSON.stringify(p.input ?? {}) });
      } else if (p.type === 'provider') {
        if (p.format === 'responses' && p.model === model.id) input.push(p.item as Item);
      }
    }
  }
  return input;
}
