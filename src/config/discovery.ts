// What a provider says about its models: ids plus whatever metadata its /models listing carries
// (context, reasoning efforts, image input, prices), and for gateways the routes a model is
// served through, each with its own price. Feeds the "add models" step of /provider.
import type { ModelConfig, PriceConfig, ProviderConfig } from './config.js';

export interface ModelInfo {
  id: string;
  name?: string;
  context?: number;
  maxOutput?: number;
  /** Reasoning effort levels the model accepts, in the provider's vocabulary. */
  efforts?: string[];
  reasoning?: boolean;
  vision?: boolean;
  price?: PriceConfig;
  /** Extra facts for the picker, e.g. "Provider system prompt". */
  note?: string;
}

type Obj = Record<string, any>;

function num(v: unknown): number | undefined {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : undefined;
}

/** A list given as an array or as a JSON-encoded array (some gateways do that). */
function strings(v: unknown): string[] | undefined {
  let a = v;
  if (typeof a === 'string') {
    try {
      a = JSON.parse(a);
    } catch {
      return undefined;
    }
  }
  return Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string') : undefined;
}

const WORDS: Record<string, string> = {
  deepseek: 'DeepSeek', glm: 'GLM', kimi: 'Kimi', qwen: 'Qwen', gpt: 'GPT', claude: 'Claude', gemini: 'Gemini',
  grok: 'Grok', llama: 'Llama', mistral: 'Mistral', minimax: 'MiniMax', openai: 'OpenAI', moonshotai: 'Moonshot AI',
};

/**
 * "deepseek v4.1 flash 1214 preview" -> "DeepSeek V4.1 Flash 1214 Preview". Names that already
 * carry capitals are kept as written.
 */
