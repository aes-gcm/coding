// The shell that runs commands (the Bash tool, `!command`, hooks, !`…` in custom commands), and the Windows
// pieces around it: Git Bash, its /c/… paths, and stopping a whole process tree.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { win32 } from 'node:path';
import { descendants, processTable } from './processes.js';

export const GIT_BASH_MISSING =
  'Git Bash was not found, and coding runs shell commands with it on Windows. Install Git for Windows ' +
  '(https://git-scm.com/download/win, or: winget install Git.Git), then open a new terminal. If it is installed ' +
  'somewhere unusual, point the bash.shell setting or the CODING_GIT_BASH_PATH variable at its bin\\bash.exe.';

/** The shell for commands: on Windows, Git Bash (throws GIT_BASH_MISSING when there is none). */
export function userShell(configured?: string): string {
  if (process.platform === 'win32') {
    const bash = findGitBash(configured);
    if (!bash) throw new Error(GIT_BASH_MISSING);
    return bash;
  }
  if (configured) return configured;
  const s = process.env.SHELL ?? '';
  if (/\/(bash|zsh|fish|sh)$/.test(s) && !s.endsWith('fish')) return s;
  return existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh';
}

/**
 * The shell for hooks and !`…` in custom commands: $SHELL or /bin/sh as before, Git Bash on Windows. null on Windows
 * without Git Bash.
 */
export function scriptShell(configured?: string): string | null {
  if (process.platform === 'win32') return findGitBash(configured);
  return process.env.SHELL || '/bin/sh';
}

export interface GitBashLookup {
  env?: NodeJS.ProcessEnv;
  /** Whether a file exists. */
  exists?: (path: string) => boolean;
  /** Every match of a command on PATH, in order (what `where` prints). */
  where?: (name: string) => string[];
}

/**
 * C:\Windows\System32\bash.exe and the WindowsApps alias start WSL: another system with other paths, never the
 * shell coding wants.
 */
export function isWslBash(p: string): boolean {
  return /[\\/](system32|sysnative|windowsapps)[\\/]bash(\.exe)?$/i.test(p.trim());
}

const cache = new Map<string, string | null>();

/**
 * Git Bash, looked for in this order: the bash.shell setting, CODING_GIT_BASH_PATH, bin\bash.exe next to the git on
 * PATH, %ProgramFiles%\Git and %LocalAppData%\Programs\Git. WSL's bash is never taken. null when none is found.
 */
