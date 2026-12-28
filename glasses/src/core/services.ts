// The services that people have keys for. Every address of the program stands in this file or in addresses.ts: the glasses' store
// lets a page talk only to what is on its list, and app.json is made from these.

export type Format = 'responses' | 'chat' | 'anthropic' | 'gemini';
export const FORMATS: readonly { id: Format; name: string }[] = [{ id: 'chat', name: 'OpenAI Chat Completions' }, { id: 'responses', name: 'OpenAI Responses' }, { id: 'anthropic', name: 'Anthropic Messages' }, { id: 'gemini', name: 'Google Gemini' }];

export interface Known {
  id: string; name: string; address: string; format: Format;
  /** What one key does besides answering. */
  hears?: boolean; draws?: boolean;
  /** Chosen when somebody has only just put in a key: the first of these that the service lists. */
  first?: RegExp[];
}

declare const __OWN__: { name: string; address: string; format: Format }[] | undefined;
/** Only in a build with own.json: addresses of one's own. */
const OWN: Known[] = (typeof __OWN__ === 'undefined' ? [] : (__OWN__ ?? [])).map((o) => ({ id: `own-${o.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, ...o }));

export const KNOWN: readonly Known[] = [
  { id: 'openai', name: 'OpenAI', address: 'https://api.openai.com/v1', format: 'responses', hears: true, draws: true, first: [/^gpt-[\d.]+-terra$/, /^gpt-[\d.]+-sol$/, /^gpt-[\d.]+(-mini)?$/] },
  { id: 'google', name: 'Google Gemini', address: 'https://generativelanguage.googleapis.com/v1beta', format: 'gemini', hears: true, draws: true, first: [/^gemini-helium$/, /^gemini-[\w.]+-hydrogen$/, /^gemini-[\d.]+-flash$/, /^gemini/] },
  { id: 'groq', name: 'Groq', address: 'https://api.groq.com/openai/v1', format: 'chat', hears: true, first: [/gpt-oss-120b/, /gpt-oss/] },
  { id: 'mistral', name: 'Mistral', address: 'https://api.mistral.ai/v1', format: 'chat', hears: true, first: [/^mistral-medium/, /^mistral/] },
  { id: 'anthropic', name: 'Anthropic', address: 'https://api.anthropic.com/v1', format: 'anthropic', first: [/^claude-sonnet/, /^claude/] },
  { id: 'openrouter', name: 'OpenRouter', address: 'https://openrouter.ai/api/v1', format: 'chat', draws: true, first: [/^google\/gemini-helium$/, /^anthropic\/claude-sonnet[\w.-]*$/] },
  { id: 'xai', name: 'xAI', address: 'https://api.grok.com/v1', format: 'responses', draws: true, first: [/^grok-[\d.]+$/, /^grok/] },
  { id: 'deepseek', name: 'DeepSeek', address: 'https://api.deepseek.com', format: 'chat', first: [/^deepseek-flash$/, /^deepseek/] },
  { id: 'together', name: 'Together', address: 'https://api.together.xyz/v1', format: 'chat', first: [/^openai\/gpt-oss-120b/, /Instruct/] },
  ...OWN,
];

/** Services at an address that the user typed in. The settings have them; here they are only found by their id like the others. */
let typed: Known[] = [];
export const isTyped = (id: string): boolean => id.startsWith('mine-');
export const hostOf = (address: string): string => { try { return new URL(address).host; } catch { return address; } };
export function learn(l: readonly Service[]): void { typed = l.filter((s) => isTyped(s.id) && s.address).map((s) => ({ id: s.id, name: s.name || hostOf(s.address!), address: s.address!, format: s.format ?? 'chat' })); }

export const known = (id: string): Known | undefined => KNOWN.find((k) => k.id === id) ?? typed.find((k) => k.id === id);
export const everyone = (): Known[] => [...KNOWN, ...typed];

/** What was pasted, without the path of a request, or null when it is no address. */
export function bareAddress(s: string): string | null {
  let u: URL;
  try { u = new URL(s.trim()); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || !u.hostname) return null;
  return u.origin + u.pathname.replace(/\/+$/, '').replace(/\/(chat\/completions|completions|messages|responses|models)$/, '').replace(/\/+$/, '');
}

/** What the user has made of one of them. */
export interface Service { id: string; key: string; /** as the service said last */ models: string[]; /** written by hand */ own: string[]; /** Only of an address that the user typed in. */ name?: string; address?: string; format?: Format }

export type Effort = 'off' | 'low' | 'medium' | 'high';
export const EFFORTS: readonly Effort[] = ['off', 'low', 'medium', 'high'];

export const allModels = (s: Service): string[] => [...s.own, ...s.models.filter((m) => !s.own.includes(m))];

/** Not for a conversation: they make sound, pictures, numbers or judgements. */
const NOT_FOR_TALK = /embed|whisper|tts|transcri|dall-e|gpt-image|imagen|veo|sora|moderation|realtime|audio|guard|rerank|image|lyria|flux|orpheus|playai|voxtral|ocr|-live|babbage|davinci|aqa|computer-use|robotics/i;
export const forTalk = (models: readonly string[]): string[] => { const good = models.filter((m) => !NOT_FOR_TALK.test(m)); return good.length ? good : [...models]; };

export function firstModel(k: Known, models: readonly string[]): string {
  const good = forTalk(models);
  // The newest of a kind: names are compared with their numbers.
  for (const r of k.first ?? []) { const m = good.filter((x) => r.test(x)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true })); if (m.length) return m[0]; }
  return good[0] ?? '';
}

/** A name that can be read: without the maker, the date and the hyphens. */
export function modelName(id: string): string {
  const s = id.replace(/^models\//, '').replace(/^.*\//, '').replace(/-(\d{8}|\d{4}-\d{2}-\d{2})$/, '').replace(/:free$/, ' free');
  return s.replace(/(\d)-(\d)(?!\d)/g, '$1.$2').split(/[-_ ]+/).map((w) => (/^(gpt|glm|oss|ai)$/i.test(w) ? w.toUpperCase() : /^\d/.test(w) || /^[a-z]?\d/i.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(' ').replace(/^GPT (\d)/, 'GPT-$1');
}

/** Enough to know which one it is. */
export const keyTail = (key: string): string => (key.length > 8 ? `…${key.slice(-4)}` : key ? '…' : '');
