// Opens a separate terminal window (or tmux pane) running `coding watch <run>` for a sub-agent.
import { installation, launcherOf } from '../update/installed.js';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { basename, dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import type { Config } from '../config/config.js';
import { launchEnvArgs } from '../cli/launch-env.js';
import { cmdQuote } from '../util/shell.js';

/**
 * How to start coding itself: node and the package's bin/coding.js, found from this file (in dist/, or deeper
 * in a test build). Never whatever script happens to be running: a window that ran the caller's own script
 * would open the next window, and so on. null when coding cannot be found.
 */
export function launcher(): string[] | null {
  // A released coding is started by the file that knows which version is current, not by the one running now.
  const here = installation();
  if (here && existsSync(launcherOf(here.root))) return [process.execPath, launcherOf(here.root)];
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 4; i++) {
    const bin = join(dir, 'bin', 'coding.js');
    if (existsSync(bin)) return [process.execPath, bin];
    dir = dirname(dir);
  }
  const argv1 = process.argv[1];
  if (argv1 && /^coding(\.js)?$/.test(basename(argv1))) return [process.execPath, argv1];
  return has('coding') ? ['coding'] : null;
}

function q(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** Typed into a terminal, a control character is a key press (Ctrl+C, Enter), quoted or not. */
const CONTROL = /[\x00-\x1f\x7f-\x9f]/;

function has(cmd: string): boolean {
  try {
    execFileSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** Linux without a desktop, such as a server: no window can be opened there. */
export const noScreen = (env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): boolean => platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY;

/**
 * A tmux session of its own, for a computer without a screen: `tmux attach` shows it. The first one starts tmux itself,
 * which would end together with the background process of remote control if systemd counted it as a part of that.
 */
function tmuxSession(cwd: string, title: string, shellCmd: string, env?: NodeJS.ProcessEnv): boolean {
  // tmux reads "." and ":" in a name as parts of an address; two sessions cannot share a name.
  const name = `${title.replace(/[.:#\s]+/g, '-').slice(0, 40) || 'coding'}-${randomBytes(2).toString('hex')}`;
  const start = ['tmux', 'new-session', '-d', '-s', name, '-x', '200', '-y', '50', '-c', cwd, shellCmd];
  for (const argv of [['systemd-run', '--user', '--scope', '--quiet', '--collect', ...start], start]) {
    try {
      execFileSync(argv[0]!, argv.slice(1), { stdio: 'ignore', env: env ?? process.env, timeout: 10_000 });
      return true;
    } catch { /* no systemd here: without it */ }
  }
  return false;
}

function detach(cmd: string, args: string[], env?: NodeJS.ProcessEnv, win?: { cwd: string; verbatim: boolean }): boolean {
  try {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore', env: env ?? process.env, ...(win ? { cwd: win.cwd, windowsVerbatimArguments: win.verbatim } : {}) });
    child.on('error', () => { /* reported via return value only */ });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function osa(script: string): boolean {
  try {
    execFileSync('osascript', ['-e', script], { stdio: 'ignore', timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

export type TerminalKind = Config['watch']['terminal'];

export function detectTerminal(pref: TerminalKind): TerminalKind {
  if (pref !== 'auto') return pref;
  if (process.env.TMUX) return 'tmux';
  const tp = process.env.TERM_PROGRAM ?? '';
  if (tp === 'iTerm.app') return 'iterm';
  if (tp === 'WezTerm') return 'wezterm';
  if (tp === 'ghostty') return 'ghostty';
  if (process.env.KITTY_WINDOW_ID) return 'kitty';
  if (tp === 'Apple_Terminal' || process.platform === 'darwin') return 'terminal';
  return 'auto';
}

/**
 * The command a watch window runs. A new terminal window does not inherit this process's environment, so a
 * custom CODING_HOME (where the run logs live) is passed along explicitly: with `env`, or on Windows (no `env`
 * there) as --env on coding's own command line.
 */
export function watchArgv(runId: string): string[] | null {
  const cli = launcher();
  if (!cli) return null;
  const home = process.env.CODING_HOME?.trim();
  // --window: this window is the viewer's own, so quitting the viewer may close it.
  if (process.platform === 'win32') return [...cli, ...(home ? launchEnvArgs({ CODING_HOME: home }) : []), 'watch', runId, '--window'];
  const env = home ? ['env', `CODING_HOME=${home}`] : [];
  return [...env, ...cli, 'watch', runId, '--window'];
}

/**
 * Close the Terminal.app window the viewer ran in, once its shell has exited: with the "don't close the
 * window" profile setting a finished window would otherwise stay open as "[Process completed]". Only a
 * single-tab window on this terminal device, and only after nothing runs in it any more.
 */
export function closeOwnWindow(tty: string | undefined): void {
  if (process.env.TERM_PROGRAM !== 'Apple_Terminal') return;
  closeTerminalWindow(tty);
}

/**
 * Close the Terminal.app window of a terminal device once nothing runs in it: a single-tab window on that
 * device only, waiting up to 4 s for its processes to end. Never another window.
 */
export function closeTerminalWindow(tty: string | undefined): void {
  if (!tty || process.platform !== 'darwin' || !/^\/dev\/[\w.]+$/.test(tty)) return;
  detach('osascript', ['-e', `tell application "Terminal"
  repeat 40 times
    set found to false
    repeat with w in windows
      try
        if (count of tabs of w) is 1 and tty of tab 1 of w is "${tty}" then
          set found to true
          if (count of (processes of tab 1 of w)) is 0 then
            close w saving no
            return
          end if
        end if
      end try
    end repeat
    if not found then return
    delay 0.1
  end repeat
end tell`]);
}

/**
 * Bring an open watch window to the front, found by its terminal device. Terminal.app and iTerm2 only;
 * false when it cannot (another terminal, or the window is gone).
 */
export function focusWatchWindow(tty: string | undefined, pref: TerminalKind): boolean {
  if (!tty || process.platform !== 'darwin' || !/^\/dev\/[\w.]+$/.test(tty)) return false;
  const kind = detectTerminal(pref);
  if (kind === 'terminal') {
    return osa(`tell application "Terminal"
  repeat with w in windows
    repeat with t in tabs of w
      if tty of t is "${tty}" then
        set selected of t to true
        set index of w to 1
        activate
        return
      end if
    end repeat
  end repeat
  error "not found"
end tell`);
  }
  if (kind === 'iterm') {
    return osa(`tell application "iTerm2"
  repeat with w in windows
    repeat with t in tabs of w
      repeat with s in sessions of t
        if tty of s is "${tty}" then
          select w
          tell t to select
          activate
          return
        end if
      end repeat
    end repeat
  end repeat
  error "not found"
end tell`);
  }
  return false;
}

/** Open a window watching `runId`. Returns a short description of what happened. */
export function openWatchWindow(runId: string, title: string, cwd: string, pref: TerminalKind): { ok: boolean; how: string } {
  const argv = watchArgv(runId);
  if (!argv) return { ok: false, how: `cannot find the coding command; run: coding watch ${runId}` };
  return openInWindow(argv, title, cwd, pref, `coding watch ${runId}`);
}

export interface NewSession {
  name?: string;
  model?: string;
  effort?: string;
  mode?: string;
  resume?: string;
  fork?: boolean;
  address?: string;
  spawn: string;
  spawnedBy?: string;
}

/** What a new session is told: the options of `coding`, and the few variables that are no options. */
export function sessionArgs(o: NewSession): { args: string[]; env: Record<string, string> } {
  const env: Record<string, string> = { CODING_SPAWN: o.spawn };
  if (o.spawnedBy) env.CODING_SPAWNED_BY = o.spawnedBy;
  if (o.address) env.CODING_ADDRESS = o.address;
  const name = o.name?.replace(new RegExp(`${CONTROL.source}+`, 'g'), ' ').trim();
  const pair = (flag: string, v: string | undefined) => (v ? [flag, v] : []);
  return { args: [...pair('--resume', o.resume), ...(o.fork ? ['--fork'] : []), ...pair('--name', name), ...pair('--model', o.model), ...pair('--effort', o.effort), ...pair('--mode', o.mode)], env };
}

/**
 * The command that runs a new coding session for `coding spawn`. The spawn token lets the spawner find
 * the session once it has registered; the new window does not inherit this environment, so it is passed.
 */
export function sessionArgv(o: NewSession): { argv: string[]; env: Record<string, string> } | null {
  const cli = launcher();
  if (!cli) return null;
  const { args, env } = sessionArgs(o);
  const home = process.env.CODING_HOME?.trim();
  if (home) env.CODING_HOME = home;
  // Windows has no `env`: the values go on coding's own command line (see cli/launch-env.ts).
  if (process.platform === 'win32') return { argv: [...cli, ...launchEnvArgs(env), ...args], env };
  const prefix = ['env', ...Object.entries(env).map(([k, v]) => `${k}=${v}`)];
  return { argv: [...prefix, ...cli, ...args], env };
}

/**
 * Run a command in the Terminal.app tab of a terminal device, as if typed there: for a session the user
 * started in their own window, which must come back in that window. "busy" while something still runs in
 * the tab, "none" when there is no such tab with a shell in it (or no Terminal.app). Never starts Terminal.
 */
export function runInTerminalTab(tty: string, argv: string[], cwd: string): 'ok' | 'busy' | 'none' {
  if (process.platform !== 'darwin' || !/^\/dev\/[\w.]+$/.test(tty) || [cwd, ...argv].some((s) => CONTROL.test(s))) return 'none';
  const cmd = `cd ${q(cwd)} && ${argv.map(q).join(' ')}`.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  try {
    const out = execFileSync('osascript', ['-e', `if application "Terminal" is not running then return "none"
tell application "Terminal"
  repeat with w in windows
    repeat with t in tabs of w
      if tty of t is "${tty}" then
        if (count of (processes of t)) is 0 then return "none"
        if busy of t then return "busy"
        do script "${cmd}" in t
        return "ok"
      end if
    end repeat
  end repeat
end tell
return "none"`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).trim();
    return out === 'ok' || out === 'busy' ? out : 'none';
  } catch {
    return 'none';
  }
}

/** Open a window running a new coding session (see sessionArgv). */
export function openSessionWindow(cmd: { argv: string[]; env: Record<string, string> }, title: string, cwd: string, pref: TerminalKind): { ok: boolean; how: string } {
  return openInWindow(cmd.argv, title, cwd, pref, 'coding', cmd.env);
}

/** The terminal device a process runs on (/dev/ttys004), if any. */
export function ttyOfPid(pid: number): string | undefined {
  if (process.platform === 'win32') return undefined; // no terminal devices (and no ps)
  try {
    const t = execFileSync('ps', ['-o', 'tty=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).trim();
    return t && !t.startsWith('?') ? `/dev/${t.replace(/^\/dev\//, '')}` : undefined;
  } catch {
    return undefined;
  }
}

/**
 * `wt` arguments for a new tab in the current (or last used) Windows Terminal window. wt reads a bare ";" as the
 * start of its next command, also inside an argument ("a;b" ran "b" in a second tab): it is escaped as "\;".
 */
export function wtArgs(argv: string[], title: string, cwd: string): string[] {
  const esc = (s: string) => s.replace(/;/g, '\\;');
  return ['-w', '0', 'nt', '-d', esc(cwd), ...(title ? ['--title', esc(title)] : []), ...argv.map(esc)];
}

function openInWindow(argv: string[], title: string, cwd: string, pref: TerminalKind, manual: string, extraEnv?: Record<string, string>): { ok: boolean; how: string } {
  if ([cwd, ...argv].some((s) => CONTROL.test(s))) return { ok: false, how: 'the folder name holds control characters' };
  title = title.replace(new RegExp(CONTROL.source, 'g'), ' ');
  const env = extraEnv ? { ...process.env, ...extraEnv } : undefined;
  const shellCmd = argv.map(q).join(' ');
  const kind = detectTerminal(pref);
  switch (kind) {
    case 'tmux': {
      const ok = detach('tmux', ['split-window', '-d', '-h', '-c', cwd, shellCmd], env);
      if (ok) {
        try { execFileSync('tmux', ['select-layout', 'main-vertical'], { stdio: 'ignore' }); } catch { /* ignore */ }
      }
      return { ok, how: 'tmux pane' };
    }
    case 'iterm': {
      const cmd = `cd ${q(cwd)} && ${shellCmd}; exit`.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      const ok = osa(`tell application "iTerm2"
  set w to (create window with default profile)
  tell current session of w
    set name to "${title.replace(/"/g, "'")}"
    write text "${cmd}"
  end tell
end tell`);
      return { ok, how: 'iTerm2 window' };
    }
    case 'terminal': {
      const cmd = `cd ${q(cwd)} && ${shellCmd}; exit`.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      const ok = osa(`tell application "Terminal" to do script "${cmd}"`);
      return { ok, how: 'Terminal window' };
    }
    case 'wezterm':
      return { ok: detach('wezterm', ['cli', 'spawn', '--new-window', '--cwd', cwd, '--', ...argv], env), how: 'WezTerm window' };
    case 'kitty':
      if (detach('kitty', ['@', 'launch', '--type=os-window', `--cwd=${cwd}`, `--title=${title}`, ...argv], env)) return { ok: true, how: 'kitty window' };
      return { ok: detach('kitty', ['--detach', `--directory=${cwd}`, ...argv], env), how: 'kitty window' };
    case 'ghostty':
      if (process.platform === 'darwin') return { ok: detach('open', ['-na', 'Ghostty', '--args', `--working-directory=${cwd}`, '-e', ...argv], env), how: 'Ghostty window' };
      return { ok: detach('ghostty', [`--working-directory=${cwd}`, '-e', ...argv], env), how: 'Ghostty window' };
    case 'none':
      return { ok: false, how: `run: ${manual}` };
    default:
      break;
  }
  if (process.platform === 'win32') {
    if (has('wt')) return { ok: detach('wt', wtArgs(argv, title, cwd), env), how: 'Windows Terminal tab' };
    // cmd's start opens a console window; the line goes to cmd as it is, every argument quoted and escaped for it.
    const line = ['start', ...[title || 'coding', ...argv].map((a) => cmdQuote(a))].join(' ');
    return { ok: detach(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], env, { cwd, verbatim: true }), how: 'console window' };
  }
  if (noScreen()) {
    if (!has('tmux')) return { ok: false, how: `this computer has no screen, and tmux is not installed; run: ${manual}` };
    return { ok: tmuxSession(cwd, title, shellCmd, env), how: 'tmux session' };
  }
  for (const [bin, args] of [
    ['x-terminal-emulator', ['-e', ...argv]],
    ['gnome-terminal', ['--', ...argv]],
    ['konsole', ['-e', ...argv]],
    ['alacritty', ['-e', ...argv]],
    ['foot', argv],
    ['xterm', ['-e', ...argv]],
  ] as Array<[string, string[]]>) {
    if (has(bin)) return { ok: detach(bin, args, env), how: `${bin} window` };
  }
  return { ok: false, how: `no terminal found; run: ${manual}` };
}
