import type { Config, ModelConfig, PriceConfig, ProviderConfig, ReasoningStyle } from './config.js';
import { lookupModel, getCatalog, type CatalogModel } from './catalog.js';
import type { Effort, ProviderFormat, Usage } from '../core/types.js';

export interface ResolvedModel {
  /** "Group/key" reference stored in config and chats. */
  ref: string;
  group: string;
  key: string;
  /** API model id. */
  id: string;
  name: string;
  providerKey: string;
  provider: ProviderConfig;
  format: ProviderFormat;
  context: number;
  maxOutput: number;
  price?: PriceConfig;
  reasoning: Exclude<ReasoningStyle, 'auto'>;
  /** Effort vocabulary the model accepts, lowest first. */
  efforts: string[];
  /** Thinking can be switched off entirely. */
  canDisableThinking: boolean;
  interleaved?: string;
  vision: boolean;
  params: Record<string, unknown>;
  meta?: CatalogModel;
}

const ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

export function listModelRefs(config: Config): Array<{ ref: string; group: string; key: string; model: ModelConfig }> {
  const out: Array<{ ref: string; group: string; key: string; model: ModelConfig }> = [];
  for (const [g, grp] of Object.entries(config.groups ?? {})) {
    for (const [k, m] of Object.entries(grp.models ?? {})) out.push({ ref: `${g}/${k}`, group: g, key: k, model: m ?? {} });
  }
  return out;
}

