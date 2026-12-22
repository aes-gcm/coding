import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, existsSync, unlinkSync, writeFileSync, mkdirSync, statSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { paths } from '../config/paths.js';
import type { Tool } from './types.js';
import { ok, fail } from './types.js';
import { stripAnsi } from '../tui/ansi.js';
import { userShell, bashQuote, msysToWindows, killTreeWindows, msysGroupScript, killMsysGroup } from '../util/shell.js';

export { userShell };

const isWindows = process.platform === 'win32';

function shellEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    PAGER: 'cat',
    GIT_PAGER: 'cat',
    GIT_TERMINAL_PROMPT: '0',
    CODING_AGENT: '1',
    ...extra,
  };
}

/** Keep the head and the tail of very long output; the full text is saved to a file. */
/**
 * A command's output, bounded: its start and its end, and a count of what was dropped in between. A command
 * can print hundreds of megabytes; kept whole in one string, that passes the engine's string limit and the
 * error takes the whole process down.
 */
export class OutputBuffer {
  private head = '';
  private tail = '';
  private droppedChars = 0;
  private decoder = new StringDecoder('utf8');
  constructor(
    private readonly headMax = 1024 * 1024,
    private readonly tailMax = 1024 * 1024,
  ) {}

  /** Add a chunk as it came from the pipe (a character split across two chunks is joined). */
  push(chunk: Buffer | string): void {
    let s = typeof chunk === 'string' ? chunk : this.decoder.write(chunk);
    if (!s) return;
    if (this.head.length < this.headMax) {
      const room = this.headMax - this.head.length;
      this.head += s.slice(0, room);
      s = s.slice(room);
      if (!s) return;
    }
    this.tail += s;
    // Trimmed in steps, not on every chunk: the tail may grow to twice its size in between.
    if (this.tail.length > this.tailMax * 2) this.trim();
  }

  private trim(): void {
    if (this.tail.length <= this.tailMax) return;
    const cut = this.tail.length - this.tailMax;
    this.droppedChars += cut;
    this.tail = this.tail.slice(cut);
  }

  /** Characters left out between the start and the end. */
  get dropped(): number {
    return this.droppedChars + Math.max(0, this.tail.length - this.tailMax);
  }

  /** The kept output, with a marker where the middle was dropped. */
  text(): string {
    this.trim();
    if (!this.droppedChars) return this.head + this.tail;
    return `${this.head}\n\n… [${formatChars(this.droppedChars)} of output dropped here: only the first and last ${formatChars(this.headMax)} are kept] …\n\n${this.tail}`;
  }

  /** The last `n` characters, for progress. */
  last(n: number): string {
    if (this.tail.length >= n) return this.tail.slice(-n);
    return (this.head.slice(-(n - this.tail.length)) + this.tail).slice(-n);
  }
}

