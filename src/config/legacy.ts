// One-time import of the settings an earlier Python version of coding kept in ~/.coding/config.json.
// That file is only read, never changed or moved, so the old program keeps working next to this one.
// Settings of this program live in ~/.coding/settings.json.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import type { ProviderFormat } from '../core/types.js';
import type { GroupConfig, McpServerConfig, ModelConfig, PermissionMode, ProviderConfig } from './config.js';
import { paths } from './paths.js';
import { catalogProviderForUrl } from './catalog.js';
import { atomicWriteJson } from '../util/fsx.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : undefined;

const FORMATS: Record<string, ProviderFormat> = {
  chat: 'chat',
  openai: 'chat',
  completions: 'chat',
  chat_completions: 'chat',
  'chat-completions': 'chat',
  responses: 'responses',
  anthropic: 'anthropic',
  messages: 'anthropic',
  claude: 'anthropic',
};

const MODES: Record<string, PermissionMode> = {
  auto: 'auto',
  yolo: 'auto',
  bypass: 'auto',
  dangerous: 'auto',
  ask: 'ask',
  default: 'ask',
  confirm: 'ask',
  manual: 'ask',
  plan: 'plan',
  edits: 'edits',
  'accept-edits': 'edits',
};

/** The old tool's max output for every model; models on first-party APIs get their real limit from the catalog. */
const OLD_DEFAULT_OUTPUT = 8192;

/** True for a config.json written by this program (before settings moved to settings.json). */
function isOurs(raw: Obj): boolean {
  if (isObj(raw.groups) && Object.values(raw.groups).some((g) => isObj(g) && isObj(g.models))) return true;
  if (isObj(raw.providers) && Object.values(raw.providers).some((p) => isObj(p) && typeof p.format === 'string')) return true;
  return 'modeCycle' in raw || 'mcpServers' in raw;
}

function isLegacy(raw: Obj): boolean {
  if (isObj(raw.providers) && Object.values(raw.providers).some((p) => isObj(p) && ('base_url' in p || 'api' in p))) return true;
  return typeof raw.compact === 'string' || typeof raw.permissions === 'string' || typeof raw.voice === 'boolean';
}

function envName(v: string): string | undefined {
  return (/^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/.exec(v) ?? /^env:([A-Za-z_][A-Za-z0-9_]*)$/.exec(v))?.[1];
}

