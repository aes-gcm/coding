// The user's settings as the window of the macOS app shows and changes them. They are the same file that the terminal uses
// (~/.coding/settings.json). A change is one value at one place; everything else in the file stays as it is, also what this
// version does not know. Keys never go to the window: it gets their ends.
import { basename } from 'node:path';
import { isSecretRef, loadConfig, maskSecret, PERMISSION_MODES, resolveSecret, SEARCH_KEY_PROVIDERS, setGlobalKey, type Config, type McpServerConfig } from '../config/config.js';
import { effortChoices, formatPrice, listModelRefs, modelTitle, providerLabel, resolveModel } from '../config/models.js';
import { EFFORTS } from '../core/types.js';
import { paths } from '../config/paths.js';
import { redact } from '../net/http.js';
import { resolveVoiceKey } from '../voice/index.js';
import { COMPUTER_SERVER } from '../config/computer.js';

/** A key: not there, there, or a reference ($ENV, file:…) that leads to nothing now. */
export interface KeyView { shown: string; state: 'none' | 'set' | 'missing' }
const keyView = (v: string | undefined): KeyView => (!v ? { shown: '', state: 'none' } : { shown: maskSecret(v), state: resolveSecret(v) ? 'set' : 'missing' });
/** A proxy may hold a password. */
const proxyView = (v: string | undefined): string => (!v ? '' : isSecretRef(v) || v === 'direct' ? v : redact(v));

export interface ModelView {
  ref: string;
  group: string;
  name: string;
  id: string;
  title: string;
  provider: string;
  context: number;
  vision: boolean;
  efforts: string[];
  price?: string;
  /** Its provider has no key right now. */
  noKey?: boolean;
}

export function modelViews(cfg: Config): ModelView[] {
  return listModelRefs(cfg).flatMap((r) => {
    const m = resolveModel(cfg, r.ref);
    if (!m) return [];
    return [{ ref: m.ref, group: m.group, name: m.name, id: m.id, title: modelTitle(m), provider: providerLabel(m), context: m.context, vision: m.vision, efforts: effortChoices(m), ...(m.price ? { price: formatPrice(m.price) } : {}), ...(m.provider.apiKey && !resolveSecret(m.provider.apiKey) ? { noKey: true } : {}) }];
  });
}

export interface ServerView { name: string; line: string; disabled: boolean; /** In a file of the project, not in the user's settings. */ project?: boolean }
const serverView = (name: string, s: McpServerConfig): ServerView => ({ name, line: 'command' in s ? [s.command, ...(s.args ?? [])].join(' ') : s.url, disabled: !!s.disabled });

export function readSettings() {
  const { config: c, warnings } = loadConfig(paths.home);
  const own = Object.entries(c.mcpServers).filter(([n]) => n !== COMPUTER_SERVER);
  return {
    file: paths.config,
    home: paths.home,
    warnings,
    ...(c.model ? { model: c.model } : {}),
    effort: c.effort,
    mode: c.mode,
    modeCycle: c.modeCycle,
    subagentModel: c.subagentModel ?? '',
    titles: { enabled: c.titles.enabled, model: c.titles.model ?? '' },
    compact: { ...c.compact, model: c.compact.model ?? '' },
    ui: { theme: c.ui.theme, showThinking: c.ui.showThinking },
    autoUpdate: c.autoUpdate,
    notifications: c.notifications,
    messaging: c.messaging,
    bash: { timeoutMs: c.bash.timeoutMs },
    watch: { terminal: c.watch.terminal },
    proxy: proxyView(c.proxy),
    webSearch: { provider: c.webSearch.provider, keys: Object.fromEntries(SEARCH_KEY_PROVIDERS.map((p) => [p, keyView(c.webSearch.keys?.[p] ?? (c.webSearch.provider === p ? c.webSearch.apiKey : undefined))])) },
    voice: {
      enabled: c.voice.enabled, provider: c.voice.provider, language: c.voice.language ?? 'auto', terms: c.voice.terms ?? [], key: c.voice.key, mode: c.voice.mode, realtime: c.voice.realtime, device: c.voice.device ?? '', proxy: proxyView(c.voice.proxy),
      apiKey: c.voice.apiKey ? keyView(c.voice.apiKey) : { shown: '', state: resolveVoiceKey(c.voice) ? 'set' : 'none' } satisfies KeyView,
    },
    computer: c.computerUse.backend === 'cua-driver-text' ? 'cua-driver' : c.computerUse.backend,
    mcp: own.map(([n, s]) => serverView(n, s)),
    providers: Object.entries(c.providers).map(([key, p]) => ({ key, name: p.name ?? key, format: p.format, address: p.baseUrl ?? '', proxy: proxyView(p.proxy), apiKey: keyView(p.apiKey) })),
    groups: Object.entries(c.groups).map(([name, g]) => ({ name, provider: g.provider ?? '', models: Object.entries(g.models ?? {}).map(([k, m]) => ({ key: k, name: resolveModel(c, `${name}/${k}`)?.name ?? m?.name ?? k, id: m?.id ?? k })) })),
    models: modelViews(c),
  };
}
export type WindowSettings = ReturnType<typeof readSettings>;