function formatChars(n: number): string {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)}M characters`;
  if (n >= 1024) return `${Math.round(n / 1024)}K characters`;
  return `${n} characters`;
}

export function clipOutput(s: string, max: number): { text: string; clipped: boolean } {
  if (s.length <= max) return { text: s, clipped: false };
  const head = Math.floor(max * 0.4);
  const tail = max - head;
  const dropped = s.length - head - tail;
  return { text: `${s.slice(0, head)}\n\n… [${dropped} characters omitted] …\n\n${s.slice(-tail)}`, clipped: true };
}

/** Windows: each command's Git Bash, and the file where it wrote its own (MSYS) pid (see msysGroupScript). */
const msysOf = new WeakMap<ChildProcess, { shell: string; pidFile: string }>();
/** Windows: foreground commands still running (see ShellManager.killAll). */
const foregroundChildren = new Set<ChildProcess>();

function killTree(child: ChildProcess, signal: NodeJS.Signals = 'SIGTERM', sync = false): void {
  if (!child.pid) return;
  if (isWindows) {
    const m = msysOf.get(child);
    if (m) killMsysGroup(m.shell, m.pidFile, sync);
    // And by parent ids, for Windows programs the command started (they are not all in the group).
    if (child.exitCode === null && child.signalCode === null) killTreeWindows(child.pid, sync);
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch {
    try { child.kill(signal); } catch { /* already gone */ }
  }
}

export interface BackgroundShell {
  id: string;
  command: string;
  description?: string;
  child: ChildProcess;
  output: string;
  readOffset: number;
  exitCode: number | null;
  running: boolean;
  started: number;
  logFile: string;
}

const MAX_BG_BUFFER = 4 * 1024 * 1024;

class ShellManager {
  private shells = new Map<string, BackgroundShell>();
  private seq = 0;
  /** The currently running foreground command can be moved to the background (Ctrl+B). */
  foreground: { toBackground: () => void; command: string } | null = null;
  onChange?: () => void;

  list(): BackgroundShell[] {
    return [...this.shells.values()];
  }
  get(id: string): BackgroundShell | undefined {
    return this.shells.get(id);
  }
  runningCount(): number {
    return this.list().filter((s) => s.running).length;
  }

  adopt(child: ChildProcess, command: string, description: string | undefined, initial: string): BackgroundShell {
    const id = `bash_${++this.seq}`;
    mkdirSync(paths.tmp, { recursive: true });
    const sh: BackgroundShell = {
      id,
      command,
      description,
      child,
      output: initial,
      readOffset: 0,
      exitCode: null,
      running: true,
      started: Date.now(),
      logFile: join(paths.tmp, `${id}-${process.pid}.log`),
    };
    const decoder = new StringDecoder('utf8');
    const onData = (d: Buffer) => {
      try {
        // One huge chunk must not pass the limit either: only its end is kept.
        let s = stripAnsi(decoder.write(d));
        if (s.length > MAX_BG_BUFFER) s = s.slice(-MAX_BG_BUFFER / 2);
        sh.output += s;
        if (sh.output.length > MAX_BG_BUFFER) {
          const cut = sh.output.length - MAX_BG_BUFFER / 2;
          sh.output = sh.output.slice(cut);
          sh.readOffset = Math.max(0, sh.readOffset - cut);
        }
      } catch { /* the output is lost, the process is not */ }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.on('close', (code) => {
      sh.running = false;
      sh.exitCode = code;
      try { writeFileSync(sh.logFile, sh.output); } catch { /* ignore */ }
      this.onChange?.();
    });
    this.shells.set(id, sh);
    this.onChange?.();
    return sh;
  }

  kill(id: string): boolean {
    const sh = this.shells.get(id);
    if (!sh) return false;
    if (sh.running) {
      killTree(sh.child, 'SIGTERM');
      setTimeout(() => sh.running && killTree(sh.child, 'SIGKILL'), 2000).unref();
    }
    return true;
  }

  killAll(): void {
    for (const sh of this.shells.values()) if (sh.running) killTree(sh.child, 'SIGKILL', true);
    // Windows: also the command in the foreground. A session asked to stop (restart --now, close) exits in the
    // middle of it, and what Git Bash started is in no job and no group that would die with this process.
    if (isWindows) for (const child of foregroundChildren) killTree(child, 'SIGKILL', true);
  }
}

export const shells = new ShellManager();
process.once('exit', () => shells.killAll());

let cwdSeq = 0;

export const BashTool: Tool<{ command: string; description?: string; timeout?: number; run_in_background?: boolean }> = {
  name: 'Bash',
  kind: 'exec',
  readOnly: false,
  description:
    'Run a shell command and return its combined stdout/stderr and exit code. The working directory persists between calls (cd works); environment variables do not. ' +
    'Default timeout 2 minutes (max 10 minutes via timeout in ms). Very long output is truncated in the middle and saved to a file. ' +
    'Set run_in_background for servers, watchers and other long-running processes, then use BashOutput to read their output and KillShell to stop them. ' +
    'Prefer the Read, Edit, Write, Glob and Grep tools over cat, sed, find and grep for file work. Quote paths with spaces. ' +
    'Independent commands can be issued as parallel tool calls; chain dependent ones with &&.',
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string', description: 'The command to run' },
      description: { type: 'string', description: 'What the command does, in 5-10 words' },
      timeout: { type: 'number', description: 'Timeout in milliseconds (max 600000)' },
      run_in_background: { type: 'boolean', description: 'Run in the background and return immediately' },
    },
    required: ['command'],
  },
  title: (i) => `Bash(${String(i.command ?? '').split('\n')[0]})`,
  async run(input, { host, signal, progress }) {
    const command = String(input.command ?? '').trim();
    if (!command) return fail('command is required');
    const cfg = host.config.bash;
    let shell: string;
    try {
      shell = userShell(cfg.shell);
    } catch (e) {
      return fail((e as Error).message);
    }
    const cwd = existsSync(host.cwd) ? host.cwd : process.cwd();
    mkdirSync(paths.tmp, { recursive: true });
    const cwdFile = join(paths.tmp, `cwd-${process.pid}-${++cwdSeq}`);
    const pidFile = `${cwdFile}.pid`;
    // Run the command in a group, then record the final directory so `cd` carries over. Git Bash's $PWD is
    // /c/Users/…; `pwd -W` gives the Windows path, and the file's own path goes in with forward slashes.
    const wrapped = isWindows
      ? msysGroupScript(`${command}\n__coding_status=$?\n{ pwd -W || pwd; } > ${bashQuote(cwdFile.replace(/\\/g, '/'))} 2>/dev/null\nexit $__coding_status`, pidFile)
      : `${command}\n__coding_status=$?\nprintf '%s' "$PWD" > '${cwdFile}' 2>/dev/null\nexit $__coding_status`;
    const child = spawn(shell, ['-c', wrapped], {
      cwd,
      env: shellEnv(host.config.env),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: !isWindows,
      // Windows: a console of its own, hidden, like a session without a terminal on macOS: nothing the command
      // starts can read keys from or draw over the TUI's console, and no window flashes up.
      ...(isWindows ? { windowsHide: true } : {}),
    });
    if (isWindows) {
      msysOf.set(child, { shell, pidFile });
      child.once('close', () => rmSync(pidFile, { force: true }));
    }

    if (input.run_in_background) {
      const sh = shells.adopt(child, command, input.description, '');
      return ok(`Started background shell ${sh.id} (pid ${child.pid}).\nUse BashOutput with bash_id "${sh.id}" to read its output, KillShell to stop it.`, {
        summary: `Running in background as ${sh.id}`,
        display: { kind: 'output', text: '', background: true },
      });
    }

    if (isWindows) {
      foregroundChildren.add(child);
      child.once('close', () => foregroundChildren.delete(child));
    }
    const timeoutMs = Math.min(600_000, Math.max(1000, Number(input.timeout) || cfg.timeoutMs));
    const buf = new OutputBuffer();
    let lastProgress = 0;
    let timedOut = false;
    let movedToBackground: string | null = null;

    const onData = (d: Buffer) => {
      try {
        buf.push(d);
        const now = Date.now();
        if (now - lastProgress > 150) {
          lastProgress = now;
          progress(stripAnsi(buf.last(4000)));
        }
      } catch { /* the output is lost, the process is not */ }
    };
    child.stdout!.on('data', onData);
    child.stderr!.on('data', onData);

    const result = await new Promise<{ code: number | null; error?: string }>((resolveRun) => {
      let settled = false;
      const finish = (v: { code: number | null; error?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        shells.foreground = null;
        resolveRun(v);
      };
      const timer = setTimeout(() => {
        timedOut = true;
        killTree(child, 'SIGTERM');
        setTimeout(() => killTree(child, 'SIGKILL'), 2000).unref();
      }, timeoutMs);
      const onAbort = () => {
        killTree(child, 'SIGTERM');
        setTimeout(() => killTree(child, 'SIGKILL'), 1500).unref();
      };
      signal.addEventListener('abort', onAbort, { once: true });
      shells.foreground = {
        command,
        toBackground: () => {
          foregroundChildren.delete(child);
          child.stdout!.off('data', onData);
          child.stderr!.off('data', onData);
          const sh = shells.adopt(child, command, input.description, stripAnsi(buf.text()));
          movedToBackground = sh.id;
          finish({ code: null });
        },
      };
      child.on('error', (e) => finish({ code: null, error: e.message }));
      child.on('close', (code) => finish({ code }));
    });

    const out = buf.text();
    if (movedToBackground) {
      return ok(`Command was moved to the background by the user as ${movedToBackground}. Output so far:\n${clipOutput(stripAnsi(out), 4000).text}\nUse BashOutput to follow it.`, {
        summary: `Moved to background as ${movedToBackground}`,
        display: { kind: 'output', text: stripAnsi(out), background: true },
      });
    }

    // Persist cd.
    try {
      if (existsSync(cwdFile)) {
        const raw = readFileSync(cwdFile, 'utf8').trim();
        const dir = isWindows ? msysToWindows(raw) : raw;
        unlinkSync(cwdFile);
        if (dir && dir !== host.cwd && existsSync(dir) && statSync(dir).isDirectory()) host.cwd = dir;
      }
    } catch { /* ignore */ }

    // Windows programs end their lines with CRLF; the model gets LF, as from Unix tools.
    const clean = (isWindows ? stripAnsi(out).replace(/\r+\n/g, '\n') : stripAnsi(out)).replace(/\r(?!\n)/g, '\n');
    const { text: clipped, clipped: wasClipped } = clipOutput(clean, cfg.maxOutputChars);
    let note = '';
    if (wasClipped) {
      const file = join(paths.tmp, `bash-output-${Date.now()}.log`);
      try {
        writeFileSync(file, clean);
        note = buf.dropped
          ? `\n(The output was very long: its first and last ${formatChars(1024 * 1024)} are saved to ${file}; the middle was dropped)`
          : `\n(Full output saved to ${file})`;
      } catch { /* ignore */ }
    }
    if (signal.aborted) return fail(`${clipped}\n[Command interrupted by user]`, { display: { kind: 'output', text: clean, exitCode: null } });
    if (result.error) return fail(`Failed to run command: ${result.error}`);
    const code = result.code;
    const lines = clean ? clean.replace(/\n$/, '').split('\n').length : 0;
    const status = timedOut ? `Command timed out after ${Math.round(timeoutMs / 1000)}s` : code !== 0 ? `Exit code ${code}` : '';
    const body = (clipped.trim() ? clipped.replace(/\n+$/, '') : '(no output)') + (status ? `\n${status}` : '') + note;
    const display = { kind: 'output' as const, text: clean, exitCode: code };
    if (timedOut || code !== 0) return fail(body, { display, summary: status + (lines ? ` · ${lines} lines` : '') });
    return ok(body, { display, summary: lines ? `${lines} line${lines === 1 ? '' : 's'} of output` : '(no output)' });
  },
};

export const BashOutputTool: Tool<{ bash_id: string; filter?: string }> = {
  name: 'BashOutput',
  kind: 'read',
  readOnly: true,
  description: 'Read new output from a background shell started with run_in_background (only output produced since the last read). Optionally filter lines with a regex.',
  parameters: {
    type: 'object',
    properties: {
      bash_id: { type: 'string', description: 'Background shell id, e.g. bash_1' },
      filter: { type: 'string', description: 'Only return lines matching this regular expression' },
    },
    required: ['bash_id'],
  },
  title: (i) => `BashOutput(${i.bash_id})`,
  async run(input) {
    const sh = shells.get(String(input.bash_id));
    if (!sh) return fail(`No background shell ${input.bash_id}. Running: ${shells.list().map((s) => s.id).join(', ') || 'none'}`);
    let chunk = sh.output.slice(sh.readOffset);
    sh.readOffset = sh.output.length;
    if (isWindows) chunk = chunk.replace(/\r+\n/g, '\n');
    if (input.filter) {
      try {
        const re = new RegExp(input.filter);
        chunk = chunk.split('\n').filter((l) => re.test(l)).join('\n');
      } catch {
        return fail(`Invalid filter regex: ${input.filter}`);
      }
    }
    const status = sh.running ? 'running' : `exited with code ${sh.exitCode}`;
    const { text } = clipOutput(chunk, 30_000);
    return ok(`[${sh.id}: ${status}]\n${text || '(no new output)'}`, { summary: `${status}` });
  },
};

export const KillShellTool: Tool<{ shell_id: string }> = {
  name: 'KillShell',
  kind: 'exec',
  readOnly: false,
  description: 'Stop a background shell started with run_in_background.',
  parameters: { type: 'object', properties: { shell_id: { type: 'string', description: 'Background shell id, e.g. bash_1' } }, required: ['shell_id'] },
  title: (i) => `KillShell(${i.shell_id})`,
  async run(input) {
    return shells.kill(String(input.shell_id)) ? ok(`Stopped ${input.shell_id}`) : fail(`No background shell ${input.shell_id}`);
  },
};
