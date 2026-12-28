// Everything the user has chosen, in one place. What an older or a newer version has written is read as far as it is understood.
import { type Effort, FORMATS, type Service, bareAddress, isTyped } from './services.ts';
import type { Store } from './store.ts';

export type Kit = 'web' | 'wiki' | 'weather' | 'place' | 'pictures' | 'memory';
export const KITS: readonly Kit[] = ['web', 'wiki', 'weather', 'place', 'pictures', 'memory'];
export type VoiceId = 'elevenlabs' | 'soniox' | 'deepgram' | 'assemblyai' | 'openai' | 'google' | 'groq' | 'mistral';
export type SearchId = 'serper' | 'tavily' | 'exa';
export type PainterId = 'openai' | 'google' | 'fal' | 'openrouter' | 'xai';

/** A server with tools. `via`: the page may call it itself, or only the service of the model may (Anthropic, OpenAI). */
export interface McpServer { id: string; name: string; address: string; key: string; on: boolean; via: 'page' | 'model' }
export interface Fact { id: string; text: string; at: number }

export interface Settings {
  v: 1;
  services: Service[];
  chosen: { service: string; model: string } | null;
  effort: Effort;
  /** Keys that belong to no service of answers. */
  keys: Record<string, string>;
  voice: { with: 'auto' | VoiceId; language: string; words: string[]; mic: 'glasses' | 'phone'; pause: number };
  tools: { on: boolean; off: Kit[]; ask: boolean; search: 'auto' | 'model' | SearchId; painter: 'auto' | PainterId; painterModel: string };
  memory: Fact[];
  servers: McpServer[];
  /** Empty: as the phone. */
  language: string;
  instructions: string;
  phrases: string[];
  /** Two or three short questions to go on with, after an answer. */
  ideas: boolean;
  tilt: boolean;
  /** A tap begins to speak, too: for those whose Even app gives holding to something else. */
  tapSpeaks: boolean;
}

export const fresh = (): Settings => ({
  v: 1, services: [], chosen: null, effort: 'low', keys: {},
  voice: { with: 'auto', language: '', words: [], mic: 'glasses', pause: 2 },
  tools: { on: true, off: ['place'], ask: true, search: 'auto', painter: 'auto', painterModel: '' },
  memory: [], servers: [], language: '', instructions: '', phrases: [], ideas: true, tilt: false, tapSpeaks: false,
});

const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

/** The values of `saved` where they are of the kind that `base` has. */
function onto<T>(base: T, saved: unknown): T {
  if (Array.isArray(base)) return (Array.isArray(saved) ? saved : base) as T;
  if (isObject(base)) {
    if (!isObject(saved)) return base;
    const out: Record<string, unknown> = { ...base };
    // Names that are not known are kept: a newer version may have written them.
    for (const [k, v] of Object.entries(saved)) out[k] = k in base ? onto((base as Record<string, unknown>)[k], v) : v;
    return out as T;
  }
  if (base === null) return (saved === undefined ? base : saved) as T;
  return (typeof saved === typeof base ? saved : base) as T;
}

const text = (x: unknown): string => (typeof x === 'string' ? x : '');
const texts = (x: unknown): string[] => (Array.isArray(x) ? x.filter((y): y is string => typeof y === 'string') : []);

export function read(saved: unknown): Settings {
  const s = onto(fresh(), saved);
  s.services = s.services.filter(isObject).map((x) => ({ id: text(x.id), key: text(x.key), models: texts(x.models), own: texts(x.own), ...(isTyped(text(x.id)) ? { name: text(x.name), address: bareAddress(text(x.address)) ?? '', format: FORMATS.find((f) => f.id === x.format)?.id ?? 'chat' } : {}) })).filter((x) => x.id && (!isTyped(x.id) || x.address));
  s.servers = s.servers.filter(isObject).map((x) => ({ id: text(x.id), name: text(x.name), address: text(x.address), key: text(x.key), on: x.on !== false, via: x.via === 'model' ? 'model' as const : 'page' as const })).filter((x) => x.id && x.address);
  s.memory = s.memory.filter(isObject).map((x) => ({ id: text(x.id), text: text(x.text), at: Number(x.at) || 0 })).filter((x) => x.text);
  s.keys = Object.fromEntries(Object.entries(s.keys).filter(([, v]) => typeof v === 'string'));
  s.phrases = texts(s.phrases);
  s.voice.words = texts(s.voice.words);
  s.tools.off = texts(s.tools.off).filter((k): k is Kit => (KITS as readonly string[]).includes(k));
  if (!['off', 'low', 'medium', 'high'].includes(s.effort)) s.effort = 'low';
  if (!isObject(s.chosen) || !text(s.chosen.model) || !text(s.chosen.service)) s.chosen = null;
  s.voice.pause = Math.min(6, Math.max(1, Number(s.voice.pause) || 2));
  return s;
}

export async function load(store: Store): Promise<Settings> {
  // Two copies, written one after the other: if the phone dies between them, one is whole.
  return read((await store.read('settings')) ?? (await store.read('settings.copy')));
}
export async function save(store: Store, s: Settings): Promise<void> { await store.write('settings', s); await store.write('settings.copy', s); }

/** The key of a service, wherever it was typed in. */
export const keyOf = (s: Settings, id: string): string => (s.services.find((x) => x.id === id)?.key || s.keys[id] || '').trim();