// ---- changing ---------------------------------------------------------------------------------------------------------

const oneOf = (...all: string[]) => (v: unknown) => typeof v === 'string' && all.includes(v);
const flag = (v: unknown) => typeof v === 'boolean';
const words = (v: unknown) => typeof v === 'string' && v.length < 2000;
const between = (a: number, b: number) => (v: unknown) => typeof v === 'number' && v >= a && v <= b;

/** What can be set, and to what. An empty text or null takes the value out of the file where `may` says so: the usual one then holds. */
const PLACES: Record<string, { ok: (v: unknown) => boolean; may?: boolean }> = {
  model: { ok: words },
  effort: { ok: oneOf(...EFFORTS, 'minimal') },
  mode: { ok: oneOf(...PERMISSION_MODES) },
  modeCycle: { ok: (v) => Array.isArray(v) && v.length > 0 && v.every((m) => PERMISSION_MODES.includes(m as never)) },
  subagentModel: { ok: words, may: true },
  'titles.enabled': { ok: flag },
  'titles.model': { ok: words, may: true },
  'compact.mode': { ok: oneOf('summarize', 'truncate', 'off') },
  'compact.contextLimit': { ok: (v) => v === 'auto' || v === 'model' || (typeof v === 'number' && v >= 1000) },
  'compact.threshold': { ok: between(30, 98) },
  'compact.keep': { ok: between(10, 90) },
  'compact.model': { ok: words, may: true },
  'ui.theme': { ok: oneOf('mono', 'dark', 'light') },
  'ui.showThinking': { ok: flag },
  autoUpdate: { ok: flag },
  notifications: { ok: oneOf('auto', 'on', 'off') },
  'messaging.enabled': { ok: flag },
  'messaging.autoRespond': { ok: flag },
  'bash.timeoutMs': { ok: between(1000, 600_000) },
  'watch.terminal': { ok: oneOf('auto', 'tmux', 'iterm', 'terminal', 'wezterm', 'kitty', 'ghostty', 'none') },
  proxy: { ok: words, may: true },
  'webSearch.provider': { ok: oneOf('auto', 'native', 'duckduckgo', ...SEARCH_KEY_PROVIDERS) },
  ...Object.fromEntries(SEARCH_KEY_PROVIDERS.map((p) => [`webSearch.keys.${p}`, { ok: words, may: true }])),
  'voice.enabled': { ok: flag },
  'voice.provider': { ok: oneOf('elevenlabs', 'openai') },
  'voice.apiKey': { ok: words, may: true },
  'voice.language': { ok: words, may: true },
  'voice.terms': { ok: (v) => Array.isArray(v) && v.every(words) },
  'voice.key': { ok: words },
  'voice.mode': { ok: oneOf('hold', 'toggle') },
  'voice.realtime': { ok: flag },
  'voice.device': { ok: words, may: true },
  'voice.proxy': { ok: words, may: true },
};

/** Set one value. Throws when there is no such place, or the value does not fit it. */
export function changeSetting(path: string, value: unknown): void {
  const place = Object.hasOwn(PLACES, path) ? PLACES[path] : undefined;
  if (!place) throw new Error(`There is no setting "${path}".`);
  const v = typeof value === 'string' ? value.trim() : value;
  const gone = v === null || v === '' || v === undefined;
  if (gone ? !place.may : !place.ok(v)) throw new Error(`This is not possible for "${path}".`);
  const [top, ...rest] = path.split('.') as [string, ...string[]];
  const global = loadConfig(paths.home).global;
  if (!rest.length) return void setGlobalKey(top, gone ? undefined : v);
  const root: Record<string, unknown> = { ...((global[top] as object) ?? {}) };
  let at = root;
  for (const k of rest.slice(0, -1)) at = at[k] = { ...((at[k] as object) ?? {}) } as Record<string, unknown>;
  const last = rest.at(-1)!;
  if (gone) delete at[last];
  else at[last] = v;
  // The older single key would still hold after its successor was removed.
  if (path.startsWith('webSearch.keys.')) {
    delete root.apiKey;
    if (gone && !Object.keys(root.keys as object).length) delete root.keys;
  }
  setGlobalKey(top, root);
}

const servers = (): Record<string, McpServerConfig> => ({ ...((loadConfig(paths.home).global.mcpServers as Record<string, McpServerConfig>) ?? {}) });

/** Add, change (`disabled`) or remove (null) an MCP server of the user's own. */
export function changeServer(name: string, config: McpServerConfig | { disabled: boolean } | null): void {
  const all = servers();
  if (config === null) delete all[name];
  else if ('command' in config || 'url' in config) {
    if (!/^[\w-]{1,60}$/.test(name)) throw new Error('A name has letters, digits, - and _ only.');
    all[name] = config;
  } else {
    if (!all[name]) throw new Error(`There is no server "${name}" in ${basename(paths.config)}.`);
    all[name] = { ...all[name]!, disabled: config.disabled };
    if (!config.disabled) delete all[name]!.disabled;
  }
  setGlobalKey('mcpServers', all);
}
