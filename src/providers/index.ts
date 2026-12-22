import type { ResolvedModel } from '../config/models.js';
import { resolveSecret } from '../config/config.js';
import { getDispatcher, makeFetch } from '../net/http.js';
import type { ModelRequest, ModelResponse } from '../core/types.js';
import { AnthropicProvider } from './anthropic.js';
import { ResponsesProvider } from './openai-responses.js';
import { ChatProvider } from './openai-chat.js';
import { AbortedError, ProviderError, classifyError, type Provider } from './base.js';

export { ProviderError, AbortedError } from './base.js';

export function createProvider(model: ResolvedModel, globalProxy?: string): Provider {
  const apiKey = resolveSecret(model.provider.apiKey);
  const fetchFn = makeFetch(getDispatcher(model.provider.proxy, globalProxy));
  switch (model.format) {
    case 'anthropic':
      return new AnthropicProvider(model, apiKey, fetchFn);
    case 'responses':
      return new ResponsesProvider(model, apiKey, fetchFn);
    case 'chat':
      return new ChatProvider(model, apiKey, fetchFn);
    default:
      throw new Error(`Unknown provider format: ${String(model.format)}`);
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new AbortedError());
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new AbortedError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Call a provider with exponential backoff on transient failures (rate limits, overload, network). */
export async function streamWithRetry(provider: Provider, req: ModelRequest, maxAttempts = 8): Promise<ModelResponse> {
  let attempt = 0;
  for (;;) {
    try {
      return await provider.stream(req);
    } catch (err) {
      const e = classifyError(err, req.signal);
      if (e instanceof AbortedError) throw e;
      const pe = e as ProviderError;
      attempt++;
      if (!pe.retryable || attempt >= maxAttempts) throw pe;
      const base = Math.min(60_000, 1000 * 2 ** (attempt - 1));
      const delay = Math.min(120_000, pe.retryAfterMs ?? base + Math.floor(Math.random() * 500));
      req.onEvent?.({ type: 'retry', attempt, delayMs: delay, error: pe.message.slice(0, 200) });
      await sleep(delay, req.signal);
    }
  }
}