export function prettyModelName(name: string): string {
  const base = name.replace(/^.*\//, '').trim();
  if (/[A-Z]/.test(base)) return base;
  return base
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((w) => {
      if (WORDS[w]) return WORDS[w]!;
      const lead = /^([a-z]+)(\d.*)$/.exec(w);
      if (lead && WORDS[lead[1]!]) return WORDS[lead[1]!]! + lead[2]!; // qwen4 -> Qwen4
      if (/^[a-z]\d/.test(w) || /^\d+[a-z]$/.test(w)) return w.toUpperCase(); // v4.1 -> V4.1, k3 -> K3, 35b -> 35B
      return w[0]!.toUpperCase() + w.slice(1);
    })
    .join(' ');
}

/** One entry of an OpenAI-, OpenRouter- or Anthropic-style /models listing. */
export function modelInfoFromListing(raw: Obj): ModelInfo {
  const id = String(raw.id);
  const info: ModelInfo = { id };
  const name = typeof raw.display_name === 'string' ? raw.display_name : typeof raw.name === 'string' ? raw.name : '';
  if (name.trim() && name.trim() !== id) info.name = prettyModelName(name.trim());
  const ctx = num(raw.context_length) ?? num(raw.top_provider?.context_length) ?? num(raw.context_window) ?? num(raw.max_input_tokens);
  if (ctx) info.context = ctx;
  const out = num(raw.top_provider?.max_completion_tokens) ?? num(raw.max_output_tokens) ?? num(raw.max_completion_tokens);
  if (out) info.maxOutput = out;
  const efforts = strings(raw.supported_reasoning_efforts);
  if (efforts?.length) info.efforts = efforts;
  if (typeof raw.reasoning_supported === 'boolean') info.reasoning = raw.reasoning_supported;
  else {
    const params = strings(raw.supported_parameters);
    if (params) info.reasoning = params.includes('reasoning') || params.includes('include_reasoning');
  }
  if (info.efforts?.length && info.reasoning === undefined) info.reasoning = true;
  const modalities = strings(raw.architecture?.input_modalities) ?? strings(raw.input_modalities);
  if (modalities) info.vision = modalities.includes('image');
  // OpenRouter: USD per token, as strings.
  const p = raw.pricing;
  if (p && typeof p === 'object' && (p.prompt !== undefined || p.completion !== undefined)) {
    const perM = (v: unknown) => {
      const n = typeof v === 'string' ? Number(v) : v;
      return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? +(n * 1e6).toPrecision(6) : undefined;
    };
    const price: PriceConfig = { input: perM(p.prompt), output: perM(p.completion) };
    const cr = perM(p.input_cache_read);
    const cw = perM(p.input_cache_write);
    if (cr !== undefined) price.cacheRead = cr;
    if (cw !== undefined) price.cacheWrite = cw;
    const req = num(p.request);
    if (req) price.request = req;
    info.price = price;
  }
  return info;
}

/**
 * Some gateways list model families in /v1/models and the routes serving each family, with prices, in
 * /v1/model-options. Every route becomes its own model ("DeepSeek V4.1 Flash (Provider-6)"), keeping the
 * family's metadata. Families without routes stay as they are.
 */
export function expandRoutes(families: ModelInfo[], options: Obj): ModelInfo[] {
  const byId = new Map(families.map((f) => [f.id, f]));
  const out: ModelInfo[] = [];
  const done = new Set<string>();
  for (const fam of Array.isArray(options?.data) ? (options.data as Obj[]) : []) {
    const famId = String(fam.model_id ?? '');
    const routes = Array.isArray(fam.options) ? (fam.options as Obj[]) : [];
    if (!famId || !routes.length) continue;
    const base = byId.get(famId) ?? { id: famId };
    const display = prettyModelName(typeof fam.display_name === 'string' && fam.display_name.trim() ? fam.display_name : famId);
    for (const r of routes) {
      if (typeof r.id !== 'string') continue;
      let price: PriceConfig | undefined;
      if (r.pricing_mode === 'tokens') {
        price = { input: num(r.input_price_per_m) ?? 0, output: num(r.output_price_per_m) ?? 0 };
        if (num(r.cache_read_price_per_m) !== undefined) price.cacheRead = num(r.cache_read_price_per_m);
        if (num(r.cache_write_price_per_m) !== undefined) price.cacheWrite = num(r.cache_write_price_per_m);
      } else if (r.pricing_mode === 'per_request' && num(r.request_price) !== undefined) {
        price = { request: num(r.request_price) };
      }
      const badges = Array.isArray(r.badges) ? (r.badges as Obj[]).map((b) => String(b?.text ?? '')).filter(Boolean) : [];
      const pricing = r.pricing_mode === 'dynamic' ? 'dynamic price' : r.pricing_mode === 'per_request' && !price ? 'priced by prompt length' : '';
      out.push({
        ...base,
        id: r.id,
        name: `${display}${r.label ? ` (${r.label})` : ''}`,
        price,
        note: [...badges, pricing].filter(Boolean).join(' · ') || undefined,
      });
      done.add(famId);
    }
  }
  for (const f of families) if (!done.has(f.id)) out.push(f);
  return out;
}

/**
 * Model settings worth storing for a discovered model. Chat-format reasoning models from the
 * DeepSeek, Kimi and GLM families want their reasoning_content back alongside tool calls.
 */
export function modelConfigFrom(info: ModelInfo, provider: Pick<ProviderConfig, 'format'>): ModelConfig {
  const mc: ModelConfig = {};
  if (info.name) mc.name = info.name;
  if (info.context) mc.context = info.context;
  if (info.maxOutput) mc.maxOutput = info.maxOutput;
  if (info.price) mc.price = info.price;
  if (info.vision === false) mc.vision = false;
  if (info.reasoning === false) mc.reasoning = 'none';
  else if (info.efforts?.length && provider.format !== 'anthropic') {
    mc.reasoning = 'openai';
    mc.efforts = info.efforts;
  }
  if (provider.format === 'chat' && info.reasoning !== false && /(^|\/)(deepseek|kimi|glm)/i.test(info.id)) mc.interleaved = 'reasoning_content';
  return mc;
}

/** A provider's listing as models. `routes` asks for /model-options, and only of a gateway whose listing looks like one that has it. */
export async function modelsOf(listing: Obj[], routes: () => Promise<Obj | null>): Promise<ModelInfo[]> {
  const out = listing.map((m) => modelInfoFromListing(m));
  if (!listing.some((m) => 'reasoning_supported' in m)) return out;
  const options = await routes().catch(() => null);
  return options ? expandRoutes(out, options) : out;
}
