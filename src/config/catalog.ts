// Model metadata from the models.dev catalog (context windows, prices, reasoning options, base URLs).
// Cached locally in a trimmed form and refreshed in the background once a day.
import { join } from 'node:path';
import { statSync } from 'node:fs';
import { paths } from './paths.js';
import { atomicWriteJson, readJson } from '../util/fsx.js';
import { netFetch } from '../net/http.js';
import type { ProviderFormat } from '../core/types.js';

const CATALOG_URL = 'https://models.dev/api.json';
const CACHE_FILE = join(paths.cache, 'models.json');
const MAX_AGE_MS = 24 * 3600 * 1000;

export interface CatalogModel {
  id: string;
  name: string;
  family?: string;
  reasoning?: boolean;
  reasoningOptions?: Array<{ type: string; values?: string[]; min?: number }>;
  toolCall?: boolean;
  interleaved?: string;
  vision?: boolean;
  context?: number;
  maxOutput?: number;
  cost?: { input?: number; output?: number; cache_read?: number; cache_write?: number; tiers?: Array<Record<string, unknown>> };
  status?: string;
  release?: string;
  npm?: string;
  api?: string;
}

export interface CatalogProvider {
  id: string;
  name: string;
  env: string[];
  npm?: string;
  api?: string;
  doc?: string;
  models: Record<string, CatalogModel>;
}

export type Catalog = Record<string, CatalogProvider>;

let catalog: Catalog | null = null;
let refreshing: Promise<void> | null = null;

