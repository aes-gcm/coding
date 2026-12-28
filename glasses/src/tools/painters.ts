// Who makes pictures: a model for it, with the user's key. Drawings of lines need none of this (svg.ts), nor do photos (look.ts).
import { A } from '../core/addresses.ts';
import { Failure, json } from '../core/http.ts';
import { known } from '../core/services.ts';
import { type PainterId, type Settings, keyOf } from '../core/settings.ts';
import { t } from '../words/index.ts';

type Json = Record<string, any>;
export interface Painter { id: PainterId; name: string; keys: string; /** The quick one first. */ models: string[] }
export const PAINTERS: readonly Painter[] = [
  { id: 'openai', name: 'OpenAI', keys: 'platform.openai.com', models: ['gpt-image-2.5-flare', 'gpt-image-2.6-sunburst'] },
  { id: 'google', name: 'Google Gemini', keys: 'aistudio.google.com', models: ['gemini-3.1-flash-lite-image', 'gemini-nano-banana-3'] },
  { id: 'fal', name: 'fal', keys: 'fal.ai', models: ['fal-ai/flux/schnell', 'fal-ai/flux-2/klein/4b', 'blackforestlabs/flux-3.1/text-to-image'] },
  { id: 'openrouter', name: 'OpenRouter', keys: 'openrouter.ai', models: ['black-forest-labs/flux-3-image-klein', 'google/gemini-nano-banana-3'] },
  { id: 'xai', name: 'xAI', keys: 'console.x.ai', models: ['grok-imagine-image', 'grok-imagine-image-2.0'] },
];
export function chosenPainter(s: Settings): Painter | null {
  if (s.tools.painter !== 'auto') return keyOf(s, s.tools.painter) ? PAINTERS.find((p) => p.id === s.tools.painter)! : null;
  return PAINTERS.find((p) => keyOf(s, p.id)) ?? null;
}

/** Twice as wide as high, like the glasses, where the service can. */
export async function paint(p: Painter, model: string, key: string, prompt: string, signal?: AbortSignal): Promise<string> {
  const base = { name: p.name, signal, wait: 180_000 }, at = known(p.id)?.address ?? '', bearer = { authorization: `Bearer ${key}` };
  const b64 = (j: Json): string => { const d = j.data?.[0]; if (!d?.b64_json) throw new Failure('broken', t('emptyAnswer')); return `data:${d.media_type ?? d.mime_type ?? 'image/jpeg'};base64,${d.b64_json}`; };
  switch (p.id) {
    case 'openai': return b64(await json({ ...base, url: `${at}/images/generations`, headers: bearer, json: { model, prompt, size: '1536x768', quality: 'low', output_format: 'jpeg', output_compression: 85 } }));
    case 'openrouter': return b64(await json({ ...base, url: `${at}/images`, headers: bearer, json: { model, prompt, aspect_ratio: /flux|recraft/.test(model) ? '2:1' : '16:9', resolution: '1K', output_format: 'jpeg' } }));
    case 'xai': return b64(await json({ ...base, url: `${at}/images/generations`, headers: bearer, json: { model, prompt, aspect_ratio: '2:1', resolution: '1k', response_format: 'b64_json' } }));
    case 'google': {
      const j = await json({ ...base, url: `${at}/models/${encodeURIComponent(model)}:generateContent`, headers: { 'x-goog-api-key': key }, json: { contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '16:9', imageSize: '1K' } } } });
      const i = ((j.candidates?.[0]?.content?.parts ?? []) as Json[]).filter((x) => x.inlineData && !x.thought).pop()?.inlineData;
      if (!i) throw new Failure('broken', t('emptyAnswer'));
      return `data:${i.mimeType};base64,${i.data}`;
    }
    case 'fal': {
      const j = await json({ ...base, url: `${A.fal}/${model.split('/').map(encodeURIComponent).join('/')}`, headers: { authorization: `Key ${key}` }, json: { prompt, num_images: 1, output_format: 'jpeg', sync_mode: true, ...(/flux-3\.1/.test(model) ? { aspect_ratio: '2:1', resolution: '1k' } : { image_size: { width: 1280, height: 640 } }) } });
      const u = j.images?.[0]?.url;
      if (typeof u !== 'string' || !u.startsWith('data:image/')) throw new Failure('broken', t('emptyAnswer'));
      return u;
    }
  }
}
