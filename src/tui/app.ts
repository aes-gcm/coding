// The interactive app: wires the session to the renderer, the prompt editor, modals and key bindings.
import { spawn, spawnSync } from 'node:child_process';
import { writeFileSync, readFileSync, existsSync, statSync, rmSync, mkdirSync } from 'node:fs';
import { join, extname, sep } from 'node:path';
import { homedir } from 'node:os';
import { Terminal, type Key, type InputEvent } from './terminal.js';
import { Renderer, type Frame } from './renderer.js';
import { Editor } from './editor.js';
import { renderItem, renderAssistant, type Item, type RenderOpts, type UserSource } from './views.js';
import { renderLogo } from './logo.js';
import { theme, dim, truncate, wrapText, width as strWidth, pad, formatTokens, formatCost, formatDuration, setTheme, stripAnsi } from './ansi.js';
import { editKey, type Modal } from './widgets.js';
import { permissionModal, QuestionModal, planModal } from './prompts.js';
import { FileIndex } from './files.js';
import { readClipboardImage, clipboardImageFiles } from './clipboard.js';
import { pastedImageFiles, imageFromFile } from './image-files.js';
import { Transcript } from './transcript.js';
import { Session, SessionError, type SessionEvent, type SessionOptions } from '../agent/session.js';
import type { PermissionAnswer, PermissionRequest } from '../agent/agent.js';
import type { PlanDecision, Question } from '../tools/types.js';
import { loadConfig, takeMigrationNotice, holdToTalk, type Config, type PermissionMode } from '../config/config.js';
import { listModelRefs, hasPrice, effortChoices, modelTitle } from '../config/models.js';
import { emptyUsage, type Effort, type Message, type Usage, type ToolCallPart, type ToolResultPart } from '../core/types.js';
import { readHistory } from '../store/history.js';
import { shells } from '../tools/bash.js';
import { focusWatchWindow, launcher, openWatchWindow } from '../agent/windows.js';
import { keepUpToDate } from '../update/installed.js';
import { liveViewer, type RunMeta } from '../store/runs.js';
import { builtinCommands, findCommand, runCommand, type Command } from './commands.js';
import { McpManager } from '../mcp/manager.js';
import { startVoice, prewarmVoice, type VoiceSession } from '../voice/index.js';
import { voiceTerms } from '../voice/terms.js';
import { paths } from '../config/paths.js';
import { buildUserMessage } from '../agent/input.js';
import { userShell } from '../tools/bash.js';
import { setupWizard } from './setup.js';
import { SYM, KEYS } from './symbols.js';

export interface AppOptions {
  version: string;
  cwd: string;
  resume?: string;
  continueLast?: boolean;
  fork?: boolean;
  model?: string;
  /** Title for the new chat (coding --name). */
  name?: string;
  effort?: Effort;
  mode?: PermissionMode;
  prompt?: string;
  systemPrompt?: string;
  appendSystemPrompt?: string;
}

interface Popup {
  kind: 'slash' | 'file';
  items: Array<{ label: string; value: string; description?: string }>;
  index: number;
  start: number;
}

const SPIN = SYM.spinner;
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);
const WINDOWS = process.platform === 'win32';

export class App {
  term = new Terminal();
  r: Renderer;
  session: Session | null = null;
  editor = new Editor();
  history: Item[] = [];
  live: Item[] = [];
  private modals: Modal[] = [];
  private popup: Popup | null = null;
  private transcript: Transcript | null = null;
  busy = false;
  private phase = 'Thinking';
  private turnStart = 0;
  private outChars = 0;
  private turnUsage: Usage = emptyUsage();
  private frameNo = 0;
  private spin?: NodeJS.Timeout;
  private escAt = 0;
  private ctrlCAt = 0;
  private flashMsg: { text: string; until: number; level?: 'info' | 'warn' | 'error' } | null = null;
  private showTodos = false;
  private thinking: Extract<Item, { kind: 'thinking' }> | null = null;
  private assistant: Extract<Item, { kind: 'assistant' }> | null = null;
  private tools = new Map<string, Extract<Item, { kind: 'tool' }>>();
  bg = new Map<string, { description: string; started: number; activity: string; opened: boolean }>();
  /** When each agent's window was last opened (a new window takes a moment to register itself). */
  private opened = new Map<string, number>();
  /** The last agent that finished, for "no agents are running" messages. */
  private lastRun: RunMeta | null = null;
  files: FileIndex;
  commands: Command[] = builtinCommands();
  private exiting = false;
  private voice: { session: VoiceSession | null; text: string; level: number; state: string; lastSpace: number; runStart: number; spaces: number; releaseTimer?: NodeJS.Timeout } = {
    session: null, text: '', level: 0, state: '', lastSpace: 0, runStart: -1, spaces: 0,
  };
  private resizeTimer?: NodeJS.Timeout;

  constructor(public opts: AppOptions) {
    this.r = new Renderer(this.term);
    this.r.frame = () => this.frame();
    this.r.history = (w) => this.historyLines(w);
    this.files = new FileIndex(opts.cwd);
  }

  get config(): Config {
    return this.session?.config ?? loadConfig(this.opts.cwd).config;
  }

  // ---- lifecycle -------------------------------------------------------------------

  /** A newer version that is installed, and starts next. */
  private updated = '';

  async start(): Promise<void> {
    const cfg = loadConfig(this.opts.cwd).config;
    setTheme(cfg.ui.theme);
    if (cfg.voice.enabled) prewarmVoice();
    this.editor.pasteCollapseChars = cfg.ui.pasteCollapseChars;
    this.term.start();
    this.term.onInput((e) => this.onInput(e));
    this.term.onResizeEvent(() => {
      clearTimeout(this.resizeTimer);
      this.resizeTimer = setTimeout(() => {
        if (this.transcript) this.transcript.draw();
        else if (this.r.widthChanged()) {
          for (const it of this.live) if (it.kind === 'assistant') it.committed = 0;
          this.r.reflow();
        } else this.r.draw();
      }, 60);
    });
    process.on('SIGINT', () => this.onKey({ name: 'c', ctrl: true, alt: false, shift: false, sequence: '\x03' }));
    process.on('SIGCONT', () => {
      this.term.resume();
      this.r.reflow();
    });

    if (listModelRefs(cfg).length === 0 && !this.opts.model) {
      this.history.push({ kind: 'logo', lines: (w) => renderLogo({ version: this.opts.version, model: 'no model yet', effort: '—', mode: 'setup', cwd: tilde(this.opts.cwd) }, w) });
      this.r.reflow();
      const ok = await setupWizard(this);
      if (!ok) return this.exit(0);
    }
    await this.openSession({ resume: this.opts.resume, continueLast: this.opts.continueLast, fork: this.opts.fork, name: this.opts.name });
    for (const line of takeMigrationNotice()) this.notice(line, 'success');
    keepUpToDate({
      enabled: () => this.config.autoUpdate !== false,
      ready: (v) => {
        this.updated = v;
        this.r.schedule();
      },
    });
    if (this.opts.prompt && this.session) {
      this.editor.setText(this.opts.prompt);
      this.submit();
    }
  }

  private sessionOptions(extra: Partial<SessionOptions>): SessionOptions {
    return {
      cwd: process.cwd(),
      model: this.opts.model,
      effort: this.opts.effort,
      mode: this.opts.mode,
      systemPrompt: this.opts.systemPrompt,
      appendSystemPrompt: this.opts.appendSystemPrompt,
      mcpFactory: (config, cwd) => new McpManager(config.mcpServers, { cwd, onChange: () => this.r.schedule(), clientName: 'coding', clientVersion: this.opts.version }),
      ui: {
        onEvent: (e) => this.onSessionEvent(e),
        requestPermission: (req, signal) => this.requestPermission(req, signal),
        ask: (qs, signal) => this.askQuestions(qs, signal),
        approvePlan: (plan, signal) => this.approvePlan(plan, signal),
      },
      ...extra,
    };
  }

