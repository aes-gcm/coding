// What works behind the windows of the macOS app: finds the open sessions (in windows and in terminals), starts new ones,
// reads saved chats, and changes the settings. It talks to the app as the background process of remote control talks to a
// phone (remote/api.ts), one JSON object per line, without a relay and without locks: the app started it, and nobody else can
// reach it. Requests that a phone does not have are at the end of `handlers`.
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import { homedir, hostname, platform } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { Hub } from '../remote/hub.js';
import { Actions, openWindow, type OpenWindow } from '../remote/actions.js';
import { Dictation } from '../remote/dictation.js';
import * as remote from '../remote/store.js';
import { changeIps, cleanIps, inviteCode, joinWith, newSite, startService, turnOff, type Service } from '../cli/remote.js';
import { sessionArgs, sessionArgv, type NewSession, type TerminalKind } from '../agent/windows.js';
import { gitRoot, instructionFiles, loadCustomCommands } from '../agent/context.js';
import { initPrompt, reviewPrompt } from '../agent/tasks.js';
import { loadConfig, rememberChoice, saveGlobal, SEARCH_KEY_PROVIDERS, type ProviderConfig, type SearchKeyProvider } from '../config/config.js';
import { addToGroup, availableModels, changeGroups, changeProvider, cleanAddress, envKeyFor, idsInUse, nameForAddress, renameGroup, uniqueKey, type Available } from '../config/providers.js';
import { catalogReady, getCatalog, listProviders, POPULAR_PROVIDERS, providerConnection, refreshCatalog, type CatalogProvider } from '../config/catalog.js';
import { formatPrice, listModelRefs, resolveModel } from '../config/models.js';
import { chooseComputer, COMPUTER_BACKENDS, CUA_INSTALL, MUNIM, which } from '../config/computer.js';
import { EFFORTS, type Effort, type ProviderFormat } from '../core/types.js';
import { paths } from '../config/paths.js';
import { ChatStore } from '../store/chats.js';
import { readHistory } from '../store/history.js';
import { listLive, stopSession } from '../store/live.js';
import { readRun, runFiles, type RunEvent } from '../store/runs.js';
import { FileIndex } from '../tui/files.js';
import { ripgrep } from '../tools/search.js';
import { McpManager } from '../mcp/manager.js';
import { serverFrom } from '../mcp/add.js';
import { searchKey, SearchKeyError, serperAccount } from '../tools/web.js';
import { voiceDoctor } from '../voice/index.js';
import { setGlobalProxy } from '../net/http.js';
import { current, install, keepUpToDate, latest, type Source } from '../update/installed.js';
import { compareVersions, isVersion } from '../update/release.js';
import { stripAnsi } from '../tui/ansi.js';
import { atomicWriteJson, readJsonl } from '../util/fsx.js';
import type { WireImage } from '../control/protocol.js';
import { keepDoor, type OpenRequest } from './door.js';
import { addCommand, command, installRoot, newest, standalone } from './place.js';
import { changeServer, changeSetting, readSettings } from './settings.js';

const START_MS = 45_000;
type P = Record<string, unknown>;

const str = (p: P, k: string, max = 200_000): string => {
  const v = p[k];
  if (typeof v !== 'string') throw new Error(`${k} is missing.`);
  if (v.length > max) throw new Error(`${k} is too long.`);
  return v;
};
const may = (p: P, k: string): string | undefined => (p[k] === undefined || p[k] === null || p[k] === '' ? undefined : str(p, k));
const strings = (p: P, k: string): string[] => (Array.isArray(p[k]) ? (p[k] as unknown[]).filter((x): x is string => typeof x === 'string') : []);

function folder(p: unknown): string {
  if (typeof p !== 'string' || !p.trim()) throw new Error('Which folder?');
  const path = p.startsWith('~') ? join(homedir(), p.slice(1)) : p;
  let there = false;
  try {
    there = isAbsolute(path) && statSync(path).isDirectory();
  } catch { /* said below */ }
  if (!there) throw new Error(`There is no folder ${p}.`);
  return resolve(path);
}

export interface EngineOptions {
  version: string;
  send: (m: unknown) => void;
  /** Resolves when the environment of the user's shell is known (shell-env.ts); sessions wait for it. */
  ready?: Promise<void>;
  /** How to start coding (without its options). Tests start another one. */
  cli?: () => string[];
  openWindow?: OpenWindow;
  service?: Service;
  updates?: Source;
  /** Tests leave the registry of the running app alone. */
  door?: boolean;
  /** How long a session of a window may rest without being looked at. */
  restMs?: number;
}

/** Every session is a process with some 100 MB. One that rests becomes a saved chat; the next message opens it again. */
const REST_MS = 30 * 60_000;

export class Engine {
  readonly hub: Hub;
  private actions: Actions;
  private watched = new Set<string>();
  private children = new Map<number, { child: ChildProcess; log: string; sid?: string }>();
  private closing = new Set<string>();
  private indexes = new Map<string, FileIndex>();
  private found = new Map<string, Available[]>();
  private dictation?: Dictation;
  private watchers: FSWatcher[] = [];
  private timers: NodeJS.Timeout[] = [];
  private ends: Array<() => void> = [];
  private seenSettings = '';
  private jobs = 0;
  private updated = '';
  private stopped = false;
  private used = new Map<string, number>();
  /** Sessions of windows that are at work. */
  private working = new Set<string>();

