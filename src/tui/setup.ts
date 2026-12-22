// Providers and models: first-run setup and the /provider manager.
import type { App } from './app.js';
import { SelectList, type SelectItem } from './widgets.js';
import { promptText, selectOne, confirm } from './pickers.js';
import { theme, dim, formatTokens } from './ansi.js';
import { loadConfig, saveGlobal, setGlobalKey, deepMerge, resolveSecret, isSecretRef, type ProviderConfig, type GroupConfig, type ModelConfig } from '../config/config.js';
import { listModelRefs, resolveModel, formatPrice } from '../config/models.js';
import { modelConfigFrom, type ModelInfo } from '../config/discovery.js';
import { paths } from '../config/paths.js';
import { tilde } from './app.js';
import { getCatalog, refreshCatalog, catalogReady, providerConnection, listProviders, POPULAR_PROVIDERS, type CatalogProvider, type CatalogModel } from '../config/catalog.js';
import { createProvider } from '../providers/index.js';
import { setGlobalProxy } from '../net/http.js';
import type { ProviderFormat } from '../core/types.js';

const FORMATS: Array<{ format: ProviderFormat; label: string; description: string }> = [
  { format: 'chat', label: 'OpenAI Chat Completions', description: '/v1/chat/completions: most compatible APIs (DeepSeek, GLM, Kimi, Qwen, OpenRouter, vLLM, Ollama…)' },
  { format: 'responses', label: 'OpenAI Responses', description: '/v1/responses: OpenAI and compatible endpoints' },
  { format: 'anthropic', label: 'Anthropic Messages', description: '/v1/messages: Anthropic and compatible endpoints' },
];

function cwdOf(app: App): string {
  return app.session?.cwd ?? process.cwd();
}

function current(app: App) {
  return loadConfig(cwdOf(app));
}

function reload(app: App): void {
  app.session?.reloadConfig();
  app.r.schedule();
}

function envKeyFor(p: CatalogProvider): string | undefined {
  return p.env.find((e) => /KEY|TOKEN/i.test(e) && process.env[e]?.trim());
}

function uniqueKey(base: string, taken: Record<string, unknown>): string {
  const clean = base.replace(/[^A-Za-z0-9_.-]/g, '-').replace(/^-+|-+$/g, '') || 'provider';
  if (!taken[clean]) return clean;
  for (let i = 2; ; i++) if (!taken[`${clean}-${i}`]) return `${clean}-${i}`;
}

async function withCatalog(app: App): Promise<void> {
  if (catalogReady()) {
    void refreshCatalog();
    return;
  }
  app.flash('Loading the model catalog (models.dev)…', 10_000);
  await Promise.race([refreshCatalog(true), new Promise((r) => setTimeout(r, 12_000))]);
  app.flash(catalogReady() ? 'Catalog loaded' : 'Catalog unavailable (offline?): you can still add a custom endpoint', 2500);
}

