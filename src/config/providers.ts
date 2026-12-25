// Adding providers and their models: what /provider and the first start do in the terminal, and the settings of the
// macOS app in a window. Here is only what is written and asked; how it looks is theirs.
import { deepMerge, loadConfig, saveGlobal, setGlobalKey, type Config, type GroupConfig, type ModelConfig, type ProviderConfig } from './config.js';
import { listModelRefs, resolveModel } from './models.js';
import { modelConfigFrom, type ModelInfo } from './discovery.js';
import { getCatalog, type CatalogModel, type CatalogProvider } from './catalog.js';
import { paths } from './paths.js';
import { createProvider } from '../providers/index.js';
import { setGlobalProxy } from '../net/http.js';
import type { ProviderFormat } from '../core/types.js';

export const FORMATS: Array<{ format: ProviderFormat; label: string; description: string }> = [
  { format: 'chat', label: 'OpenAI Chat Completions', description: '/v1/chat/completions: most compatible APIs (DeepSeek, GLM, Kimi, Qwen, OpenRouter, vLLM, Ollama…)' },
  { format: 'responses', label: 'OpenAI Responses', description: '/v1/responses: OpenAI and compatible endpoints' },
  { format: 'anthropic', label: 'Anthropic Messages', description: '/v1/messages: Anthropic and compatible endpoints' },
];

/** The variable of the environment that holds a key for this provider now. */
export function envKeyFor(p: CatalogProvider): string | undefined {
  return p.env.find((e) => /KEY|TOKEN/i.test(e) && process.env[e]?.trim());
}

export function uniqueKey(base: string, taken: Record<string, unknown>): string {
  const clean = base.replace(/[^A-Za-z0-9_.-]/g, '-').replace(/^-+|-+$/g, '') || 'provider';
  if (!taken[clean]) return clean;
  for (let i = 2; ; i++) if (!taken[`${clean}-${i}`]) return `${clean}-${i}`;
}