export function findGitBash(configured?: string, look: GitBashLookup = {}): string | null {
  const injected = look.env !== undefined || look.exists !== undefined || look.where !== undefined;
  const env = look.env ?? process.env;
  const key = `${configured ?? ''}\n${env.CODING_GIT_BASH_PATH ?? ''}`;
  if (!injected && cache.has(key)) return cache.get(key)!;
  const exists = look.exists ?? isFile;
  const where = look.where ?? whereAll;
  const usable = (p: string | undefined): string | undefined => {
    const t = p?.trim().replace(/^"(.*)"$/, '$1');
    return t && !isWslBash(t) && exists(t) ? t : undefined;
  };
  // A bare name in the setting ("bash") is looked up on PATH, past WSL's launchers.
  const named = (name: string | undefined): string | undefined => {
    const t = name?.trim();
    if (!t) return undefined;
    if (/[\\/:]/.test(t)) return usable(t);
    for (const p of where(t)) {
      const hit = usable(p);
      if (hit) return hit;
    }
    return undefined;
  };
  const nextToGit = (): string | undefined => {
    for (const git of where('git')) {
      // …\Git\cmd\git.exe, or …\Git\mingw64\bin\git.exe when that is the one on PATH.
      const { dirname, join } = win32;
      const hit = usable(join(dirname(dirname(git)), 'bin', 'bash.exe')) ?? usable(join(dirname(dirname(dirname(git))), 'bin', 'bash.exe'));
      if (hit) return hit;
    }
    return undefined;
  };
  const found =
    named(configured) ??
    named(env.CODING_GIT_BASH_PATH) ??
    nextToGit() ??
    (env.ProgramFiles ? usable(win32.join(env.ProgramFiles, 'Git', 'bin', 'bash.exe')) : undefined) ??
    (env.LOCALAPPDATA ? usable(win32.join(env.LOCALAPPDATA, 'Programs', 'Git', 'bin', 'bash.exe')) : undefined) ??
    null;
  if (!injected) cache.set(key, found);
  return found;
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

function whereAll(name: string): string[] {
  const r = spawnSync('where', [name], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
  return r.status === 0 ? r.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [];
}

/**
 * A path as Git Bash writes it, as Windows takes it: /c/Users/me and C:/Users/me become C:\Users\me, and /tmp/… the
 * temp folder Git Bash mounts there. Anything else comes back as it was.
 */
export function msysToWindows(p: string, tmp: string = tmpdir()): string {
  const drive = /^\/([a-zA-Z])(?:\/(.*))?$/.exec(p);
  if (drive) return `${drive[1]!.toUpperCase()}:\\${(drive[2] ?? '').replace(/\//g, '\\')}`;
  if (/^[a-zA-Z]:\//.test(p)) return p.replace(/\//g, '\\');
  const t = /^\/tmp(?:\/(.*))?$/.exec(p);
  if (t) return t[1] ? win32.join(tmp, t[1]) : tmp;
  return p;
}

const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

/**
 * One argument for a command line that cmd.exe reads: quoted for the program (backslashes before a quote doubled),
 * then every character cmd treats specially escaped with ^, so that nothing in it (&, |, %, quotes) is cmd syntax.
 * `twice` for a batch file that hands its arguments to cmd again (npm's node_modules\.bin shims).
 */
export function cmdQuote(arg: string, twice = false): string {
  let a = arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1');
  a = `"${a}"`.replace(CMD_META, '^$1');
  return twice ? a.replace(CMD_META, '^$1') : a;
}

/** The program itself on such a command line: not quoted, its special characters (spaces too) escaped with ^. */
export function cmdProgram(file: string): string {
  return file.replace(CMD_META, '^$1');
}

export interface WindowsCommand {
  file: string;
  args: string[];
  /** Run through cmd.exe with the line as it is (a .cmd or .bat). */
  verbatim: boolean;
}

/**
 * How Windows runs `command args`: an .exe directly, a .cmd or .bat (npx, npm…) through cmd.exe, found on PATH with
 * PATHEXT as cmd finds it. null when there is no such program.
 */
export function windowsCommand(command: string, args: string[], env: Record<string, string | undefined>, cwd: string, exists: (p: string) => boolean = isFile): WindowsCommand | null {
  // Windows variable names are case-insensitive; a copied environment keeps "Path".
  const get = (name: string) => Object.entries(env).find(([k]) => k.toUpperCase() === name)?.[1];
  const exts = (get('PATHEXT') || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  const hasExt = exts.some((e) => command.toLowerCase().endsWith(e.toLowerCase()));
  const names = hasExt ? [command] : exts.map((e) => command + e.toLowerCase());
  const dirs = /[\\/:]/.test(command) ? [''] : (get('PATH') ?? '').split(';').filter(Boolean);
  for (const dir of dirs) {
    for (const n of names) {
      const file = dir ? win32.join(dir, n) : win32.resolve(cwd, n);
      if (!exists(file)) continue;
      if (!/\.(cmd|bat)$/i.test(file)) return { file, args, verbatim: false };
      const twice = /node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/i.test(file);
      const line = [cmdProgram(file), ...args.map((a) => cmdQuote(a, twice))].join(' ');
      return { file: get('COMSPEC') || 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], verbatim: true };
    }
  }
  return null;
}

/** A word for bash, quoted. */
export function bashQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/**
 * Windows: stop a process and everything it started (taskkill /T /F); Windows has no process groups, and killing
 * only the shell leaves its commands running. `sync` waits for it (needed while the process exits).
 */
export function killTreeWindows(pid: number, sync = false): void {
  const args = ['/PID', String(pid), '/T', '/F'];
  try {
    if (sync) spawnSync('taskkill', args, { stdio: 'ignore', windowsHide: true, timeout: 5000 });
    else spawn('taskkill', args, { stdio: 'ignore', windowsHide: true }).on('error', () => { /* gone, or no taskkill */ });
  } catch { /* ignore */ }
}

/**
 * Windows: a Git Bash script that first records its own (MSYS) pid in `pidFile`, so that it can be stopped as a group.
 * Git Bash runs a command by fork and exec: the command's Windows parent is a forked bash that has exited, so
 * taskkill /T from the shell does not reach it; Git Bash's own `kill -- -PID` stops the whole group.
 */
export function msysGroupScript(script: string, pidFile: string): string {
  return `printf '%s' "$$" > ${bashQuote(pidFile.replace(/\\/g, '/'))} 2>/dev/null\n${script}`;
}

/** Windows: stop the Git Bash group whose pid msysGroupScript wrote to `pidFile` (nothing if it has not yet). */
export function killMsysGroup(shell: string, pidFile: string, sync = false): void {
  let group = '';
  try {
    group = readFileSync(pidFile, 'utf8').trim();
  } catch {
    return;
  }
  if (!/^\d+$/.test(group)) return;
  const args = ['-c', `kill -9 -- -${group} 2>/dev/null`];
  try {
    if (sync) spawnSync(shell, args, { stdio: 'ignore', windowsHide: true, timeout: 5000 });
    else spawn(shell, args, { stdio: 'ignore', windowsHide: true }).on('error', () => { /* ignore */ });
  } catch { /* ignore */ }
}

/**
 * Windows: stop what is left of a tree whose root has exited (taskkill /T no longer finds it from the root): the
 * processes that descend from `root` and were started since `since` (ms).
 */
export async function reapTreeWindows(root: number, since: number): Promise<number[]> {
  const left = descendants(await processTable(), root, since);
  for (const pid of left) killTreeWindows(pid);
  return left;
}
