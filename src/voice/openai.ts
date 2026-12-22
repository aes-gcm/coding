// OpenAI speech-to-text, batch only: the whole recording in one /v1/audio/transcriptions request.
import { FormData } from 'undici';
import { SttHttpError, apiUrl, postForm, wavBlob } from './elevenlabs.js';

export const DEFAULT_OPENAI_BASE = 'https://api.openai.com';
/** Newest first: an account without access to the newest model falls back to the next. */
export const OPENAI_MODELS = ['gpt-transcribe', 'gpt-4o-mini-transcribe'];

/** API origin (or a base ending in /v1). CODING_OPENAI_BASE overrides it; tests point it at a local mock. */
export function openaiBase(): string {
  return (process.env.CODING_OPENAI_BASE?.trim() || DEFAULT_OPENAI_BASE).replace(/\/+$/, '');
}

export function openaiUrl(path: string): string {
  return apiUrl(openaiBase(), path);
}

export interface OpenAIBatchOptions {
  apiKey: string;
  /** Explicit model id; undefined tries OPENAI_MODELS in order. */
  model?: string;
  language?: string;
  signal?: AbortSignal;
  /** This request's proxy (undefined = the global one). */
  proxy?: string;
}

export async function openaiTranscribe(pcm: Buffer, o: OpenAIBatchOptions): Promise<string> {
  const models = o.model ? [o.model] : OPENAI_MODELS;
  const file = wavBlob(pcm);
  for (let i = 0; ; i++) {
    const model = models[i];
    const form = new FormData();
    form.append('model', model);
    form.append('response_format', 'json');
    if (o.language) {
      // gpt-transcribe takes a list of expected languages; the older models a single `language`.
      if (/^gpt-transcribe/.test(model)) form.append('languages[]', o.language);
      else form.append('language', o.language);
    }
    form.append('file', file, 'audio.wav');
    try {
      const j = (await postForm('OpenAI', openaiUrl('/audio/transcriptions'), { authorization: `Bearer ${o.apiKey}` }, form, o.signal, o.proxy)) as { text?: unknown } | null;
      return typeof j?.text === 'string' ? j.text.trim() : '';
    } catch (e) {
      if (isModelError(e) && i + 1 < models.length) continue;
      throw e;
    }
  }
}

/** A 4xx about the model itself (unknown id, no access), as opposed to the key, quota or the audio. */
function isModelError(e: unknown): boolean {
  if (!(e instanceof SttHttpError) || e.status < 400 || e.status >= 500) return false;
  try {
    const err = (JSON.parse(e.body) as { error?: { code?: unknown; param?: unknown; message?: unknown } } | null)?.error;
    if (err?.code === 'model_not_found' || err?.param === 'model') return true;
    return /model/i.test(String(err?.message ?? ''));
  } catch {
    return /model/i.test(e.body);
  }
}
