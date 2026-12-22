// Anthropic Messages API adapter (official SDK). Also serves Anthropic-compatible endpoints
// (GLM, Kimi, MiniMax, DeepSeek...) in a conservative compatibility mode.
import Anthropic from '@anthropic-ai/sdk';
import type { ModelRequest, ModelResponse, Part, Message, Usage } from '../core/types.js';
import type { ResolvedModel } from '../config/models.js';
import { mapEffort, THINKING_BUDGETS, computeCost } from '../config/models.js';
import { classifyError, limitToolImages, sanitizeHistory, safeParseJson, type Provider, ProviderError } from './base.js';
import type { FetchFn } from '../net/http.js';
import { modelInfoFromListing, type ModelInfo } from '../config/discovery.js';

const OFFICIAL_HOSTS = ['api.anthropic.com'];

/** Models whose safety classifiers can decline; on the first-party API they get server-side refusal fallbacks. */
const FALLBACK_MODELS = /^claude-(fable-5-[12]|mythos-5-[12]|opus-5|opus-5-5|sonnet-5-5)$/;
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

export function isOfficialAnthropic(baseUrl?: string): boolean {
  if (!baseUrl) return true;
  try {
    return OFFICIAL_HOSTS.includes(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
}

type Block = Record<string, any>;

export class AnthropicProvider implements Provider {
  private client: Anthropic;
  private official: boolean;
  constructor(private model: ResolvedModel, apiKey: string | undefined, fetchFn: FetchFn) {
    this.official = isOfficialAnthropic(model.provider.baseUrl);
    const headers: Record<string, string | null> = { ...(model.provider.headers ?? {}) };
    const useBearer = model.provider.auth === 'bearer';
    if (!useBearer && apiKey) {
      headers['x-api-key'] = apiKey;
      headers['Authorization'] = null; // the SDK would otherwise send the key as a Bearer token
    }
    if (!this.official && !headers['anthropic-version']) headers['anthropic-version'] = '2023-06-01';
    const base = (model.provider.baseUrl ?? 'https://api.anthropic.com').replace(/\/+$/, '').replace(/\/v1$/, '');
    this.client = new Anthropic({
      apiKey: apiKey ?? 'missing-key',
      baseURL: base,
      fetch: fetchFn as never,
      maxRetries: 0,
      timeout: model.provider.timeoutMs ?? 600_000,
      defaultHeaders: headers as never,
    });
  }

  async listModels(): Promise<ModelInfo[]> {
    const out: ModelInfo[] = [];
    for await (const m of this.client.models.list({ limit: 100 })) out.push(modelInfoFromListing(m as unknown as Record<string, unknown>));
    return out;
  }

  buildBody(req: ModelRequest): Block {
    const m = this.model;
    const messages = toAnthropicMessages(limitToolImages(sanitizeHistory(req.messages), m.vision), m);
    addCacheBreakpoints(messages);
    // Eager input streaming lets large tool inputs (file contents) stream as they are generated.
    // The inputs are parsed strictly and validated before any tool runs.
    const tools: Block[] = req.tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
      ...(this.official ? { eager_input_streaming: true } : {}),
    }));
    if (req.nativeWebSearch && this.official) tools.push({ type: 'web_search_20260318', name: 'web_search', max_uses: 8 });
    let maxTokens = Math.min(m.maxOutput, req.maxOutputTokens ?? 64_000);
    const body: Block = {
      model: m.id,
      max_tokens: maxTokens,
      system: req.system ? [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }] : undefined,
      messages,
      stream: true,
    };
    if (tools.length) body.tools = tools;

    const level = mapEffort(req.effort, m);
    if (m.reasoning === 'anthropic-adaptive') {
      if (level === null) {
        body.thinking = { type: 'disabled' };
      } else {
        body.thinking = this.official ? { type: 'adaptive', display: 'summarized' } : { type: 'adaptive' };
        body.output_config = { effort: level };
      }
    } else if (m.reasoning === 'anthropic-budget' && level !== null && level !== 'none') {
      let budget = THINKING_BUDGETS[level] ?? 16_384;
      if (maxTokens <= budget + 1024) maxTokens = Math.min(m.maxOutput, budget + 8192);
      // When the output limit is smaller than the level's budget, think as much as fits and keep
      // room for the answer, instead of not thinking at all at the highest levels.
      budget = Math.min(budget, maxTokens - 4096);
      if (budget >= 1024) {
        body.max_tokens = maxTokens;
        body.thinking = { type: 'enabled', budget_tokens: budget };
      }
    }
    // On a policy decline, the API re-runs the request on Anthropic's recommended fallback model.
    if (this.official && FALLBACK_MODELS.test(m.id)) {
      body.fallbacks = 'default';
      body.betas = [FALLBACK_BETA];
    }
    Object.assign(body, m.params);
    if (body.fallbacks === null || body.fallbacks === false) {
      delete body.fallbacks;
      if (Array.isArray(body.betas)) body.betas = body.betas.filter((b: string) => b !== FALLBACK_BETA);
    }
    if (Array.isArray(body.betas) && body.betas.length === 0) delete body.betas;
    return body;
  }

  async stream(req: ModelRequest): Promise<ModelResponse> {
    const body = this.buildBody(req);
    try {
      return await this.run(body, req);
    } catch (err) {
      const e = classifyError(err, req.signal);
      // Replayed reasoning refused (edited history, other account...): strip it once and retry.
      if (e instanceof ProviderError && e.thinkingRejected) {
        stripThinking(body.messages);
        return await this.run(body, req).catch((err2) => {
          throw classifyError(err2, req.signal);
        });
      }
      throw e;
    }
  }

  private async run(body: Block, req: ModelRequest): Promise<ModelResponse> {
    const emit = req.onEvent ?? (() => {});
    const opts = { signal: req.signal };
    const stream = (body.betas
      ? await this.client.beta.messages.create(body as never, opts)
      : await this.client.messages.create(body as never, opts)) as unknown as AsyncIterable<Block>;
    const blocks: Block[] = [];
    const partialJson = new Map<number, string>();
    const usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
    let stopReason: string | undefined;
    let stopDetail: string | undefined;

    for await (const ev of stream) {
      switch (ev.type) {
        case 'message_start': {
          const u = ev.message?.usage ?? {};
          usage.input = u.input_tokens ?? 0;
          usage.cacheRead = u.cache_read_input_tokens ?? 0;
          usage.cacheWrite = u.cache_creation_input_tokens ?? 0;
          usage.output = u.output_tokens ?? 0;
          break;
        }
        case 'content_block_start': {
          const b = { ...ev.content_block };
          blocks[ev.index] = b;
          if (b.type === 'thinking' || b.type === 'redacted_thinking') emit({ type: 'thinking_start' });
          else if (b.type === 'tool_use') {
            partialJson.set(ev.index, '');
            emit({ type: 'tool_call_start', id: b.id, name: b.name });
          } else if (b.type === 'server_tool_use') {
            partialJson.set(ev.index, '');
            emit({ type: 'server_tool', summary: `${b.name}` });
          } else if (b.type === 'fallback') {
            emit({ type: 'server_tool', summary: `${b.from?.model ?? 'model'} declined; continuing on ${b.to?.model ?? 'fallback model'}` });
          } else if (b.type === 'text' && b.text) emit({ type: 'text_delta', text: b.text });
          break;
        }
        case 'content_block_delta': {
          const b = blocks[ev.index];
          if (!b) break;
          const d = ev.delta;
          if (d.type === 'text_delta') {
            b.text = (b.text ?? '') + d.text;
            emit({ type: 'text_delta', text: d.text });
          } else if (d.type === 'thinking_delta') {
            b.thinking = (b.thinking ?? '') + d.thinking;
            emit({ type: 'thinking_delta', text: d.thinking });
          } else if (d.type === 'signature_delta') {
            b.signature = (b.signature ?? '') + d.signature;
          } else if (d.type === 'input_json_delta') {
            partialJson.set(ev.index, (partialJson.get(ev.index) ?? '') + d.partial_json);
            if (b.type === 'tool_use') emit({ type: 'tool_call_delta', id: b.id, partialJson: d.partial_json });
          } else if (d.type === 'citations_delta') {
            (b.citations ??= []).push(d.citation);
          }
          break;
        }
        case 'content_block_stop': {
          const b = blocks[ev.index];
          if (b && (b.type === 'tool_use' || b.type === 'server_tool_use') && partialJson.has(ev.index)) {
            const raw = partialJson.get(ev.index) ?? '';
            const parsed = safeParseJson(raw);
            b.input = parsed.ok ? parsed.value : {};
            if (!parsed.ok) b.__raw = raw;
            if (b.type === 'tool_use') emit({ type: 'tool_call_end', id: b.id });
          }
          break;
        }
        case 'message_delta': {
          if (ev.delta?.stop_reason) stopReason = ev.delta.stop_reason;
          if (ev.delta?.stop_details) stopDetail = ev.delta.stop_details?.explanation ?? ev.delta.stop_details?.category;
          const u = ev.usage ?? {};
          if (u.output_tokens !== undefined) usage.output = u.output_tokens;
          if (u.input_tokens) usage.input = u.input_tokens;
          if (u.cache_read_input_tokens) usage.cacheRead = u.cache_read_input_tokens;
          if (u.cache_creation_input_tokens) usage.cacheWrite = u.cache_creation_input_tokens;
          // With fallbacks, top-level usage covers only the final attempt; iterations has every attempt.
          if (Array.isArray(u.iterations) && u.iterations.length > 1) {
            usage.input = usage.cacheRead = usage.cacheWrite = usage.output = 0;
            for (const it of u.iterations) {
              usage.input += it.input_tokens ?? 0;
              usage.cacheRead += it.cache_read_input_tokens ?? 0;
              usage.cacheWrite += it.cache_creation_input_tokens ?? 0;
              usage.output += it.output_tokens ?? 0;
            }
          }
          break;
        }
        case 'error':
          throw new ProviderError(ev.error?.message ?? 'stream error', { retryable: /overloaded|rate|internal|api_error/i.test(ev.error?.type ?? '') });
        default:
          break;
      }
    }

    const parts = fromAnthropicBlocks(blocks.filter(Boolean), this.model);
    const u: Usage = { ...usage, reasoning: 0, cost: 0 };
    u.cost = computeCost(u, this.model);
    req.onEvent?.({ type: 'usage', usage: u });
    return {
      parts,
      usage: u,
      stopReason:
        stopReason === 'tool_use' ? 'tool_use'
        : stopReason === 'end_turn' || stopReason === 'stop_sequence' ? 'end'
        : stopReason === 'max_tokens' || stopReason === 'model_context_window_exceeded' ? 'max_tokens'
        : stopReason === 'refusal' ? 'refusal'
        : stopReason === 'pause_turn' ? 'pause'
        : stopReason ? 'other' : 'end',
      stopDetail,
    };
  }
}