/** Base URLs for providers whose catalog entry has no `api` field (they use their own SDK package). */
const KNOWN_BASES: Record<string, { format: ProviderFormat; baseUrl: string }> = {
  openai: { format: 'responses', baseUrl: 'https://api.openai.com/v1' },
  anthropic: { format: 'anthropic', baseUrl: 'https://api.anthropic.com' },
  google: { format: 'chat', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' },
  xai: { format: 'chat', baseUrl: 'https://api.x.ai/v1' },
  groq: { format: 'chat', baseUrl: 'https://api.groq.com/openai/v1' },
  mistral: { format: 'chat', baseUrl: 'https://api.mistral.ai/v1' },
  cerebras: { format: 'chat', baseUrl: 'https://api.cerebras.ai/v1' },
  cohere: { format: 'chat', baseUrl: 'https://api.cohere.ai/compatibility/v1' },
  deepinfra: { format: 'chat', baseUrl: 'https://api.deepinfra.com/v1/openai' },
  openrouter: { format: 'chat', baseUrl: 'https://openrouter.ai/api/v1' },
};

export function formatForNpm(npm: string | undefined): ProviderFormat {
  if (!npm) return 'chat';
  if (npm.includes('anthropic')) return 'anthropic';
  if (npm === '@ai-sdk/openai') return 'responses';
  return 'chat';
}

/** Connection defaults for a catalog provider. */
export function providerConnection(p: CatalogProvider): { format: ProviderFormat; baseUrl?: string } {
  const known = KNOWN_BASES[p.id];
  if (p.api) return { format: formatForNpm(p.npm), baseUrl: p.api.replace(/\/+$/, '') };
  if (known) return known;
  return { format: formatForNpm(p.npm) };
}

function trim(raw: Record<string, any>): Catalog {
  const out: Catalog = {};
  for (const [pid, p] of Object.entries(raw)) {
    if (!p || typeof p !== 'object') continue;
    const models: Record<string, CatalogModel> = {};
    for (const [mid, m] of Object.entries<any>(p.models ?? {})) {
      if (!m || typeof m !== 'object') continue;
      const input: string[] = m.modalities?.input ?? [];
      const output: string[] = m.modalities?.output ?? [];
      if (output.length && !output.includes('text')) continue; // image/audio-only models
      models[mid] = {
        id: m.id ?? mid,
        name: m.name ?? mid,
        family: m.family,
        reasoning: !!m.reasoning,
        reasoningOptions: Array.isArray(m.reasoning_options) ? m.reasoning_options : undefined,
        toolCall: m.tool_call !== false,
        interleaved: m.interleaved?.field,
        vision: input.includes('image'),
        context: m.limit?.context,
        maxOutput: m.limit?.output,
        cost: m.cost
          ? { input: m.cost.input, output: m.cost.output, cache_read: m.cost.cache_read, cache_write: m.cost.cache_write, tiers: m.cost.tiers }
          : undefined,
        status: m.status,
        release: m.release_date,
        npm: m.provider?.npm,
        api: m.provider?.api,
      };
    }
    out[pid] = { id: p.id ?? pid, name: p.name ?? pid, env: p.env ?? [], npm: p.npm, api: p.api, doc: p.doc, models };
  }
  return out;
}

export function getCatalog(): Catalog {
  if (!catalog) catalog = readJson<Catalog>(CACHE_FILE, {});
  return catalog;
}

function cacheAge(): number {
  try {
    return Date.now() - statSync(CACHE_FILE).mtimeMs;
  } catch {
    return Infinity;
  }
}

/** Refresh the catalog if it is stale. Never throws; resolves when done (or immediately if fresh). */
export function refreshCatalog(force = false): Promise<void> {
  if (!force && cacheAge() < MAX_AGE_MS) return Promise.resolve();
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try {
      const res = await netFetch(CATALOG_URL, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) return;
      const raw = (await res.json()) as Record<string, unknown>;
      const trimmed = trim(raw as Record<string, any>);
      if (Object.keys(trimmed).length > 10) {
        atomicWriteJson(CACHE_FILE, trimmed);
        catalog = trimmed;
      }
    } catch {
      // offline: keep the cached copy
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/** The catalog provider serving a base URL (exact URL first, then the host), if any. */
export function catalogProviderForUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const norm = (u: string) => u.replace(/\/+$/, '').replace(/\/v1$/, '');
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return undefined;
  }
  const hostOf = (u: string) => {
    try {
      return new URL(u).hostname;
    } catch {
      return '';
    }
  };
  const bases: Array<[string, string]> = [
    ...Object.entries(KNOWN_BASES).map(([id, b]) => [id, b.baseUrl] as [string, string]),
    ...Object.values(getCatalog()).filter((p) => p.api).map((p) => [p.id, p.api!] as [string, string]),
  ];
  return bases.find(([, b]) => norm(b) === norm(url))?.[0] ?? bases.find(([, b]) => hostOf(b) === host)?.[0];
}

export function catalogReady(): boolean {
  return Object.keys(getCatalog()).length > 0;
}

/** Preferred home provider for well-known model families, used when a model is found in many providers. */
function homeProvider(modelId: string): string[] {
  const id = modelId.toLowerCase();
  if (id.startsWith('claude')) return ['anthropic'];
  if (/^(gpt|o\d|codex|chatgpt)/.test(id)) return ['openai'];
  if (id.startsWith('glm')) return ['zai', 'zhipuai', 'zai-coding-plan'];
  if (id.startsWith('deepseek')) return ['deepseek'];
  if (id.startsWith('kimi') || id.startsWith('moonshot')) return ['moonshotai', 'kimi-code-plan-global'];
  if (id.startsWith('gemini')) return ['google'];
  if (id.startsWith('grok')) return ['xai'];
  if (id.startsWith('qwen')) return ['alibaba'];
  if (id.startsWith('minimax')) return ['minimax'];
  if (id.startsWith('mistral') || id.startsWith('devstral') || id.startsWith('codestral')) return ['mistral'];
  return [];
}

/** Find catalog metadata for a model. `hint` is a catalog provider id or "provider/model". */
export function lookupModel(modelId: string, hint?: string): CatalogModel | undefined {
  const cat = getCatalog();
  if (hint) {
    const [hp, hm] = hint.includes('/') ? [hint.slice(0, hint.indexOf('/')), hint.slice(hint.indexOf('/') + 1)] : [hint, modelId];
    const m = cat[hp]?.models[hm] ?? cat[hp]?.models[modelId];
    if (m) return m;
  }
  for (const pid of homeProvider(modelId)) {
    const m = cat[pid]?.models[modelId];
    if (m) return m;
  }
  // Exact id anywhere (prefer entries with prices).
  let best: CatalogModel | undefined;
  for (const p of Object.values(cat)) {
    const m = p.models[modelId];
    if (m && (!best || (!best.cost && m.cost))) best = m;
  }
  if (best) return best;
  // "vendor/model" ids (OpenRouter style): try the tail.
  if (modelId.includes('/')) return lookupModel(modelId.slice(modelId.lastIndexOf('/') + 1));
  return undefined;
}

export function listProviders(): CatalogProvider[] {
  return Object.values(getCatalog()).sort((a, b) => a.name.localeCompare(b.name));
}

/** Popular providers shown first in the "add provider" picker. */
export const POPULAR_PROVIDERS = [
  'anthropic', 'openai', 'openrouter', 'zai-coding-plan', 'zai', 'zhipuai', 'deepseek', 'moonshotai',
  'kimi-code-plan-global', 'minimax', 'google', 'xai', 'alibaba', 'groq', 'mistral', 'ollama-cloud', 'lmstudio',
];