function hostName(baseUrl?: string): string {
  if (!baseUrl) return 'custom';
  try {
    const h = new URL(baseUrl).hostname;
    if (/^(localhost|127\.|\[?::1)/.test(h) || /^\d+\.\d+\.\d+\.\d+$/.test(h)) return 'local';
    return h.replace(/^(api|www)\./, '').split('.')[0] || 'custom';
  } catch {
    return 'custom';
  }
}

const BRANDS: Record<string, string> = {
  openai: 'OpenAI', anthropic: 'Anthropic', openrouter: 'OpenRouter', deepseek: 'DeepSeek',
  groq: 'Groq', mistral: 'Mistral', moonshot: 'Moonshot', x: 'xAI', googleapis: 'Google', together: 'Together',
  fireworks: 'Fireworks', local: 'Local',
};

/** Display name of an endpoint (and of its group): a well-known API or the host label. */
function brandOf(baseUrl?: string): string {
  const h = hostName(baseUrl);
  return BRANDS[h] ?? h.charAt(0).toUpperCase() + h.slice(1);
}

/** The old tool kept some gateway keys in top-level "<name>_key" fields (e.g. gateway_key). */
function topLevelKey(raw: Obj, host: string, env: string): string | undefined {
  for (const [k, v] of Object.entries(raw)) {
    const m = /^([a-z0-9]+)_key$/i.exec(k);
    const val = str(v);
    if (!m || !val || envName(val)) continue;
    const prefix = m[1]!.toLowerCase();
    if (prefix.length >= 3 && (host.toLowerCase().includes(prefix) || env.toLowerCase().includes(prefix))) return val;
  }
  return undefined;
}

export interface LegacyImport {
  settings: Obj;
  /** What was imported and what still needs attention, one line each. */
  summary: string[];
  /** Custom instructions to put in ~/.coding/AGENTS.md. */
  instructions?: string;
}

/** Convert the old config format to this program's settings. Pure: no files are touched. */
export function importLegacy(raw: Obj, env: NodeJS.ProcessEnv = process.env): LegacyImport | null {
  if (!isLegacy(raw)) return null;
  interface Entry { name: string; model: string; format: ProviderFormat; baseUrl?: string; apiKey?: string; sig: string; lp: Obj }
  const entries: Entry[] = [];
  const missingEnv = new Set<string>();
  for (const [name, v] of Object.entries(isObj(raw.providers) ? raw.providers : {})) {
    if (!isObj(v)) continue;
    const model = str(v.model) ?? name;
    const format = FORMATS[(str(v.api) ?? 'chat').toLowerCase()] ?? 'chat';
    const baseUrl = str(v.base_url)?.replace(/\/+$/, '');
    let apiKey = str(v.key);
    const ref = apiKey ? envName(apiKey) : undefined;
    if (ref && !env[ref]) {
      const literal = topLevelKey(raw, baseUrl ? hostName(baseUrl) + ' ' + baseUrl : '', ref);
      if (literal) apiKey = literal;
      else missingEnv.add(ref);
    }
    entries.push({ name, model, format, baseUrl, apiKey, sig: `${format}|${baseUrl ?? ''}|${apiKey ?? ''}`, lp: v });
  }

  // One provider per (format, URL, key); the most used one of a host gets the plain host name.
  const providers: Record<string, ProviderConfig> = {};
  const providerOf = new Map<string, string>();
  const uses = new Map<string, number>();
  const bySig = new Map<string, { count: number; e: Entry }>();
  for (const e of entries) {
    const cur = bySig.get(e.sig);
    if (cur) cur.count++;
    else bySig.set(e.sig, { count: 1, e });
  }
  for (const [sig, { e }] of [...bySig.entries()].sort((a, b) => b[1].count - a[1].count)) {
    const base = hostName(e.baseUrl);
    let key = providers[base] ? `${base}-${e.format}` : base;
    for (let i = 2; providers[key]; i++) key = `${base}-${i}`;
    const catalog = catalogProviderForUrl(e.baseUrl);
    providers[key] = { format: e.format, name: brandOf(e.baseUrl), ...(e.baseUrl ? { baseUrl: e.baseUrl } : {}), ...(e.apiKey ? { apiKey: e.apiKey } : {}), ...(catalog ? { catalog } : {}) };
    providerOf.set(sig, key);
    uses.set(key, bySig.get(sig)!.count);
  }

  // One group per provider (all formats of one service together); the default model's group comes first.
  const def = str(raw.default);
  const byGroup = new Map<string, Entry[]>();
  const defEntry = entries.find((e) => e.name === def) ?? entries.find((e) => e.model === def);
  if (defEntry) byGroup.set(brandOf(defEntry.baseUrl), []);
  for (const e of entries) {
    const g = brandOf(e.baseUrl);
    if (!byGroup.has(g)) byGroup.set(g, []);
    byGroup.get(g)!.push(e);
  }
  const groups: Record<string, GroupConfig> = {};
  const refs = new Map<Entry, string>();
  for (const [g, list] of byGroup) {
    const counts = new Map<string, number>();
    for (const e of list) counts.set(providerOf.get(e.sig)!, (counts.get(providerOf.get(e.sig)!) ?? 0) + 1);
    const main = [...counts.entries()].sort((a, b) => b[1] - a[1] || (uses.get(b[0]) ?? 0) - (uses.get(a[0]) ?? 0))[0]![0];
    const models: Record<string, ModelConfig> = {};
    for (const e of list) {
      const pk = providerOf.get(e.sig)!;
      // Models on APIs the catalog knows get their limits and reasoning from it; for other gateways keep
      // exactly what worked in the old tool (its context and output limits, and no reasoning parameters
      // unless it sent them).
      const known = !!providers[pk]!.catalog;
      const mc: ModelConfig = {};
      const tail = e.model.replace(/^.*\//, '');
      if (tail !== e.model) mc.id = e.model;
      if (pk !== main) mc.provider = pk;
      const maxIn = num(e.lp.max_input);
      const ctx = num(e.lp.context);
      if (maxIn) mc.context = ctx ? Math.min(maxIn, ctx) : maxIn;
      else if (!known && ctx) mc.context = ctx;
      const out = num(e.lp.output);
      if (out && (!known || out !== OLD_DEFAULT_OUTPUT)) mc.maxOutput = out;
      if (!known && !str(e.lp.reasoning)) mc.reasoning = 'none';
      let key = tail;
      for (let i = 2; models[key]; i++) key = `${tail}-${i}`;
      models[key] = mc;
      refs.set(e, `${g}/${key}`);
    }
    groups[g] = { provider: main, models };
  }

  const settings: Obj = {};
  if (entries.length) {
    settings.providers = providers;
    settings.groups = groups;
  }
  const defRef = defEntry ? refs.get(defEntry) : undefined;
  if (defRef) settings.model = defRef;
  const mode = MODES[(str(raw.permissions) ?? '').toLowerCase()];
  if (mode && mode !== 'auto') settings.mode = mode;
  const compact = (str(raw.compact) ?? '').toLowerCase();
  if (['off', 'none', 'disabled', 'false'].includes(compact)) settings.compact = { mode: 'off' };
  else if (['truncate', 'trim'].includes(compact)) settings.compact = { mode: 'truncate' };
  const proxy = str(raw.proxy);
  if (proxy) settings.proxy = proxy;
  const voiceKey = str(raw.elevenlabs_key);
  if (raw.voice === true || voiceKey) {
    settings.voice = { enabled: raw.voice === true, provider: 'elevenlabs', ...(voiceKey ? { apiKey: voiceKey } : {}) };
  }
  const servers: Record<string, McpServerConfig> = {};
  for (const [name, v] of Object.entries(isObj(raw.mcp) ? raw.mcp : isObj(raw.mcpServers) ? raw.mcpServers : {})) {
    if (!isObj(v)) continue;
    if (typeof v.command === 'string') {
      servers[name] = { command: v.command, ...(Array.isArray(v.args) ? { args: v.args.map(String) } : {}), ...(isObj(v.env) ? { env: v.env as Record<string, string> } : {}) };
    } else if (typeof v.url === 'string') {
      servers[name] = { type: v.type === 'sse' ? 'sse' : 'http', url: v.url, ...(isObj(v.headers) ? { headers: v.headers as Record<string, string> } : {}) };
    }
  }
  if (Object.keys(servers).length) settings.mcpServers = servers;

  const summary: string[] = [];
  const groupNames = Object.keys(groups);
  const parts: string[] = [];
  if (entries.length) parts.push(`${entries.length} model${entries.length === 1 ? '' : 's'} in ${groupNames.length} group${groupNames.length === 1 ? '' : 's'} (${groupNames.join(', ')})`);
  if (defRef) parts.push(`default ${defRef}`);
  if (voiceKey) parts.push('the ElevenLabs voice key');
  if (Object.keys(servers).length) parts.push(`${Object.keys(servers).length} MCP server${Object.keys(servers).length === 1 ? '' : 's'}`);
  const instructions = str(raw.instructions);
  if (instructions) parts.push('custom instructions (now in ~/.coding/AGENTS.md)');
  summary.push(`Imported the previous coding setup from ~/.coding/config.json${parts.length ? `: ${parts.join(', ')}` : ''}. That file is left as it was; settings now live in ~/.coding/settings.json.`);
  if (missingEnv.size) {
    summary.push(`Not set in this shell: ${[...missingEnv].join(', ')}. Export ${missingEnv.size === 1 ? 'it' : 'them'}, or paste the key with /provider.`);
  }
  const computer = str(raw.computer);
  if (computer && !['off', 'none', 'false'].includes(computer.toLowerCase())) summary.push(`Computer use (${computer}) is not set up here yet: run /computer.`);
  return { settings, summary, ...(instructions ? { instructions } : {}) };
}

let checked = false;
let pending: string[] = [];

/**
 * Run once at startup: when there is no settings.json yet, take over a config.json of this program, or import
 * one of the old Python version (without changing it).
 */
export function migrateLegacyConfig(): void {
  if (checked) return;
  checked = true;
  const legacy = paths.legacyConfig;
  if (existsSync(paths.config) || !existsSync(legacy)) return;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(legacy, 'utf8'));
  } catch {
    return;
  }
  if (!isObj(raw)) return;
  try {
    if (isOurs(raw)) {
      renameSync(legacy, paths.config);
      return;
    }
    const imported = importLegacy(raw);
    if (!imported) return;
    atomicWriteJson(paths.config, imported.settings, 0o600);
    if (imported.instructions && !existsSync(paths.instructions)) writeFileSync(paths.instructions, imported.instructions + '\n', { flag: 'wx' });
    pending = imported.summary.map((s) => s.replaceAll('~/.coding/', tildeHome()));
  } catch {
    // Leave everything as it was; the setup wizard runs instead.
  }
}

function tildeHome(): string {
  const h = homedir();
  const dir = paths.home.startsWith(h) ? '~' + paths.home.slice(h.length) : paths.home;
  return process.platform === 'win32' ? dir.replace(/[\\/]?$/, '\\') : dir.replace(/\/?$/, '/');
}

/** Lines describing an import that just happened (once). */
export function takeMigrationNotice(): string[] {
  const p = pending;
  pending = [];
  return p;
}