  /** Open (or switch to) a chat. Resuming a chat from another directory moves there. */
  async openSession(extra: Partial<SessionOptions> = {}): Promise<boolean> {
    const prev = this.session;
    let s: Session;
    try {
      s = await Session.create(this.sessionOptions(extra));
    } catch (e) {
      if (!prev) {
        this.history.push({ kind: 'logo', lines: (w) => renderLogo({ version: this.opts.version, model: '—', effort: '—', mode: '—', cwd: tilde(process.cwd()) }, w) });
        this.history.push({ kind: 'notice', level: 'error', text: (e as Error).message });
        this.r.reflow();
        if (e instanceof SessionError && /model/i.test((e as Error).message)) {
          const ok = await setupWizard(this);
          if (ok) return this.openSession(extra);
        }
        this.exit(1);
        return false;
      }
      this.notice((e as Error).message, 'error');
      return false;
    }
    if (prev) await prev.close();
    this.session = s;
    this.opts.model = undefined;
    this.opts.effort = undefined;
    this.opts.mode = undefined;
    this.files.setCwd(s.cwd);
    void this.files.refresh();
    this.loadHistory();
    this.rebuildHistory();
    this.setTitle(s.meta.title);
    this.r.reflow();
    if (s.notices.length) for (const n of s.notices) this.notice(n, 'warn');
    if (prev && prev.cwd !== s.cwd) this.notice(`Switched to ${tilde(s.cwd)}`, 'info');
    return true;
  }

  private loadHistory(): void {
    const cwd = this.session?.cwd ?? this.opts.cwd;
    const local = readHistory({ cwd, limit: 300 });
    const global = readHistory({ limit: 300 }).filter((h) => h.cwd !== cwd);
    const all = [...local, ...global];
    this.editor.history = all.map((h) => h.text);
    this.editor.historyPastes = all.map((h) => h.pastes);
  }

  /** Rebuild display items from the chat (after open, rewind or new chat). */
  rebuildHistory(): void {
    const s = this.session!;
    this.live = [];
    this.tools.clear();
    this.thinking = null;
    this.assistant = null;
    this.history = [{ kind: 'logo', lines: (w) => this.logoLines(w) }];
    this.history.push(...messagesToItems(s, s.display));
    for (const c of s.compactions) void c;
  }

  private logoLines(w: number): string[] {
    const s = this.session;
    if (!s) return [];
    return renderLogo(
      {
        version: this.opts.version,
        model: modelTitle(s.model),
        effort: effortChoices(s.model).length ? s.effort : '',
        mode: modeLabel(s.mode),
        cwd: tilde(s.cwd),
        tip: s.display.length ? undefined : `/help for commands · ${KEYS.mode} to switch mode · @ to mention files · ctrl+o for details`,
      },
      w,
    );
  }

  exit(code = 0): void {
    if (this.exiting) return;
    this.exiting = true;
    this.voice.session?.cancel();
    const s = this.session;
    this.transcript?.close();
    this.r.clearLive();
    this.r.close();
    if (s && s.meta.prompts > 0) {
      const u = s.usage();
      const total = u.input + u.cacheRead + u.cacheWrite + u.output;
      const lines = [
        '',
        `${theme.muted('Chat saved:')} ${s.meta.title} ${dim(`(${s.meta.id})`)}`,
        total ? dim(`Total: input ${formatTokens(u.input)} · cached ${formatTokens(u.cacheRead)} · output ${formatTokens(u.output)}${hasPrice(s.model) ? ` · ${formatCost(u.cost)}` : ''} · ${formatDuration(s.meta.workMs)} of work`) : '',
        dim(`Resume with: coding -r ${s.meta.id.slice(-8)}`),
        '',
      ].filter((l) => l !== undefined);
      this.term.write(lines.join('\r\n') + '\r\n');
    }
    this.term.stop();
    void (s?.close() ?? Promise.resolve()).finally(() => process.exit(code));
    setTimeout(() => process.exit(code), 1500).unref();
  }

  /** The same chat on the version that is current now, in this window. */
  restart(): void {
    const s = this.session;
    if (this.exiting || !s) return;
    if (this.busy) return this.flash('It is working: press esc first, or restart when it is done', 3000, 'warn');
    const cli = launcher();
    if (!cli) return this.flash('The coding command was not found', 3000, 'error');
    this.exiting = true;
    this.voice.session?.cancel();
    this.transcript?.close();
    this.r.clearLive();
    this.r.close();
    this.term.stop();
    // A chat without a message is not on the disk; its settings are.
    const args = [...cli.slice(1), ...(s.meta.prompts > 0 ? ['--resume', s.meta.id] : [])];
    const env = { ...process.env, CODING_ADDRESS: s.live?.record.name ?? '' };
    void Promise.race([s.close(), new Promise((r) => setTimeout(r, 1500))]).finally(() => {
      // Where the system can, the new one takes the place of this process; otherwise this one only waits for it.
      const replace = (process as { execve?: (file: string, args: string[], env: NodeJS.ProcessEnv) => void }).execve;
      if (replace && process.platform !== 'win32') {
        try {
          replace.call(process, cli[0]!, [cli[0]!, ...args], env);
        } catch { /* below */ }
      }
      const child = spawn(cli[0]!, args, { stdio: 'inherit', cwd: s.cwd, env });
      for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.removeAllListeners(sig).on(sig, () => void (sig !== 'SIGINT' && child.kill(sig)));
      child.on('error', () => process.exit(1));
      child.on('exit', (code) => process.exit(code ?? 0));
    });
  }

  // ---- output helpers -----------------------------------------------------------------

  notice(text: string, level: 'info' | 'warn' | 'error' | 'success' = 'info'): void {
    this.pushItem({ kind: 'notice', level, text });
  }

