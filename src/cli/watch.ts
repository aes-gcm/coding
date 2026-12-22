// `coding watch [run]`: follow a sub-agent's activity in its own terminal window.
// The window only watches: no key in it stops the agent (Esc least of all, since Esc interrupts in the main
// window and a stray press there must not be the only way to leave this one). q closes the window.
// --window marks a window that coding opened for the viewer: quitting the viewer closes it too.
import { readFileSync, existsSync, statSync, openSync, readSync, closeSync, watch as fsWatch, type FSWatcher } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { listRuns, readRun, registerViewer, runFiles, unregisterViewer, type RunEvent, type RunMeta } from '../store/runs.js';
import { renderMarkdown } from '../tui/markdown.js';
import { theme, dim, bold, truncate, wrapText, formatDuration, formatTokens, setTheme, width as visibleWidth } from '../tui/ansi.js';
import { SYM } from '../tui/symbols.js';
import { loadConfig } from '../config/config.js';
import { closeOwnWindow } from '../agent/windows.js';

const SPIN = SYM.spinner;

function tilde(p: string): string {
  const h = homedir();
  return p.startsWith(h) ? '~' + p.slice(h.length) : p;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** This terminal's device (/dev/ttys012), so the main window can bring this one to the front. */
function ttyName(): string | undefined {
  // Windows has no terminal devices (and no `tty`); finding the window that way is macOS-only anyway.
  if (!process.stdin.isTTY || process.platform === 'win32') return undefined;
  try {
    const t = execFileSync('tty', { stdio: ['inherit', 'pipe', 'ignore'], encoding: 'utf8', timeout: 2000 }).trim();
    return t.startsWith('/dev/') ? t : undefined;
  } catch {
    return undefined;
  }
}

/** Shown when Esc is pressed while the agent works. */
export const WATCH_ONLY_HINT = 'This window only watches: nothing here stops the agent. q closes the window and the agent keeps working. To stop the agent, ask in the main chat.';

function resolveRun(arg: string | undefined): RunMeta | null {
  if (arg) {
    const exact = readRun(arg);
    if (exact) return exact;
    return listRuns({ limit: 500 }).find((r) => r.id.endsWith(arg) || r.id.startsWith(arg)) ?? null;
  }
  return listRuns({ activeOnly: true })[0] ?? null;
}

export async function watchCommand(args: string[]): Promise<number> {
  try {
    setTheme(loadConfig(process.cwd()).config.ui.theme);
  } catch { /* defaults */ }
  const ownWindow = args.includes('--window');
  const id = args.find((a) => !a.startsWith('--'));
  const run = resolveRun(id);
  if (!run) {
    const recent = listRuns({ limit: 10 });
    process.stdout.write(id ? `No agent run matches "${id}".\n` : 'No agents are running.\n');
    if (recent.length) {
      process.stdout.write('\nRecent runs:\n');
      for (const r of recent) process.stdout.write(`  ${r.id}  ${r.status.padEnd(9)} ${r.description}\n`);
      process.stdout.write('\nWatch one with: coding watch <id>\n');
    }
    return id ? 1 : 0;
  }
  return new Watcher(run, ownWindow).start();
}

class Watcher {
  private offset = 0;
  private rest = '';
  private tools = 0;
  private frame = 0;
  private statusShown = false;
  private watcher?: FSWatcher;
  private timers: NodeJS.Timeout[] = [];
  private done!: (code: number) => void;
  private finished = false;
  private width = process.stdout.columns || 100;
  private lastTool: string | null = null;
  private hinted = false;
  private registered = false;
  private tty?: string;

  constructor(
    private run: RunMeta,
    private ownWindow = false,
  ) {}

  /** What q does here: in a window coding opened it closes the window, elsewhere it just quits. */
  private get closes(): string {
    return this.ownWindow ? 'closes this window' : 'quits';
  }

  private out(s: string): void {
    process.stdout.write(s);
  }

  /** Print lines above the status line. */
  private print(lines: string[]): void {
    this.clearStatus();
    this.out(lines.map((l) => l + '\x1b[0m').join('\n') + '\n');
    this.drawStatus();
  }

  private clearStatus(): void {
    if (this.statusShown) this.out('\r\x1b[2K');
    this.statusShown = false;
  }

  private drawStatus(): void {
    if (this.finished || !process.stdout.isTTY) return;
    const el = formatDuration(Date.now() - this.run.started);
    const what = this.lastTool ? ` · ${this.lastTool}` : '';
    const hint = dim(` · q ${this.closes}`);
    const main = truncate(`${theme.running(SPIN[this.frame % SPIN.length]!)} ${theme.accent('Working…')} ${dim(`(${el} · ${this.tools} tool use${this.tools === 1 ? '' : 's'}${what})`)}`, Math.max(10, this.width - 1 - visibleWidth(hint)));
    this.out(main + hint);
    this.statusShown = true;
  }

  start(): Promise<number> {
    const r = this.run;
    const title = `agent · ${r.description}`;
    if (process.stdout.isTTY) this.out(`\x1b]0;${title.replace(/[\x00-\x1f]/g, '')}\x07\x1b[?25l`);
    const w = this.width;
    const head = [
      `${theme.accent(SYM.bullet)} ${bold(r.description)}`,
      dim(`  ${r.type} agent · ${r.model} · ${tilde(r.cwd)} · ${r.id}`),
      '',
      ...r.prompt.split('\n').slice(0, 12).flatMap((l) => wrapText(l, w - 4)).map((l) => '  ' + dim(l)),
      ...(r.prompt.split('\n').length > 12 ? ['  ' + dim('…')] : []),
      theme.border('─'.repeat(Math.max(10, w))),
    ];
    this.print(head);
    if (process.stdout.isTTY) {
      this.tty = ttyName();
      registerViewer(r.id, { pid: process.pid, tty: this.tty, started: Date.now() });
      this.registered = true;
      // Closing the window sends SIGHUP: leave no stale registration behind.
      for (const sig of ['SIGHUP', 'SIGTERM'] as const) {
        process.once(sig, () => {
          this.unregister();
          process.exit(0);
        });
      }
    }
    if (process.stdin.isTTY) {
      process.stdin.setRawMode(true);
      process.stdin.resume();
      process.stdin.on('data', (d: Buffer) => this.key(d.toString('utf8')));
    }
    process.stdout.on('resize', () => {
      this.width = process.stdout.columns || this.width;
    });
    return new Promise<number>((resolve) => {
      this.done = resolve;
      this.read();
      const files = runFiles(r.id);
      const attach = () => {
        if (this.watcher || !existsSync(files.log)) return;
        try {
          this.watcher = fsWatch(files.log, () => this.read());
        } catch { /* polling covers it */ }
      };
      attach();
      this.timers.push(setInterval(() => {
        attach();
        this.read();
        this.checkParent();
      }, 300));
      this.timers.push(setInterval(() => {
        this.frame++;
        if (!this.finished) {
          this.clearStatus();
          this.drawStatus();
        }
      }, 120));
    });
  }

  /** q (or Ctrl+C) closes the window. Esc only explains, while the agent works; after it, Esc and Enter close too. */
  key(s: string): void {
    // One chunk can carry several keys (typed fast, pasted, or "q" plus Return); arrows and other escape
    // sequences are not Esc.
    const keys = s.replace(/\x1b(?:\[[0-9;?<>=]*[ -/]*[@-~]|O[@-~])/g, '');
    if (/[qQ\x03]/.test(keys)) return this.exit(0);
    if (this.finished && /[\x1b\r\n ]/.test(keys)) return this.exit(0);
    if (keys.includes('\x1b') && !this.hinted) {
      this.hinted = true;
      this.print(['', ...wrapText(WATCH_ONLY_HINT, this.width - 4).map((l) => '  ' + theme.warning(l))]);
    }
  }

  private unregister(): void {
    if (!this.registered) return;
    this.registered = false;
    unregisterViewer(this.run.id, process.pid);
  }

  private read(): void {
    const { log } = runFiles(this.run.id);
    let size = 0;
    try {
      size = statSync(log).size;
    } catch {
      return;
    }
    if (size <= this.offset) return;
    const fd = openSync(log, 'r');
    try {
      const buf = Buffer.alloc(size - this.offset);
      readSync(fd, buf, 0, buf.length, this.offset);
      this.offset = size;
      const text = this.rest + buf.toString('utf8');
      const lines = text.split('\n');
      this.rest = lines.pop() ?? '';
      for (const l of lines) {
        if (!l.trim()) continue;
        try {
          this.event(JSON.parse(l) as RunEvent & { ts: number });
        } catch { /* torn line */ }
      }
    } finally {
      closeSync(fd);
    }
  }

  private event(ev: RunEvent & { ts: number }): void {
    const w = this.width;
    switch (ev.t) {
      case 'note':
        this.print([dim(`  · ${ev.text}`)]);
        break;
      case 'thinking':
        this.print(wrapText(ev.text, w - 4).slice(0, 8).map((l) => '  ' + theme.faint(l)));
        break;
      case 'text': {
        const md = renderMarkdown(ev.text.trim(), w - 2);
        this.print(['', ...md.map((l, i) => (i === 0 ? `${theme.text(SYM.bullet)} ${l}` : `  ${l}`))]);
        break;
      }
      case 'tool':
        this.tools++;
        this.lastTool = ev.title;
        this.print(['', `${theme.accent(SYM.bullet)} ${bold(truncate(ev.title, w - 2))}`]);
        break;
      case 'tool_result': {
        const mark = ev.isError ? theme.error : theme.muted;
        const lines = [`  ⎿  ${mark(truncate(ev.summary || (ev.isError ? 'Error' : 'Done'), w - 6))}`];
        const out = (ev.output ?? '').split('\n').filter((l) => l.trim());
        const preview = out.slice(0, 6);
        for (const l of preview) lines.push(`     ${dim(truncate(l, w - 6))}`);
        if (out.length > preview.length) lines.push(`     ${dim(`… +${out.length - preview.length} lines`)}`);
        this.print(lines);
        this.lastTool = null;
        break;
      }
      case 'status':
        if (ev.status !== 'running') this.finish(ev.status, ev.result);
        break;
    }
  }

  private checkParent(): void {
    if (this.finished) return;
    const m = readRun(this.run.id);
    if (m && m.status !== 'running') {
      this.read();
      if (!this.finished) this.finish(m.status, m.result);
      return;
    }
    if (!alive(this.run.pid)) this.finish('error', 'The session that started this agent has exited.');
  }

  private finish(status: RunMeta['status'], result?: string): void {
    if (this.finished) return;
    const meta = readRun(this.run.id) ?? this.run;
    const u = meta.usage;
    const tokens = u ? u.input + u.cacheRead + u.cacheWrite + u.output : 0;
    const took = formatDuration((meta.finished ?? Date.now()) - meta.started);
    const stats = `${took} · ${this.tools} tool use${this.tools === 1 ? '' : 's'}${tokens ? ` · ${formatTokens(tokens)} tokens` : ''}`;
    const head =
      status === 'done' ? `${theme.success('✓')} Done ${dim(`(${stats})`)}` : status === 'cancelled' ? `${theme.warning('■')} Stopped ${dim(`(${stats})`)}` : `${theme.error('✗')} Failed ${dim(`(${stats})`)}`;
    const lines = ['', theme.border('─'.repeat(Math.max(10, this.width))), head];
    if (result && status !== 'done') lines.push(...wrapText(result, this.width - 2).slice(0, 20).map((l) => '  ' + l));
    lines.push('', dim(this.ownWindow ? 'Press q, enter or esc to close this window.' : 'Press q, enter or esc to quit.'));
    this.print(lines);
    this.clearStatus();
    this.finished = true;
    if (!process.stdin.isTTY) this.exit(status === 'done' ? 0 : 1);
  }

  private exit(code: number): void {
    this.unregister();
    for (const t of this.timers) clearInterval(t);
    this.watcher?.close();
    this.clearStatus();
    if (process.stdout.isTTY) this.out('\x1b[?25h');
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    if (this.ownWindow) closeOwnWindow(this.tty);
    this.done(code);
  }
}

export function readRunLog(id: string): string {
  try {
    return readFileSync(runFiles(id).log, 'utf8');
  } catch {
    return '';
  }
}