function fromAnthropicBlocks(allBlocks: Block[], model: ResolvedModel): Part[] {
  const parts: Part[] = [];
  // After a mid-output fallback, only text survives from before the last switch point
  // (thinking and tool calls of the declined attempt must not be replayed or run).
  let lastFallback = -1;
  allBlocks.forEach((b, i) => {
    if (b.type === 'fallback') lastFallback = i;
  });
  const blocks = allBlocks.filter((b, i) => i >= lastFallback || b.type === 'text' || b.type === 'fallback');
  for (const b of blocks) {
    switch (b.type) {
      case 'text':
        if (b.text) parts.push({ type: 'text', text: b.text });
        break;
      case 'thinking':
        parts.push({ type: 'thinking', text: b.thinking ?? '', format: 'anthropic', model: model.id, replay: { type: 'thinking', thinking: b.thinking ?? '', signature: b.signature ?? '' } });
        break;
      case 'redacted_thinking':
        parts.push({ type: 'thinking', text: '', format: 'anthropic', model: model.id, replay: { type: 'redacted_thinking', data: b.data } });
        break;
      case 'tool_use':
        parts.push({ type: 'tool_call', id: b.id, name: b.name, input: b.input ?? {}, ...(b.__raw ? { rawInput: b.__raw } : {}) });
        break;
      default: {
        const { __raw, ...item } = b;
        let summary: string | undefined;
        if (b.type === 'server_tool_use') summary = `${b.name}: ${b.input?.query ?? b.input?.url ?? ''}`;
        else if (b.type === 'web_search_tool_result') summary = Array.isArray(b.content) ? `${b.content.length} results` : 'search error';
        parts.push({ type: 'provider', format: 'anthropic', model: model.id, item, summary });
      }
    }
  }
  return parts;
}