/** Choose a provider from the catalog (or a custom endpoint) and save it. Returns its config key. */
async function addProvider(app: App): Promise<string | null> {
  await withCatalog(app);
  const cat = getCatalog();
  const providers = listProviders();
  const popular = POPULAR_PROVIDERS.map((id) => cat[id]).filter((p): p is CatalogProvider => !!p);
  const detected = providers.filter((p) => envKeyFor(p));
  const rest = providers.filter((p) => !POPULAR_PROVIDERS.includes(p.id));
  const item = (p: CatalogProvider, section?: string): SelectItem<string> => {
    const env = envKeyFor(p);
    const conn = providerConnection(p);
    return {
      label: p.name,
      value: p.id,
      description: `${Object.keys(p.models).length} model${Object.keys(p.models).length === 1 ? '' : 's'}${conn.baseUrl ? ` · ${conn.baseUrl.replace(/^https?:\/\//, '')}` : ''}`,
      detail: env ? theme.accent(`$${env} found`) : '',
      keywords: `${p.id} ${p.env.join(' ')}`,
      section,
    };
  };
  const items: SelectItem<string>[] = [
    ...detected.map((p, i) => ({ ...item(p, i === 0 ? 'Key found in your environment' : undefined), value: `env:${p.id}` })),
    ...popular.map((p, i) => item(p, i === 0 ? 'Popular' : undefined)),
    { label: theme.accent('Custom endpoint…'), value: '__custom', description: 'any OpenAI- or Anthropic-compatible API (base URL + key)', section: 'Other' },
    ...rest.map((p, i) => item(p, i === 0 ? 'All providers' : undefined)),
  ];
  const picked = await selectOne<string>(app, {
    title: 'Add a provider',
    subtitle: 'Pick where the models come from. Type to search.',
    items,
    filterable: true,
    maxVisible: 14,
  });
  if (!picked) return null;
  const cfg = current(app).config;
  let prov: ProviderConfig;
  let key: string;
  let envName: string | undefined;
  if (picked === '__custom') {
    const fmt = await selectOne<ProviderFormat>(app, {
      title: 'API format',
      items: FORMATS.map((f) => ({ label: f.label, value: f.format, description: f.description })),
      numbered: true,
    });
    if (!fmt) return null;
    const base = await promptText(app, {
      title: 'Base URL',
      message: fmt === 'anthropic' ? 'e.g. https://api.example.com (without /v1/messages)' : 'e.g. https://api.example.com/v1 or http://localhost:11434/v1',
      placeholder: 'https://…',
    });
    if (!base?.trim()) return null;
    let host = 'custom';
    try {
      const h = new URL(base.trim()).hostname;
      host = /^(localhost|127\.|\[?::1)/.test(h) || /^\d+\.\d+\.\d+\.\d+$/.test(h) ? 'local' : h.replace(/^(api|www)\./, '').split('.')[0] || 'custom';
    } catch {
      app.flash('That does not look like a URL', 2500, 'warn');
      return null;
    }
    const name = await promptText(app, { title: 'Name', initial: host });
    if (name === null) return null;
    key = uniqueKey(name.trim().toLowerCase() || 'custom', cfg.providers);
    prov = { format: fmt, name: name.trim() || key, baseUrl: base.trim().replace(/\/+$/, '') };
  } else {
    const id = picked.replace(/^env:/, '');
    const p = cat[id]!;
    const conn = providerConnection(p);
    let baseUrl = conn.baseUrl;
    if (!baseUrl) {
      const b = await promptText(app, { title: `${p.name}: base URL`, message: `The catalog has no endpoint for ${p.name}. Enter its API base URL${p.doc ? ` (docs: ${p.doc})` : ''}.` });
      if (!b?.trim()) return null;
      baseUrl = b.trim().replace(/\/+$/, '');
    }
    key = uniqueKey(p.id, cfg.providers);
    prov = { format: conn.format, name: p.name, baseUrl, catalog: p.id };
    envName = envKeyFor(p) ?? p.env.find((e) => /KEY|TOKEN/i.test(e));
  }
  // API key
  const found = envName && process.env[envName]?.trim();
  let apiKey: string | undefined;
  if (found) {
    const use = await selectOne<string>(app, {
      title: `${prov.name}: API key`,
      items: [
        { label: `Use $${envName}`, value: 'env', description: 'read from the environment each time (nothing stored)' },
        { label: 'Paste a different key', value: 'paste' },
      ],
      numbered: true,
    });
    if (!use) return null;
    if (use === 'env') apiKey = `$${envName}`;
  }
  if (!apiKey) {
    const k = await promptText(app, {
      title: `${prov.name}: API key`,
      message: `Paste the key${envName ? ` (or type $${envName} to read it from the environment)` : ''}. Leave empty for local servers that need none. Stored in ${tilde(paths.config)} (mode 600).`,
      secret: true,
    });
    if (k === null) return null;
    apiKey = k.trim() || undefined;
  }
  if (apiKey) prov.apiKey = apiKey;
  saveGlobal({ providers: { [key]: prov } });
  reload(app);
  return key;
}

interface Available {
  id: string;
  /** models.dev metadata (known providers). */
  meta?: CatalogModel;
  /** What the provider's own listing says. */
  info?: ModelInfo;
}

/** Models served by a provider: live list from its API, merged with catalog metadata. */
async function availableModels(app: App, providerKey: string): Promise<Available[]> {
  const cfg = current(app).config;
  const prov = cfg.providers[providerKey];
  if (!prov) return [];
  const catModels = prov.catalog ? Object.values(getCatalog()[prov.catalog]?.models ?? {}) : [];
  let live: ModelInfo[] = [];
  const temp = deepMerge(cfg, {});
  const m = resolveModel(temp, `${providerKey}:probe`);
  if (m) {
    app.flash(`Fetching the model list from ${prov.name ?? providerKey}…`, 10_000);
    try {
      setGlobalProxy(cfg.proxy);
      const p = createProvider(m, cfg.proxy);
      live = (await Promise.race([p.listModels?.() ?? Promise.resolve([]), new Promise<ModelInfo[]>((_, rej) => setTimeout(() => rej(new Error('timeout')), 15_000))])) ?? [];
      app.flash(`${live.length} models available`, 1500);
    } catch (e) {
      app.flash(`Could not list models (${(e as Error).message.slice(0, 120)}); showing the catalog`, 4000, 'warn');
    }
  }
  const byId = new Map<string, CatalogModel>();
  for (const cm of catModels) byId.set(cm.id, cm);
  const seen = new Set<string>();
  const out: Available[] = (live.length
    ? live.map((info) => ({ id: info.id, info, meta: byId.get(info.id) }))
    : catModels.filter((c) => c.toolCall !== false && c.status !== 'deprecated').map((c) => ({ id: c.id, meta: c }))
  ).filter((m) => !seen.has(m.id) && !!seen.add(m.id));
  // Newest first when release dates are known, then by name.
  out.sort((a, b) => (b.meta?.release ?? '').localeCompare(a.meta?.release ?? '') || a.id.localeCompare(b.id));
  return out;
}

/**
 * A list of models to tick. Space ticks or unticks the highlighted one; enter takes the ticked ones, or
 * the highlighted one when none is ticked. The hint says which it will be.
 */
function multiSelect(app: App, title: string, subtitle: string, items: SelectItem<string>[], preselected: string[] = [], verb = 'add'): Promise<string[] | null> {
  return new Promise((resolve) => {
    const chosen = new Set(preselected);
    const decorate = (): SelectItem<string>[] => items.map((it) => ({ ...it, label: `${chosen.has(it.value) ? theme.accent('[✓]') : dim('[ ]')} ${it.label}` }));
    const hint = (): string =>
      chosen.size
        ? `${chosen.size} ticked · space to tick or untick · enter to ${verb} ${chosen.size === 1 ? 'it' : 'them'} · esc to cancel`
        : `space to tick · enter to ${verb} the highlighted model · type to search · esc to cancel`;
    const list: SelectList<string> = new SelectList<string>({
      title,
      subtitle,
      items: decorate(),
      filterable: true,
      maxVisible: 14,
      hint: hint(),
      onSelect: (it) => {
        if (!chosen.size) chosen.add(it.value);
        app.closeModal(list);
        resolve(items.filter((x) => chosen.has(x.value)).map((x) => x.value));
      },
      onCancel: () => {
        app.closeModal(list);
        resolve(null);
      },
      onKey: (k, it) => {
        if (k.name === 'space' && it) {
          if (chosen.has(it.value)) chosen.delete(it.value);
          else chosen.add(it.value);
          list.setItems(decorate());
          list.o.hint = hint();
          return true;
        }
        return false;
      },
    });
    app.openModal(list);
  });
}

/** Add models of a provider to a group (new or existing). Returns the refs added. */
async function addModels(app: App, providerKey: string, intoGroup?: string): Promise<string[]> {
  const cfg = current(app).config;
  const prov = cfg.providers[providerKey];
  if (!prov) return [];
  const models = await availableModels(app, providerKey);
  let ids: string[] | null;
  if (!models.length) {
    const typed = await promptText(app, { title: 'Model ids', message: 'No model list is available. Enter model ids separated by commas.', placeholder: 'model-a, model-b' });
    ids = typed ? typed.split(',').map((s) => s.trim()).filter(Boolean) : null;
  } else {
    const have = new Set(listModelRefs(cfg).filter((r) => (r.model.provider ?? cfg.groups[r.group]?.provider) === providerKey).map((r) => r.model.id ?? r.key));
    ids = await multiSelect(
      app,
      `Models · ${prov.name ?? providerKey}`,
      `Tick the models to add with space, then press enter. You can add more later with /provider.`,
      models.map((m) => {
        const name = m.meta?.name ?? m.info?.name;
        const ctx = m.meta?.context ?? m.info?.context;
        const price = m.meta?.cost?.input !== undefined ? `$${m.meta.cost.input}/$${m.meta.cost.output}` : m.info?.price ? formatPrice(m.info.price) : '';
        return {
          label: name && name !== m.id ? name : m.id,
          value: m.id,
          description: [
            name && name !== m.id ? m.id : '',
            ctx ? `${formatTokens(ctx)} ctx` : '',
            m.meta?.reasoning || m.info?.reasoning ? 'reasoning' : '',
            m.info?.vision === false ? 'text only' : '',
            m.info?.note ?? '',
          ].filter(Boolean).join(' · '),
          detail: [have.has(m.id) ? 'added' : '', price].filter(Boolean).join(' · '),
          keywords: `${m.meta?.family ?? ''} ${m.info?.note ?? ''}`,
        };
      }),
    );
  }
  if (!ids?.length) return [];
  let group = intoGroup;
  if (!group) {
    // Groups follow providers: one group per provider, named after it.
    const existing = Object.keys(cfg.groups);
    const own = existing.filter((e) => cfg.groups[e]?.provider === providerKey);
    const others = existing.filter((e) => !own.includes(e));
    const suggestion = prov.name?.trim() || providerKey;
    const count = (e: string) => `${Object.keys(cfg.groups[e]?.models ?? {}).length} models`;
    const g = await selectOne<string>(app, {
      title: 'Group',
      subtitle: '/model lists groups first, then the models inside. A group holds one provider\'s models (e.g. OpenRouter: DeepSeek, Kimi, GLM).',
      items: [
        ...own.map((e) => ({ label: `Add to "${e}"`, value: `old:${e}`, description: count(e) })),
        ...(existing.includes(suggestion) ? [] : [{ label: `New group "${suggestion}"`, value: `new:${suggestion}` }]),
        { label: 'New group with another name…', value: '__name' },
        ...others.map((e) => ({ label: `Add to "${e}"`, value: `old:${e}`, description: count(e) })),
      ],
    });
    if (!g) return [];
    if (g === '__name') {
      const n = await promptText(app, { title: 'Group name', initial: suggestion });
      if (!n?.trim()) return [];
      group = n.trim();
    } else group = g.replace(/^(new|old):/, '');
  }
  const grp: GroupConfig = cfg.groups[group] ?? { provider: providerKey, models: {} };
  const patch: Record<string, ModelConfig> = {};
  const refs: string[] = [];
  for (const id of ids) {
    const key = id.replace(/^.*\//, '').replace(/[^A-Za-z0-9_.:-]/g, '-');
    let k = key;
    for (let i = 2; grp.models[k] && (grp.models[k]!.id ?? k) !== id; i++) k = `${key}-${i}`;
    // Catalog models resolve their metadata on their own; others keep what the listing told us.
    const found = models.find((m) => m.id === id);
    const mc: ModelConfig = found?.info && !found.meta ? modelConfigFrom(found.info, prov) : {};
    if (k !== id) mc.id = id;
    if ((grp.provider ?? providerKey) !== providerKey) mc.provider = providerKey;
    patch[k] = mc;
    refs.push(`${group}/${k}`);
  }
  saveGlobal({ groups: { [group]: { ...(cfg.groups[group] ? {} : { provider: providerKey }), models: patch } } });
  reload(app);
  return refs;
}

/** First run: no models configured yet. Resolves true once a model is ready. */
export async function setupWizard(app: App): Promise<boolean> {
  app.notice('Welcome to coding. Let\'s connect a model provider: pick one, paste a key, choose models.', 'info');
  for (;;) {
    const key = await addProvider(app);
    if (!key) return listModelRefs(current(app).config).length > 0;
    const refs = await addModels(app, key);
    if (!refs.length) continue;
    const cfg = current(app).config;
    if (!cfg.model || !resolveModel(cfg, cfg.model)) {
      let def = refs[0]!;
      if (refs.length > 1) {
        const pick = await selectOne<string>(app, { title: 'Default model', items: refs.map((r) => ({ label: r, value: r })) });
        if (pick) def = pick;
      }
      saveGlobal({ model: def });
    }
    const more = await confirm(app, 'Setup', 'Add another provider?', [], 'Add another', 'Done');
    if (!more) return true;
  }
}

/** /provider: manage providers, groups and models. */
export function providerManager(app: App): void {
  const build = (): SelectItem<string>[] => {
    const cfg = current(app).config;
    const items: SelectItem<string>[] = [];
    const provs = Object.entries(cfg.providers);
    provs.forEach(([k, p], i) => {
      const keySet = resolveSecret(p.apiKey) ? (isSecretRef(p.apiKey) ? p.apiKey : 'key set') : p.apiKey ? theme.warning(`${p.apiKey} not set`) : dim('no key');
      items.push({ label: p.name ?? k, value: `p:${k}`, description: `${FORMATS.find((f) => f.format === p.format)?.label ?? p.format} · ${p.baseUrl ?? 'default endpoint'}${p.proxy ? ` · proxy ${p.proxy}` : ''}`, detail: keySet ?? '', section: i === 0 ? 'Providers' : undefined });
    });
    Object.entries(cfg.groups).forEach(([g, grp], i) => {
      const names = Object.entries(grp.models ?? {}).map(([k, m]) => m?.name ?? k);
      items.push({ label: g, value: `g:${g}`, description: names.slice(0, 8).join(', ') + (names.length > 8 ? ', …' : ''), detail: grp.provider ?? '', section: i === 0 ? 'Model groups' : undefined });
    });
    items.push({ label: theme.accent('+ Add a provider…'), value: '__add', section: 'Add' });
    return items;
  };
  const list: SelectList<string> = new SelectList<string>({
    title: 'Providers and models',
    subtitle: `Saved in ${tilde(paths.config)}`,
    items: build(),
    maxVisible: 16,
    hint: 'enter for actions · esc to close',
    onSelect: (it) => {
      const run = async () => {
        if (it.value === '__add') {
          const key = await addProvider(app);
          if (key) await addModels(app, key);
        } else if (it.value.startsWith('p:')) await providerActions(app, it.value.slice(2));
        else if (it.value.startsWith('g:')) await groupActions(app, it.value.slice(2));
        list.setItems(build());
        app.r.schedule();
      };
      void run().catch((e) => app.notice((e as Error).message, 'error'));
    },
    onCancel: () => app.closeModal(list),
  });
  app.openModal(list);
}

async function providerActions(app: App, key: string): Promise<void> {
  const cfg = current(app).config;
  const p = cfg.providers[key];
  if (!p) return;
  const a = await selectOne<string>(app, {
    title: p.name ?? key,
    items: [
      { label: 'Add models', value: 'models' },
      { label: 'API key', value: 'key', detail: isSecretRef(p.apiKey) ? p.apiKey : p.apiKey ? 'set' : 'none' },
      { label: 'Base URL', value: 'url', detail: p.baseUrl ?? 'default' },
      { label: 'API format', value: 'format', detail: p.format },
      { label: 'Proxy', value: 'proxy', detail: p.proxy ?? 'global setting', description: 'http://, socks5://user:pass@host:port, or "direct"' },
      { label: 'Test connection', value: 'test' },
      { label: 'Remove', value: 'remove' },
    ],
    numbered: true,
  });
  if (!a) return;
  const set = (patch: Partial<ProviderConfig> | null) => {
    const raw = { ...((current(app).global.providers as Record<string, ProviderConfig>) ?? {}) };
    if (patch === null) delete raw[key];
    else raw[key] = { ...(raw[key] ?? p), ...patch };
    for (const [k, v] of Object.entries(raw[key] ?? {})) if (v === undefined) delete (raw[key] as unknown as Record<string, unknown>)[k];
    setGlobalKey('providers', raw);
    reload(app);
  };
  if (a === 'models') await addModels(app, key);
  else if (a === 'key') {
    const v = await promptText(app, { title: `${p.name ?? key}: API key`, message: 'Paste a key or $ENV_NAME; empty removes it', secret: true });
    if (v !== null) set({ apiKey: v.trim() || undefined });
  } else if (a === 'url') {
    const v = await promptText(app, { title: 'Base URL', initial: p.baseUrl ?? '' });
    if (v !== null) set({ baseUrl: v.trim().replace(/\/+$/, '') || undefined });
  } else if (a === 'format') {
    const f = await selectOne<ProviderFormat>(app, { title: 'API format', items: FORMATS.map((x) => ({ label: x.label, value: x.format, description: x.description })), initial: FORMATS.findIndex((x) => x.format === p.format) });
    if (f) set({ format: f });
  } else if (a === 'proxy') {
    const v = await promptText(app, { title: 'Proxy for this provider', message: 'socks5://user:pass@host:1080, http://host:8080, "direct" for none; empty = global setting', initial: p.proxy ?? '' });
    if (v !== null) set({ proxy: v.trim() || undefined });
  } else if (a === 'test') {
    const models = await availableModels(app, key);
    app.notice(models.length ? `${p.name ?? key}: OK · ${models.length} models` : `${p.name ?? key}: no models returned`, models.length ? 'success' : 'warn');
  } else if (a === 'remove') {
    const used = Object.entries(cfg.groups).filter(([, g]) => g.provider === key).map(([n]) => n);
    if (await confirm(app, 'Remove provider', `Remove ${p.name ?? key}?${used.length ? ` Groups using it (${used.join(', ')}) stop working until you point them at another provider.` : ''}`, [], 'Remove', 'Keep')) set(null);
  }
}

async function groupActions(app: App, group: string): Promise<void> {
  const cfg = current(app).config;
  const g = cfg.groups[group];
  if (!g) return;
  const a = await selectOne<string>(app, {
    title: `Group · ${group}`,
    items: [
      { label: 'Add models', value: 'add' },
      { label: 'Remove models', value: 'remove' },
      { label: 'Rename', value: 'rename' },
      { label: 'Change provider', value: 'provider', detail: g.provider ?? '' },
      { label: 'Delete group', value: 'delete' },
    ],
    numbered: true,
  });
  if (!a) return;
  const raw = { ...((current(app).global.groups as Record<string, GroupConfig>) ?? {}) };
  const write = () => {
    setGlobalKey('groups', raw);
    reload(app);
  };
  if (a === 'add') {
    const provider = g.provider ?? Object.keys(cfg.providers)[0];
    if (provider) await addModels(app, provider, group);
  } else if (a === 'remove') {
    const keys = Object.keys(g.models ?? {});
    const drop = await multiSelect(app, `Remove from ${group}`, 'Tick the models to remove with space, then press enter.', keys.map((k) => ({ label: g.models[k]?.name ?? k, value: k, description: g.models[k]?.id ?? '' })), [], 'remove');
    if (!drop?.length || !raw[group]) return;
    const models = { ...raw[group]!.models };
    for (const k of drop) delete models[k];
    raw[group] = { ...raw[group]!, models };
    write();
  } else if (a === 'rename') {
    const n = await promptText(app, { title: 'Rename group', initial: group });
    if (!n?.trim() || n.trim() === group || !raw[group]) return;
    raw[n.trim()] = raw[group]!;
    delete raw[group];
    write();
    const m = current(app).config.model;
    if (m?.startsWith(group + '/')) saveGlobal({ model: n.trim() + m.slice(group.length) });
  } else if (a === 'provider') {
    const p = await selectOne<string>(app, { title: 'Provider', items: Object.entries(cfg.providers).map(([k, v]) => ({ label: v.name ?? k, value: k })) });
    if (!p || !raw[group]) return;
    raw[group] = { ...raw[group]!, provider: p };
    write();
  } else if (a === 'delete') {
    if (!(await confirm(app, 'Delete group', `Delete "${group}" and its ${Object.keys(g.models ?? {}).length} models?`, [], 'Delete', 'Keep'))) return;
    delete raw[group];
    write();
  }
}
