// What a device can do on this computer besides talking to an open session: find saved chats, and open, close and
// restart sessions in terminal windows, as `coding` itself does.
import { chmodSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { execFile, execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { loadConfig, rememberChoice } from '../config/config.js';
import { listModelRefs, resolveModel } from '../config/models.js';
import { paths } from '../config/paths.js';
import { ChatStore, deleteChat, listChats, replay } from '../store/chats.js';
import { listLive } from '../store/live.js';
import { builtinTools } from '../tools/registry.js';
import { closeTerminalWindow, openSessionWindow, sessionArgs, sessionArgv, ttyOfPid, type NewSession, type TerminalKind } from '../agent/windows.js';
import { openInApp } from '../window/door.js';
import { bridgeCommand, stopSession } from '../cli/bridge.js';
import { ViewLog, type Detail } from '../control/view.js';
import type { ChatSummary, HostRequests } from './api.js';
import type { Hub } from './hub.js';
import { forPowerShell } from '../util/win.js';

export type OpenWindow = typeof openSessionWindow;
/** Asks the macOS app, when it runs: a session that a phone wants opens there and not in a terminal. */
export type AskApp = (o: NewSession, cwd: string) => boolean;
const askApp: AskApp = (o, cwd) => openInApp({ cwd, ...sessionArgs(o) });

const START_MS = 45_000;
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * Terminal.app without AppleScript, for when macOS has not allowed the background process to control it: a script
 * file that Terminal opens and runs. It removes itself.
 */
function openCommandFile(argv: string[], cwd: string): boolean {
  const f = join(paths.tmp, `open-${randomBytes(6).toString('hex')}.command`);
  try {
    mkdirSync(paths.tmp, { recursive: true });
    writeFileSync(f, `#!/bin/sh\nrm -f "$0"\nclear\ncd ${q(cwd)} && exec ${argv.map(q).join(' ')}\n`, { mode: 0o700 });
    chmodSync(f, 0o700);
    execFileSync('/usr/bin/open', ['-a', 'Terminal', f], { stdio: 'ignore', timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
}

export const openWindow: OpenWindow = (cmd, title, cwd, pref: TerminalKind) => {
  const r = openSessionWindow(cmd, title, cwd, pref);
  if (!r.ok && process.platform === 'darwin' && (pref === 'auto' || pref === 'terminal') && openCommandFile(cmd.argv, cwd)) return { ok: true, how: 'Terminal window' };
  return r;
};

export class Actions {
  /** Chats a window is being opened for right now. */
  private opening = new Set<string>();
  private view: { id: string; updated: number; log: ViewLog; title: string; cwd: string } | null = null;

  constructor(private hub: Hub, private open_: OpenWindow = openWindow, private app: AskApp = open_ === openWindow ? askApp : () => false) {}

  chats(p: HostRequests['chats']['p']): HostRequests['chats']['r'] {
    const words = String(p.q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const all = listChats().filter((c) => {
      if (!c.prompts) return false;
      const t = `${c.title}\n${c.cwd}\n${c.firstPrompt ?? ''}\n${c.lastPrompt ?? ''}`.toLowerCase();
      return words.every((w) => t.includes(w));
    });
    const from = Math.max(0, Number(p.offset) || 0);
    const chats = all.slice(from, from + Math.min(Math.max(1, Number(p.limit) || 40), 100)).map((c): ChatSummary => {
      const sid = this.hub.sidOfChat(c.id);
      return { id: c.id, title: c.title, cwd: c.cwd, updated: c.updated, prompts: c.prompts, ...(c.model ? { model: c.model } : {}), ...(c.lastPrompt ? { last: c.lastPrompt.slice(0, 200) } : {}), ...(sid ? { sid } : {}) };
    });
    return { chats, total: all.length };
  }

  private chatLog(id: string) {
    const store = /^[\w-]+$/.test(id) ? ChatStore.open(id) : undefined;
    if (!store) throw new Error('This chat no longer exists.');
    const { updated, title, cwd } = store.meta;
    if (this.view?.id !== id || this.view.updated !== updated) {
      const log = new ViewLog(() => builtinTools(), () => ({ cwd }));
      log.rebuild(replay(store.events()).display);
      this.view = { id, updated, log, title, cwd };
    }
    return this.view;
  }

  chat(p: HostRequests['chat']['p']): HostRequests['chat']['r'] {
    const v = this.chatLog(String(p.id));
    const end = Math.min(p.before === undefined ? Infinity : Math.max(0, Number(p.before) || 0), v.log.length);
    const start = Math.max(0, end - Math.min(Math.max(1, Number(p.limit) || 60), 200));
    const sid = this.hub.sidOfChat(v.id);
    return { title: v.title, cwd: v.cwd, start, items: v.log.slice(start, end), ...(sid ? { sid } : {}) };
  }

  chatDetail(p: HostRequests['chatDetail']['p']): Detail {
    const d = this.chatLog(String(p.id)).log.detail(String(p.item));
    if (!d) throw new Error('No such item.');
    return d;
  }

  folders(): HostRequests['folders']['r'] {
    const recent: string[] = [];
    for (const c of listChats()) {
      if (recent.includes(c.cwd) || !isFolder(c.cwd)) continue;
      recent.push(c.cwd);
      if (recent.length >= 20) break;
    }
    return { home: homedir(), recent };
  }

  async browse(p: HostRequests['browse']['p']): Promise<HostRequests['browse']['r']> {
    const path = folder(p.path);
    let folders: string[];
    try {
      folders = readdirSync(path, { withFileTypes: true })
        .filter((d) => !d.name.startsWith('.') && (d.isDirectory() || (d.isSymbolicLink() && isFolder(join(path, d.name)))) && !(process.platform === 'win32' && isSystems(path, d)))
        .map((d) => d.name)
        .sort((a, b) => a.localeCompare(b))
        .slice(0, 500);
    } catch (e) {
      throw new Error((e as NodeJS.ErrnoException).code === 'EPERM' || (e as NodeJS.ErrnoException).code === 'EACCES' ? 'The computer does not let coding read this folder.' : 'This folder cannot be read.');
    }
    const parent = dirname(path);
    if (process.platform === 'win32' && parent === path) return { path, folders, drives: (await drives()).filter((d) => d.toLowerCase() !== path.toLowerCase()) };
    return { path, ...(parent !== path ? { parent } : {}), folders };
  }

  models(): HostRequests['models']['r'] {
    // The user's own settings only. (In the home folder, ~/.coding would be read as a project's as well.)
    const cfg = loadConfig(paths.home).config;
    return { models: listModelRefs(cfg).map((r) => ({ ref: r.ref, group: r.group, name: resolveModel(cfg, r.ref)?.name ?? r.key })), ...(cfg.model ? { current: cfg.model } : {}), effort: cfg.effort };
  }

  /** Opens a window and returns its session; the first message is sent once it is up. */
  async open(p: HostRequests['open']['p']): Promise<{ sid: string }> {
    let cwd: string;
    const chat = p.chat === undefined ? undefined : String(p.chat);
    if (chat !== undefined) {
      const store = /^[\w-]+$/.test(chat) ? ChatStore.open(chat) : undefined;
      if (!store) throw new Error('This chat no longer exists.');
      const sid = this.hub.sidOfChat(chat);
      if (sid) return this.first(sid, p);
      cwd = isFolder(store.meta.cwd) ? folder(store.meta.cwd) : homedir();
    } else cwd = folder(p.cwd ?? homedir());
    const config = loadConfig(cwd).config;
    if (p.model !== undefined && !resolveModel(config, String(p.model))) throw new Error(`Unknown model "${p.model}".`);
    if (p.model !== undefined) rememberChoice({ model: String(p.model) });
    const name = typeof p.name === 'string' ? p.name.trim().slice(0, 100) : '';
    const token = randomBytes(6).toString('hex');
    const o: NewSession = { spawn: token, ...(chat ? { resume: chat } : {}), ...(name ? { name } : {}), ...(p.model ? { model: String(p.model) } : {}) };
    const cmd = sessionArgv(o);
    if (!cmd) throw new Error('The coding command was not found on the computer.');
    if (chat) this.opening.add(chat);
    let sid: string | null;
    try {
      const w = this.app(o, cwd) ? { ok: true, how: 'window of the coding app' } : this.open_(cmd, name || 'coding', cwd, config.watch.terminal);
      if (!w.ok) throw new Error(`No terminal window could be opened (${w.how}).`);
      sid = await this.hub.started(token, START_MS);
      if (!sid) throw new Error(`A ${w.how} opened on the computer, but coding did not start in it.`);
    } finally {
      if (chat) this.opening.delete(chat);
    }
    return this.first(sid, p);
  }

  /** As in the terminal's list of chats: for good. Returns its title. */
  delete(p: HostRequests['delete']['p']): string {
    const id = String(p.chat);
    // The name of a folder and nothing else: what it names is removed with all that is in it. And exactly the chat's own
    // name: most disks take "A" for "a", but whether the chat is open is looked up by name.
    const store = /^[\w-]+$/.test(id) ? ChatStore.open(id) : undefined;
    if (store?.meta.id !== id) throw new Error('This chat no longer exists.');
    if (this.opening.has(id) || this.hub.sidOfChat(id) || listLive().some((r) => r.chatId === id)) throw new Error('This chat is open on the computer. Close its session first.');
    deleteChat(id);
    if (this.view?.id === id) this.view = null;
    return store.meta.title;
  }

  private async first(sid: string, p: HostRequests['open']['p']): Promise<{ sid: string }> {
    if (p.text?.trim() || p.images?.length) await this.hub.request(sid, 'submit', { text: p.text ?? '', images: p.images, key: randomBytes(8).toString('hex') } as never);
    return { sid };
  }

  async close(p: HostRequests['close']['p']): Promise<null> {
    const r = this.hub.record(String(p.sid));
    if (!r) return null;
    const tty = ttyOfPid(r.pid);
    const failed = await stopSession(r);
    if (failed) throw new Error(`The session could not be closed: ${failed}`);
    closeTerminalWindow(tty);
    return null;
  }

  /** `coding restart`: the same chat and address on the current version. */
  async restart(p: HostRequests['restart']['p']): Promise<{ sid: string }> {
    const r = this.hub.record(String(p.sid));
    if (!r) throw new Error('This session has closed.');
    if (r.busy) throw new Error('The session is working. Restart it when it is done.');
    const err: string[] = [];
    const code = await bridgeCommand('restart', [r.id, '--as', 'remote'], { out: () => {}, err: (s) => err.push(s), stdin: async () => null, env: {}, cwd: r.cwd, openWindow: this.open_ });
    if (code !== 0) throw new Error(err.join(' ').replace(/^coding restart: /, '') || 'The session could not be restarted.');
    const end = Date.now() + 10_000;
    for (;;) {
      const sid = this.hub.sessions().find((s) => s.sid !== r.id && s.name === r.name && this.hub.snapshot(s.sid))?.sid;
      if (sid) return { sid };
      if (Date.now() > end) throw new Error('The session was restarted, but does not answer yet.');
      await new Promise((x) => setTimeout(x, 150));
    }
  }
}

function isFolder(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Windows: folders Explorer does not show: the system's own, and old names (My Documents) that lead nowhere. */
function isSystems(path: string, d: { name: string; isSymbolicLink(): boolean }): boolean {
  if (d.name.startsWith('$') || d.name === 'System Volume Information') return true;
  if (!d.isSymbolicLink()) return false;
  try {
    readdirSync(join(path, d.name));
    return false;
  } catch {
    return true;
  }
}

/** Windows: C:\, D:\ … Asked of the system, not tried one by one: a network drive that is away takes long to say so. */
function drives(): Promise<string[]> {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '[IO.Directory]::GetLogicalDrives()'], { env: forPowerShell(), encoding: 'utf8', windowsHide: true, timeout: 10_000 }, (e, out) => resolve(e ? [] : out.split(/\s+/).filter((d) => /^[A-Z]:\\$/i.test(d))));
  });
}

function folder(p: unknown): string {
  if (typeof p !== 'string' || !p.trim()) throw new Error('Which folder?');
  const path = p.startsWith('~') ? join(homedir(), p.slice(1)) : p;
  if (!isAbsolute(path) || !isFolder(path)) throw new Error(`There is no folder ${p}.`);
  if (/[\x00-\x1f\x7f-\x9f]/.test(path)) throw new Error('The name of this folder holds control characters; it cannot be opened from here.');
  return resolve(path);
}