  /** Print lines into the transcript; long lines wrap (re-flowed on resize). Pass a function to lay out per width. */
  print(lines: string[] | ((width: number) => string[])): void {
    const f = typeof lines === 'function' ? lines : ((copy) => () => copy)([...lines]);
    this.pushItem({
      kind: 'logo',
      lines: (w) =>
        f(w).flatMap((l) => {
          if (strWidth(l) <= w) return [l];
          const indent = /^ */.exec(stripAnsi(l))![0].length;
          const pad = ' '.repeat(Math.min(indent, Math.floor(w / 3)));
          return wrapText(l.replace(/^((?:\x1b\[[0-9;]*m)*) +/, '$1'), Math.max(10, w - pad.length)).map((x) => pad + x);
        }),
    });
  }

  flash(text: string, ms = 2500, level?: 'info' | 'warn' | 'error'): void {
    this.flashMsg = { text, until: Date.now() + ms, level };
    this.r.schedule();
    setTimeout(() => this.r.schedule(), ms + 20).unref();
  }

  pushItem(it: Item): void {
    this.live.push(it);
    this.flush();
  }

  private renderOpts(expanded: boolean): RenderOpts {
    const cfg = this.config;
    return { expanded, previewLines: cfg.ui.previewLines, frame: this.frameNo, showThinking: cfg.ui.showThinking };
  }

  private isFinal(it: Item): boolean {
    if (it.kind === 'thinking') return it.done;
    if (it.kind === 'assistant') return it.done;
    if (it.kind === 'tool') return it.status === 'done' || it.status === 'error';
    return true;
  }

  /** Move finished items from the live region into the scrollback, in order. */
  flush(): void {
    const w = this.r.width;
    while (this.live.length) {
      const it = this.live[0]!;
      if (it.kind === 'assistant') {
        const { lines, stable } = renderAssistant(it, w);
        if (!it.done) {
          if (stable > it.committed) {
            this.r.commit(lines.slice(it.committed, stable));
            it.committed = stable;
          }
          break;
        }
        this.r.commit(lines.slice(it.committed));
        it.committed = 0;
        this.live.shift();
        this.history.push(it);
        continue;
      }
      if (!this.isFinal(it)) break;
      this.r.commit(renderItem(it, w, this.renderOpts(false)));
      this.live.shift();
      this.history.push(it);
    }
    this.r.schedule();
  }

  private historyLines(w: number): string[] {
    const out: string[] = [];
    const o = this.renderOpts(false);
    const items = this.history.length > 400 ? [this.history[0]!, ...this.history.slice(-399)] : this.history;
    for (const it of items) out.push(...renderItem(it, w, o));
    return out;
  }

  /** All items with full detail (ctrl+o). */
  transcriptLines(w: number): { lines: string[]; prompts: number[] } {
    const o = this.renderOpts(true);
    const lines: string[] = [];
    const prompts: number[] = [];
    for (const it of [...this.history, ...this.live]) {
      if (it.kind === 'user') prompts.push(lines.length + 1);
      if (it.kind === 'assistant') lines.push(...renderAssistant({ ...it, done: true }, w).lines);
      else lines.push(...renderItem(it, w, o));
    }
    return { lines, prompts };
  }

  setTitle(title: string): void {
    if (process.env.TERM_PROGRAM === 'vscode' && !process.env.CODING_SET_TITLE) return;
    this.term.write(`\x1b]0;${title.replace(/[\x00-\x1f]/g, '')} · coding\x07`);
  }

  // ---- session events ------------------------------------------------------------------

  private onSessionEvent(e: SessionEvent): void {
    const s = this.session;
    switch (e.type) {
      case 'busy':
        this.setBusy(e.busy);
        break;
      case 'user':
        this.closeStreams();
        this.pushItem({ kind: 'user', text: userText(e.message), source: e.source as UserSource });
        break;
      case 'request_start':
        this.phase = 'Thinking';
        break;
      case 'thinking_start':
        if (!this.thinking) {
          this.thinking = { kind: 'thinking', text: '', done: false, started: Date.now() };
          this.live.push(this.thinking);
        }
        break;
      case 'thinking_delta':
        if (!this.thinking) {
          this.thinking = { kind: 'thinking', text: '', done: false, started: Date.now() };
          this.live.push(this.thinking);
        }
        this.thinking.text += e.text;
        this.outChars += e.text.length;
        this.phase = 'Thinking';
        break;
      case 'text_delta':
        this.endThinking();
        if (!this.assistant) {
          this.assistant = { kind: 'assistant', text: '', done: false, committed: 0 };
          this.live.push(this.assistant);
        }
        this.assistant.text += e.text;
        this.outChars += e.text.length;
        this.phase = 'Responding';
        this.flush();
        return;
      case 'tool_input': {
        this.endThinking();
        let it = this.tools.get(e.id);
        if (!it) {
          it = { kind: 'tool', id: e.id, name: e.name, title: e.name, input: {}, status: 'streaming', started: Date.now() };
          this.tools.set(e.id, it);
          this.live.push(it);
        }
        it.bytes = e.bytes;
        this.outChars += 0;
        this.phase = e.name === 'Write' || e.name === 'Edit' ? 'Writing' : 'Preparing';
        break;
      }
      case 'server_tool':
        this.endThinking();
        this.live.push({ kind: 'server', text: e.summary });
        break;
      case 'assistant': {
        this.endThinking();
        const text = e.message.parts.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join('');
        if (this.assistant) {
          this.assistant.text = text || this.assistant.text;
          this.assistant.done = true;
          this.assistant = null;
        } else if (text.trim()) {
          // Text arrived without deltas (non-streaming provider path).
          const idx = this.live.findIndex((x) => x.kind === 'tool' && x.status === 'streaming');
          const item: Item = { kind: 'assistant', text, done: true, committed: 0 };
          if (idx >= 0) this.live.splice(idx, 0, item);
          else this.live.push(item);
        }
        break;
      }
      case 'tool_start': {
        let it = this.tools.get(e.call.id);
        if (!it) {
          it = { kind: 'tool', id: e.call.id, name: e.call.name, title: e.title, input: e.call.input, status: 'running', started: Date.now() };
          this.tools.set(e.call.id, it);
          this.live.push(it);
        }
        it.title = e.title;
        it.input = e.call.input;
        it.status = 'running';
        it.started = Date.now();
        this.phase = 'Running';
        break;
      }
      case 'tool_progress': {
        const it = this.tools.get(e.id);
        if (it) it.progress = e.text;
        break;
      }
      case 'subagent': {
        const it = this.tools.get(e.callId);
        if (it && !e.background) it.sub = { runId: e.run.id, activity: e.activity, toolCalls: e.run.toolCalls, tokens: e.tokens, background: false, status: e.run.status };
        if (e.phase === 'end') {
          this.bg.delete(e.run.id);
          this.lastRun = e.run;
        } else this.bg.set(e.run.id, { description: e.run.description, started: e.run.started, activity: e.activity[e.activity.length - 1] ?? '', opened: this.opened.has(e.run.id) });
        if (e.phase === 'start' && this.config.watch.autoOpen) this.openAgentWindows([e.run.id]);
        break;
      }
      case 'tool_end': {
        let it = this.tools.get(e.call.id);
        if (!it) {
          it = { kind: 'tool', id: e.call.id, name: e.call.name, title: e.title, input: e.call.input, status: 'running', started: Date.now() - e.ms };
          this.live.push(it);
        }
        it.title = e.title;
        it.status = e.result.isError ? 'error' : 'done';
        it.result = e.result;
        it.ms = e.ms;
        it.progress = undefined;
        this.tools.delete(e.call.id);
        this.flush();
        return;
      }
      case 'usage':
        this.turnUsage = e.turn;
        break;
      case 'retry':
        this.phase = `Retrying in ${Math.round(e.delayMs / 1000)}s (attempt ${e.attempt})`;
        this.flash(truncate(e.error, 200), Math.max(2500, e.delayMs), 'warn');
        break;
      case 'compact':
        if (e.phase === 'start') this.phase = 'Compacting conversation';
        else if (e.phase === 'done') {
          const what = e.kind === 'truncate' ? 'Trimmed older messages to fit the context limit' : e.auto ? 'Conversation compacted automatically' : 'Conversation compacted';
          const nums = e.before ? ` (${formatTokens(e.before)} → ${formatTokens(e.after ?? 0)} tokens)` : '';
          this.pushItem({ kind: 'compact', summary: `${what}${nums} · ctrl+o for history` });
        } else this.notice(`Compaction failed: ${e.error}`, 'error');
        break;
      case 'notice':
        this.pushItem({ kind: 'notice', level: e.level, text: e.text });
        break;
      case 'turn_end': {
        this.endThinking();
        this.closeStreams();
        for (const it of this.live) if (it.kind === 'tool' && it.status !== 'done' && it.status !== 'error') it.status = 'error';
        this.tools.clear();
        this.flush();
        const u = e.usage;
        if (u.input + u.cacheRead + u.cacheWrite + u.output > 0 || e.interrupted) {
          this.pushItem({ kind: 'turn', ms: e.ms, usage: u, interrupted: e.interrupted, priced: !!s && hasPrice(s.model) });
        }
        if (e.ms > 30_000) this.notify(e.error ? 'Turn failed' : 'Done');
        if (e.interrupted && s) {
          const q = s.agent.unqueue();
          if (q.length) {
            const cur = this.editor.text;
            this.editor.setText([...q, cur].filter(Boolean).join('\n'));
          }
        }
        break;
      }
      case 'title':
        this.setTitle(e.title);
        break;
      case 'agent_delivered':
        this.bg.delete(e.run.id);
        break;
      case 'mode':
      case 'model':
      case 'todos':
      case 'mail':
        break;
    }
    this.r.schedule();
  }

  private endThinking(): void {
    if (this.thinking) {
      this.thinking.done = true;
      this.thinking.ms = Date.now() - this.thinking.started;
      this.thinking = null;
    }
  }

  private closeStreams(): void {
    this.endThinking();
    if (this.assistant) {
      this.assistant.done = true;
      this.assistant = null;
    }
  }

  private setBusy(b: boolean): void {
    this.busy = b;
    if (b) {
      this.turnStart = Date.now();
      this.outChars = 0;
      this.turnUsage = emptyUsage();
      this.phase = 'Thinking';
      if (!this.spin) {
        this.spin = setInterval(() => {
          this.frameNo++;
          this.r.schedule();
        }, 120);
      }
    } else if (this.spin) {
      clearInterval(this.spin);
      this.spin = undefined;
    }
    this.r.schedule();
  }

  private notify(text: string): void {
    const mode = this.config.notifications;
    if (mode === 'off') return;
    if (mode === 'auto' && !['iTerm.app', 'ghostty', 'WezTerm'].includes(process.env.TERM_PROGRAM ?? '') && !process.env.KITTY_WINDOW_ID) {
      this.term.write('\x07');
      return;
    }
    this.term.write(`\x1b]9;coding: ${text}\x07`);
  }

  // ---- UI callbacks from the session -------------------------------------------------------

  openModal(m: Modal): void {
    this.modals.push(m);
    this.popup = null;
    this.r.schedule();
  }

  closeModal(m: Modal): void {
    this.modals = this.modals.filter((x) => x !== m);
    this.r.schedule();
  }

  get modal(): Modal | undefined {
    return this.modals[this.modals.length - 1];
  }

  private requestPermission(req: PermissionRequest, signal: AbortSignal): Promise<PermissionAnswer> {
    return new Promise((resolve) => {
      let m: Modal;
      const done = (a: PermissionAnswer) => {
        signal.removeEventListener('abort', onAbort);
        this.closeModal(m);
        resolve(a);
      };
      const onAbort = () => done({ action: 'deny' });
      m = permissionModal(req, this.r.width, done);
      signal.addEventListener('abort', onAbort, { once: true });
      this.notify('Permission needed');
      this.openModal(m);
    });
  }

  private askQuestions(qs: Question[], signal: AbortSignal): Promise<Record<string, string> | null> {
    return new Promise((resolve) => {
      let m: Modal;
      const done = (a: Record<string, string> | null) => {
        signal.removeEventListener('abort', onAbort);
        this.closeModal(m);
        resolve(a);
      };
      const onAbort = () => done(null);
      m = new QuestionModal(qs, done);
      signal.addEventListener('abort', onAbort, { once: true });
      this.notify('Question');
      this.openModal(m);
    });
  }

  private approvePlan(plan: string, signal: AbortSignal): Promise<PlanDecision> {
    this.pushItem({ kind: 'assistant', text: `**Plan**\n\n${plan}`, done: true, committed: 0 });
    return new Promise((resolve) => {
      let m: Modal;
      const done = (choice: number, feedback?: string) => {
        signal.removeEventListener('abort', onAbort);
        this.closeModal(m);
        if (choice === 0) resolve({ approved: true, mode: 'auto' });
        else if (choice === 1) resolve({ approved: true, mode: 'ask' });
        else resolve({ approved: false, feedback });
      };
      const onAbort = () => done(2);
      m = planModal(done);
      signal.addEventListener('abort', onAbort, { once: true });
      this.notify('Plan ready');
      this.openModal(m);
    });
  }

  // ---- frame ---------------------------------------------------------------------------

  private frame(): Frame {
    const w = this.r.width;
    const h = this.r.height;
    const lines: string[] = [];
    const o = this.renderOpts(false);
    for (const it of this.live) {
      if (it.kind === 'assistant') lines.push(...renderAssistant(it, w).lines.slice(it.committed));
      else lines.push(...renderItem(it, w, o));
    }
    const s = this.session;
    if (this.busy) {
      lines.push('');
      lines.push(this.spinnerLine(w));
    }
    if (s) {
      for (const q of s.agent.queued()) lines.push(truncate(`  ${dim('↳ queued:')} ${q.replace(/\s+/g, ' ')}`, w));
    }
    if (this.showTodos && s?.todos.length) {
      lines.push('');
      for (const t of s.todos) {
        const box = t.status === 'completed' ? theme.muted('☒') : t.status === 'in_progress' ? theme.accent(SYM.doing) : dim('☐');
        lines.push(truncate(`  ${box} ${t.status === 'completed' ? dim(t.content) : t.content}`, w));
      }
    }
    if (this.voice.session) {
      const bar = '▁▂▃▄▅▆▇█'[Math.min(7, Math.floor(this.voice.level * 8))]!;
      const head =
        this.voice.state === 'finalizing' ? `${theme.running('◌')} finishing…` : this.voice.state === 'starting' ? `${theme.running('◌')} ${dim('starting the microphone…')}` : `${theme.error('●')} listening ${theme.accent(bar)}`;
      lines.push('');
      lines.push(truncate(`  ${head} ${dim(this.voice.text || ((WINDOWS ? holdToTalk(this.config.voice) : this.config.voice.mode === 'hold') ? 'release to stop' : 'press again to stop'))}`, w));
    }
    lines.push('');
    let cursor: Frame['cursor'];
    const modal = this.modal;
    if (modal) {
      const v = modal.render(w, h);
      const base = lines.length;
      lines.push(...v.lines);
      if (v.cursor) cursor = { row: base + v.cursor.row, col: v.cursor.col };
      if (!modal.showEditor) return { lines, cursor };
    }
    const bash = this.editor.text.startsWith('!');
    lines.push(bash ? theme.accent2('─'.repeat(w)) : theme.border('─'.repeat(w)));
    const prefix = bash ? theme.accent2('! ') : theme.muted('> ');
    const shown = bash ? this.editor : this.editor;
    const lay = shown.layout(w, prefix, '  ');
    if (bash) lay.lines[0] = theme.accent2('! ') + lay.lines[0]!.slice(prefix.length + 1);
    const base = lines.length;
    lines.push(...lay.lines);
    if (!modal) cursor = { row: base + lay.cursor.row, col: lay.cursor.col };
    lines.push(bash ? theme.accent2('─'.repeat(w)) : theme.border('─'.repeat(w)));
    if (this.popup && !modal) lines.push(...this.popupLines(w));
    else lines.push(...this.footerLines(w));
    return { lines, cursor };
  }

  private spinnerLine(w: number): string {
    const glyph = theme.running(SPIN[this.frameNo % SPIN.length]!);
    const s = this.session;
    const todo = s?.todos.find((t) => t.status === 'in_progress');
    const phase = this.phase.startsWith('Retrying') || this.phase.startsWith('Compacting') ? this.phase : todo?.activeForm ?? this.phase;
    const secs = formatDuration(Date.now() - this.turnStart);
    const tokens = Math.max(this.turnUsage.output, Math.round(this.outChars / 4));
    const meta = [secs, tokens ? `↓ ${formatTokens(tokens)} tokens` : '', 'esc to interrupt'].filter(Boolean).join(' · ');
    return truncate(`${glyph} ${theme.accent(phase + '…')} ${dim(`(${meta})`)}`, w);
  }

  private footerLines(w: number): string[] {
    const s = this.session;
    const out: string[] = [];
    let left: string;
    const now = Date.now();
    if (this.flashMsg && this.flashMsg.until > now) {
      const st = this.flashMsg.level === 'error' ? theme.error : this.flashMsg.level === 'warn' ? theme.warning : theme.muted;
      left = '  ' + st(this.flashMsg.text);
    } else if (s) {
      left = `  ${modeBadge(s.mode)} ${dim(`· ${KEYS.mode}`)}`;
    } else left = '';
    let right = '';
    if (s) {
      const ctx = s.agent.contextTokens();
      const limit = s.agent.contextLimit();
      const pct = Math.min(999, Math.round((ctx / limit) * 100));
      const ctxStr = pct >= 80 ? theme.warning(`ctx ${pct}%`) : dim(`ctx ${pct}%`);
      const spent = s.usage().cost;
      const cost = hasPrice(s.model) && spent > 0 ? dim(` · ${formatCost(spent)}`) : '';
      const eff = effortChoices(s.model).length ? `${dim(s.effort)} ${dim('·')} ` : '';
      right = `${dim(modelTitle(s.model))} ${dim('·')} ${eff}${ctxStr}${cost}  `;
    }
    const lw = strWidth(left);
    const rw = strWidth(right);
    if (lw + rw + 2 <= w) out.push(left + ' '.repeat(w - lw - rw) + right);
    else {
      out.push(truncate(left, w));
      if (right) out.push(' '.repeat(Math.max(0, w - rw)) + right);
    }
    const extra: string[] = [];
    if (this.bg.size) extra.push(theme.accent2(`${this.bg.size} agent${this.bg.size === 1 ? '' : 's'} running`) + dim(' · ctrl+x to open windows'));
    const sh = shells.runningCount();
    if (sh) extra.push(dim(`${sh} background shell${sh === 1 ? '' : 's'}`));
    if (s && s.subagents.running.size && !this.bg.size) extra.push(dim(`${s.subagents.running.size} agent${s.subagents.running.size === 1 ? '' : 's'} working · ctrl+x to watch`));
    const more = extra.length ? '  ' + extra.join(dim(' · ')) : '';
    const news = this.updated ? `${dim('Updated to')} ${this.updated} ${dim('· /restart to apply')}  ` : '';
    const room = w - strWidth(more) - strWidth(news);
    if (more && room < 2) out.push(truncate(more, w));
    if (news) out.push((more && room >= 2 ? more : '') + ' '.repeat(Math.max(0, more && room >= 2 ? room : w - strWidth(news))) + truncate(news, w));
    else if (more && room >= 2) out.push(more);
    return out;
  }

  private popupLines(w: number): string[] {
    const p = this.popup!;
    const max = 8;
    const start = Math.max(0, Math.min(p.index - Math.floor(max / 2), p.items.length - max));
    const view = p.items.slice(start, start + max);
    const labelW = Math.min(Math.max(...view.map((i) => strWidth(i.label))) + 2, Math.floor(w * 0.5));
    return view.map((it, i) => {
      const sel = start + i === p.index;
      const label = pad(truncate(it.label, labelW), labelW);
      const desc = it.description ? dim(truncate(it.description, Math.max(0, w - labelW - 4))) : '';
      return truncate(`  ${sel ? theme.selected(label) : theme.muted(label)}${desc}`, w);
    });
  }

  // ---- input -----------------------------------------------------------------------------

  private onInput(e: InputEvent): void {
    if (this.transcript) {
      if (e.type === 'key') this.transcript.key(e.key);
      return;
    }
    if (e.type === 'paste') return this.onPaste(e.text);
    if (WINDOWS) this.trackTyped(e.key);
    this.onKey(e.key);
  }

  private burst = { start: 0, at: 0, timer: undefined as NodeJS.Timeout | undefined };

  /**
   * The Windows console drops the bracketed paste marks, so a pasted or dropped path arrives as typed characters, all
   * at once. When such a burst ends and is the path of an image, the image takes its place.
   */
  private trackTyped(k: Key): void {
    clearTimeout(this.burst.timer);
    if (this.modal || !k.text || k.ctrl || k.alt) {
      this.burst.at = 0;
      return;
    }
    const now = Date.now();
    if (now - this.burst.at > 25) this.burst.start = this.editor.cursor;
    this.burst.at = now;
    this.burst.timer = setTimeout(() => {
      const end = this.editor.cursor;
      let { start } = this.burst;
      while (start < end && this.editor.text[start] === ' ') start++;
      this.burst.at = 0;
      if (this.modal || end - start < 7) return;
      const files = pastedImageFiles(this.editor.text.slice(start, end));
      if (!files.length) return;
      const text = this.editor.text.slice(start, end);
      this.editor.replaceRange(start, end, '');
      if (!this.insertImageFiles(files)) this.editor.insert(text);
      this.r.schedule();
    }, 60);
  }

  /** Attach image files as [Image #n]; false if there are none or one cannot be read. */
  private insertImageFiles(files: string[]): boolean {
    if (!files.length) return false;
    try {
      const images = files.map(imageFromFile);
      images.forEach((img, i) => {
        if (i) this.editor.insert(' ');
        this.editor.insertImage(img);
      });
    } catch {
      return false;
    }
    this.updatePopup();
    this.r.schedule();
    return true;
  }

  private onPaste(text: string): void {
    const m = this.modal;
    if (m) {
      m.paste?.(text);
      this.r.schedule();
      return;
    }
    if (WINDOWS && this.insertImageFiles(pastedImageFiles(text))) return;
    // A dragged-in image file pastes as its path: attach the image instead.
    const p = text.trim().replace(/^['"]|['"]$/g, '').replace(/\\ /g, ' ');
    if (!p.includes('\n') && IMAGE_EXT.has(extname(p).toLowerCase())) {
      const abs = p.startsWith('~') ? join(homedir(), p.slice(1)) : p;
      try {
        if (existsSync(abs) && statSync(abs).isFile()) {
          const img = buildUserMessage({ text: `@${abs}`, display: '', images: [] }, '/', new Map()).parts.find((x) => x.type === 'image');
          if (img && img.type === 'image') {
            this.editor.insertImage({ ...img, name: abs });
            this.r.schedule();
            return;
          }
        }
      } catch { /* fall back to text */ }
    }
    this.editor.insertPaste(text);
    this.updatePopup();
    this.r.schedule();
  }

  onKey(k: Key): void {
    if (this.handleVoiceKey(k)) return;
    const m = this.modal;
    if (m) {
      m.key(k);
      this.r.schedule();
      return;
    }
    if (this.globalKey(k)) {
      this.r.schedule();
      return;
    }
    if (this.popup && this.popupKey(k)) {
      this.r.schedule();
      return;
    }
    this.editorKey(k);
    this.updatePopup();
    this.r.schedule();
  }

  private globalKey(k: Key): boolean {
    const s = this.session;
    if (k.ctrl && k.name === 'c') {
      if (this.busy && s) {
        this.interruptTurn();
        return true;
      }
      if (this.editor.text) {
        this.editor.clear();
        this.popup = null;
        return true;
      }
      if (Date.now() - this.ctrlCAt < 2000) {
        this.exit(0);
        return true;
      }
      this.ctrlCAt = Date.now();
      this.flash('Press Ctrl+C again to exit', 2000);
      return true;
    }
    if (k.ctrl && k.name === 'd' && !this.editor.text) {
      this.exit(0);
      return true;
    }
    if (k.name === 'escape' && !k.ctrl && !k.alt) {
      if (this.popup) {
        this.popup = null;
        return true;
      }
      if (this.voice.session) {
        this.voice.session.cancel();
        this.voice.session = null;
        return true;
      }
      if (this.busy && s) {
        this.interruptTurn();
        this.escAt = 0;
        return true;
      }
      const now = Date.now();
      if (now - this.escAt < 600) {
        this.escAt = 0;
        if (this.editor.text) {
          this.editor.clear();
          this.flash('Input cleared (↑ to restore)', 1500);
        } else void import('./pickers.js').then((p) => p.pickRewind(this));
        return true;
      }
      this.escAt = now;
      this.flash(this.editor.text ? 'Esc again to clear' : 'Esc again to rewind', 600);
      return true;
    }
    // The Windows console cannot tell Shift+Tab from Tab: Alt+M cycles there (Alt+P picks the model).
    if ((k.name === 'tab' && k.shift) || (WINDOWS && k.alt && !k.ctrl && k.name === 'm')) {
      if (s) {
        const mode = s.cycleMode();
        this.flash(`${modeBadge(mode)} ${dim(modeHelp(mode))}`, 2500);
      }
      return true;
    }
    if (k.ctrl && k.name === 'o') {
      this.openTranscript();
      return true;
    }
    if (k.ctrl && k.name === 't') {
      this.showTodos = !this.showTodos;
      if (this.showTodos && !s?.todos.length) this.flash('No todos yet', 1500);
      return true;
    }
    if (k.ctrl && k.name === 'l') {
      this.r.clearScreen(true);
      return true;
    }
    if (k.ctrl && k.name === 'x') {
      this.openAgentWindows();
      return true;
    }
    if (k.ctrl && k.name === 'b') {
      if (shells.foreground) {
        shells.foreground.toBackground();
        this.flash('Moved the running command to the background', 2000);
      } else this.flash('No running command to background', 1500);
      return true;
    }
    // Windows Terminal pastes text on Ctrl+V itself, so an image comes in with Alt+V there.
    if ((k.ctrl && k.name === 'v') || (WINDOWS && k.alt && !k.ctrl && k.name === 'v')) {
      const img = readClipboardImage();
      if (img) this.editor.insertImage(img);
      else if (!WINDOWS || !this.insertImageFiles(clipboardImageFiles())) this.flash('No image in the clipboard', 1500);
      return true;
    }
    if (k.ctrl && k.name === 'g') {
      this.externalEditor();
      return true;
    }
    if (k.ctrl && k.name === 'r') {
      void import('./pickers.js').then((p) => p.pickHistory(this));
      return true;
    }
    if ((k.alt && k.name === 'p') || (k.alt && k.name === 'm')) {
      void import('./pickers.js').then((p) => p.pickModel(this));
      return true;
    }
    if (k.alt && k.name === 't') {
      const cfg = this.config;
      cfg.ui.showThinking = !cfg.ui.showThinking;
      this.flash(`Thinking ${cfg.ui.showThinking ? 'shown' : 'hidden'}`, 1500);
      return true;
    }
    return false;
  }

  private editorKey(k: Key): void {
    const e = this.editor;
    if (k.name === 'enter' && (k.shift || k.alt)) {
      e.insert('\n');
      return;
    }
    if (k.ctrl && k.name === 'j') {
      e.insert('\n');
      return;
    }
    if (k.name === 'enter') {
      if (e.text.slice(0, e.cursor).endsWith('\\')) {
        e.backspace();
        e.insert('\n');
        return;
      }
      this.submit();
      return;
    }
    if (k.name === 'up' && !k.ctrl && !k.alt) {
      if (e.up()) return;
      const s = this.session;
      if (s && !e.text) {
        const q = s.agent.unqueue();
        if (q.length) {
          e.setText(q.join('\n'));
          return;
        }
      }
      e.historyPrev();
      return;
    }
    if (k.name === 'down' && !k.ctrl && !k.alt) {
      if (e.down()) return;
      e.historyNext();
      return;
    }
    if (k.ctrl && k.name === 'p') {
      e.historyPrev();
      return;
    }
    if (k.ctrl && k.name === 'n') {
      e.historyNext();
      return;
    }
    editKey(e, k);
  }

  // ---- completion popup -----------------------------------------------------------------

  private updatePopup(): void {
    const e = this.editor;
    const text = e.text;
    if (text.startsWith('/') && !text.slice(0, e.cursor).includes(' ') && !text.includes('\n')) {
      const q = text.slice(1, e.cursor);
      const items = this.commandMatches(q);
      if (!items.length) {
        this.popup = null;
        return;
      }
      const prev = this.popup?.kind === 'slash' ? this.popup.items[this.popup.index]?.value : undefined;
      const idx = Math.max(0, items.findIndex((i) => i.value === prev));
      this.popup = { kind: 'slash', items, index: idx, start: 0 };
      return;
    }
    const tok = e.currentToken();
    if (tok.text.startsWith('@') && tok.text.length >= 1) {
      void this.files.refresh().then(() => this.r.schedule());
      const items = this.files.search(tok.text.slice(1), 10).map((p) => ({ label: p, value: p }));
      if (!items.length) {
        this.popup = null;
        return;
      }
      this.popup = { kind: 'file', items, index: 0, start: tok.start };
      return;
    }
    this.popup = null;
  }

  commandMatches(q: string): Array<{ label: string; value: string; description?: string }> {
    const s = this.session;
    const all: Array<{ name: string; description: string; aliases?: string[]; args?: string }> = [
      ...this.commands.filter((c) => !c.hidden),
      ...(s?.commands ?? []).map((c) => ({ name: c.name, description: `${c.description}${c.source.includes('user') ? ' (user)' : ' (project)'}`, args: c.argumentHint })),
    ];
    const ql = q.toLowerCase();
    const scored = all
      .map((c) => {
        const names = [c.name, ...(c.aliases ?? [])];
        let best = -Infinity;
        for (const n of names) {
          if (n.startsWith(ql)) best = Math.max(best, 1000 - n.length);
          else if (n.includes(ql)) best = Math.max(best, 500 - n.indexOf(ql));
        }
        if (best === -Infinity && ql.length > 1 && c.description.toLowerCase().includes(ql)) best = 100;
        return { c, best };
      })
      .filter((x) => x.best > -Infinity || !ql);
    if (ql) scored.sort((a, b) => b.best - a.best);
    return scored.map(({ c }) => ({ label: `/${c.name}${c.args ? ' ' + dim(c.args) : ''}`, value: c.name, description: c.description }));
  }

  private popupKey(k: Key): boolean {
    const p = this.popup!;
    if (k.name === 'up' || (k.ctrl && k.name === 'p')) {
      p.index = (p.index - 1 + p.items.length) % p.items.length;
      return true;
    }
    if (k.name === 'down' || (k.ctrl && k.name === 'n')) {
      p.index = (p.index + 1) % p.items.length;
      return true;
    }
    const item = p.items[p.index];
    if (!item) return false;
    if (k.name === 'tab' || (k.name === 'enter' && !k.shift && !k.alt)) {
      if (p.kind === 'slash') {
        if (k.name === 'enter') {
          this.editor.setText(`/${item.value}`);
          this.popup = null;
          this.submit();
          return true;
        }
        this.editor.setText(`/${item.value} `);
        this.popup = null;
        return true;
      }
      const tok = this.editor.currentToken();
      const val = item.value.includes(' ') ? `@"${item.value}"` : `@${item.value}`;
      this.editor.replaceRange(tok.start, this.editor.cursor, val + (item.value.endsWith('/') ? '' : ' '));
      this.updatePopup();
      if (!item.value.endsWith('/')) this.popup = null;
      return true;
    }
    return false;
  }

  // ---- submit -----------------------------------------------------------------------------

  submit(): void {
    const e = this.editor;
    const raw = e.text;
    if (!raw.trim()) return;
    this.popup = null;
    const s = this.session;
    if (raw.startsWith('/') && !raw.startsWith('//')) {
      const m = /^\/(\S+)\s*([\s\S]*)$/.exec(raw.trim());
      if (m && (findCommand(this.commands, m[1]!) || s?.commands.some((c) => c.name === m[1]))) {
        e.clear();
        void runCommand(this, m[1]!, m[2] ?? '').catch((err) => this.notice(String((err as Error).message ?? err), 'error'));
        return;
      }
      if (m && !raw.includes(' ', 1) && raw.length < 30) {
        this.flash(`Unknown command /${m[1]} — type / to see commands`, 2500, 'warn');
        return;
      }
    }
    if (!s) return;
    if (raw.startsWith('!')) {
      const cmd = raw.slice(1).trim();
      e.clear();
      if (cmd) this.runShell(cmd);
      return;
    }
    const x = e.expand();
    e.clear();
    e.resetAttachments();
    e.history.unshift(x.display);
    e.historyPastes.unshift(Object.keys(x.pastes).length ? x.pastes : undefined);
    const input = { text: x.text, display: x.display, images: x.images, pastes: x.pastes };
    if (this.busy) {
      s.queue(input);
      this.flash('Queued: it will be sent after the current step (↑ to edit)', 2500);
      return;
    }
    void s.submit(input).catch((err) => this.notice(String((err as Error).message ?? err), 'error'));
  }

  /** `!command`: run in the user's shell; the output goes into the conversation context. */
  private runShell(cmd: string): void {
    const s = this.session!;
    const item: Extract<Item, { kind: 'bash' }> = { kind: 'bash', command: cmd, output: '', code: null };
    let shell: string;
    try {
      shell = userShell(this.config.bash.shell);
    } catch (e) {
      this.notice((e as Error).message, 'error');
      return;
    }
    const r = spawnSync(shell, ['-c', cmd], { cwd: s.cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: this.config.bash.timeoutMs, env: { ...process.env, PAGER: 'cat', GIT_PAGER: 'cat' }, ...(process.platform === 'win32' ? { windowsHide: true } : {}) });
    item.output = stripAnsi(`${r.stdout ?? ''}${r.stderr ?? ''}`);
    item.code = r.status;
    this.pushItem(item);
    const out = item.output.length > 30_000 ? item.output.slice(0, 12_000) + '\n…\n' + item.output.slice(-12_000) : item.output;
    s.agent.inject(`<bash-input>${cmd}</bash-input>\n<bash-output exit-code="${r.status}">\n${out}\n</bash-output>`, 'system');
  }

  private externalEditor(): void {
    mkdirSync(paths.tmp, { recursive: true });
    const file = join(paths.tmp, `prompt-${process.pid}.md`);
    writeFileSync(file, this.editor.text);
    this.r.clearLive();
    this.term.suspend();
    runEditor(file);
    this.term.resume();
    try {
      const t = readFileSync(file, 'utf8').replace(/\n$/, '');
      this.editor.setText(t);
      rmSync(file, { force: true });
    } catch { /* keep text */ }
    this.r.reflow();
  }

  /** Edit a file in $EDITOR (the TUI is suspended meanwhile). */
  openInEditor(file: string, after?: () => void): void {
    this.r.clearLive();
    this.term.suspend();
    runEditor(file);
    this.term.resume();
    this.r.reflow();
    after?.();
  }

  /** Run an interactive command in the real terminal (installers, permission prompts). */
  runInTerminal(cmd: string, args: string[], opts: { env?: NodeJS.ProcessEnv } = {}): number | null {
    this.r.clearLive();
    this.term.suspend();
    this.term.write('\r\n');
    const r = spawnSync(cmd, args, { stdio: 'inherit', env: { ...process.env, ...opts.env } });
    this.term.resume();
    this.r.reflow();
    return r.status;
  }

  modalStack(): Modal[] {
    return [...this.modals];
  }

  private openTranscript(): void {
    this.transcript = new Transcript(this, () => {
      this.transcript = null;
      this.r.exitAlt();
    });
    this.r.enterAlt();
    this.transcript.draw();
  }

  /** Redraw the transcript viewer if it is open (called on updates). */
  refreshTranscript(): void {
    this.transcript?.draw();
  }

  /** Esc / Ctrl+C while the model works: stop the main agent's turn. Sub-agents keep working. */
  private interruptTurn(): void {
    const s = this.session;
    if (!s) return;
    s.interrupt();
    const n = s.subagents.running.size;
    if (n) this.flash(`Stopped the main model · ${n} agent${n === 1 ? ' keeps' : 's keep'} working · ctrl+x to watch · to stop ${n === 1 ? 'it' : 'them'}, ask here`, 5000);
  }

  /**
   * Ctrl+X: a window for every running agent. An agent whose window is open gets it brought to the front
   * (Terminal.app, iTerm2); one whose window was closed gets a new one.
   */
  openAgentWindows(ids?: string[]): void {
    const s = this.session;
    if (!s) return;
    const runs = s.subagents.list().filter((r) => !ids || ids.includes(r.id));
    if (!runs.length) {
      const last = this.lastRun;
      const what = last ? ({ done: 'finished', cancelled: 'was stopped', error: 'failed', running: 'is running' } as const)[last.status] : '';
      const ago = last?.finished ? ` ${formatDuration(Date.now() - last.finished)} ago` : '';
      this.flash(last ? `No agents are running · "${last.description}" ${what}${ago} · /agents for details` : 'No agents are running · past runs: /agents', 4000);
      return;
    }
    let opened = 0;
    let shown = 0;
    let how = '';
    const now = Date.now();
    for (const run of runs) {
      const viewer = liveViewer(run.id);
      if (viewer) {
        if (focusWatchWindow(viewer.tty, this.config.watch.terminal)) shown++;
        continue;
      }
      // Opened a moment ago and not registered yet: the window is still starting.
      if (!ids && now - (this.opened.get(run.id) ?? 0) < 5000) continue;
      const r = openWatchWindow(run.id, run.description, s.cwd, this.config.watch.terminal);
      how = r.how;
      if (r.ok) {
        opened++;
        this.opened.set(run.id, now);
      }
    }
    if (opened) this.flash(`Opened ${opened} agent window${opened === 1 ? '' : 's'} (${how})`, 2500);
    else if (how) this.flash(`Could not open a window: ${how}`, 3000, 'warn');
    else this.flash(shown ? `Agent window${shown === 1 ? '' : 's'} brought to the front` : 'Agent windows are already open', 2500);
  }

  // ---- voice ---------------------------------------------------------------------------------

  private handleVoiceKey(k: Key): boolean {
    const v = this.config.voice;
    if (!v.enabled || this.modal || !this.session) return false;
    const isSpace = k.name === 'space' && !k.ctrl && !k.alt;
    if (holdToTalk(v)) {
      if (!isSpace) {
        this.voice.runStart = -1;
        this.voice.spaces = 0;
        return false;
      }
      const now = Date.now();
      if (this.voice.session) {
        const repeat = now - this.voice.lastSpace < 100;
        this.voice.lastSpace = now;
        // Released, and the transcript is on its way: a tap types a space again.
        if (WINDOWS && this.voice.state === 'finalizing') return repeat;
        return true;
      }
      // Holding space produces key-repeat events ~30-80 ms apart; typed spaces are slower and irregular.
      const gap = now - this.voice.lastSpace;
      const fast = gap < 100;
      this.voice.lastSpace = now;
      if (!fast) {
        this.voice.runStart = this.editor.cursor;
        this.voice.spaces = 0;
        return false;
      }
      // Spaces in the same instant are pasted text (the Windows console does not mark a paste), not key repeat.
      if (WINDOWS && gap < 5) return false;
      this.voice.spaces++;
      if (this.voice.spaces >= 3) {
        // Held: remove the spaces key repeat typed, then listen.
        const start = this.voice.runStart;
        if (start >= 0 && start <= this.editor.cursor && /^ *$/.test(this.editor.text.slice(start, this.editor.cursor))) {
          this.editor.replaceRange(start, this.editor.cursor, '');
        }
        this.voice.runStart = -1;
        this.voice.spaces = 0;
        this.startVoice(true);
        return true;
      }
      return false;
    }
    const combo = `${k.ctrl ? 'ctrl+' : ''}${k.alt ? 'alt+' : ''}${k.shift ? 'shift+' : ''}${k.name}`;
    if (combo === v.key) {
      if (this.voice.session) void this.stopVoice();
      else this.startVoice(false);
      return true;
    }
    return false;
  }

  private startVoice(hold: boolean): void {
    const v = this.config.voice;
    try {
      const vs = startVoice({ ...v, terms: voiceTerms(this.config) });
      this.voice.session = vs;
      this.voice.text = '';
      this.voice.state = 'starting';
      vs.on('text', (t) => {
        this.voice.text = t;
        this.r.schedule();
      });
      vs.on('level', (l) => {
        this.voice.level = l;
        this.r.schedule();
      });
      vs.on('state', (st) => {
        this.voice.state = st;
        this.r.schedule();
      });
      vs.on('error', (err) => {
        this.flash(`Voice: ${err.message}`, 5000, 'error');
        this.voice.session = null;
      });
      if (hold) {
        clearInterval(this.voice.releaseTimer);
        this.voice.lastSpace = Date.now();
        this.voice.releaseTimer = setInterval(() => {
          // Key repeat stopped: the key was released.
          if (Date.now() - this.voice.lastSpace > 260) {
            clearInterval(this.voice.releaseTimer);
            void this.stopVoice();
          }
        }, 50);
      }
    } catch (e) {
      this.flash(`Voice: ${(e as Error).message}`, 5000, 'error');
    }
    this.r.schedule();
  }

  private async stopVoice(): Promise<void> {
    const vs = this.voice.session;
    if (!vs) return;
    this.voice.state = 'finalizing';
    this.r.schedule();
    const text = (await vs.stop()).trim();
    this.voice.session = null;
    this.voice.text = '';
    if (text) {
      const before = this.editor.text.slice(0, this.editor.cursor);
      this.editor.insert((before && !/\s$/.test(before) ? ' ' : '') + text, true);
    }
    this.r.schedule();
  }
}

// ---- helpers ----------------------------------------------------------------------------------

/**
 * Run $VISUAL / $EDITOR on a file and wait for it. The variable may hold arguments ("code --wait"), so a shell runs
 * it: sh elsewhere, cmd on Windows (whose default editor is Notepad).
 */
function runEditor(file: string): void {
  if (process.platform === 'win32') {
    const ed = process.env.VISUAL || process.env.EDITOR || 'notepad';
    // cmd /s /c "…" takes the line between the outer quotes as it is.
    spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${ed} "${file}""`], { stdio: 'inherit', windowsVerbatimArguments: true });
    return;
  }
  const ed = process.env.VISUAL || process.env.EDITOR || 'vi';
  spawnSync(process.env.SHELL || '/bin/sh', ['-c', `${ed} "$1"`, 'editor', file], { stdio: 'inherit' });
}

export function tilde(p: string): string {
  const h = homedir();
  return p === h ? '~' : p.startsWith(h + sep) ? '~' + p.slice(h.length) : p;
}

export function modeLabel(m: PermissionMode): string {
  return m === 'auto' ? 'auto mode' : m === 'ask' ? 'ask mode' : m === 'plan' ? 'plan mode' : 'edits mode';
}

export function modeBadge(m: PermissionMode): string {
  switch (m) {
    case 'auto':
      return theme.accent2('⏵⏵ auto');
    case 'ask':
      return theme.warning('◆ ask');
    case 'plan':
      return theme.info(`${SYM.pause} plan mode`);
    case 'edits':
      return theme.accent('✎ edits');
  }
}

export function modeHelp(m: PermissionMode): string {
  switch (m) {
    case 'auto':
      return 'acts without asking';
    case 'ask':
      return 'asks before changing files or running commands';
    case 'plan':
      return 'read-only: researches and proposes a plan';
    case 'edits':
      return 'edits files freely, asks before commands';
  }
}

function userText(m: Message): string {
  if (m.display) return m.display;
  return m.parts.filter((p) => p.type === 'text' && !p.synthetic).map((p) => (p as { text: string }).text).join('\n');
}

/** Rebuild display items from stored messages (resume). */
export function messagesToItems(s: Session, msgs: Message[]): Item[] {
  const items: Item[] = [];
  const results = new Map<string, ToolResultPart>();
  for (const m of msgs) for (const p of m.parts) if (p.type === 'tool_result') results.set(p.callId, p);
  const tools = s.tools();
  for (const m of msgs) {
    if (m.role === 'user') {
      if (m.compactSummary) {
        items.push({ kind: 'compact', summary: 'Conversation compacted · ctrl+o for history' });
        continue;
      }
      const t = userText(m);
      if (!t.trim()) continue;
      if (t.startsWith('[Request interrupted')) continue;
      items.push({ kind: 'user', text: t, source: 'prompt' });
      continue;
    }
    for (const p of m.parts) {
      if (p.type === 'thinking' && p.text.trim()) items.push({ kind: 'thinking', text: p.text, done: true, started: m.ts });
      else if (p.type === 'text' && p.text.trim()) items.push({ kind: 'assistant', text: p.text, done: true, committed: 0 });
      else if (p.type === 'tool_call') {
        const call = p as ToolCallPart;
        const tool = tools.find((t) => t.name === call.name);
        let title = call.name;
        try {
          if (tool) title = tool.title(call.input as never, { cwd: s.cwd } as never);
        } catch { /* keep name */ }
        const r = results.get(call.id);
        items.push({
          kind: 'tool',
          id: call.id,
          name: call.name,
          title,
          input: call.input,
          status: r?.isError ? 'error' : 'done',
          started: m.ts,
          result: r ? { content: r.content, isError: r.isError, summary: r.summary, display: r.display as never } : { content: [], summary: 'No result' },
        });
      }
    }
    if (m.usage && m.usage.output) void 0;
  }
  return items;
}