function detectReasoning(id: string, format: ProviderFormat, providerKey: string, meta?: CatalogModel, baseUrl?: string): Exclude<ReasoningStyle, 'auto'> {
  const lid = id.toLowerCase();
  const opts = meta?.reasoningOptions ?? [];
  const hasEffort = opts.some((o) => o.type === 'effort');
  const hasBudget = opts.some((o) => o.type === 'budget_tokens');
  const hasToggle = opts.some((o) => o.type === 'toggle');
  if (meta && meta.reasoning === false) return 'none';
  if (format === 'anthropic') {
    if (/claude/.test(lid)) {
      // Claude 4.6+ (and 5.x) use adaptive thinking + effort; older ones need budgets.
      if (hasEffort && !hasBudget) return 'anthropic-adaptive';
      if (/claude-(opus|sonnet|haiku|fable|mythos)-(4-[6-9]|[5-9])/.test(lid) || /claude-(fable|mythos)/.test(lid)) return 'anthropic-adaptive';
      return 'anthropic-budget';
    }
    // Anthropic-compatible third parties (GLM, Kimi, MiniMax, DeepSeek): budget-style thinking.
    return meta?.reasoning || hasBudget || hasToggle || hasEffort ? 'anthropic-budget' : 'none';
  }
  if (format === 'responses') return meta && !meta.reasoning ? 'none' : 'openai';
  // chat completions
  if (providerKey.includes('openrouter') || (baseUrl ?? '').includes('openrouter.ai')) return 'openrouter';
  if (/^(glm|deepseek|kimi|moonshot)/.test(lid.replace(/^.*\//, '')) && hasToggle) return 'thinking-toggle';
  if (hasEffort) return 'openai';
  if (hasToggle) return 'thinking-toggle';
  if (/^(o\d|gpt-5|gpt-6)/.test(lid)) return 'openai';
  return meta?.reasoning ? 'openai' : 'none';
}

function effortVocabulary(style: Exclude<ReasoningStyle, 'auto'>, meta?: CatalogModel, override?: string[]): string[] {
  if (override?.length) return [...override].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
  const fromMeta = meta?.reasoningOptions?.find((o) => o.type === 'effort')?.values;
  if (fromMeta?.length) return [...fromMeta].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
  switch (style) {
    case 'anthropic-adaptive':
      return ['low', 'medium', 'high', 'xhigh', 'max'];
    case 'anthropic-budget':
      return ['low', 'medium', 'high', 'xhigh', 'max'];
    case 'openai':
    case 'openrouter':
      return ['minimal', 'low', 'medium', 'high'];
    case 'thinking-toggle':
      return ['high'];
    default:
      return [];
  }
}

export function resolveModel(config: Config, ref: string | undefined): ResolvedModel | undefined {
  if (!ref) return undefined;
  const all = listModelRefs(config);
  let hit = all.find((m) => m.ref === ref) ?? all.find((m) => m.key === ref) ?? all.find((m) => (m.model.id ?? m.key) === ref);
  if (!hit) {
    const lower = ref.toLowerCase();
    hit = all.find((m) => m.ref.toLowerCase() === lower || m.key.toLowerCase() === lower);
  }
  if (hit) {
    const grp = config.groups[hit.group];
    const providerKey = hit.model.provider ?? grp?.provider;
    if (!providerKey) return undefined;
    return build(config, hit.group, hit.key, hit.model, providerKey);
  }
  // Ad-hoc "provider:model-id" reference (not in any group).
  const colon = ref.indexOf(':');
  if (colon > 0) {
    const providerKey = ref.slice(0, colon);
    const id = ref.slice(colon + 1);
    if (config.providers[providerKey]) return build(config, providerKey, id, { id }, providerKey);
  }
  return undefined;
}

function build(config: Config, group: string, key: string, m: ModelConfig, providerKey: string): ResolvedModel | undefined {
  const provider = config.providers[providerKey];
  if (!provider) return undefined;
  const id = m.id ?? key;
  const meta = lookupModel(id, m.catalog ?? provider.catalog);
  const format = provider.format;
  const reasoning = m.reasoning && m.reasoning !== 'auto' ? m.reasoning : detectReasoning(id, format, providerKey, meta, provider.baseUrl);
  const efforts = effortVocabulary(reasoning, meta, m.efforts);
  const toggle = !!meta?.reasoningOptions?.some((o) => o.type === 'toggle');
  const canDisable =
    reasoning === 'none'
      ? false
      : reasoning === 'anthropic-budget' || reasoning === 'thinking-toggle' || efforts.includes('none') || toggle;
  // Model facts (context, reasoning) carry over from any catalog entry with this id, but prices are
  // the provider's own: only take them from the catalog of the provider actually serving the model.
  const price = m.price ?? (m.catalog ?? provider.catalog ? priceFromMeta(meta) : undefined);
  return {
    ref: `${group}/${key}`,
    group,
    key,
    id,
    name: m.name ?? meta?.name ?? key,
    providerKey,
    provider,
    format,
    context: m.context ?? meta?.context ?? 128_000,
    maxOutput: m.maxOutput ?? meta?.maxOutput ?? 32_000,
    price,
    reasoning,
    efforts,
    canDisableThinking: canDisable,
    interleaved: m.interleaved ?? meta?.interleaved,
    vision: m.vision ?? meta?.vision ?? true,
    params: { ...(provider.params ?? {}), ...(m.params ?? {}) },
    meta,
  };
}

function priceFromMeta(meta?: CatalogModel): PriceConfig | undefined {
  const c = meta?.cost;
  if (!c || (c.input === undefined && c.output === undefined)) return undefined;
  const tiers = (c.tiers ?? [])
    .map((t: any) => ({
      size: Number(t?.tier?.size ?? 0),
      input: t.input,
      output: t.output,
      cacheRead: t.cache_read,
      cacheWrite: t.cache_write,
    }))
    .filter((t) => t.size > 0);
  return { input: c.input, output: c.output, cacheRead: c.cache_read, cacheWrite: c.cache_write, tiers: tiers.length ? tiers : undefined };
}

/** Effort levels to offer in the UI for this model (our vocabulary, including "off" when possible). */
export function effortChoices(model: ResolvedModel): Effort[] {
  if (model.reasoning === 'none') return [];
  const ours: Effort[] = [];
  if (model.canDisableThinking) ours.push('off');
  for (const v of model.efforts) {
    const e = (v === 'none' ? 'off' : v) as Effort;
    if (!ours.includes(e)) ours.push(e);
  }
  if (ours.length === 0 || (ours.length === 1 && ours[0] === 'off')) ours.push('high');
  return ours;
}

/**
 * Map our effort to the model's vocabulary. Returns null when thinking should be off,
 * or the nearest supported level otherwise.
 */
export function mapEffort(effort: Effort, model: ResolvedModel): string | null {
  if (effort === 'off') {
    if (model.efforts.includes('none')) return 'none';
    if (model.canDisableThinking) return null;
    return model.efforts[0] ?? null;
  }
  const vocab = model.efforts.filter((v) => v !== 'none');
  if (vocab.length === 0) return effort;
  if (vocab.includes(effort)) return effort;
  const want = ORDER.indexOf(effort);
  let best = vocab[0]!;
  let bestDist = Infinity;
  for (const v of vocab) {
    const d = Math.abs(ORDER.indexOf(v) - want);
    // Ties go to the higher level: prefer quality.
    if (d < bestDist || (d === bestDist && ORDER.indexOf(v) > ORDER.indexOf(best))) {
      best = v;
      bestDist = d;
    }
  }
  return best;
}

export const THINKING_BUDGETS: Record<string, number> = {
  minimal: 1024,
  low: 2048,
  medium: 8192,
  high: 16384,
  xhigh: 32768,
  max: 63999,
};

export function computeCost(u: Omit<Usage, 'cost'>, model: ResolvedModel | undefined): number {
  const p = model?.price;
  if (!p) return 0;
  const prompt = u.input + u.cacheRead + u.cacheWrite;
  let tier: PriceConfig = p;
  for (const t of p.tiers ?? []) {
    if (prompt > t.size) tier = { ...p, ...Object.fromEntries(Object.entries(t).filter(([, v]) => v !== undefined)) };
  }
  const inP = tier.input ?? 0;
  const outP = tier.output ?? 0;
  const crP = tier.cacheRead ?? inP * (model?.format === 'anthropic' ? 0.1 : 0.25);
  const cwP = tier.cacheWrite ?? (model?.format === 'anthropic' ? inP * 1.25 : inP);
  return (u.input * inP + u.cacheRead * crP + u.cacheWrite * cwP + u.output * outP) / 1_000_000 + (p.request ?? 0);
}

export function hasPrice(model: ResolvedModel | undefined): boolean {
  const p = model?.price;
  return !!p && (p.input !== undefined || p.output !== undefined || p.request !== undefined);
}

/** "$0.5/$1.41" per million tokens, "$0.0024/request", or both. */
export function formatPrice(p: PriceConfig): string {
  const f = (n: number | undefined) => (n === undefined ? '?' : n < 1 ? `$${n.toFixed(2).replace(/0$/, '')}` : `$${+n.toFixed(2)}`);
  const tokens = p.input !== undefined || p.output !== undefined ? `${f(p.input)}/${f(p.output)}` : '';
  const call = p.request !== undefined ? `$${+p.request.toPrecision(2)}/request` : '';
  return [tokens, call].filter(Boolean).join(' + ');
}

/** Display name of the model's provider: its configured name, the catalog's, or the config key. */
export function providerLabel(m: Pick<ResolvedModel, 'provider' | 'providerKey'>): string {
  return m.provider.name?.trim() || (m.provider.catalog ? getCatalog()[m.provider.catalog]?.name : undefined) || m.providerKey;
}

/**
 * "Group › Model", plus "via Provider" when the group is not simply named after the provider,
 * so it is always clear where a request goes.
 */
export function modelTitle(m: ResolvedModel): string {
  const p = providerLabel(m);
  const same = m.group.toLowerCase() === p.toLowerCase() || m.group === m.providerKey;
  return `${m.group} › ${m.name}${same ? '' : ` via ${p}`}`;
}