/** What to call a provider that is given by its address; null when that is no address. */
export function nameForAddress(url: string): string | null {
  try {
    const u = new URL(url.trim());
    if (!/^https?:$/.test(u.protocol)) return null;
    const h = u.hostname;
    return /^(localhost|127\.|\[?::1)/.test(h) || /^\d+\.\d+\.\d+\.\d+$/.test(h) ? 'local' : h.replace(/^(api|www)\./, '').split('.')[0] || 'custom';
  } catch {
    return null;
  }
}

export const cleanAddress = (url: string): string => url.trim().replace(/\/+$/, '');

export interface Available {
  id: string;
  /** models.dev metadata (known providers). */
  meta?: CatalogModel;
  /** What the provider's own listing says. */
  info?: ModelInfo;
}

/**
 * Models served by a provider: the list from its API, merged with catalog metadata. `listed`: how many the API named;
 * `error`: why it could not be asked (the catalog's are given then).
 */
export async function availableModels(cfg: Config, providerKey: string): Promise<{ models: Available[]; listed: number; error?: string }> {
  const prov = cfg.providers[providerKey];
  if (!prov) return { models: [], listed: 0, error: 'There is no such provider.' };
  const catModels = prov.catalog ? Object.values(getCatalog()[prov.catalog]?.models ?? {}) : [];
  let live: ModelInfo[] = [];
  let error: string | undefined;
  const m = resolveModel(deepMerge(cfg, {}), `${providerKey}:probe`);
  if (m) {
    try {
      setGlobalProxy(cfg.proxy);
      const p = createProvider(m, cfg.proxy);
      live = (await Promise.race([p.listModels?.() ?? Promise.resolve([]), new Promise<ModelInfo[]>((_, rej) => setTimeout(() => rej(new Error('timeout')), 15_000).unref())])) ?? [];
    } catch (e) {
      error = (e as Error).message;
    }
  }
  const byId = new Map<string, CatalogModel>();
  for (const cm of catModels) byId.set(cm.id, cm);
  const seen = new Set<string>();
  const models: Available[] = (live.length
    ? live.map((info) => ({ id: info.id, info, meta: byId.get(info.id) }))
    : catModels.filter((c) => c.toolCall !== false && c.status !== 'deprecated').map((c) => ({ id: c.id, meta: c }))
  ).filter((x) => !seen.has(x.id) && !!seen.add(x.id));
  // Newest first when release dates are known, then by name.
  models.sort((a, b) => (b.meta?.release ?? '').localeCompare(a.meta?.release ?? '') || a.id.localeCompare(b.id));
  return { models, listed: live.length, ...(error ? { error } : {}) };
}

/** The ids of a provider's models that are in a group already. */
export function idsInUse(cfg: Config, providerKey: string): Set<string> {
  return new Set(listModelRefs(cfg).filter((r) => (r.model.provider ?? cfg.groups[r.group]?.provider) === providerKey).map((r) => r.model.id ?? r.key));
}

/** Put models of a provider into a group, new or existing. Returns their references. */
export function addToGroup(cfg: Config, providerKey: string, group: string, ids: string[], found: Available[]): string[] {
  const prov = cfg.providers[providerKey];
  if (!prov) throw new Error('There is no such provider.');
  const grp: GroupConfig = cfg.groups[group] ?? { provider: providerKey, models: {} };
  const patch: Record<string, ModelConfig> = {};
  const refs: string[] = [];
  for (const id of ids) {
    const key = id.replace(/^.*\//, '').replace(/[^A-Za-z0-9_.:-]/g, '-');
    let k = key;
    for (let i = 2; (grp.models[k] && (grp.models[k]!.id ?? k) !== id) || (patch[k] && (patch[k]!.id ?? k) !== id); i++) k = `${key}-${i}`;
    // Catalog models resolve their metadata on their own; others keep what the listing told us.
    const f = found.find((m) => m.id === id);
    const mc: ModelConfig = f?.info && !f.meta ? modelConfigFrom(f.info, prov) : {};
    if (k !== id) mc.id = id;
    if ((grp.provider ?? providerKey) !== providerKey) mc.provider = providerKey;
    patch[k] = mc;
    refs.push(`${group}/${k}`);
  }
  saveGlobal({ groups: { [group]: { ...(cfg.groups[group] ? {} : { provider: providerKey }), models: patch } } });
  return refs;
}

const raw = <T>(key: string): Record<string, T> => ({ ...((loadConfig(paths.home).global[key] as Record<string, T>) ?? {}) });

/** Change a provider in the user's settings (undefined removes a value), or remove it with null. */
export function changeProvider(key: string, patch: Partial<ProviderConfig> | null, known?: ProviderConfig): void {
  const all = raw<ProviderConfig>('providers');
  if (patch === null) delete all[key];
  else {
    const next = { ...(all[key] ?? known), ...patch } as unknown as Record<string, unknown>;
    for (const [k, v] of Object.entries(next)) if (v === undefined) delete next[k];
    all[key] = next as unknown as ProviderConfig;
  }
  setGlobalKey('providers', all);
}

/** Change the groups in the user's settings as a whole; `change` returns false when there is nothing to write. */
export function changeGroups(change: (groups: Record<string, GroupConfig>) => boolean | void): void {
  const all = raw<GroupConfig>('groups');
  if (change(all) !== false) setGlobalKey('groups', all);
}

export function renameGroup(from: string, to: string): void {
  const name = to.trim();
  if (!name || name === from) return;
  changeGroups((g) => {
    if (!g[from]) return false;
    if (g[name]) throw new Error(`There is a group "${name}" already.`);
    // In its place: the order of the groups is what the user sees.
    const entries = Object.entries(g).map(([k, v]) => [k === from ? name : k, v] as const);
    for (const k of Object.keys(g)) delete g[k];
    for (const [k, v] of entries) g[k] = v;
  });
  const m = loadConfig(paths.home).config.model;
  if (m?.startsWith(from + '/')) saveGlobal({ model: name + m.slice(from.length) });
}
