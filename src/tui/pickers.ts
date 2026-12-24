// Interactive pickers: model, effort, mode, chats, rewind, history, settings, MCP, agents, sessions, voice, shells.
import { existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { serversForModel } from '../agent/session.js';
import type { App } from './app.js';
import { tilde, modeBadge, modeHelp } from './app.js';
import { SelectList, TextPrompt, ChoicePrompt, type SelectItem, type SelectOptions, type PromptOptions, type Modal } from './widgets.js';
import { theme, dim, bold, formatTokens, formatDuration, relativeTime, truncate, setTheme, THEMES, type ThemeName } from './ansi.js';
import { SYM, KEYS } from './symbols.js';
import { listModelRefs, resolveModel, effortChoices, modelTitle, providerLabel, formatPrice, type ResolvedModel } from '../config/models.js';
import { rememberChoice, saveGlobal, setGlobalKey, loadConfig, holdToTalk, isSecretRef, resolveSecret, maskSecret, SEARCH_KEY_PROVIDERS, type SearchKeyProvider, type Config, type PermissionMode, type McpServerConfig } from '../config/config.js';
import type { Effort } from '../core/types.js';
import { listChats, deleteChat, ChatStore } from '../store/chats.js';
import { readHistory } from '../store/history.js';
import { listLive, listPeers, peerState } from '../store/live.js';
import { listRuns, readRun, type RunMeta } from '../store/runs.js';
import { shells } from '../tools/bash.js';
import { openWatchWindow } from '../agent/windows.js';
import { SEARCH_NAMES, SEARCH_SITES, SearchKeyError, searchKey, serperAccount } from '../tools/web.js';
import { loadInstructions, gitRoot } from '../agent/context.js';
import { paths, HOME } from '../config/paths.js';
import { renderMarkdown } from './markdown.js';

// ---- promise helpers ------------------------------------------------------------------------

export function promptText(app: App, o: Omit<PromptOptions, 'onSubmit' | 'onCancel'>): Promise<string | null> {
  return new Promise((resolve) => {
    const m: Modal = new TextPrompt({
      ...o,
      onSubmit: (v) => {
        app.closeModal(m);
        resolve(v);
      },
      onCancel: () => {
        app.closeModal(m);
        resolve(null);
      },
    });
    app.openModal(m);
  });
}

export function selectOne<T>(app: App, o: Omit<SelectOptions<T>, 'onSelect' | 'onCancel'>): Promise<T | null> {
  return new Promise((resolve) => {
    const m: SelectList<T> = new SelectList<T>({
      ...o,
      onSelect: (it) => {
        app.closeModal(m);
        resolve(it.value);
      },
      onCancel: () => {
        app.closeModal(m);
        resolve(null);
      },
    });
    app.openModal(m);
  });
}

export function confirm(app: App, title: string, question: string, body: string[] = [], yes = 'Yes', no = 'No'): Promise<boolean> {
  return new Promise((resolve) => {
    const m: Modal = new ChoicePrompt({
      title,
      body,
      question,
      options: [{ label: yes }, { label: no }],
      onChoose: (i) => {
        app.closeModal(m);
        resolve(i === 0);
      },
      onCancel: () => {
        app.closeModal(m);
        resolve(false);
      },
    });
    app.openModal(m);
  });
}

function oneLine(s: string, max = 200): string {
  return truncate(s.replace(/\s+/g, ' ').trim(), max);
}

/** Save to the global config and reload the session's view of it. */
function save(app: App, patch: Record<string, unknown>): void {
  saveGlobal(patch);
  app.session?.reloadConfig();
  app.r.schedule();
}

// ---- settings list ---------------------------------------------------------------------------

export interface Setting {
  label: string;
  value: () => string;
  description?: string | (() => string);
  section?: string;
  /** ←/→ (and enter when there is no edit). */
  cycle?: (dir: 1 | -1) => void;
  /** Enter: open a prompt or a sub-picker. */
  edit?: () => void | Promise<void>;
}

export function settingsList(app: App, title: string, subtitle: () => string | undefined, build: () => Setting[]): SelectList<number> {
  let settings = build();
  const items = (): SelectItem<number>[] =>
    settings.map((s, i) => ({
      label: s.label,
      value: i,
      detail: s.value(),
      description: typeof s.description === 'function' ? s.description() : s.description,
      section: s.section,
    }));
  const refresh = () => {
    settings = build();
    list.setItems(items());
    list.o.subtitle = subtitle();
    app.r.schedule();
  };
  const list: SelectList<number> = new SelectList<number>({
    title,
    subtitle: subtitle(),
    items: items(),
    maxVisible: 16,
    hint: 'enter to change · ←/→ to cycle · esc to close',
    onSelect: (it) => {
      const s = settings[it.value]!;
      if (s.edit) void Promise.resolve(s.edit()).then(refresh);
      else if (s.cycle) {
        s.cycle(1);
        refresh();
      }
    },
    onCancel: () => app.closeModal(list),
    onKey: (k, it) => {
      if (!it) return false;
      const s = settings[it.value]!;
      if ((k.name === 'left' || k.name === 'right') && s.cycle) {
        s.cycle(k.name === 'left' ? -1 : 1);
        refresh();
        return true;
      }
      return false;
    },
  });
  app.openModal(list);
  return list;
}

/**
 * Keys offered for voice input. The Windows console sends Ctrl+Space as a plain space, and Alt+V pastes
 * an image there.
 */
const VOICE_KEYS = process.platform === 'win32' ? ['space', 'f5', 'alt+r'] : ['space', 'alt+v', 'ctrl+space', 'f5'];

function cycleOf<T>(values: T[], cur: T, dir: 1 | -1): T {
  const i = values.indexOf(cur);
  return values[(i + dir + values.length) % values.length]!;
}

function onOff(b: boolean): string {
  return b ? theme.accent('on') : dim('off');
}

export function parseTokens(s: string): number | null {
  const m = /^\s*([\d.]+)\s*([kKmM]?)\s*$/.exec(s.replace(/[_,]/g, ''));
  if (!m) return null;
  const n = parseFloat(m[1]!) * (m[2]?.toLowerCase() === 'k' ? 1000 : m[2]?.toLowerCase() === 'm' ? 1_000_000 : 1);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

// ---- model & effort -----------------------------------------------------------------------------

const EFFORT_DESC: Record<string, string> = {
  off: 'no extended thinking: fastest',
  minimal: 'barely any thinking',
  low: 'quick: simple tasks and chat',
  medium: 'balanced',
  high: 'thorough: most coding work',
  xhigh: 'deeper: hard coding and agentic tasks',
  max: 'maximum depth: slowest, most tokens',
};

function priceStr(m: ResolvedModel): string {
  return m.price ? formatPrice(m.price) : '';
}

/** The provider has a key reference ($ENV, file:…) that resolves to nothing right now. */
function keyMissing(m: ResolvedModel): boolean {
  return !!m.provider.apiKey && !resolveSecret(m.provider.apiKey);
}

function hostOf(url: string | undefined): string {
  if (!url) return '';
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function nearestEffort(model: ResolvedModel, e: Effort): Effort {
  const choices = effortChoices(model);
  if (!choices.length || choices.includes(e)) return e;
  const order = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  let best = choices[0]!;
  for (const c of choices) if (Math.abs(order.indexOf(c) - order.indexOf(e)) <= Math.abs(order.indexOf(best) - order.indexOf(e))) best = c;
  return best;
}

export function pickModel(app: App, opts: { group?: string } = {}): void {
  const s = app.session;
  if (!s) return;
  const cfg = s.config;
  const refs = listModelRefs(cfg);
  if (!refs.length) {
    void import('./setup.js').then((m) => m.providerManager(app));
    return;
  }
  const groups = [...new Set(refs.map((r) => r.group))];
  if (opts.group || groups.length === 1) return pickModelInGroup(app, opts.group ?? groups[0]!, groups.length > 1);

  const items: SelectItem<string>[] = groups.map((g) => {
    const inGroup = refs.filter((r) => r.group === g);
    const resolved = inGroup.map((r) => resolveModel(cfg, r.ref)).filter((m): m is ResolvedModel => !!m);
    const provs = [...new Set(resolved.map(providerLabel))];
    // A group named after its one provider shows where it lives; any other group says whose models it holds.
    const where = provs.length === 1 && provs[0]!.toLowerCase() === g.toLowerCase() ? hostOf(resolved[0]!.provider.baseUrl) : provs.join(', ');
    const noKey = resolved.length > 0 && resolved.every(keyMissing);
    const names = inGroup.slice(0, 6).map((r) => resolveModel(cfg, r.ref)?.name ?? r.model.name ?? r.key).join(', ') + (inGroup.length > 6 ? ', …' : '');
    const desc = cfg.groups[g]?.description;
    return {
      label: `${g}${s.model.group === g ? theme.accent(' ●') : ''}`,
      value: g,
      description: desc ? `${desc}: ${names}` : names,
      detail: [`${inGroup.length} model${inGroup.length === 1 ? '' : 's'}`, where, noKey ? 'no key' : ''].filter(Boolean).join(' · '),
      keywords: `${provs.join(' ')} ${desc ?? ''} ` + inGroup.map((r) => `${r.key} ${r.model.id ?? ''} ${r.model.name ?? ''}`).join(' '),
    };
  });
  items.push({ label: theme.accent('+ Add a provider or models…'), value: '__add', keywords: 'add new provider login' });
  const list: SelectList<string> = new SelectList<string>({
    title: 'Model',
    subtitle: `Current: ${modelTitle(s.model)}${effortChoices(s.model).length ? ` · effort ${s.effort}` : ''}`,
    items,
    initial: Math.max(0, groups.indexOf(s.model.group)),
    filterable: true,
    hint: 'enter to open a group · type to search · esc to close',
    onSelect: (it) => {
      app.closeModal(list);
      if (it.value === '__add') void import('./setup.js').then((m) => m.providerManager(app));
      else pickModelInGroup(app, it.value, true);
    },
    onCancel: () => app.closeModal(list),
  });
  app.openModal(list);
}

function pickModelInGroup(app: App, group: string, back: boolean): void {
  const s = app.session!;
  const cfg = s.config;
  const refs = listModelRefs(cfg).filter((r) => r.group === group);
  const models = refs.map((r) => ({ r, m: resolveModel(cfg, r.ref) }));
  let effort: Effort = s.effort;
  const groupProvider = cfg.groups[group]?.provider;
  const items: SelectItem<string>[] = models.map(({ r, m }) => ({
    label: `${m?.name ?? r.key}${m && m.ref === s.model.ref ? theme.accent(' ●') : ''}`,
    value: r.ref,
    disabled: !m,
    description: m
      ? [
          m.id !== (m.name ?? '') ? m.id : '',
          `${formatTokens(m.context)} context`,
          m.vision ? '' : 'text only',
          m.providerKey !== groupProvider && providerLabel(m).toLowerCase() !== group.toLowerCase() ? `via ${providerLabel(m)}` : '',
        ].filter(Boolean).join(' · ')
      : 'provider not configured',
    detail: m ? (keyMissing(m) ? `${m.provider.apiKey} not set` : priceStr(m)) : '',
    keywords: `${r.key} ${r.model.id ?? ''} ${m ? providerLabel(m) : ''}`,
  }));
  const hintFor = (ref: string | undefined): string => {
    const m = models.find((x) => x.r.ref === ref)?.m;
    if (!m) return 'esc to go back';
    const choices = effortChoices(m);
    const eff = choices.length ? `effort ${theme.accent(`${SYM.prev} ${nearestEffort(m, effort)} ${SYM.next}`)} ${dim('←/→')}  ` : `${dim('no effort setting')}  `;
    return `${eff}${dim(`enter to use · esc to ${back ? 'go back' : 'close'}`)}`;
  };
  const list: SelectList<string> = new SelectList<string>({
    title: `Model · ${group}`,
    items,
    initial: Math.max(0, refs.findIndex((r) => r.ref === s.model.ref)),
    filterable: true,
    maxVisible: 14,
    onSelect: (it) => {
      const m = models.find((x) => x.r.ref === it.value)?.m;
      if (!m) return;
      app.closeModal(list);
      const e = nearestEffort(m, effort);
      try {
        const rm = s.setModel(m.ref, e);
        rememberChoice({ model: rm.ref, effort: s.effort });
        app.notice(`Model: ${modelTitle(rm)}${effortChoices(rm).length ? ` · effort ${s.effort}` : ''}`, 'success');
      } catch (err) {
        app.notice((err as Error).message, 'error');
      }
    },
    onCancel: () => {
      app.closeModal(list);
      if (back) pickModel(app);
    },
    onKey: (k, it) => {
      if ((k.name === 'left' || k.name === 'right') && it) {
        const m = models.find((x) => x.r.ref === it.value)?.m;
        if (!m) return true;
        const choices = effortChoices(m);
        if (!choices.length) return true;
        effort = cycleOf(choices, nearestEffort(m, effort), k.name === 'left' ? -1 : 1);
        return true;
      }
      return false;
    },
  });
  const render = list.render.bind(list);
  list.render = (w, h) => {
    list.o.hint = hintFor(list.current?.value);
    return render(w, h);
  };
  app.openModal(list);
}

/** Switch the theme, save it and repaint the whole transcript in it. */
export function applyTheme(app: App, name: ThemeName): void {
  setTheme(name);
  saveGlobal({ ui: { theme: name } });
  app.session?.reloadConfig();
  app.r.clearScreen(true);
  app.notice(`Theme: ${THEMES.find((t) => t.name === name)?.label ?? name}`);
}

export function pickTheme(app: App): void {
  const cur = app.config.ui.theme;
  const list: SelectList<ThemeName> = new SelectList<ThemeName>({
    title: 'Theme',
    items: THEMES.map((t) => ({ label: t.label + (t.name === cur ? theme.accent(' ●') : ''), value: t.name, description: t.description })),
    initial: Math.max(0, THEMES.findIndex((t) => t.name === cur)),
    numbered: true,
    onSelect: (it) => {
      app.closeModal(list);
      if (it.value !== cur) applyTheme(app, it.value);
    },
    onCancel: () => app.closeModal(list),
  });
  app.openModal(list);
}

export function pickEffort(app: App): void {
  const s = app.session;
  if (!s) return;
  const choices = effortChoices(s.model);
  if (!choices.length) {
    app.notice(`${s.model.name} has no reasoning effort setting.`);
    return;
  }
  const list: SelectList<Effort> = new SelectList<Effort>({
    title: `Effort · ${s.model.name}`,
    items: choices.map((e) => ({ label: e + (e === s.effort ? theme.accent(' ●') : ''), value: e, description: EFFORT_DESC[e] })),
    initial: Math.max(0, choices.indexOf(s.effort)),
    numbered: true,
    hint: 'enter to set · tip: "ultrathink" in a prompt uses the maximum for that turn',
    onSelect: (it) => {
      app.closeModal(list);
      const e = s.setEffort(it.value);
      rememberChoice({ effort: e });
      app.notice(`Effort: ${e}`, 'success');
    },
    onCancel: () => app.closeModal(list),
  });
  app.openModal(list);
}

export function pickMode(app: App): void {
  const s = app.session;
  if (!s) return;
  const modes: PermissionMode[] = ['auto', 'ask', 'edits', 'plan'];
  const label: Record<PermissionMode, string> = { auto: 'Auto', ask: 'Ask', edits: 'Accept edits', plan: 'Plan' };
  const list: SelectList<PermissionMode> = new SelectList<PermissionMode>({
    title: 'Permission mode',
    items: modes.map((m) => ({ label: label[m] + (m === s.mode ? theme.accent(' ●') : ''), value: m, description: modeHelp(m), detail: m === s.config.mode ? 'default' : '' })),
    initial: modes.indexOf(s.mode),
    numbered: true,
    hint: `enter to switch · tab to switch and make it the default · ${KEYS.mode} cycles in the prompt`,
    onSelect: (it) => {
      app.closeModal(list);
      s.setMode(it.value);
      app.notice(`${modeBadge(it.value)} ${dim(modeHelp(it.value))}`);
    },
    onCancel: () => app.closeModal(list),
    onKey: (k, it) => {
      if (k.name === 'tab' && it) {
        app.closeModal(list);
        s.setMode(it.value);
        save(app, { mode: it.value });
        app.notice(`${modeBadge(it.value)} ${dim(modeHelp(it.value))} ${dim('· now the default')}`);
        return true;
      }
      return false;
    },
  });
  app.openModal(list);
}

// ---- context management -------------------------------------------------------------------------

export function pickAutoCompact(app: App): void {
  const s = app.session;
  if (!s) return;
  const c = () => s.config.compact;
  settingsList(
    app,
    'Context management',
    () => {
      const info = s.contextInfo();
      return `${s.model.name}: window ${formatTokens(info.window)} · limit ${formatTokens(info.limit)} · now ${formatTokens(info.used)}${c().mode === 'off' ? '' : ` · acts at ${formatTokens(info.trigger)}`}`;
    },
    () => [
      {
        label: 'When the context fills up',
        value: () => ({ summarize: 'summarize', truncate: 'drop oldest', off: 'do nothing' })[c().mode],
        description: () =>
          c().mode === 'summarize' ? 'compact: replace older messages with a summary' : c().mode === 'truncate' ? 'trim: drop the oldest messages, no extra request' : 'never compact automatically (/compact still works)',
        cycle: (d) => save(app, { compact: { mode: cycleOf(['summarize', 'truncate', 'off'] as const, c().mode, d) } }),
      },
      {
        label: 'Context limit',
        value: () => {
          const l = c().contextLimit;
          return l === 'auto' ? `auto (${formatTokens(Math.min(s.model.context, 400_000))})` : l === 'model' ? `model window (${formatTokens(s.model.context)})` : formatTokens(Number(l));
        },
        description: 'auto: min(model window, 400K) · model: full window · or a custom cap',
        cycle: (d) => {
          const opts: Array<Config['compact']['contextLimit']> = ['auto', 'model', 128_000, 200_000, 400_000, 800_000];
          const cur = c().contextLimit;
          const at = opts.indexOf(cur);
          const next = at < 0 ? 'auto' : opts[(at + d + opts.length) % opts.length]!;
          setGlobalKey('compact', { ...((loadConfig(s.cwd).global.compact as object) ?? {}), contextLimit: next });
          s.reloadConfig();
        },
        edit: async () => {
          const v = await promptText(app, { title: 'Context limit', message: 'Tokens (e.g. 400k, 1m), "auto" or "model"', initial: String(c().contextLimit) });
          if (v === null) return;
          const t = v.trim().toLowerCase();
          const val = t === 'auto' || t === 'model' ? t : parseTokens(t);
          if (val === null) return app.flash('Not a token count', 2000, 'warn');
          setGlobalKey('compact', { ...((loadConfig(s.cwd).global.compact as object) ?? {}), contextLimit: val });
          s.reloadConfig();
        },
      },
      {
        label: 'Trigger at',
        value: () => `${c().threshold}%`,
        description: 'of the limit (minus the output reserve)',
        cycle: (d) => save(app, { compact: { threshold: Math.max(30, Math.min(98, c().threshold + d * 5)) } }),
      },
      {
        label: 'Trim down to',
        value: () => `${c().keep}%`,
        description: 'how much the "drop oldest" mode keeps',
        cycle: (d) => save(app, { compact: { keep: Math.max(10, Math.min(90, c().keep + d * 10)) } }),
      },
      {
        label: 'Summary model',
        value: () => c().model ?? 'same as chat',
        description: 'the same model reuses the prompt cache (cheapest)',
        edit: async () => {
          const v = await promptText(app, { title: 'Summary model', message: 'Model reference (group/model), empty for the chat model', initial: c().model ?? '' });
          if (v === null) return;
          const cur = (loadConfig(s.cwd).global.compact as Record<string, unknown>) ?? {};
          if (v.trim()) cur.model = v.trim();
          else delete cur.model;
          setGlobalKey('compact', cur);
          s.reloadConfig();
        },
      },
      {
        label: 'Compact now',
        value: () => '',
        description: '/compact [instructions]',
        edit: () => {
          app.closeModal(app.modal!);
          void s.compact();
        },
      },
    ],
  );
}

// ---- chats --------------------------------------------------------------------------------------

export function pickChat(app: App, global: boolean): void {
  const s = app.session;
  if (!s) return;
  const build = (): SelectItem<string>[] => {
    const chats = listChats(global ? {} : { cwd: s.cwd }).filter((c) => c.prompts > 0 || c.id === s.meta.id);
    return chats.map((c) => ({
      label: `${c.id === s.meta.id ? theme.accent('● ') : ''}${c.title}${c.titleLocked ? '' : ''}`,
      value: c.id,
      description: global ? tilde(c.cwd) : oneLine(c.lastPrompt ?? c.firstPrompt ?? '', 120),
      detail: `${relativeTime(c.updated)} · ${c.prompts} msg${c.prompts === 1 ? '' : 's'}`,
      keywords: `${c.firstPrompt ?? ''} ${c.lastPrompt ?? ''} ${c.cwd} ${c.id}`,
    }));
  };
  const title = () => (global ? 'Chats · all folders' : `Chats · ${tilde(s.cwd)}`);
  const list: SelectList<string> = new SelectList<string>({
    title: title(),
    items: build(),
    filterable: true,
    maxVisible: 14,
    hint: `enter to open · tab: ${global ? 'this folder' : 'all folders'} · ctrl+r rename · ctrl+d delete`,
    onSelect: (it) => {
      app.closeModal(list);
      if (it.value === s.meta.id) return;
      void app.openSession({ resume: it.value });
    },
    onCancel: () => app.closeModal(list),
    onKey: (k, it) => {
      if (k.name === 'tab') {
        global = !global;
        list.o.title = title();
        list.o.hint = `enter to open · tab: ${global ? 'this folder' : 'all folders'} · ctrl+r rename · ctrl+d delete`;
        list.setItems(build(), false);
        list.index = 0;
        return true;
      }
      if (k.ctrl && k.name === 'r' && it) {
        const id = it.value;
        const current = listChats({}).find((c) => c.id === id);
        void promptText(app, { title: 'Rename chat', initial: current?.title ?? '', hint: 'enter to save (locks the title) · empty: automatic title · esc to cancel' }).then((v) => {
          if (v === null) return;
          if (id === s.meta.id) s.rename(v);
          else {
            const store = ChatStore.open(id);
            if (store) {
              store.meta.title = v.trim() || store.meta.title;
              store.meta.titleLocked = !!v.trim();
              store.saveMeta();
            }
          }
          list.setItems(build());
        });
        return true;
      }
      if (k.ctrl && k.name === 'd' && it) {
        if (it.value === s.meta.id) {
          app.flash('This is the open chat; /new first to delete it', 2500, 'warn');
          return true;
        }
        const id = it.value;
        void confirm(app, 'Delete chat', `Delete "${stripLabel(it.label)}"? This cannot be undone.`, [], 'Delete', 'Keep').then((yes) => {
          if (!yes) return;
          deleteChat(id);
          list.setItems(build());
        });
        return true;
      }
      return false;
    },
  });
  if (!list.o.items.length && !global) {
    global = true;
    list.o.title = title();
    list.setItems(build(), false);
    app.flash('No saved chats in this folder; showing all folders', 2500);
  }
  app.openModal(list);
}

function stripLabel(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\x1b\[[0-9;]*m/g, '').replace(/^● /, '');
}

// ---- rewind & history ------------------------------------------------------------------------------

export function pickRewind(app: App): void {
  const s = app.session;
  if (!s) return;
  if (s.busy) {
    app.flash('Wait for the current turn to finish (esc to interrupt)', 2500, 'warn');
    return;
  }
  const pts = s.rewindPoints().reverse();
  if (!pts.length) {
    app.flash('Nothing to rewind to yet', 1500);
    return;
  }
  const list: SelectList<string> = new SelectList<string>({
    title: 'Rewind',
    subtitle: 'Go back to before one of your messages (restores code and/or conversation)',
    items: pts.map((p) => ({
      label: oneLine(p.text, 160),
      value: p.id,
      detail: `${relativeTime(p.ts)}${p.files ? ` · ${p.files} file${p.files === 1 ? '' : 's'}` : ''}`,
    })),
    filterable: true,
    maxVisible: 12,
    hint: 'enter to choose · esc to cancel',
    onSelect: (it) => {
      const p = pts.find((x) => x.id === it.value)!;
      const opts: Array<{ label: string; code: boolean; conversation: boolean }> = [];
      if (p.files) opts.push({ label: 'Restore code and conversation', code: true, conversation: true });
      opts.push({ label: 'Restore conversation', code: false, conversation: true });
      if (p.files) opts.push({ label: `Restore code (${p.files} file${p.files === 1 ? '' : 's'})`, code: true, conversation: false });
      opts.push({ label: 'Never mind', code: false, conversation: false });
      const choice: Modal = new ChoicePrompt({
        title: 'Rewind',
        body: p.text.split('\n').slice(0, 6).map((l) => '  ' + dim(truncate(l, app.r.width - 4))),
        question: p.files ? 'Restore the code and/or the conversation to the point before this message?' : 'Go back to before this message? (no files were changed since)',
        options: opts.map((o) => ({ label: o.label })),
        onChoose: (i) => {
          app.closeModal(choice);
          const o = opts[i]!;
          if (!o.code && !o.conversation) return;
          app.closeModal(list);
          try {
            const r = s.rewind(p.id, { code: o.code, conversation: o.conversation });
            if (o.conversation) {
              app.rebuildHistory();
              app.r.clearScreen(true);
              if (r.prompt && !app.editor.text) app.editor.setText(r.prompt);
            }
            const what = [o.conversation ? 'conversation' : '', o.code ? `${r.restored.length} file${r.restored.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');
            app.notice(`Rewound ${what}`, 'success');
          } catch (e) {
            app.notice((e as Error).message, 'error');
          }
        },
        onCancel: () => app.closeModal(choice),
      });
      app.openModal(choice);
    },
    onCancel: () => app.closeModal(list),
  });
  app.openModal(list);
}

export function pickHistory(app: App): void {
  const cwd = app.session?.cwd ?? process.cwd();
  const local = readHistory({ cwd, limit: 500 });
  const other = readHistory({ limit: 500 }).filter((h) => h.cwd !== cwd);
  const all = [...local, ...other];
  if (!all.length) {
    app.flash('No prompt history yet', 1500);
    return;
  }
  const list: SelectList<number> = new SelectList<number>({
    title: 'Prompt history',
    items: all.map((h, i) => ({
      label: oneLine(h.text, 300),
      value: i,
      detail: `${h.cwd === cwd ? '' : tilde(h.cwd) + ' · '}${relativeTime(h.ts)}`,
      section: i === 0 && local.length ? 'This folder' : i === local.length ? 'Other folders' : undefined,
    })),
    filterable: true,
    maxVisible: 14,
    hint: 'enter to put it in the prompt · type to search · esc to close',
    onSelect: (it) => {
      app.closeModal(list);
      const h = all[it.value]!;
      app.editor.restore(h.text, h.pastes);
    },
    onCancel: () => app.closeModal(list),
  });
  app.openModal(list);
}

const SEARCH_HELP: Record<Config['webSearch']['provider'], string> = {
  auto: 'the first of Serper, Tavily, Brave, Exa with a key, else DuckDuckGo',
  native: "the model provider's own search where it has one, else as auto",
  duckduckgo: 'free, no key; sometimes turns searches away',
  serper: 'Google results via serper.dev; needs a key, 1 credit a search',
  tavily: 'tavily.com; needs a key',
  brave: 'Brave Search API; needs a key',
  exa: 'exa.ai; needs a key',
};

/** The key row for the selected search provider; with Serper, enter shows what the key has left. */
function searchKeySetting(app: App, c: () => Config): Setting {
  const p = c().webSearch.provider;
  if (!(SEARCH_KEY_PROVIDERS as readonly string[]).includes(p)) {
    const set = SEARCH_KEY_PROVIDERS.filter((k) => c().webSearch.keys?.[k]).map((k) => SEARCH_NAMES[k]);
    return { label: 'Search API keys', value: () => (set.length ? set.join(', ') : dim('none')), description: 'pick Serper, Tavily, Brave or Exa above to set or change its key' };
  }
  const kp = p as SearchKeyProvider;
  const name = SEARCH_NAMES[kp];
  const cur = () => c().webSearch.keys?.[kp] ?? c().webSearch.apiKey;
  return {
    label: `${name} API key`,
    value: () => (cur() ? maskSecret(cur()) : dim('none')),
    description: kp === 'serper' ? 'serper.dev · enter: balance, new key' : `${SEARCH_SITES[kp].replace(/^https:\/\//, '')} · enter: new key`,
    edit: async () => {
      let state = '';
      const key = searchKey(c().webSearch, kp);
      if (kp === 'serper' && key) {
        state = await serperAccount(key).then(
          (a) => ` · ${a.balance.toLocaleString('en-US')} credit${a.balance === 1 ? '' : 's'} left`,
          (e) => (e instanceof SearchKeyError ? ' · Serper refuses this key (invalid or inactive)' : ' · balance unavailable'),
        );
      }
      const v = await promptText(app, {
        title: `${name} API key`,
        message: `${cur() ? `Current: ${maskSecret(cur())}${state}. ` : ''}Paste a new key, or $ENV_NAME / file:path · empty removes it`,
        secret: true,
      });
      if (v === null) return;
      saveSearchKey(app, kp, v.trim() || undefined);
    },
  };
}

/** Save or remove one provider's search key (merging would keep a removed one), replacing the older single key. */
function saveSearchKey(app: App, p: SearchKeyProvider, v: string | undefined): void {
  const s = app.session;
  const cur: Record<string, unknown> = { ...((s ? (loadConfig(s.cwd).global.webSearch as Record<string, unknown> | undefined) : undefined) ?? {}) };
  const keys: Record<string, string> = { ...((cur.keys as Record<string, string> | undefined) ?? {}) };
  if (v) keys[p] = v;
  else delete keys[p];
  if (Object.keys(keys).length) cur.keys = keys;
  else delete cur.keys;
  delete cur.apiKey;
  setGlobalKey('webSearch', cur);
  s?.reloadConfig();
  app.r.schedule();
}

// ---- settings ---------------------------------------------------------------------------------------

export function pickConfig(app: App): void {
  const s = app.session;
  if (!s) return;
  const c = () => s.config;
  settingsList(
    app,
    'Settings',
    () => `Saved to ${tilde(paths.config)}${s.loaded.projectFiles.length ? ` · project overrides: ${s.loaded.projectFiles.map(tilde).join(', ')}` : ''}`,
    () => [
      { section: 'Model', label: 'Model', value: () => modelTitle(s.model), edit: () => pickModel(app) },
      { label: 'Effort', value: () => s.effort, edit: () => pickEffort(app) },
      {
        label: 'Default mode',
        value: () => c().mode,
        description: () => modeHelp(c().mode),
        cycle: (d) => save(app, { mode: cycleOf(['auto', 'ask', 'edits', 'plan'] as PermissionMode[], c().mode, d) }),
      },
      {
        label: 'Shift+Tab cycles',
        value: () => c().modeCycle.join(' → '),
        cycle: (d) => {
          const opts = [['auto', 'ask', 'plan'], ['auto', 'plan'], ['auto', 'ask'], ['auto', 'edits', 'plan'], ['auto', 'ask', 'edits', 'plan']];
          const cur = opts.findIndex((o) => o.join() === c().modeCycle.join());
          setGlobalKey('modeCycle', opts[(cur + d + opts.length) % opts.length]);
          s.reloadConfig();
        },
      },
      { label: 'Providers and models', value: () => { const n = Object.keys(c().providers).length; return `${n} provider${n === 1 ? '' : 's'}`; }, edit: () => void import('./setup.js').then((m) => m.providerManager(app)) },
      {
        label: 'Sub-agent model',
        value: () => c().subagentModel ?? 'same as chat',
        edit: async () => {
          const v = await promptText(app, { title: 'Sub-agent model', message: 'Model reference for sub-agents (group/model); empty = same as the chat', initial: c().subagentModel ?? '' });
          if (v === null) return;
          setGlobalKey('subagentModel', v.trim() || undefined);
          s.reloadConfig();
        },
      },
      {
        label: 'Title model',
        value: () => c().titles.model ?? c().smallModel ?? 'automatic',
        description: 'names chats; a small fast model is best',
        edit: async () => {
          const v = await promptText(app, { title: 'Title model', message: 'Model reference (group/model); empty = automatic', initial: c().titles.model ?? '' });
          if (v === null) return;
          const t = { ...((loadConfig(s.cwd).global.titles as object) ?? {}) } as Record<string, unknown>;
          if (v.trim()) t.model = v.trim();
          else delete t.model;
          setGlobalKey('titles', t);
          s.reloadConfig();
        },
      },
      { label: 'Automatic chat titles', value: () => onOff(c().titles.enabled), cycle: () => save(app, { titles: { enabled: !c().titles.enabled } }) },
      { section: 'Context', label: 'Context management', value: () => `${c().compact.mode} at ${c().compact.threshold}%`, edit: () => pickAutoCompact(app) },
      { section: 'Interface', label: 'Theme', value: () => THEMES.find((t) => t.name === c().ui.theme)?.label ?? c().ui.theme, cycle: (d) => {
        const i = THEMES.findIndex((t) => t.name === c().ui.theme);
        const next = THEMES[(i + (d < 0 ? THEMES.length - 1 : 1)) % THEMES.length]!.name;
        applyTheme(app, next);
      } },
      { label: 'Show thinking', value: () => onOff(c().ui.showThinking), cycle: () => save(app, { ui: { showThinking: !c().ui.showThinking } }) },
      {
        label: 'Tool output preview',
        value: () => `${c().ui.previewLines} lines`,
        cycle: (d) => save(app, { ui: { previewLines: Math.max(0, Math.min(30, c().ui.previewLines + d)) } }),
      },
      {
        label: 'Collapse pastes over',
        value: () => `${c().ui.pasteCollapseChars} chars`,
        cycle: (d) => {
          const v = Math.max(200, Math.min(10_000, c().ui.pasteCollapseChars + d * 200));
          save(app, { ui: { pasteCollapseChars: v } });
          app.editor.pasteCollapseChars = v;
        },
      },
      { label: 'Automatic updates', value: () => (c().autoUpdate ? 'on' : 'off'), description: 'install new releases for the next start (not in a clone)', cycle: () => save(app, { autoUpdate: !c().autoUpdate }) },
      { label: 'Notifications', value: () => c().notifications, description: 'when a long turn finishes or input is needed', cycle: (d) => save(app, { notifications: cycleOf(['auto', 'on', 'off'] as const, c().notifications, d) }) },
      { section: 'Agents & sessions', label: 'Agent windows open in', value: () => c().watch.terminal, cycle: (d) => save(app, { watch: { terminal: cycleOf(['auto', 'tmux', 'iterm', 'terminal', 'wezterm', 'kitty', 'ghostty', 'none'] as const, c().watch.terminal, d) } }) },
      { label: 'Open agent windows automatically', value: () => onOff(c().watch.autoOpen), cycle: () => save(app, { watch: { autoOpen: !c().watch.autoOpen } }) },
      { label: 'Messaging between sessions', value: () => onOff(c().messaging.enabled), description: 'open coding sessions can see and message each other', cycle: () => save(app, { messaging: { enabled: !c().messaging.enabled } }) },
      { label: 'Answer messages automatically', value: () => onOff(c().messaging.autoRespond), description: 'an idle session starts a turn when a message arrives', cycle: () => save(app, { messaging: { autoRespond: !c().messaging.autoRespond } }) },
      {
        section: 'Tools',
        label: 'Web search',
        value: () => c().webSearch.provider,
        description: () => SEARCH_HELP[c().webSearch.provider],
        cycle: (d) => save(app, { webSearch: { provider: cycleOf(['auto', 'native', 'duckduckgo', 'serper', 'tavily', 'brave', 'exa'] as const, c().webSearch.provider, d) } }),
      },
      searchKeySetting(app, c),
      {
        label: 'Command timeout',
        value: () => formatDuration(c().bash.timeoutMs),
        cycle: (d) => save(app, { bash: { timeoutMs: Math.max(30_000, Math.min(600_000, c().bash.timeoutMs + d * 30_000)) } }),
      },
      { label: 'Voice input', value: () => onOff(c().voice.enabled), edit: () => voiceCommand(app, '') },
      { label: 'Computer use', value: () => c().computerUse.backend, edit: () => void import('./computer.js').then((m) => m.computerCommand(app)) },
      { label: 'MCP servers', value: () => `${Object.keys(c().mcpServers).length}`, edit: () => pickMcp(app) },
      { section: 'Network', label: 'Proxy', value: () => c().proxy || dim('none (env vars if set)'), description: 'http://, socks5:// or socks5h:// with user:pass@ if needed', edit: async () => {
        const v = await promptText(app, { title: 'Proxy', message: 'e.g. socks5://user:pass@host:1080 or http://host:8080 · empty = none', initial: c().proxy ?? '' });
        if (v === null) return;
        setGlobalKey('proxy', v.trim() || undefined);
        s.reloadConfig();
      } },
      { section: 'Files', label: 'Open the config file', value: () => tilde(paths.config), edit: () => app.openInEditor(paths.config, () => s.reloadConfig()) },
    ],
  );
}

// ---- MCP -------------------------------------------------------------------------------------------

export function pickMcp(app: App): void {
  const s = app.session;
  if (!s) return;
  const build = (): SelectItem<string>[] => {
    const status = new Map((s.mcp?.status() ?? []).map((x) => [x.name, x]));
    // As the servers actually run (the computer-use server's mode follows the model).
    const items: SelectItem<string>[] = Object.entries(serversForModel(s.config, s.model)).map(([name, cfg]) => {
      const st = status.get(name);
      const state = cfg.disabled ? 'disabled' : (st?.state ?? 'not started');
      const dot = state === 'connected' ? theme.success('●') : state === 'failed' || state === 'needs-auth' ? theme.error('●') : state === 'connecting' ? theme.running('◌') : dim('○');
      return {
        label: `${dot} ${name}`,
        value: name,
        description: st?.error ? theme.error(oneLine(st.error, 100)) : 'command' in cfg ? oneLine(`${cfg.command} ${(cfg.args ?? []).join(' ')}`, 100) : cfg.url,
        detail: state === 'connected' ? `${st?.toolCount ?? 0} tools` : state,
      };
    });
    items.push({ label: theme.accent('+ Add a server…'), value: '__add' });
    items.push({ label: theme.accent('+ Computer use…'), value: '__computer', description: 'let the agent see and control apps' });
    return items;
  };
  const list: SelectList<string> = new SelectList<string>({
    title: 'MCP servers',
    subtitle: 'Also read from .mcp.json in the project (Claude Code format)',
    items: build(),
    hint: 'enter for actions · r to reconnect · esc to close',
    onSelect: (it) => {
      if (it.value === '__add') return void addMcpServer(app).then(() => list.setItems(build()));
      if (it.value === '__computer') {
        app.closeModal(list);
        return void import('./computer.js').then((m) => m.computerCommand(app));
      }
      void mcpActions(app, it.value).then(() => list.setItems(build()));
    },
    onCancel: () => app.closeModal(list),
    onKey: (k, it) => {
      if (k.text === 'r' && it && !it.value.startsWith('__')) {
        void s.mcp?.reconnect(it.value).finally(() => {
          list.setItems(build());
          app.r.schedule();
        });
        app.flash(`Reconnecting ${it.value}…`, 1500);
        return true;
      }
      return false;
    },
  });
  app.openModal(list);
  const timer = setInterval(() => {
    if (!app.modal || app.modal !== list) {
      if (!app.modalStack().includes(list)) clearInterval(timer);
      return;
    }
    list.setItems(build());
    app.r.schedule();
  }, 1000);
}

async function mcpActions(app: App, name: string): Promise<void> {
  const s = app.session!;
  const cfg = s.config.mcpServers[name];
  if (!cfg) return;
  const action = await selectOne<string>(app, {
    title: `MCP · ${name}`,
    items: [
      { label: 'Reconnect', value: 'reconnect' },
      { label: cfg.disabled ? 'Enable' : 'Disable', value: 'toggle' },
      { label: 'Show the log file', value: 'log' },
      { label: 'Remove', value: 'remove' },
    ],
    numbered: true,
  });
  if (!action) return;
  const global = loadConfig(s.cwd).global;
  const servers = { ...((global.mcpServers as Record<string, McpServerConfig>) ?? {}) };
  if (action === 'reconnect') {
    await s.mcp?.reconnect(name);
  } else if (action === 'log') {
    app.notice(`Log: ${tilde(s.mcp?.logFile(name) ?? join(paths.logs, `mcp-${name}.log`))}`);
  } else if (action === 'toggle') {
    servers[name] = { ...(servers[name] ?? cfg), disabled: !cfg.disabled } as McpServerConfig;
    setGlobalKey('mcpServers', servers);
    await s.applyMcpServers();
  } else if (action === 'remove') {
    if (!servers[name]) {
      app.notice(`${name} is defined in the project's config (.mcp.json or .coding/settings.json); remove it there.`, 'warn');
      return;
    }
    delete servers[name];
    setGlobalKey('mcpServers', servers);
    await s.applyMcpServers();
    app.notice(`Removed ${name}`, 'success');
  }
}

/** Split a command line into argv (handles quotes). */
export function splitArgs(s: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q: string | null = null;
  let any = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (q) {
      if (ch === q) q = null;
      else if (ch === '\\' && q === '"' && i + 1 < s.length) cur += s[++i];
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      q = ch;
      any = true;
    } else if (/\s/.test(ch)) {
      if (cur || any) out.push(cur);
      cur = '';
      any = false;
    } else if (ch === '\\' && i + 1 < s.length) cur += s[++i];
    else cur += ch;
  }
  if (cur || any) out.push(cur);
  return out;
}

async function addMcpServer(app: App): Promise<void> {
  const s = app.session!;
  const spec = await promptText(app, {
    title: 'Add MCP server',
    message: 'Command (stdio) or URL (http). Examples:\n  npx -y @modelcontextprotocol/server-github\n  https://mcp.example.com/mcp',
    placeholder: 'command or URL',
  });
  if (!spec?.trim()) return;
  const t = spec.trim();
  let cfg: McpServerConfig;
  let guess: string;
  if (/^https?:\/\//.test(t)) {
    cfg = { type: /\/sse\/?$/.test(t) ? 'sse' : 'http', url: t };
    guess = new URL(t).hostname.replace(/^(www|mcp|api)\./, '').split('.')[0] ?? 'server';
  } else {
    const argv = splitArgs(t);
    cfg = { command: argv[0]!, args: argv.slice(1) };
    const pkg = argv.slice(1).find((a) => !a.startsWith('-')) ?? argv[0]!;
    guess = pkg.replace(/^@[^/]+\//, '').replace(/^(mcp-server-|server-)/, '').replace(/[-_]?mcp$/, '').replace(/@.*$/, '') || 'server';
  }
  const name = await promptText(app, { title: 'Server name', initial: guess.replace(/[^A-Za-z0-9_-]/g, '-') });
  if (!name?.trim()) return;
  const global = loadConfig(s.cwd).global;
  setGlobalKey('mcpServers', { ...((global.mcpServers as object) ?? {}), [name.trim()]: cfg });
  app.flash(`Connecting ${name.trim()}…`, 3000);
  await s.applyMcpServers();
  const st = s.mcp?.status().find((x) => x.name === name.trim());
  if (st?.state === 'connected') app.notice(`MCP ${name.trim()}: connected · ${st.toolCount} tools`, 'success');
  else app.notice(`MCP ${name.trim()}: ${st?.state ?? 'added'}${st?.error ? ` · ${st.error}` : ''}`, st?.state === 'failed' ? 'error' : 'info');
}

// ---- agents & sessions ----------------------------------------------------------------------------------

export function pickAgents(app: App): void {
  const s = app.session;
  if (!s) return;
  const build = (): SelectItem<string>[] => {
    const running = s.subagents.list();
    const runIds = new Set(running.map((r) => r.id));
    const recent = listRuns({ limit: 30 }).filter((r) => !runIds.has(r.id));
    const items: SelectItem<string>[] = [];
    running.forEach((r, i) =>
      items.push({
        label: `${theme.accent('●')} ${r.description}`,
        value: r.id,
        description: `${r.type} · ${r.toolCalls} tool use${r.toolCalls === 1 ? '' : 's'}`,
        detail: formatDuration(Date.now() - r.started),
        section: i === 0 ? 'Running' : undefined,
      }),
    );
    recent.forEach((r, i) =>
      items.push({
        label: `${r.status === 'done' ? theme.success('✓') : r.status === 'running' ? theme.running('●') : theme.error('✗')} ${r.description}`,
        value: r.id,
        description: `${r.type} · ${tilde(r.cwd)}`,
        detail: relativeTime(r.finished ?? r.started),
        section: i === 0 ? 'Recent' : undefined,
      }),
    );
    s.agentDefs.forEach((d, i) =>
      items.push({ label: d.name, value: `__def:${d.name}`, description: oneLine(d.description, 120), detail: d.source === 'builtin' ? 'built-in' : tilde(d.source), section: i === 0 ? 'Agent types (.coding/agents/*.md)' : undefined }),
    );
    return items;
  };
  const list: SelectList<string> = new SelectList<string>({
    title: 'Agents',
    items: build(),
    maxVisible: 14,
    hint: 'enter for actions · ctrl+x opens every running agent in its own window · esc to close',
    onSelect: (it) => {
      if (it.value.startsWith('__def:')) {
        const d = s.agentDefs.find((x) => `__def:${x.name}` === it.value);
        if (d) app.print(['', bold(d.name) + dim(` · ${d.source}`), ...renderMarkdown(d.prompt.slice(0, 3000), app.r.width - 2).map((l) => '  ' + l)]);
        return;
      }
      void agentActions(app, it.value).then(() => list.setItems(build()));
    },
    onCancel: () => app.closeModal(list),
  });
  app.openModal(list);
}

async function agentActions(app: App, id: string): Promise<void> {
  const s = app.session!;
  const run: RunMeta | null = s.subagents.list().find((r) => r.id === id) ?? readRun(id);
  if (!run) return;
  const running = run.status === 'running';
  const action = await selectOne<string>(app, {
    title: `Agent · ${run.description}`,
    subtitle: oneLine(run.prompt, 300),
    items: [
      { label: 'Open in a new window', value: 'open', description: 'live activity, tool calls and output' },
      ...(running ? [{ label: 'Stop', value: 'stop' }] : [{ label: 'Show the result', value: 'result' }]),
    ],
    numbered: true,
  });
  if (action === 'open') {
    const r = openWatchWindow(run.id, run.description, s.cwd, s.config.watch.terminal);
    app.flash(r.ok ? `Opened (${r.how})` : `Could not open a window: ${r.how}. Run: coding watch ${run.id}`, 4000, r.ok ? undefined : 'warn');
  } else if (action === 'stop') {
    s.subagents.cancel(run.id);
    app.flash('Stopping the agent…', 1500);
  } else if (action === 'result') {
    const text = run.result ?? '(no result)';
    app.print(['', bold(run.description) + dim(` · ${run.status}`), ...renderMarkdown(text, app.r.width - 2).map((l) => '  ' + l)]);
  }
}

export function pickSessions(app: App): void {
  const s = app.session;
  if (!s) return;
  if (!s.live) {
    app.notice('Messaging between sessions is off (/config → Messaging between sessions).');
    return;
  }
  const others = listLive().filter((r) => r.id !== s.live!.id);
  const peers = listPeers().filter((p) => peerState(p) !== 'offline');
  if (!others.length && !peers.length) {
    app.notice(
      'No other coding sessions are open. Sessions in other terminals show up here; you and the agents can message them (agents use ListSessions and SendMessage). ' +
        'Claude Code and other agents show up too once they run coding bridge.',
    );
    return;
  }
  const targets = [
    ...others.map((r) => ({ id: r.id, name: r.name })),
    ...peers.map((p) => ({ id: p.id, name: p.name })),
  ];
  const list: SelectList<string> = new SelectList<string>({
    title: 'Open sessions',
    subtitle: `This session: ${s.live.record.name} (${s.live.id})`,
    items: [
      ...others.map((r) => ({
        label: `${r.busy ? theme.accent('●') : dim('○')} ${r.name}`,
        value: r.id,
        description: r.title ?? '',
        detail: `${r.busy ? 'working' : 'idle'} · ${tilde(r.cwd)}`,
      })),
      ...peers.map((p) => ({
        label: `${dim('◇')} ${p.name}`,
        value: p.id,
        description: p.agent,
        detail: `${peerState(p) === 'listening' ? 'listening' : 'reads messages when it checks its inbox'} · ${tilde(p.cwd)}`,
      })),
    ],
    hint: 'enter to send a message · esc to close',
    onSelect: (it) => {
      const target = targets.find((r) => r.id === it.value)!;
      void promptText(app, { title: `Message to ${target.name}`, multiline: true, hint: `enter to send · ${KEYS.newline} for a new line · esc to cancel` }).then((text) => {
        if (!text?.trim()) return;
        const r = s.live!.send(target.id, text.trim());
        if (r.ok) {
          app.closeModal(list);
          app.notice(`Sent to ${target.name}`, 'success');
        } else app.flash(r.error ?? 'Could not send', 3000, 'error');
      });
    },
    onCancel: () => app.closeModal(list),
  });
  app.openModal(list);
}

// ---- voice -------------------------------------------------------------------------------------------

export async function voiceCommand(app: App, args: string): Promise<void> {
  const s = app.session;
  if (!s) return;
  const v = () => s.config.voice;
  const settings = () => v();
  const { resolveVoiceKey, voiceDoctor, listInputDevices, prewarmVoice, voiceProxyLabel } = await import('../voice/index.js');
  const ensureKey = async (): Promise<boolean> => {
    if (resolveVoiceKey(settings())) return true;
    const isEl = v().provider === 'elevenlabs';
    const key = await promptText(app, {
      title: isEl ? 'ElevenLabs API key' : 'OpenAI API key',
      message: isEl ? 'Speech-to-text uses ElevenLabs Scribe. Create a key at elevenlabs.io → Developers → API keys (or set ELEVENLABS_API_KEY).' : 'Speech-to-text uses OpenAI. Paste a key (or set OPENAI_API_KEY).',
      secret: true,
    });
    if (!key?.trim()) return false;
    save(app, { voice: { apiKey: key.trim() } });
    return true;
  };
  const howTo = () => (holdToTalk(v()) ? 'hold space to talk, release to stop' : `press ${v().key} to start and stop`);
  const a = args.toLowerCase();
  if (a === 'on' || (a === '' && !v().enabled)) {
    if (!(await ensureKey())) return;
    save(app, { voice: { enabled: true } });
    prewarmVoice();
    app.notice(`Voice input on: ${howTo()}. The text lands in the prompt so you can fix it before sending. /voice for settings.`, 'success');
    if (a === 'on') return;
  }
  if (a === 'off') {
    save(app, { voice: { enabled: false } });
    app.notice('Voice input off');
    return;
  }
  if (a === 'test') {
    const r = await voiceDoctor(settings());
    app.print(['', bold('Voice check'), ...r.lines.map((l) => '  ' + l)]);
    return;
  }
  settingsList(app, 'Voice input', () => howTo(), () => [
    { label: 'Voice input', value: () => onOff(v().enabled), cycle: () => save(app, { voice: { enabled: !v().enabled } }) },
    { label: 'Speech-to-text', value: () => (v().provider === 'elevenlabs' ? 'ElevenLabs Scribe' : 'OpenAI'), cycle: () => save(app, { voice: { provider: v().provider === 'elevenlabs' ? 'openai' : 'elevenlabs' } }) },
    {
      label: 'API key',
      value: () => (resolveVoiceKey(settings()) ? (isSecretRef(v().apiKey) ? v().apiKey! : 'set') : theme.warning('missing')),
      edit: async () => {
        const key = await promptText(app, { title: 'Speech-to-text API key', message: 'Key or $ENV_NAME; empty to use the environment variable', secret: true });
        if (key === null) return;
        const cur = { ...((loadConfig(s.cwd).global.voice as object) ?? {}) } as Record<string, unknown>;
        if (key.trim()) cur.apiKey = key.trim();
        else delete cur.apiKey;
        setGlobalKey('voice', cur);
        s.reloadConfig();
      },
    },
    {
      label: 'Proxy',
      value: () => voiceProxyLabel(v()),
      description: 'speech-to-text only',
      edit: async () => {
        const cur = { ...((loadConfig(s.cwd).global.voice as object) ?? {}) } as Record<string, unknown>;
        const was = typeof cur.proxy === 'string' ? cur.proxy : '';
        const p = await promptText(app, {
          title: 'Voice proxy',
          message: 'http://, https:// or socks5:// URL, "direct", $ENV, file:~/path, or file:~/env-file#NAME. Empty: the global proxy.',
          initial: was,
        });
        if (p === null) return;
        if (p.trim()) cur.proxy = p.trim();
        else delete cur.proxy;
        setGlobalKey('voice', cur);
        s.reloadConfig();
      },
    },
    {
      label: 'Language',
      value: () => v().language ?? 'auto',
      description: 'auto-detect, or an ISO code (en, ru, de…) for better accuracy',
      cycle: (d) => save(app, { voice: { language: cycleOf(['auto', 'en', 'ru', 'uk', 'de', 'es', 'fr', 'zh', 'ja'], v().language ?? 'auto', d) } }),
    },
    {
      label: 'Words to know',
      value: () => (v().terms?.length ? oneLine(v().terms!.join(', '), 40) : 'the usual ones'),
      description: 'names it should write right, besides those programmers use anyway',
      edit: async () => {
        const t = await promptText(app, { title: 'Words to know', message: 'Names of projects, products, people; separated by commas', initial: (v().terms ?? []).join(', ') });
        if (t !== null) save(app, { voice: { terms: t.split(',').map((x) => x.trim()).filter(Boolean) } });
      },
    },
    process.platform === 'win32'
      ? {
          // Only Space can be held, and only another key can be pressed to start: switching one switches the other.
          label: 'How to talk',
          value: () => (holdToTalk(v()) ? 'hold space' : `press ${v().key} to start/stop`),
          cycle: () => save(app, { voice: holdToTalk(v()) ? { key: 'f5', mode: 'toggle' } : { key: 'space', mode: 'hold' } }),
        }
      : { label: 'How to talk', value: () => (v().mode === 'hold' ? 'hold the key' : 'press to start/stop'), cycle: () => save(app, { voice: { mode: v().mode === 'hold' ? 'toggle' : 'hold' } }) },
    {
      label: 'Key',
      value: () => v().key,
      description: `space (hold) or a shortcut like ${VOICE_KEYS.slice(1).join(', ')}`,
      cycle: (d) => save(app, { voice: { key: cycleOf(VOICE_KEYS, v().key, d) } }),
      edit: async () => {
        const k = await promptText(app, { title: 'Voice key', message: `space, or a shortcut like ${VOICE_KEYS.slice(1).join(', ')}`, initial: v().key });
        if (k?.trim()) save(app, { voice: { key: k.trim().toLowerCase() } });
      },
    },
    { label: 'Live transcription', value: () => onOff(v().realtime), description: 'text appears while you speak', cycle: () => save(app, { voice: { realtime: !v().realtime } }) },
    {
      label: 'Microphone',
      value: () => v().device ?? 'system default',
      edit: async () => {
        const devs = await listInputDevices().catch(() => []);
        const pick = await selectOne<string>(app, {
          title: 'Microphone',
          items: [{ label: 'System default', value: '' }, ...devs.map((d) => ({ label: d.name, value: d.id, detail: d.id !== d.name ? d.id : '' }))],
        });
        if (pick === null) return;
        const cur = { ...((loadConfig(s.cwd).global.voice as object) ?? {}) } as Record<string, unknown>;
        if (pick) cur.device = pick;
        else delete cur.device;
        setGlobalKey('voice', cur);
        s.reloadConfig();
      },
    },
    {
      label: 'Test',
      value: () => '',
      description: 'check the recorder, microphone and key',
      edit: async () => {
        const r = await voiceDoctor(settings());
        app.closeModal(app.modal!);
        app.print(['', bold('Voice check'), ...r.lines.map((l) => '  ' + l)]);
      },
    },
  ]);
}

// ---- shells & memory ---------------------------------------------------------------------------------

export function pickShells(app: App): void {
  const build = (): SelectItem<string>[] =>
    shells.list().map((sh) => ({
      label: `${sh.running ? theme.running('●') : sh.exitCode === 0 ? theme.success('✓') : theme.error('✗')} ${oneLine(sh.description ?? sh.command, 80)}`,
      value: sh.id,
      description: sh.description ? oneLine(sh.command, 100) : '',
      detail: sh.running ? formatDuration(Date.now() - sh.started) : `exit ${sh.exitCode}`,
    }));
  const list: SelectList<string> = new SelectList<string>({
    title: 'Background shells',
    items: build(),
    hint: 'enter to show output · k to stop · esc to close',
    onSelect: (it) => {
      const sh = shells.get(it.value);
      if (!sh) return;
      const out = sh.output.split('\n').slice(-40);
      app.print(['', bold(oneLine(sh.command, 200)) + dim(` · ${sh.running ? 'running' : `exit ${sh.exitCode}`} · ${tilde(sh.logFile)}`), ...out.map((l) => '  ' + dim(truncate(l, app.r.width - 2)))]);
    },
    onCancel: () => app.closeModal(list),
    onKey: (k, it) => {
      if (k.text === 'k' && it) {
        shells.kill(it.value);
        setTimeout(() => {
          list.setItems(build());
          app.r.schedule();
        }, 300);
        return true;
      }
      return false;
    },
  });
  app.openModal(list);
}

export function pickMemory(app: App): void {
  const s = app.session;
  if (!s) return;
  const loaded = loadInstructions(s.cwd).map((f) => f.path);
  const root = gitRoot(s.cwd) ?? s.cwd;
  const candidates = [
    { path: join(root, 'AGENTS.md'), label: 'Project instructions', desc: 'shared with the team (commit it)' },
    { path: join(s.cwd, 'AGENTS.md'), label: 'This folder', desc: 'applies when working in this folder' },
    { path: join(root, 'CLAUDE.local.md'), label: 'Project, private', desc: 'your own notes for this project (gitignore it)' },
    { path: join(HOME, 'AGENTS.md'), label: 'Global instructions', desc: 'apply to every project' },
  ];
  const seen = new Set<string>();
  const items: SelectItem<string>[] = [];
  for (const p of loaded) {
    if (seen.has(p)) continue;
    seen.add(p);
    items.push({ label: tilde(p), value: p, detail: 'loaded', section: items.length === 0 ? 'In use' : undefined });
  }
  let first = true;
  for (const c of candidates) {
    if (seen.has(c.path)) continue;
    seen.add(c.path);
    items.push({ label: c.label, value: c.path, description: `${tilde(c.path)} · ${c.desc}`, detail: existsSync(c.path) ? '' : 'create', section: first ? 'Add' : undefined });
    first = false;
  }
  const list: SelectList<string> = new SelectList<string>({
    title: 'Instructions (AGENTS.md)',
    subtitle: 'Read at the start of every chat. CLAUDE.md files are read too.',
    items,
    hint: 'enter to edit in $EDITOR · esc to close',
    onSelect: (it) => {
      app.closeModal(list);
      if (!existsSync(it.value)) {
        mkdirSync(dirname(it.value), { recursive: true });
        writeFileSync(it.value, '# Instructions\n\n');
      }
      app.openInEditor(it.value, () => {
        s.agent.setModel(s.model, s.buildSystem());
        app.notice(`Saved ${tilde(it.value)}; the agent will follow it from the next message.`, 'success');
      });
    },
    onCancel: () => app.closeModal(list),
  });
  app.openModal(list);
}