function toAnthropicMessages(messages: Message[], model: ResolvedModel): Block[] {
  const out: Block[] = [];
  for (const m of messages) {
    const content: Block[] = [];
    if (m.role === 'user') {
      // tool_result blocks must come first in a user message.
      for (const p of m.parts) {
        if (p.type !== 'tool_result') continue;
        const c: Block[] = p.content.map((x) =>
          x.type === 'text' ? { type: 'text', text: x.text || '(empty)' } : { type: 'image', source: { type: 'base64', media_type: x.mediaType, data: x.data } },
        );
        content.push({ type: 'tool_result', tool_use_id: p.callId, content: c.length ? c : [{ type: 'text', text: '(no output)' }], ...(p.isError ? { is_error: true } : {}) });
      }
      for (const p of m.parts) {
        if (p.type === 'text' && p.text) content.push({ type: 'text', text: p.text });
        else if (p.type === 'image') {
          if (model.vision) content.push({ type: 'image', source: { type: 'base64', media_type: p.mediaType, data: p.data } });
          else content.push({ type: 'text', text: `[image ${p.name ?? ''} omitted: model has no vision]` });
        }
      }
    } else {
      for (const p of m.parts) {
        if (p.type === 'thinking') {
          if (p.format === 'anthropic' && p.model === model.id && p.replay) content.push(p.replay as Block);
        } else if (p.type === 'text') {
          if (p.text) content.push({ type: 'text', text: p.text });
        } else if (p.type === 'tool_call') {
          content.push({ type: 'tool_use', id: p.id, name: p.name, input: p.input ?? {} });
        } else if (p.type === 'provider') {
          if (p.format === 'anthropic' && p.model === model.id) content.push(p.item as Block);
        }
      }
    }
    if (content.length) out.push({ role: m.role, content });
  }
  return out;
}

/** Breakpoints: end of the conversation and end of the previous request's prefix (system is cached separately). */
function addCacheBreakpoints(messages: Block[]): void {
  const mark = (msg: Block | undefined) => {
    if (!msg) return;
    const content = msg.content as Block[];
    for (let i = content.length - 1; i >= 0; i--) {
      const b = content[i]!;
      if (b.type === 'thinking' || b.type === 'redacted_thinking') continue;
      b.cache_control = { type: 'ephemeral' };
      return;
    }
  };
  if (messages.length === 0) return;
  mark(messages[messages.length - 1]);
  // Previous user turn (two messages back in a tool loop).
  for (let i = messages.length - 3; i >= 0; i--) {
    if (messages[i]!.role === 'user') {
      mark(messages[i]);
      break;
    }
  }
}

function stripThinking(messages: Block[]): void {
  for (const m of messages) {
    if (m.role !== 'assistant') continue;
    m.content = (m.content as Block[]).filter((b) => b.type !== 'thinking' && b.type !== 'redacted_thinking');
  }
}