  constructor(private o: EngineOptions) {
    this.hub = new Hub({
      onSessions: () => {
        for (const s of this.hub.sessions()) if (s.place === 'app' && s.busy) this.working.add(s.sid); else this.working.delete(s.sid);
        this.soon('sessions', 60, () => this.o.send({ t: 'sessions', sessions: this.hub.sessions() }));
      },
      onMessage: (sid, m) => {
        if (this.watched.has(sid)) this.o.send({ t: 's', sid, m });
      },
      onGone: (sid) => {
        this.watched.delete(sid);
        // One that an engine before this one started: nobody else will say that it fell over.
        const fell = this.working.delete(sid) && !this.closing.has(sid) && ![...this.children.values()].some((c) => c.sid === sid);
        if (fell) this.o.send({ t: 'ended', sid, why: 'It ended while it was at work.' });
        this.o.send({ t: 'gone', sid });
      },
      onAttention: (a) => this.o.send({ t: 'attention', ...a }),
    });
    // What a phone asks for is mostly what a window asks for. Windows of the terminal are opened only on request.
    this.actions = new Actions(this.hub, o.openWindow ?? openWindow, () => false);
  }

  async start(): Promise<void> {
    mkdirSync(paths.logs, { recursive: true });
    setGlobalProxy(loadConfig(paths.home).config.proxy);
    this.hub.start();
    this.seenSettings = this.settingsFile();
    if (this.o.door !== false) this.ends.push(keepDoor(this.o.version, (r) => void this.asked(r)));
    this.watchFiles();
    const rest = this.o.restMs ?? REST_MS;
    this.timers.push(setInterval(() => void this.tidy(rest).catch(() => {}), Math.min(30_000, rest / 4)));
    this.ends.push(keepUpToDate({
      ...this.o.updates,
      proxy: this.o.updates?.proxy ?? loadConfig(paths.home).config.proxy,
      here: isVersion(this.o.version) ? this.here() : null,
      enabled: () => loadConfig(paths.home).config.autoUpdate !== false,
      ready: (v) => {
        this.updated = v;
        this.o.send({ t: 'updated', version: v });
      },
    }));
    void refreshCatalog();
    this.o.send({
      t: 'ready',
      ticket: '',
      host: { name: hostname().replace(/\.(local|lan|home)$/i, ''), platform: platform(), version: this.o.version },
      device: { name: 'This Mac' },
      home: homedir(),
      sessions: this.hub.sessions(),
      settings: readSettings(),
    });
  }

  private here() {
    mkdirSync(join(installRoot(), 'versions'), { recursive: true });
    return { root: installRoot(), version: this.o.version };
  }

  stop(): void {
    this.stopped = true;
    for (const w of this.watchers) w.close();
    for (const t of this.timers) clearInterval(t);
    for (const t of this.late.values()) clearTimeout(t);
    for (const e of this.ends) e();
    this.dictation?.cancel();
    this.hub.stop();
  }

  private late = new Map<string, NodeJS.Timeout>();
  /** Several changes in a row are told once. */
  private soon(what: string, ms: number, f: () => void): void {
    if (this.stopped || this.late.has(what)) return;
    this.late.set(what, setTimeout(() => {
      this.late.delete(what);
      f();
    }, ms));
  }

  // ---- what others change ---------------------------------------------------------------------------------------------

  private settingsFile(): string {
    try {
      return readFileSync(paths.config, 'utf8');
    } catch {
      return '';
    }
  }

  private watchFiles(): void {
    const look = () => this.soon('settings', 120, () => this.settingsChanged());
    try {
      this.watchers.push(watch(paths.home, (_, f) => f === 'settings.json' && look()).on('error', () => {}));
      // Saved chats: each one rewrites its meta.json when it changes.
      this.watchers.push(watch(paths.chats, { recursive: true }, (_, f) => (!f || f.endsWith('meta.json') || !f.includes('/')) && this.chatsChanged()).on('error', () => {}));
      this.watchers.push(watch(paths.remote, { recursive: true }, () => this.soon('remote', 200, () => this.o.send({ t: 'remote', remote: this.remote() }))).on('error', () => {}));
    } catch { /* looked at below */ }
    this.timers.push(setInterval(look, 3000));
  }

  private chatsChanged(): void {
    this.soon('chats', 700, () => this.o.send({ t: 'chats' }));
  }

  /** The file was written, by us or by a terminal: the window shows it, and open sessions take it over. */
  private settingsChanged(): void {
    const now = this.settingsFile();
    if (now === this.seenSettings) return;
    const parse = (s: string): Record<string, unknown> => {
      try {
        return JSON.parse(s) as Record<string, unknown>;
      } catch {
        return {};
      }
    };
    const [a, b] = [parse(this.seenSettings), parse(now)];
    this.seenSettings = now;
    setGlobalProxy(loadConfig(paths.home).config.proxy);
    this.o.send({ t: 'settings', settings: readSettings() });
    // The model and the effort that were chosen last are for new sessions.
    const rest = ({ model: _m, effort: _e, ...r }: Record<string, unknown>) => JSON.stringify(r);
    if (rest(a) === rest(b)) return;
    const servers = (x: Record<string, unknown>) => JSON.stringify([x.mcpServers, x.computerUse]);
    const mcp = servers(a) !== servers(b);
    for (const s of this.hub.sessions()) {
      // A session in a terminal keeps the servers it has: it may be in the middle of something, and nobody there asked.
      if (s.control) void this.hub.request(s.sid, 'reload' as never, { mcp: mcp && s.place === 'app' } as never).catch(() => { /* an older coding */ });
    }
  }

