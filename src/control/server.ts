// The session's side of the control channel: shows the conversation to connected clients as it happens and
// takes their requests. It lives inside the coding process, so a client sees and does exactly what the
// terminal does; nothing here may ever slow the session down or break it.
import { createServer, type Server, type Socket } from 'node:net';
import { chmodSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import type { Session, SessionEvent } from '../agent/session.js';
import { PERMISSION_MODES, rememberChoice, type PermissionMode } from '../config/config.js';
import { effortChoices, hasPrice, listModelRefs, modelTitle, providerLabel, resolveModel } from '../config/models.js';
import { describeProxy } from '../net/http.js';
import { chatAsMarkdown, fileNameFor } from '../agent/tasks.js';
import { listRuns } from '../store/runs.js';
import { shells } from '../tools/bash.js';
import { paths } from '../config/paths.js';
import { EFFORTS, type Effort, type ImagePart } from '../core/types.js';
import { newId } from '../util/fsx.js';
import { newEndpoint, removeEndpoint, saveEndpoint, sweepEndpoints, type Endpoint } from './endpoint.js';
import { readLines, sendLine } from './lines.js';
import { MAX_LINE, PROTOCOL, SNAPSHOT_ITEMS, type Method, type Requests, type SessionInfo, type SessionState, type Snapshot, type WireImage } from './protocol.js';
import { ViewLog } from './view.js';

/** Changes are collected for this long: smooth to read, and few messages. */
const FLUSH_MS = 80;
const HELLO_MS = 5000;
/** A client this far behind is dropped; it connects again and gets a fresh snapshot. */
const MAX_BACKLOG = 48 * 1024 * 1024;
const MAX_IMAGES = 10;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

class RequestError extends Error {}

type Params = Record<string, unknown>;

function str(p: Params, k: string, max = 2_000_000): string {
  const v = p[k];
  if (typeof v !== 'string') throw new RequestError(`${k} must be text.`);
  if (v.length > max) throw new RequestError(`${k} is too long.`);
  return v;
}

export class ControlServer {
  readonly endpoint: Endpoint;
  private server: Server;
  private clients = new Set<Socket>();
  private view: ViewLog;
  private epoch = newId();
  private last: SessionState | null = null;
  private phase: SessionState['phase'];
  private since?: number;
  private timer?: NodeJS.Timeout;
  private closed = false;
  /** Results of submits by their key (see Requests.submit). */
  private seen = new Map<string, { queued: boolean }>();
  private onExit = () => this.close();

  constructor(private s: Session, private id: string) {
    this.view = new ViewLog(() => s.tools(), () => ({ cwd: s.cwd }));
    this.view.rebuild(s.display);
    sweepEndpoints();
    this.endpoint = newEndpoint(id);
    this.server = createServer((sock) => this.accept(sock));
    // Without a channel the session works as before; it only cannot be reached remotely.
    this.server.on('error', () => this.close());
    this.server.listen(this.endpoint.path, () => {
      if (this.closed) return;
      try {
        if (process.platform !== 'win32') chmodSync(this.endpoint.path, 0o600);
        saveEndpoint(id, this.endpoint);
      } catch {
        this.close();
      }
    });
    this.server.unref();
    process.once('exit', this.onExit);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    process.off('exit', this.onExit);
    clearTimeout(this.timer);
    for (const c of this.clients) c.destroy();
    this.clients.clear();
    try { this.server.close(); } catch { /* not listening */ }
    removeEndpoint(this.id, this.endpoint);
  }

  // ---- what clients see --------------------------------------------------------

  event(e: SessionEvent): void {
    if (this.closed) return;
    switch (e.type) {
      case 'busy':
        this.since = e.busy ? Date.now() : undefined;
        this.phase = e.busy ? 'thinking' : undefined;
        break;
      case 'request_start':
      case 'thinking_start':
      case 'thinking_delta':
        this.phase = 'thinking';
        break;
      case 'text_delta':
        this.phase = 'responding';
        break;
      case 'tool_input':
        this.phase = 'preparing';
        break;
      case 'tool_start':
        this.phase = 'running';
        break;
      case 'retry':
        this.phase = 'retrying';
        break;
      case 'compact':
        this.phase = e.phase === 'start' ? 'compacting' : this.since ? 'thinking' : undefined;
        break;
      default:
        break;
    }
    // A command of the user's own between two turns is no turn.
    if (this.since === undefined && e.type !== 'compact') this.phase = undefined;
    this.view.event(e);
    this.touch();
  }

  /** Something in the state may have changed. */
  touch(): void {
    if (this.closed || this.timer) return;
    if (!this.clients.size) {
      // Nobody is watching: a client that connects gets a snapshot.
      this.view.take();
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.flush();
    }, FLUSH_MS);
    this.timer.unref();
  }

  /** The conversation was replaced (rewind, /clear): everyone starts from a new snapshot. */
  reset(): void {
    if (this.closed) return;
    this.view.rebuild(this.s.display);
    this.epoch = newId();
    if (!this.clients.size) return;
    const snap = this.snapshot();
    for (const c of this.clients) this.send(c, snap);
  }

  private flush(): void {
    const { put, deltas } = this.view.take();
    if (put.length || deltas.length) this.broadcast({ t: 'view', epoch: this.epoch, ...(put.length ? { put } : {}), ...(deltas.length ? { deltas } : {}) });
    const next = this.state();
    const prev = this.last;
    this.last = next;
    if (!prev) return;
    const changed: Record<string, unknown> = {};
    for (const k of new Set([...Object.keys(prev), ...Object.keys(next)]) as Set<keyof SessionState>) {
      // null: gone (JSON has no undefined).
      if (JSON.stringify(prev[k]) !== JSON.stringify(next[k])) changed[k] = next[k] ?? null;
    }
    if (Object.keys(changed).length) this.broadcast({ t: 'state', state: changed });
  }

  private state(): SessionState {
    const s = this.s;
    const live = s.live?.record;
    return {
      id: this.id,
      name: live?.name ?? '',
      cwd: s.cwd,
      pid: process.pid,
      chatId: s.meta.id,
      title: s.meta.title,
      prompts: s.meta.prompts,
      model: { ref: s.model.ref, title: modelTitle(s.model), vision: !!s.model.vision },
      effort: s.effort,
      efforts: effortChoices(s.model),
      mode: s.mode,
      busy: this.since !== undefined,
      ...(this.since !== undefined ? { since: this.since } : {}),
      ...(this.phase ? { phase: this.phase } : {}),
      queued: s.agent.queued(),
      todos: s.todos,
      asks: s.asks.list(),
      context: this.context(),
      agents: s.subagents.list().map((r) => ({ id: r.id, description: r.description, started: r.started, toolCalls: r.toolCalls })),
      ...(hasPrice(s.model) || s.usage().cost ? { cost: s.usage().cost } : {}),
      ...(shells.runningCount() ? { shells: shells.runningCount() } : {}),
      ...(shells.foreground ? { movable: true } : {}),
      ...(s.shellRunning ? { shell: true } : {}),
    };
  }

  /** Counting tokens reads the whole context, so it is done again only when that has grown. */
  private ctx = { messages: -1, model: '', value: { used: 0, limit: 0 } };
  private context(): SessionState['context'] {
    const a = this.s.agent;
    if (this.ctx.messages !== a.messages.length || this.ctx.model !== a.model.ref) {
      this.ctx = { messages: a.messages.length, model: a.model.ref, value: { used: a.contextTokens(), limit: a.contextLimit() } };
    }
    return this.ctx.value;
  }

  private snapshot(): Snapshot {
    // What waits to be sent is in the snapshot already.
    if (this.clients.size) this.flush();
    else this.view.take();
    this.last = this.state();
    const start = Math.max(0, this.view.length - SNAPSHOT_ITEMS);
    return { t: 'snapshot', v: PROTOCOL, epoch: this.epoch, state: this.last, start, items: this.view.slice(start) };
  }

  private broadcast(m: unknown): void {
    if (!this.clients.size) return;
    const line = JSON.stringify(m) + '\n';
    for (const c of this.clients) {
      if (c.writableLength > MAX_BACKLOG) c.destroy();
      else if (c.writable) c.write(line);
    }
  }

  private send(c: Socket, m: unknown): void {
    if (c.writableLength > MAX_BACKLOG) c.destroy();
    else sendLine(c, m);
  }

  // ---- clients -------------------------------------------------------------------

  private accept(sock: Socket): void {
    sock.unref();
    sock.on('error', () => sock.destroy());
    sock.on('close', () => this.clients.delete(sock));
    const late = setTimeout(() => sock.destroy(), HELLO_MS);
    late.unref();
    let known = false;
    readLines(
      sock,
      () => (known ? MAX_LINE : 1000),
      (m) => {
        const msg = (m && typeof m === 'object' ? m : {}) as Params;
        if (!known) {
          if (msg.t !== 'hello' || !this.tokenOk(msg.token)) return void sock.destroy();
          known = true;
          clearTimeout(late);
          try {
            const snap = this.snapshot();
            this.clients.add(sock);
            this.send(sock, snap);
          } catch {
            sock.destroy();
          }
          return;
        }
        if (msg.t === 'req' && typeof msg.id === 'number') void this.request(sock, msg.id, String(msg.m), (msg.p && typeof msg.p === 'object' ? msg.p : {}) as Params);
      },
      () => sock.destroy(),
    );
  }

  private tokenOk(t: unknown): boolean {
    if (typeof t !== 'string') return false;
    const a = Buffer.from(t);
    const b = Buffer.from(this.endpoint.token);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private async request(sock: Socket, id: number, m: string, p: Params): Promise<void> {
    try {
      const h = Object.hasOwn(this.handlers, m) ? this.handlers[m as Method] : undefined;
      if (!h) throw new RequestError(`Unknown request "${m}".`);
      const r = await h(p);
      this.send(sock, { t: 'res', id, ok: true, r: r ?? null });
    } catch (e) {
      this.send(sock, { t: 'res', id, ok: false, error: (e as Error).message || String(e) });
    }
    this.touch();
  }

  private handlers: { [M in Method]: (p: Params) => Requests[M]['r'] | Promise<Requests[M]['r']> } = {
    submit: (p) => this.submit(p),
    interrupt: () => {
      const queued = this.s.agent.unqueue();
      this.s.interrupt();
      this.s.stopShells();
      return { queued };
    },
    unqueue: () => ({ queued: this.s.agent.unqueue() }),
    answer: (p) => {
      this.s.asks.answer(str(p, 'id', 100), p.value);
      return null;
    },
    mode: (p) => {
      if (!PERMISSION_MODES.includes(p.mode as PermissionMode)) throw new RequestError(`mode must be one of ${PERMISSION_MODES.join(', ')}.`);
      this.s.setMode(p.mode as PermissionMode);
      return null;
    },
    model: (p) => {
      const m = this.s.setModel(str(p, 'ref', 500), p.effort === undefined ? undefined : this.effortOf(p));
      rememberChoice({ model: m.ref, ...(p.effort === undefined ? {} : { effort: this.s.effort }) });
      return null;
    },
    effort: (p) => {
      if (!effortChoices(this.s.model).length) throw new RequestError(`${this.s.model.name} has no effort setting.`);
      const effort = this.s.setEffort(this.effortOf(p));
      rememberChoice({ effort });
      return { effort };
    },
    rename: (p) => {
      this.s.rename(str(p, 'title', 200));
      return null;
    },
    compact: (p) => {
      this.compact(p.instructions === undefined ? undefined : str(p, 'instructions', 10_000));
      return null;
    },
    models: () =>
      listModelRefs(this.s.config).map((r) => ({ ref: r.ref, group: r.group, name: resolveModel(this.s.config, r.ref)?.name ?? r.key })),
    commands: () => this.s.commands.map((c) => ({ name: c.name, description: c.description })),
    history: (p) => {
      if (p.epoch !== this.epoch) throw new RequestError('The conversation has changed.');
      const before = Math.min(Number(p.before) || 0, this.view.length);
      const start = Math.max(0, before - Math.min(Math.max(1, Number(p.limit) || SNAPSHOT_ITEMS), 200));
      return { start, items: this.view.slice(start, before) };
    },
    detail: (p) => {
      const d = this.view.detail(str(p, 'id', 100));
      if (!d) throw new RequestError('No such item.');
      return d;
    },
    stopAgent: (p) => {
      if (!this.s.subagents.cancel(str(p, 'id', 100))) throw new RequestError('That agent is not running.');
      return null;
    },
    shell: async (p) => {
      const command = str(p, 'command', 100_000).trim();
      if (!command) throw new RequestError('Which command?');
      return { code: await this.s.runShell(command) };
    },
    rewindPoints: () => this.s.rewindPoints(),
    rewind: (p) => {
      const id = str(p, 'id', 100);
      if (!this.s.display.some((m) => m.id === id)) throw new RequestError('This message is not in the chat any more.');
      return this.s.rewind(id, { code: p.code === true, conversation: p.conversation === true });
    },
    newChat: () => {
      this.s.newChat();
      return null;
    },
    fork: () => {
      const c = this.s.fork();
      if (!c) throw new RequestError('There is nothing to copy yet.');
      return { title: c.meta.title };
    },
    info: () => this.info(),
    export: () => ({ name: `${fileNameFor(this.s.meta.title)}.md`, text: chatAsMarkdown(this.s.meta.title, this.s.display) }),
    reload: async (p) => {
      if (p.mcp === true) await this.s.applyMcpServers();
      else {
        this.s.reloadConfig();
        if (p.instructions === true) this.s.agent.setModel(this.s.model, this.s.buildSystem());
      }
      return null;
    },
    mcpReconnect: async (p) => {
      if (!this.s.mcp) throw new RequestError('This session has no MCP servers.');
      await this.s.mcp.reconnect(str(p, 'name', 200));
      return null;
    },
    background: () => {
      const moved = !!shells.foreground;
      shells.foreground?.toBackground();
      return { moved };
    },
    shellOutput: (p) => {
      const sh = shells.get(str(p, 'id', 100));
      if (!sh) throw new RequestError('This command is not there any more.');
      return { text: sh.output.slice(-100_000), running: sh.running, exitCode: sh.exitCode };
    },
    killShell: (p) => {
      if (!shells.kill(str(p, 'id', 100))) throw new RequestError('This command is not there any more.');
      return null;
    },
  };

  private info(): SessionInfo {
    const s = this.s;
    const m = s.model;
    const u = s.usage();
    const running = s.subagents.list();
    const had = new Set(running.map((r) => r.id));
    const agents = [...running, ...listRuns({ limit: 100 }).filter((r) => !had.has(r.id) && r.parentChat === s.meta.id)].slice(0, 30);
    return {
      context: s.contextInfo(),
      usage: { input: u.input, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite, output: u.output, reasoning: u.reasoning, cost: u.cost },
      priced: hasPrice(m),
      byModel: s.usageByModel().map((b) => ({ model: b.model, kind: b.kind, input: b.usage.input, cacheRead: b.usage.cacheRead, output: b.usage.output, cost: b.usage.cost })),
      workMs: s.meta.workMs,
      prompts: s.meta.prompts,
      model: { name: m.name, id: m.id, group: m.group, provider: providerLabel(m), address: m.provider.baseUrl ?? '', format: m.format },
      proxy: describeProxy(m.provider.proxy ?? s.config.proxy),
      address: s.live?.record.name ?? '',
      chatId: s.meta.id,
      mcp: (s.mcp?.status() ?? []).map((x) => ({ name: x.name, state: x.state, tools: x.toolCount, log: s.mcp!.logFile(x.name), ...(x.error ? { error: x.error } : {}) })),
      shells: shells.list().map((x) => ({ id: x.id, command: x.command, running: x.running, exitCode: x.exitCode, started: x.started, ...(x.description ? { description: x.description } : {}) })),
      agents: agents.map((r) => ({ id: r.id, description: r.description, type: r.type, status: r.status, started: r.started, toolCalls: r.toolCalls, ...(r.finished ? { finished: r.finished } : {}) })),
      kinds: s.agentDefs.map((d) => ({ name: d.name, description: d.description, source: d.source })),
      settings: [paths.config, ...s.loaded.projectFiles],
    };
  }

  private effortOf(p: Params): Effort {
    if (!EFFORTS.includes(p.effort as Effort) && p.effort !== 'minimal') throw new RequestError(`effort must be one of ${EFFORTS.join(', ')}.`);
    return p.effort as Effort;
  }

  private compact(instructions?: string): void {
    if (this.s.agent.busy) throw new RequestError('Wait for the current turn to finish.');
    // Its progress and any failure come as events.
    void this.s.compact(instructions).catch(() => {});
  }

  private submit(p: Params): { queued: boolean } {
    const key = p.key === undefined ? undefined : str(p, 'key', 100);
    const before = key ? this.seen.get(key) : undefined;
    if (before) return before;
    const text = str(p, 'text');
    const images = this.images(p.images);
    if (!text.trim() && !images.length) throw new RequestError('The message is empty.');
    // Busy without a turn: /compact is rewriting the context.
    if (this.since !== undefined && !this.s.agent.busy) throw new RequestError('The conversation is being compacted. Try again in a moment.');
    const queued = this.start(text, images);
    const r = { queued };
    if (key) {
      this.seen.set(key, r);
      if (this.seen.size > 200) this.seen.delete(this.seen.keys().next().value!);
    }
    return r;
  }

  private start(text: string, images: ImagePart[]): boolean {
    const s = this.s;
    const cmd = /^\/([\w:-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
    if (cmd) {
      const [, name, args = ''] = cmd;
      if (s.commands.some((c) => c.name === name)) {
        const queued = s.agent.busy;
        this.background(s.runCustomCommand(name!, args));
        return queued;
      }
      if (name === 'compact') {
        this.compact(args.trim() || undefined);
        return false;
      }
      // Anything else that looks like a command and nothing more was most likely meant as one.
      if (!args) throw new RequestError(`Unknown command /${name}.`);
    }
    const queued = s.agent.busy;
    this.background(s.submit({ text, display: text, images }));
    return queued;
  }

  /** A turn runs on after the request is answered. */
  private background(turn: Promise<void>): void {
    turn.catch((e) => this.s.notify('error', (e as Error).message || String(e)));
  }

  private images(raw: unknown): ImagePart[] {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw) || raw.length > MAX_IMAGES) throw new RequestError(`Up to ${MAX_IMAGES} images can be sent at once.`);
    return raw.map((x: Partial<WireImage>, i) => {
      if (!x || !IMAGE_TYPES.has(String(x.mediaType)) || typeof x.data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(x.data)) throw new RequestError(`Image ${i + 1} is not a PNG, JPEG, GIF or WebP image.`);
      return { type: 'image' as const, mediaType: x.mediaType!, data: x.data, ...(typeof x.name === 'string' ? { name: x.name.slice(0, 200) } : {}) };
    });
  }
}