  // ---- sessions ---------------------------------------------------------------------------------------------------------

  private cli(): string[] {
    return this.o.cli?.() ?? newest(this.o.version).argv;
  }

  /** Start a session without a terminal, and wait until it can be talked to. */
  private async spawnSession(o: NewSession, cwd: string): Promise<string> {
    const { args, env } = sessionArgs(o);
    return this.run(cwd, args, env, o.spawn);
  }

  private async run(cwd: string, args: string[], env: Record<string, string>, token: string): Promise<string> {
    await this.o.ready;
    const log = join(paths.logs, `window-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}.log`);
    const out = openSync(log, 'a', 0o600);
    const [cmd, ...before] = this.cli() as [string, ...string[]];
    const { CODING_SPAWN: _a, CODING_SPAWNED_BY: _b, CODING_ADDRESS: _c, ...rest } = process.env;
    // In a group of its own: it outlives this process.
    const child = spawn(cmd, [...before, '--window-session', ...args], { cwd, env: { ...rest, ...env }, detached: true, stdio: ['ignore', out, out] });
    closeSync(out);
    child.unref();
    const it: { child: ChildProcess; log: string; sid?: string } = { child, log };
    let failed: string | undefined;
    const over = new Promise<null>((r) => {
      const end = (code: number | null, signal: string | null, e?: Error) => {
        if (child.pid) this.children.delete(child.pid);
        failed = e?.message ?? this.lastWords(log);
        if (it.sid) this.ended(it.sid, code, signal, failed);
        rmSync(log, { force: true });
        r(null);
      };
      child.on('exit', (code, signal) => end(code, signal));
      child.on('error', (e) => end(null, null, e));
    });
    if (child.pid) this.children.set(child.pid, it);
    const sid = await Promise.race([this.hub.started(token, START_MS), over]);
    if (!sid) throw new Error(failed ? failed : 'coding did not start.');
    it.sid = sid;
    return sid;
  }

  /** What a process said last, without its marks and its stack. */
  private lastWords(log: string): string {
    try {
      const lines = stripAnsi(readFileSync(log, 'utf8').slice(-8000)).split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('at ') && !/^(Node\.js v|\^|\(Use )/.test(l));
      const said = lines.findLast((l) => /^coding: |Error: /.test(l)) ?? lines.at(-1) ?? '';
      return said.replace(/^coding: /, '').replace(/^(Uncaught )?(\w*Error): /, '').slice(0, 500);
    } catch {
      return '';
    }
  }

  private ended(sid: string, code: number | null, signal: string | null, words: string): void {
    const wanted = this.closing.delete(sid) || code === 0;
    this.o.send({ t: 'ended', sid, ...(wanted ? {} : { why: words || (signal ? `The process was ended (${signal}).` : `The process ended with code ${code}.`) }) });
  }

  /** Something outside asks for a session in the app: a phone, or `coding restart`. */
  private async asked(r: OpenRequest): Promise<void> {
    try {
      const sid = await this.run(folder(r.cwd), r.args, r.env, r.env.CODING_SPAWN ?? '');
      this.o.send({ t: 'opened', sid });
    } catch (e) {
      this.o.send({ t: 'trouble', text: `A session could not be opened: ${(e as Error).message}` });
    }
  }

  private async open(p: P): Promise<{ sid: string }> {
    const chat = may(p, 'chat');
    let cwd: string;
    if (chat) {
      const store = /^[\w-]+$/.test(chat) ? ChatStore.open(chat) : undefined;
      if (!store) throw new Error('This chat no longer exists.');
      // One chat, one session: the one that is there, wherever it is shown.
      const sid = p.fork === true ? undefined : this.sidOf(chat);
      if (sid) return this.first(sid, p);
      cwd = existsSync(store.meta.cwd) ? store.meta.cwd : homedir();
    } else cwd = folder(p.cwd);
    const [model, effort, mode] = [may(p, 'model'), may(p, 'effort'), may(p, 'mode')];
    if (model || effort) rememberChoice({ ...(model ? { model } : {}), ...(effort && EFFORTS.includes(effort as Effort) ? { effort: effort as Effort } : {}) });
    const sid = await this.spawnSession({ spawn: randomBytes(6).toString('hex'), ...(chat ? { resume: chat } : {}), ...(p.fork === true ? { fork: true } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(mode ? { mode } : {}), ...(may(p, 'name') ? { name: may(p, 'name') } : {}) }, cwd);
    return this.first(sid, p);
  }

  /** The session that has a chat; not one that has just ended, and that the hub still knows. */
  private sidOf(chat: string): string | undefined {
    const sid = this.hub.sidOfChat(chat);
    return sid && listLive().some((r) => r.id === sid) ? sid : undefined;
  }

  private async first(sid: string, p: P): Promise<{ sid: string }> {
    const text = typeof p.text === 'string' ? p.text : '';
    const images = (p.images ?? []) as WireImage[];
    // One that has only just opened in a terminal can be talked to in a moment.
    for (let i = 0; i < 50 && !this.hub.snapshot(sid) && this.hub.record(sid); i++) await new Promise((r) => setTimeout(r, 100));
    if (text.trim() || images.length) await this.hub.request(sid, 'submit', { text, images, key: randomBytes(8).toString('hex') } as never);
    return { sid };
  }

  private async close(sid: string): Promise<null> {
    this.closing.add(sid);
    await this.actions.close({ sid });
    return null;
  }

  /** End the sessions of windows that nobody has looked at for a while, and that have nothing left to do. */
  private async tidy(rest: number): Promise<void> {
    const now = Date.now();
    for (const s of this.hub.sessions()) {
      if (s.place !== 'app') continue;
      const st = this.hub.snapshot(s.sid)?.state;
      const busy = !st || st.busy || st.asks.length || st.queued.length || st.agents.length || st.shells || st.shell || this.watched.has(s.sid);
      if (busy || !this.used.has(s.sid)) this.used.set(s.sid, now);
      else if (now - this.used.get(s.sid)! > rest) {
        this.used.delete(s.sid);
        await this.close(s.sid);
      }
    }
  }

  /** The app is quit. `finish`: what is at work goes on, and ends by itself when it is done. */
  private async quit(finish: boolean): Promise<null> {
    const mine = this.hub.sessions().filter((s) => s.place === 'app' && !(finish && (s.busy || s.asks.length)));
    const recs = new Map(listLive().map((r) => [r.id, r]));
    await Promise.all(mine.map(async (s) => {
      this.closing.add(s.sid);
      const r = recs.get(s.sid);
      if (r) await stopSession(r);
    }));
    return null;
  }

  /** A terminal window that goes on with a chat (it takes the chat over from a session here), or starts in a folder. */
  private terminal(p: P): { how: string } {
    const chat = may(p, 'chat');
    const store = chat ? ChatStore.open(chat) : undefined;
    const cwd = store ? (existsSync(store.meta.cwd) ? store.meta.cwd : homedir()) : folder(p.cwd);
    const cmd = sessionArgv({ spawn: randomBytes(6).toString('hex'), ...(store ? { resume: store.meta.id } : {}) });
    if (!cmd) throw new Error('The coding command was not found.');
    const pref: TerminalKind = loadConfig(cwd).config.watch.terminal;
    const r = (this.o.openWindow ?? openWindow)(cmd, store?.meta.title ?? 'coding', cwd, pref === 'none' ? 'auto' : pref);
    if (!r.ok) throw new Error(`No terminal window could be opened (${r.how}).`);
    return { how: r.how };
  }

  // ---- folders ------------------------------------------------------------------------------------------------------------

  /** What a new session in a folder starts with. A project may have settings, commands and instructions of its own. */
  private folderInfo(p: P) {
    const cwd = folder(p.cwd);
    const { config: c, warnings, projectFiles } = loadConfig(cwd);
    const m = resolveModel(c, c.model) ?? resolveModel(c, listModelRefs(c)[0]?.ref);
    return {
      cwd,
      ...(m ? { model: m.ref } : {}),
      effort: c.effort,
      mode: c.mode,
      modeCycle: c.modeCycle,
      commands: loadCustomCommands(cwd).map((x) => ({ name: x.name, description: x.description, source: x.source, ...(x.argumentHint ? { args: x.argumentHint } : {}) })),
      warnings,
      project: projectFiles,
      git: !!gitRoot(cwd),
    };
  }

  private async files(p: P): Promise<string[]> {
    const cwd = folder(p.cwd);
    let i = this.indexes.get(cwd);
    if (!i) this.indexes.set(cwd, (i = new FileIndex(cwd)));
    await i.refresh();
    return i.search(str(p, 'q', 500), 30);
  }

  /** What was written before, in this folder first, with what was pasted in full. */
  private history(p: P): Array<{ text: string; cwd: string; ts: number }> {
    const cwd = may(p, 'cwd');
    const here = cwd ? readHistory({ cwd, limit: 300 }) : [];
    const all = [...here, ...readHistory({ limit: 300 }).filter((h) => h.cwd !== cwd)];
    return all.map((h) => ({ text: Object.entries(h.pastes ?? {}).reduce((t, [k, v]) => t.split(k).join(v), h.text), cwd: h.cwd, ts: h.ts }));
  }

  private git(cwd: string, ...args: string[]): Promise<string> {
    return new Promise((ok, no) => execFile('git', ['-c', 'color.ui=never', '-c', 'core.quotepath=false', ...args], { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 20_000 }, (e, out) => (e && !out ? no(new Error(e.message.split('\n').slice(1).join(' ').trim() || 'git did not answer.')) : ok(out))));
  }

  /** /diff: what is not committed, file by file. */
  private async diff(p: P) {
    const cwd = folder(p.cwd);
    if (!gitRoot(cwd)) throw new Error('This folder is not in a git repository.');
    // A repository without a commit has no HEAD.
    const text = await this.git(cwd, 'diff', '--no-ext-diff', 'HEAD').catch(() => this.git(cwd, 'diff', '--no-ext-diff', '--cached'));
    const files = text.split(/^(?=diff --git )/m).filter((x) => x.startsWith('diff --git ')).slice(0, 300).map((x) => {
      const lines = x.split('\n');
      const at = lines.findIndex((l) => l.startsWith('@@'));
      const name = (/^\+\+\+ (?:b\/)?(.*)$/m.exec(x)?.[1] ?? '').trim();
      const old = (/^--- (?:a\/)?(.*)$/m.exec(x)?.[1] ?? '').trim();
      const body = at < 0 ? [] : lines.slice(at);
      return {
        path: name && name !== '/dev/null' ? name : old && old !== '/dev/null' ? old : (/ b\/(.*)$/.exec(lines[0]!)?.[1] ?? ''),
        status: x.includes('\nnew file mode') ? 'new' : x.includes('\ndeleted file mode') ? 'deleted' : 'changed',
        added: body.filter((l) => l.startsWith('+')).length,
        removed: body.filter((l) => l.startsWith('-')).length,
        diff: body.join('\n').slice(0, 60_000),
      };
    });
    const untracked = (await this.git(cwd, 'ls-files', '--others', '--exclude-standard')).split('\n').filter(Boolean).slice(0, 300);
    return { files, untracked };
  }

  // ---- providers ---------------------------------------------------------------------------------------------------------

  private async catalog() {
    if (!catalogReady()) await Promise.race([refreshCatalog(true), new Promise((r) => setTimeout(r, 12_000))]);
    await this.o.ready;
    const cat = getCatalog();
    const view = (p: CatalogProvider) => {
      const c = providerConnection(p);
      const env = envKeyFor(p);
      return { id: p.id, name: p.name, models: Object.keys(p.models).length, address: c.baseUrl ?? '', format: c.format, doc: p.doc ?? '', variable: env ?? p.env.find((e) => /KEY|TOKEN/i.test(e)) ?? '', found: !!env };
    };
    return { ready: catalogReady(), popular: POPULAR_PROVIDERS.filter((id) => cat[id]), all: listProviders().map(view) };
  }

  private addProvider(p: P): { key: string } {
    const cfg = loadConfig(paths.home).config;
    const from = may(p, 'catalog');
    const entry = from ? getCatalog()[from] : undefined;
    if (from && !entry) throw new Error('There is no such provider in the catalog.');
    const conn = entry ? providerConnection(entry) : undefined;
    const address = cleanAddress(may(p, 'address') ?? conn?.baseUrl ?? '');
    const guess = nameForAddress(address);
    if (guess === null) throw new Error('This is not an address. It has to begin with https:// or http://.');
    const name = may(p, 'name')?.trim() || entry?.name || guess;
    const key = uniqueKey(entry?.id ?? name.toLowerCase(), cfg.providers);
    const apiKey = may(p, 'apiKey')?.trim();
    const prov: ProviderConfig = { format: (may(p, 'format') as ProviderFormat | undefined) ?? conn?.format ?? 'chat', name, baseUrl: address, ...(entry ? { catalog: entry.id } : {}), ...(apiKey ? { apiKey } : {}) };
    saveGlobal({ providers: { [key]: prov } });
    return { key };
  }

  private async modelsOf(p: P) {
    await this.o.ready;
    const key = str(p, 'key');
    const cfg = loadConfig(paths.home).config;
    const r = await availableModels(cfg, key);
    this.found.set(key, r.models);
    const have = idsInUse(cfg, key);
    return {
      listed: r.listed,
      ...(r.error ? { error: r.error } : {}),
      models: r.models.map((m) => {
        const context = m.meta?.context ?? m.info?.context;
        const price = m.meta?.cost?.input !== undefined ? `$${m.meta.cost.input}/$${m.meta.cost.output}` : m.info?.price ? formatPrice(m.info.price) : '';
        return { id: m.id, name: m.meta?.name ?? m.info?.name ?? m.id, reasoning: !!(m.meta?.reasoning || m.info?.reasoning), added: have.has(m.id), note: m.info?.note ?? '', text: m.info?.vision === false, ...(context ? { context } : {}), ...(price ? { price } : {}) };
      }),
    };
  }

  private addModels(p: P): { refs: string[] } {
    const key = str(p, 'key');
    const ids = strings(p, 'ids').map((x) => x.trim()).filter(Boolean);
    if (!ids.length) throw new Error('Which models?');
    const cfg = loadConfig(paths.home).config;
    const prov = cfg.providers[key];
    // One group per provider, named after it, unless another is asked for.
    const group = may(p, 'group') ?? Object.keys(cfg.groups).find((g) => cfg.groups[g]!.provider === key) ?? (prov?.name?.trim() || key);
    const refs = addToGroup(cfg, key, group, ids, this.found.get(key) ?? []);
    // The first ones: something has to be the model that new sessions start with.
    if (!resolveModel(cfg, cfg.model) && refs[0]) saveGlobal({ model: refs[0] });
    return { refs };
  }

  // ---- long things ---------------------------------------------------------------------------------------------------------

  /** Something that takes a while and says what it does. The answer to the request is its number; the rest comes as messages. */
  private job(f: (say: (s: string) => void) => Promise<string | void>): { job: number } {
    const id = ++this.jobs;
    const say = (text: string) => this.o.send({ t: 'job', id, text: stripAnsi(text) });
    void f(say).then((last) => this.o.send({ t: 'job', id, done: true, ...(last ? { text: last } : {}) }), (e: Error) => this.o.send({ t: 'job', id, done: true, error: stripAnsi(e.message) }));
    return { job: id };
  }

  private command(cmd: string, args: string[], say: (s: string) => void): Promise<void> {
    return new Promise((ok, no) => {
      const c = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      let last = '';
      for (const s of [c.stdout, c.stderr]) {
        s.on('data', (d: Buffer) => {
          const t = stripAnsi(d.toString('utf8'));
          last = (last + t).slice(-2000);
          say(t);
        });
      }
      c.on('error', no);
      c.on('close', (code) => (code === 0 ? ok() : no(new Error(last.trim().split('\n').slice(-3).join('\n') || `It ended with code ${code}.`))));
    });
  }

  // ---- phones --------------------------------------------------------------------------------------------------------------

  private remote() {
    const c = remote.loadRemote();
    if (!c) return { set: false };
    const s = remote.readStatus();
    return {
      set: true,
      on: c.on,
      name: c.name,
      site: c.site,
      ips: c.ips,
      connected: !!s?.connected,
      running: !!s,
      ...(s ? { since: s.since, version: s.version } : {}),
      ...(s?.error ? { error: s.error } : {}),
      recovery: remote.hasRecovery(),
      devices: remote.listDevices().map((d) => ({ id: d.id, name: d.name, added: d.added, seen: d.seen, notify: !!d.push })),
    };
  }

  private config(): remote.RemoteConfig {
    const c = remote.loadRemote();
    if (!c) throw new Error('Access from the phone is not set up yet.');
    return c;
  }

  /** The background process must not depend on the app: it is started from an installation (place.ts). */
  private async serviceCli(): Promise<string[]> {
    if (this.o.cli) return this.o.cli();
    const { root, node } = await standalone(this.o.version);
    return [node, join(root, 'bin', 'coding.js')];
  }

  // ---- requests --------------------------------------------------------------------------------------------------------------

  async handle(m: string, p: P): Promise<unknown> {
    const h = Object.hasOwn(this.handlers, m) ? this.handlers[m] : undefined;
    if (!h) throw new Error(`Unknown request "${m}".`);
    return (await h(p)) ?? null;
  }

  private handlers: Record<string, (p: P) => unknown> = {
    // As for a phone.
    session: (p) => this.hub.request(str(p, 'sid'), str(p, 'm') as never, (p.p ?? {}) as never),
    watch: (p) => {
      const sid = str(p, 'sid');
      const snap = this.hub.snapshot(sid);
      if (!snap) throw new Error(this.hub.record(sid) ? 'This session cannot be shown yet.' : 'This session has closed.');
      this.watched.add(sid);
      this.o.send({ t: 's', sid, m: snap });
    },
    unwatch: (p) => void this.watched.delete(str(p, 'sid')),
    chats: (p) => this.actions.chats(p),
    chat: (p) => this.actions.chat(p as never),
    chatDetail: (p) => this.actions.chatDetail(p as never),
    open: (p) => this.open(p),
    close: (p) => this.close(str(p, 'sid')),
    delete: async (p) => {
      const chat = str(p, 'chat');
      // Its session in a window goes with it, unless it is at work. One in a terminal stays, and the chat with it.
      const s = this.hub.sessions().find((x) => x.chatId === chat);
      if (s?.place === 'app' && !s.busy && this.sidOf(chat)) await this.close(s.sid);
      for (let i = 0; i < 50 && this.hub.sidOfChat(chat) && !this.sidOf(chat); i++) await new Promise((r) => setTimeout(r, 100));
      this.actions.delete({ chat });
    },
    restart: async (p) => {
      const sid = str(p, 'sid');
      this.closing.add(sid);
      const r = this.hub.record(sid);
      if (r?.place !== 'app') return this.actions.restart({ sid });
      if (r.busy) throw new Error('The session is working. Restart it when it is done.');
      const failed = await stopSession(r);
      if (failed) throw new Error(`The session could not be stopped: ${failed}`);
      const saved = r.chatId && ChatStore.open(r.chatId)?.exists;
      return { sid: await this.spawnSession({ spawn: randomBytes(6).toString('hex'), address: r.name, ...(saved ? { resume: r.chatId } : r.title && r.title !== 'New chat' ? { name: r.title } : {}) }, r.cwd) };
    },
    folders: () => this.actions.folders(),
    models: () => this.actions.models(),
    voiceStart: (p) => {
      this.dictation?.cancel();
      this.dictation = new Dictation('this Mac', p.live === true, (id, text, done) => this.dictation?.id === id && this.o.send({ t: 'voice', id, text, ...(done ? { done } : {}) }));
      return { id: this.dictation.id };
    },
    voiceAudio: (p) => void this.voice(p).audio(p.pcm),
    voiceStop: async (p) => {
      const d = this.voice(p);
      const text = await d.stop();
      if (this.dictation === d) this.dictation = undefined;
      return { text };
    },
    voiceCancel: (p) => {
      if (this.dictation?.id !== p.id) return;
      this.dictation?.cancel();
      this.dictation = undefined;
    },

    // Chats and sessions
    rename: (p) => {
      const store = ChatStore.open(str(p, 'chat', 100));
      if (!store) throw new Error('This chat no longer exists.');
      const title = str(p, 'title', 200).trim();
      const sid = this.sidOf(store.meta.id);
      if (sid) return this.hub.request(sid, 'rename', { title } as never);
      // Its date stays: it was not used, and keeps its place in the list.
      atomicWriteJson(join(store.dir, 'meta.json'), { ...store.meta, title: title || store.meta.title, titleLocked: !!title });
      return null;
    },
    terminal: (p) => this.terminal(p),
    /** A session of a terminal goes on here. */
    here: async (p) => {
      const s = this.hub.sessions().find((x) => x.sid === str(p, 'sid'));
      if (!s) throw new Error('This session has closed.');
      if (s.busy) throw new Error('It is at work. Bring it here when it is done.');
      const saved = s.chatId && ChatStore.open(s.chatId)?.exists;
      await this.close(s.sid);
      return this.open(saved ? { chat: s.chatId } : { cwd: s.cwd });
    },
    quit: (p) => this.quit(p.finish === true),
    export: (p) => this.exportChat(str(p, 'chat', 100)),

    // A folder
    folder: (p) => this.folderInfo(p),
    files: (p) => this.files(p),
    history: (p) => this.history(p),
    diff: (p) => this.diff(p),
    task: (p) => {
      const cwd = folder(p.cwd);
      return { text: p.name === 'init' ? initPrompt(cwd) : reviewPrompt(typeof p.args === 'string' ? p.args : '') };
    },
    instructions: (p) => {
      const { loaded, more } = instructionFiles(folder(p.cwd));
      const used = new Set(loaded);
      return { loaded, more: more.filter((x, i) => !used.has(x.path) && more.findIndex((y) => y.path === x.path) === i).map((x) => ({ ...x, exists: existsSync(x.path) })) };
    },
    createInstructions: (p) => {
      const f = str(p, 'path', 4000);
      if (!/(AGENTS|CLAUDE\.local)\.md$/.test(f) || !isAbsolute(f)) throw new Error('This is not a file with instructions.');
      if (existsSync(f)) return;
      mkdirSync(dirname(f), { recursive: true });
      writeFileSync(f, '# Instructions\n\n');
    },
    run: (p) => {
      const id = str(p, 'id', 100);
      const r = /^[\w-]+$/.test(id) ? readRun(id) : null;
      if (!r) throw new Error('Nothing is kept of this agent any more.');
      const events = readJsonl<RunEvent & { ts: number }>(runFiles(id).log);
      return { id: r.id, description: r.description, prompt: r.prompt, type: r.type, status: r.status, started: r.started, ...(r.finished ? { finished: r.finished } : {}), ...(r.result ? { result: r.result } : {}), toolCalls: r.toolCalls, events: events.slice(-400) };
    },

    // Settings
    settings: () => readSettings(),
    set: (p) => {
      changeSetting(str(p, 'path', 100), p.value);
      this.settingsChanged();
    },
    catalog: () => this.catalog(),
    addProvider: (p) => this.addProvider(p),
    changeProvider: (p) => {
      const patch: Partial<ProviderConfig> = {};
      if (p.name !== undefined) patch.name = str(p, 'name', 200).trim() || undefined;
      if (p.address !== undefined) {
        const a = cleanAddress(str(p, 'address', 2000));
        if (a && nameForAddress(a) === null) throw new Error('This is not an address. It has to begin with https:// or http://.');
        patch.baseUrl = a || undefined;
      }
      if (p.format !== undefined) patch.format = str(p, 'format') as ProviderFormat;
      if (p.proxy !== undefined) patch.proxy = str(p, 'proxy', 2000).trim() || undefined;
      if (p.apiKey !== undefined) patch.apiKey = str(p, 'apiKey', 20_000).trim() || undefined;
      const key = str(p, 'key');
      if (!loadConfig(paths.home).config.providers[key]) throw new Error('This provider is not there any more.');
      changeProvider(key, patch);
      this.settingsChanged();
    },
    removeProvider: (p) => {
      changeProvider(str(p, 'key'), null);
      this.settingsChanged();
    },
    providerModels: (p) => this.modelsOf(p),
    addModels: (p) => {
      const r = this.addModels(p);
      this.settingsChanged();
      return r;
    },
    changeGroup: (p) => {
      const name = str(p, 'name', 200);
      const drop = strings(p, 'remove');
      if (drop.length) {
        changeGroups((g) => {
          if (!g[name]) return false;
          const models = { ...g[name]!.models };
          for (const k of drop) delete models[k];
          g[name] = { ...g[name]!, models };
        });
      }
      if (typeof p.provider === 'string') changeGroups((g) => (g[name] ? void (g[name] = { ...g[name]!, provider: p.provider as string }) : false));
      if (typeof p.rename === 'string') renameGroup(name, p.rename);
      if (p.delete === true) changeGroups((g) => void delete g[name]);
      this.settingsChanged();
    },
    serverFrom: (p) => {
      const { name, config } = serverFrom(str(p, 'line', 5000));
      return { name, address: 'url' in config };
    },
    addServer: (p) => {
      changeServer(str(p, 'name', 60).trim(), serverFrom(str(p, 'line', 5000)).config);
      this.settingsChanged();
    },
    changeServer: (p) => {
      changeServer(str(p, 'name', 200), p.remove === true ? null : { disabled: p.disabled === true });
      this.settingsChanged();
    },
    checkServer: async (p) => {
      await this.o.ready;
      const name = str(p, 'name', 200);
      const s = loadConfig(paths.home).config.mcpServers[name];
      if (!s) throw new Error('This server is not there any more.');
      const m = new McpManager({ [name]: { ...s, disabled: false } }, { cwd: homedir(), clientName: 'coding', clientVersion: this.o.version });
      try {
        await m.start({ timeoutMs: 30_000 });
        const st = m.status()[0];
        return { state: st?.state ?? 'failed', tools: m.tools().map((t) => t.name), log: m.logFile(name), ...(st?.error ? { error: st.error } : {}) };
      } finally {
        await m.close();
      }
    },
    checkSearch: async () => {
      const c = loadConfig(paths.home).config.webSearch;
      if (!(SEARCH_KEY_PROVIDERS as readonly string[]).includes(c.provider)) return { text: '' };
      const key = searchKey(c, c.provider as SearchKeyProvider);
      if (!key) return { text: 'There is no key yet.' };
      if (c.provider !== 'serper') return { text: 'The key is there.' };
      return serperAccount(key).then(
        (a) => ({ text: `${a.balance.toLocaleString('en-US')} credit${a.balance === 1 ? '' : 's'} left.` }),
        (e) => ({ text: e instanceof SearchKeyError ? 'Serper refuses this key: it is wrong or inactive.' : 'Serper did not answer.' }),
      );
    },
    checkVoice: async () => {
      await this.o.ready;
      const { lines } = await voiceDoctor(loadConfig(paths.home).config.voice);
      // The app has a microphone of its own; which recorder a terminal uses is of no interest here.
      return { lines: lines.filter((l) => !/recorder|input:|devices:|macOS:/.test(l)).map((l) => l.trim()) };
    },
    computer: async () => {
      await this.o.ready;
      return { chosen: readSettings().computer, cua: !!which('cua-driver'), npx: !!which('npx'), backends: COMPUTER_BACKENDS.map(({ id, label, description }) => ({ id, label, description })), install: CUA_INSTALL };
    },
    chooseComputer: async (p) => {
      await this.o.ready;
      const id = str(p, 'id', 50);
      const bin = id === 'cua-driver' ? which('cua-driver') : null;
      if (id === 'cua-driver' && !bin) throw new Error('Cua Driver is not installed yet.');
      chooseComputer(id, bin);
      this.settingsChanged();
    },
    installComputer: () => this.job(async (say) => {
      await this.o.ready;
      await this.command('/bin/bash', ['-c', CUA_INSTALL], say);
      if (!which('cua-driver')) throw new Error('Cua Driver was not found after the installation.');
    }),
    allowComputer: (p) => this.job(async (say) => {
      await this.o.ready;
      if (p.id === 'munim') return this.command(which('npx') ?? 'npx', ['-y', MUNIM, 'request-permissions'], say);
      await this.command(which('cua-driver') ?? 'cua-driver', ['permissions', 'grant'], say);
    }),

    // This installation
    about: () => ({ version: this.o.version, newest: newest(this.o.version).version, updated: this.updated, command: command() }),
    doctor: async () => {
      await this.o.ready;
      const git = await this.git(homedir(), '--version').catch(() => '');
      return [
        { name: 'Node.js', ok: true, about: process.versions.node },
        { name: 'git', ok: !!git, about: git.trim().replace(/^git version /, '') || 'Not found. In a terminal: xcode-select --install' },
        { name: 'ripgrep', ok: !!ripgrep(), about: ripgrep() ? 'Found' : 'Not found: searching in files is slower. brew install ripgrep' },
      ];
    },
    addCommand: () => this.job(async () => {
      const r = await addCommand(this.o.version);
      return r.profile ? `Open a new terminal and write: coding` : `It is there: write coding in a terminal.`;
    }),
    update: () => this.job(async (say) => {
      const source: Source = { ...this.o.updates, ...(loadConfig(paths.home).config.proxy ? { proxy: loadConfig(paths.home).config.proxy } : {}) };
      const root = this.here().root;
      const r = await latest(source);
      const now = [this.o.version, current(root) ?? '0.0.0'].filter(isVersion).sort(compareVersions).at(-1) ?? '0.0.0';
      if (compareVersions(r.version, now) <= 0) return `coding ${now} is the newest version.`;
      say(`Installing coding ${r.version}…`);
      await install(root, r, source);
      this.updated = r.version;
      this.o.send({ t: 'updated', version: r.version });
      return `coding ${r.version} is installed.`;
    }),

    // Phones
    remote: () => this.remote(),
    remoteSetup: (p) => this.job(async (say) => {
      const ips = cleanIps([str(p, 'ips', 5000)]);
      if (!ips) throw new Error('Without an address nobody could open the site.');
      if (!remote.loadRemote()) await newSite(ips, this.o.version, say);
      await startService(say, await this.serviceCli(), this.o.service);
    }),
    remoteJoin: (p) => this.job(async (say) => {
      await joinWith(str(p, 'code', 5000));
      await startService(say, await this.serviceCli(), this.o.service);
    }),
    remoteInvite: () => ({ code: inviteCode(this.config()) }),
    remoteOn: () => this.job(async (say) => {
      remote.saveRemote({ ...this.config(), on: true });
      await startService(say, await this.serviceCli(), this.o.service);
    }),
    remoteOff: () => this.job(async () => turnOff(this.o.service)),
    remoteIps: (p) => this.job(async (say) => {
      const ips = cleanIps([str(p, 'ips', 5000)]);
      if (!ips) throw new Error('Without an address nobody could open the site.');
      await changeIps(ips, say);
    }),
    remoteLink: async () => {
      const l = await remote.openLink(this.config(), 'link');
      return { url: l.url, expires: l.expires };
    },
    remoteRecovery: async () => ({ code: (await remote.openLink(this.config(), 'recovery')).code }),
    remoteRevoke: (p) => {
      const id = str(p, 'id', 100);
      const name = remote.getDevice(id)?.name;
      if (!remote.removeDevice(id)) throw new Error('This device is not linked any more.');
      remote.log(`Removed ${name}`, 'this computer');
    },
    remoteLog: () => remote.readLog().slice(-200).reverse(),
  };

  private voice(p: P): Dictation {
    if (!this.dictation || this.dictation.id !== p.id) throw new Error('This dictation is over.');
    return this.dictation;
  }

  private async exportChat(id: string): Promise<{ name: string; text: string }> {
    const { chatAsMarkdown, fileNameFor } = await import('../agent/tasks.js');
    const { replay } = await import('../store/chats.js');
    const store = /^[\w-]+$/.test(id) ? ChatStore.open(id) : undefined;
    if (!store) throw new Error('This chat no longer exists.');
    return { name: `${fileNameFor(store.meta.title)}.md`, text: chatAsMarkdown(store.meta.title, replay(store.events()).display) };
  }
}

