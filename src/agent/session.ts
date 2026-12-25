// A session ties everything together for one open chat: config, model, the agent loop, persistence,
// titles, checkpoints/rewind, sub-agents, MCP, and messaging with other open sessions.
import { existsSync, readFileSync, writeFileSync, copyFileSync, rmSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { loadConfig, type Config, type LoadedConfig, type PermissionMode } from '../config/config.js';
import { resolveModel, listModelRefs, effortChoices, type ResolvedModel } from '../config/models.js';
import { emptyUsage, type Effort, type Message, type Usage } from '../core/types.js';
import { ChatStore, newChatMeta, replay, listChats, forkChat, type ChatMeta, type Todo } from '../store/chats.js';
import { LiveSession, listLive, listPeers, peerState, deliver, mailId, stopSession, USER_TERMINAL, type Mail } from '../store/live.js';
import { readConversation } from '../bridge/read.js';
import { addHistory } from '../store/history.js';
import { Agent, type AgentEvent, type PermissionAnswer, type PermissionRequest } from './agent.js';
import { Hooks } from './hooks.js';
import { buildSystemPrompt, agentToolDescription, PLAN_MODE_REMINDER, PLAN_MODE_OFF_REMINDER } from './prompt.js';
import { loadSkills, loadAgentDefinitions, loadCustomCommands, expandCommand, type Skill, type AgentDefinition, type CustomCommand } from './context.js';
import { Subagents, type SubagentEvent } from './subagents.js';
import { titlePrompt, parseTitle, TITLE_SYSTEM, fallbackTitle } from './titles.js';
import { buildUserMessage, type UserInput } from './input.js';
import { builtinTools, mcpTool, type McpToolLike, type McpCallLike } from '../tools/registry.js';
import type { PlanDecision, Question, Tool, ToolHost } from '../tools/types.js';
import { AgentTool } from '../tools/misc.js';
import { isOfficialAnthropic } from '../providers/anthropic.js';
import { setGlobalProxy } from '../net/http.js';
import { newId } from '../util/fsx.js';
import type { RunMeta } from '../store/runs.js';
import { effectiveLimit, compactTrigger, estimateMessage } from './compact.js';
import { shells, OutputBuffer, userShell } from '../tools/bash.js';
import { stripAnsi } from '../tui/ansi.js';
import { spawn } from 'node:child_process';
import { Asks, permissionBody } from './asks.js';
import { ControlServer } from '../control/server.js';
import { shellText, splitShells } from '../control/view.js';

/**
 * MCP servers as the current model should run them. Cua Driver (the computer-use server picked in
 * /computer) serves screenshots to a model with image input and its text-only tools (accessibility
 * tree, no images) to one without, so switching models switches its mode.
 */
export function serversForModel(cfg: Config, model: Pick<ResolvedModel, 'vision'>): Config['mcpServers'] {
  const s = cfg.mcpServers.computer;
  if (!s || !('command' in s) || cfg.computerUse.backend !== 'cua-driver') return cfg.mcpServers;
  const cur = s.args ?? [];
  if (cur[0] !== 'mcp' || cur.includes('--text-only') === !model.vision) return cfg.mcpServers;
  const args = model.vision ? cur.filter((a) => a !== '--text-only') : [...cur, '--text-only'];
  return { ...cfg.mcpServers, computer: { ...s, args } };
}

/**
 * Cua Driver's screenshot-mode `computer` tool acts only on the view it returned last ("Current view N"),
 * and each batch of actions must name that view. Some models leave it out and loop on "stale or missing
 * view". The latest view is the one the model has just been shown, so it is filled in for them; a view
 * the model does name is passed as is, and the driver still refuses a stale one.
 */
export function isViewTool(info: Pick<McpToolLike, 'name' | 'inputSchema'>): boolean {
  const props = (info.inputSchema as { properties?: Record<string, unknown> } | undefined)?.properties;
  return info.name === 'computer' && !!props?.view && !!props?.actions;
}
export function withView(args: Record<string, unknown>, latest: number | undefined): Record<string, unknown> {
  return latest !== undefined && args.view === undefined && Array.isArray(args.actions) && args.actions.length ? { ...args, view: latest } : args;
}
/** How to act reliably with any computer-use server; added to the computer server's instructions. */
export const COMPUTER_TIPS = `How to act reliably:
- Target a control by the id, row or exact name the latest observation lists; use pixel coordinates only for what it does not list (canvas, video, custom-drawn areas).
- Give one target per action.
- Pixel clicks are refused or miss while the screen keeps changing (a playing video, a page still loading): use the control's row or name, or pause the video first.
- Check the result in a fresh observation before saying it worked.`;

/** The computer server's instructions with COMPUTER_TIPS added (when that server is running). */
export function withComputerTips(ins: Array<{ server: string; text: string }>, running: boolean): Array<{ server: string; text: string }> {
  if (!running) return ins;
  const i = ins.findIndex((x) => x.server === 'computer');
  if (i < 0) return [...ins, { server: 'computer', text: COMPUTER_TIPS }];
  return ins.map((x, j) => (j === i ? { ...x, text: `${x.text.trim()}\n\n${COMPUTER_TIPS}` } : x));
}

/** Cua refuses a pixel click while the pixels under it keep changing; say what to do instead. */
export function explainRefusal(r: McpCallLike): McpCallLike {
  if (!r.isError || !r.content.some((c) => c.type === 'text' && /pixels changed/i.test(c.text))) return r;
  const text = 'Nothing was clicked: the screen kept changing under the target (a playing video, a page still loading or an animation). Click the control by its row or name from the list instead, or pause the video first.';
  return { ...r, content: [...r.content, { type: 'text', text }] };
}

export function viewOf(r: McpCallLike): number | undefined {
  let view: number | undefined;
  for (const c of r.content) if (c.type === 'text') for (const m of c.text.matchAll(/\bCurrent view (\d+)\b/g)) view = Number(m[1]);
  return view;
}

export interface McpLike {
  start(opts?: { timeoutMs?: number }): Promise<void>;
  tools(): McpToolLike[];
  callTool(qualifiedName: string, args: Record<string, unknown>, opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<McpCallLike>;
  instructions(): Array<{ server: string; text: string }>;
  status(): Array<{ name: string; state: string; error?: string; toolCount: number; transport: string }>;
  reconnect(name: string): Promise<void>;
  setServers(servers: Config['mcpServers']): Promise<void>;
  logFile(name: string): string;
  close(): Promise<void>;
}

export interface SessionUI {
  onEvent(e: SessionEvent): void;
  requestPermission?(req: PermissionRequest, signal: AbortSignal): Promise<PermissionAnswer>;
  ask?(questions: Question[], signal: AbortSignal): Promise<Record<string, string> | null>;
  approvePlan?(plan: string, signal: AbortSignal): Promise<PlanDecision>;
}

export type SessionEvent =
  | AgentEvent
  | SubagentEvent
  | { type: 'title'; title: string }
  | { type: 'mode'; mode: PermissionMode }
  | { type: 'model'; model: ResolvedModel; effort: Effort }
  | { type: 'busy'; busy: boolean }
  | { type: 'mail'; mail: Mail }
  | { type: 'todos'; todos: Todo[] }
  | { type: 'agent_delivered'; run: RunMeta }
  /** `!command` in a window: the user's own command, not the agent's. */
  | { type: 'shell'; phase: 'start' | 'progress' | 'end'; id: string; command: string; text?: string; code?: number | null; ms?: number };

export interface SessionOptions {
  cwd: string;
  ui: SessionUI;
  resume?: string;
  continueLast?: boolean;
  fork?: boolean;
  model?: string;
  effort?: Effort;
  mode?: PermissionMode;
  /** Register in the live-session registry (messaging between terminals). */
  live?: boolean;
  /** Title of a new chat, locked (coding --name). */
  name?: string;
  /** Where it is shown (LiveRecord.place). A window needs the control channel, also without messaging. */
  place?: 'app';
  systemPrompt?: string;
  appendSystemPrompt?: string;
  mcpFactory?: (config: Config, cwd: string) => McpLike;
}

/** Whether `answer` mostly says what `sent` already said: most of its words are in it. */
export function repeats(answer: string, sent: string): boolean {
  const words = (t: string) => new Set(t.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);
  const a = words(answer);
  if (a.size < 5) return false;
  const s = words(sent);
  let n = 0;
  for (const w of a) if (s.has(w)) n++;
  return n / a.size >= 0.6;
}

function clock(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** Messages from other sessions that may wake the agent between two prompts of the user. */
const MAX_SESSION_MAIL = 20;

export class SessionError extends Error {}

export class Session {
  loaded!: LoadedConfig;
  cwd: string;
  chat!: ChatStore;
  agent!: Agent;
  model!: ResolvedModel;
  mode: PermissionMode = 'auto';
  effort: Effort = 'high';
  /** Every message shown in this chat, including ones compacted away. */
  display: Message[] = [];
  compactions: Array<{ at: number; kind: string; before: number }> = [];
  todos: Todo[] = [];
  live: LiveSession | null = null;
  /** Permissions, questions and plans that wait for the user, here or on a remote client. */
  readonly asks = new Asks(() => this.control?.touch());
  /** Shows this session to remote clients on this computer, and takes their requests. */
  private control: ControlServer | null = null;
  /** Messages from agents outside coding that have not reached the model yet; their senders get an answer. */
  private mailAwaiting = new Map<string, Mail>();
  /** Those that reached the model in the running turn: its final answer goes back to their senders. */
  private mailAnswering: Mail[] = [];
  /** Messages from other sessions since the user last wrote: two sessions must not answer each other forever. */
  private sessionMail = 0;
  /** Messages held past that limit: they reach the model with the user's next prompt. */
  private heldMail: string[] = [];
  /** Whether the agent that spawned this session has been named to the model as its opener. */
  private spawnIntroduced = false;
  /** What SendMessage sent in the running turn, by receiver id: an answer that repeats it is not sent again. */
  private sentThisTurn = new Map<string, Array<{ text: string; ts: number }>>();
  mcp: McpLike | null = null;
  subagents!: Subagents;
  hooks!: Hooks;
  skills: Skill[] = [];
  agentDefs: AgentDefinition[] = [];
  commands: CustomCommand[] = [];
  readFiles = new Map<string, number>();
  permissionState = { sessionAllow: [] as string[] };
  notices: string[] = [];
  private host!: ToolHost;
  private turnId: string | null = null;
  private checkpointed = new Set<string>();
  private lastModeSent: PermissionMode | null = null;
  private titleBusy = false;
  private titleConfident = false;
  private mcpReady: Promise<void> = Promise.resolve();
  /** The latest view each screenshot-mode computer tool returned (see withView). */
  private views = new Map<string, number>();
  private turnStart = 0;
  private runningTurn: Promise<void> | null = null;
  private recent: string[] = [];

  private constructor(private opts: SessionOptions) {
    this.cwd = opts.cwd;
  }

  get config(): Config {
    return this.loaded.config;
  }

  get meta(): ChatMeta {
    return this.chat.meta;
  }

  get busy(): boolean {
    return this.agent.busy;
  }

  static async create(opts: SessionOptions): Promise<Session> {
    const s = new Session(opts);
    await s.init();
    return s;
  }

  private emit(e: SessionEvent): void {
    try {
      this.opts.ui.onEvent(e);
    } catch { /* ignore UI errors */ }
    try {
      this.control?.event(e);
    } catch { /* a remote client must not break the session */ }
  }

  notify(level: 'info' | 'warn' | 'error', text: string): void {
    this.emit({ type: 'notice', level, text });
  }

  /** The terminal's permission prompt, which a remote client can answer too. Undefined without a UI to ask. */
  private permissionAsker(): SessionUI['requestPermission'] {
    const ui = this.opts.ui;
    if (!ui.requestPermission) return undefined;
    return (req, signal) => this.asks.run<PermissionAnswer>(permissionBody(req), signal, { action: 'deny' }, (s) => ui.requestPermission!(req, s));
  }

  private async init(): Promise<void> {
    const o = this.opts;
    // Pick the chat first: resuming switches to the chat's directory.
    let chat: ChatStore | undefined;
    if (o.resume) {
      chat = ChatStore.open(o.resume);
      if (!chat) {
        const match = listChats().find((c) => c.id.startsWith(o.resume!) || c.title.toLowerCase() === o.resume!.toLowerCase());
        if (match) chat = ChatStore.open(match.id);
      }
      if (!chat) throw new SessionError(`No chat "${o.resume}". Use /resume to pick one.`);
    } else if (o.continueLast) {
      const last = listChats({ cwd: o.cwd })[0];
      if (last) chat = ChatStore.open(last.id);
    }
    if (chat && chat.meta.cwd !== this.cwd) {
      if (existsSync(chat.meta.cwd)) {
        this.cwd = chat.meta.cwd;
        try {
          process.chdir(this.cwd);
        } catch { /* keep going in the original directory */ }
      } else {
        this.notices.push(`The chat's directory ${chat.meta.cwd} no longer exists; working in ${this.cwd}.`);
      }
    }
    if (chat && !o.fork) await this.takeOver(chat.meta.id);
    // A chat open in another terminal is continued as a copy: one writer per chat file.
    if (chat && (o.fork || listLive().some((r) => r.chatId === chat!.meta.id && r.pid !== process.pid))) {
      const copy = forkChat(chat.meta.id, o.fork ? undefined : `${chat.meta.title}`);
      if (copy) {
        if (!o.fork) this.notices.push('This chat is open in another terminal, so it continues here as a copy.');
        chat = copy;
      }
    }

    this.loaded = loadConfig(this.cwd);
    this.notices.push(...this.loaded.warnings);
    const cfg = this.config;
    setGlobalProxy(cfg.proxy);
    for (const [k, v] of Object.entries(cfg.env ?? {})) process.env[k] = v;

    const modelRef = o.model ?? chat?.meta.model ?? cfg.model ?? listModelRefs(cfg)[0]?.ref;
    let model = modelRef ? resolveModel(cfg, modelRef) : undefined;
    if (!model && chat?.meta.model && cfg.model) model = resolveModel(cfg, cfg.model);
    if (!model) throw new SessionError(modelRef ? `Model "${modelRef}" is not configured. Run /model to pick one or /provider to add a provider.` : 'No model configured.');
    this.model = model;
    this.mode = o.mode ?? cfg.mode;
    this.effort = this.clampEffort(o.effort ?? cfg.effort);

    this.chat = chat ?? new ChatStore(newChatMeta(this.cwd, model.ref));
    if (!chat && o.name?.trim()) {
      this.chat.meta.title = o.name.trim();
      this.chat.meta.titleLocked = true;
    }
    let context: Message[] = [];
    if (chat) {
      const r = replay(chat.events());
      context = r.context;
      this.display = r.display;
      this.todos = r.todos;
      this.compactions = r.compactions;
      this.titleConfident = chat.meta.title !== 'New chat' && chat.meta.prompts > 1;
    }

    this.skills = loadSkills(this.cwd);
    this.agentDefs = loadAgentDefinitions(this.cwd);
    this.commands = loadCustomCommands(this.cwd);
    this.hooks = new Hooks(
      () => this.config.hooks,
      () => ({ session_id: this.chat.meta.id, transcript_path: join(this.chat.dir, 'events.jsonl'), cwd: this.cwd }),
      () => this.config.bash.shell,
    );

    if (o.mcpFactory && Object.values(cfg.mcpServers).some((s) => !s.disabled)) {
      this.mcp = o.mcpFactory({ ...cfg, mcpServers: serversForModel(cfg, model) }, this.cwd);
      // The first request waits (bounded) for servers so the tool list is complete and stays stable.
      this.mcpReady = Promise.race([this.mcp.start().catch(() => {}), new Promise<void>((r) => setTimeout(r, 15_000).unref())]).then(() => {
        // Server instructions arrive with the connection; the first request already carries them.
        if (this.agent) this.agent.system = this.buildSystem();
      });
    }

    if (o.live !== false && (cfg.messaging.enabled || o.place)) {
      try {
        // A session that `coding spawn` opened says so, once (its own children must not inherit it).
        const spawn = process.env.CODING_SPAWN || undefined;
        const spawnedBy = process.env.CODING_SPAWNED_BY || undefined;
        const address = process.env.CODING_ADDRESS || undefined;
        delete process.env.CODING_SPAWN;
        delete process.env.CODING_SPAWNED_BY;
        delete process.env.CODING_ADDRESS;
        this.live = new LiveSession(this.cwd, {
          chatId: this.chat.meta.id,
          title: this.chat.meta.title,
          model: model.name,
          ...(spawn ? { spawn } : {}),
          ...(spawnedBy ? { spawnedBy } : {}),
          ...(address ? { name: address } : {}),
          ...(o.place ? { place: o.place } : {}),
        });
        this.live.onMail = (m) => this.config.messaging.enabled && this.onMail(m);
      } catch {
        this.live = null;
      }
    }

    this.host = this.makeHost();
    const session = this;
    this.subagents = new Subagents({
      config: () => this.config,
      model: () => this.model,
      effort: () => this.effort,
      mode: () => this.mode,
      cwd: () => this.host.cwd,
      sessionId: this.live?.id,
      // A getter: /clear and /new switch to another chat during the session.
      get chatId() {
        return session.chat.meta.id;
      },
      tools: () => this.baseTools(),
      skills: () => this.skills,
      definitions: () => this.agentDefs,
      checkpoint: (p) => this.checkpoint(p),
      requestPermission: this.permissionAsker(),
      hooks: this.hooks,
      onUsage: (u) => this.recordUsage(u, 'subagent', this.model, true),
      onEvent: (e) => this.emit(e),
      deliver: (run, text) => this.deliverAgentResult(run, text),
      proxy: () => this.config.proxy,
      mcpInstructions: () => (this.mcp ? withComputerTips(this.mcp.instructions(), this.mcp.tools().some((t) => t.server === 'computer')) : undefined),
    });

    this.agent = new Agent({
      config: () => this.config,
      model,
      effort: this.effort,
      system: this.buildSystem(),
      tools: () => this.tools(),
      host: this.host,
      messages: context,
      permissionState: this.permissionState,
      requestPermission: this.permissionAsker(),
      hooks: this.hooks,
      onEvent: (e) => this.onAgentEvent(e),
      onMessage: (m) => {
        this.chat.append({ t: 'msg', m });
        this.display.push(m);
      },
      onContextReplaced: (ev) => {
        if (ev.kind === 'compact') this.chat.append({ t: 'compact', ts: Date.now(), summary: ev.summary, before: ev.before, kind: 'summarize' });
        else this.chat.append({ t: 'truncate', ts: Date.now(), keepFrom: ev.keepFrom, before: ev.before, note: ev.note });
        this.compactions.push({ at: this.display.length, kind: ev.kind === 'compact' ? 'summarize' : 'truncate', before: ev.before });
        this.chat.saveMeta();
      },
      onUsage: (u, kind, m) => this.recordUsage(u, kind, m, false),
      nativeWebSearch: () => this.nativeWebSearch(),
      compactModel: () => (this.config.compact.model ? resolveModel(this.config, this.config.compact.model) : undefined),
      recentFiles: () => this.recent.slice(-12),
      ready: () => this.mcpReady,
      cacheKey: this.chat.meta.id,
      proxy: () => this.config.proxy,
    });

    if (this.live) {
      try {
        this.control = new ControlServer(this, this.live.id);
      } catch { /* the session works without it */ }
    }

    if (this.hooks.has('SessionStart')) {
      void this.hooks.run('SessionStart', { source: chat ? 'resume' : 'startup' }).then((h) => {
        if (h.context) this.agent.inject(h.context, 'hook');
      });
    }
  }

  /**
   * A chat has one session, wherever it is shown. One that rests in the macOS app moves here, and its window shows this
   * session from then on; one that is at work there is not torn away. The app itself never starts a second session: it
   * shows the one in the terminal.
   */
  private async takeOver(chatId: string): Promise<void> {
    const r = listLive().find((x) => x.chatId === chatId && x.pid !== process.pid);
    if (!r) return;
    if (this.opts.place) throw new SessionError(r.place ? 'This chat is open already.' : 'This chat is open in a terminal.');
    if (r.place !== 'app') return;
    if (r.busy) throw new SessionError('This chat is at work in the coding app. Write to it there, or open it here when it is done (--fork continues in a copy).');
    await stopSession(r);
  }

  // ---- tools & host -------------------------------------------------------------

  private makeHost(): ToolHost {
    const self = this;
    // A session in a window is in the registry also when messaging is off; its agent does not talk to others then.
    const talks = this.config.messaging.enabled ? this.live : null;
    return {
      get config() {
        return self.config;
      },
      cwd: this.cwd,
      readFiles: this.readFiles,
      checkpoint: (p) => this.checkpoint(p),
      get todos() {
        return self.todos;
      },
      setTodos: (t) => {
        this.todos = t;
        this.chat.append({ t: 'todos', ts: Date.now(), todos: t });
        this.emit({ type: 'todos', todos: t });
      },
      depth: 0,
      mode: () => this.mode,
      ask: this.opts.ui.ask ? (qs, sig) => this.asks.run({ kind: 'question', questions: qs }, sig, null, (s) => this.opts.ui.ask!(qs, s)) : undefined,
      approvePlan: this.opts.ui.approvePlan
        ? async (plan, sig) => {
            const d = await this.asks.run<PlanDecision>({ kind: 'plan', plan }, sig, { approved: false }, (s) => this.opts.ui.approvePlan!(plan, s));
            if (d.approved) this.setMode(d.mode ?? (this.config.mode === 'plan' ? 'auto' : this.config.mode));
            return d;
          }
        : undefined,
      spawnAgent: (req, sig, callId) => this.subagents.spawn(req, sig, callId),
      stopAgent: (id) => this.subagents.stop(id),
      listSessions: talks ? () => this.live!.others().map((r) => ({ id: r.id, name: r.name, cwd: r.cwd, pid: r.pid, busy: r.busy, updated: r.updated, title: r.title })) : undefined,
      nameSession: (name) => {
        this.rename(name);
        return { title: this.chat.meta.title, address: this.live?.record.name };
      },
      selfSession: talks ? () => ({ id: this.live!.id, name: this.live!.record.name, title: this.chat.meta.title }) : undefined,
      listPeers: talks
        ? () => listPeers().filter((p) => peerState(p) !== 'offline').map((p) => ({ name: p.name, agent: p.agent, cwd: p.cwd, state: peerState(p), canRead: !!p.transcript }))
        : undefined,
      readSession: talks ? (target, last) => readConversation(target, { last, exclude: this.live?.id }) : undefined,
      sendMessage: talks
        ? (to, text) => {
            const r = this.live!.send(to, text);
            if (r.ok && r.target) {
              const list = this.sentThisTurn.get(r.target.rec.id) ?? [];
              list.push({ text, ts: Date.now() });
              this.sentThisTurn.set(r.target.rec.id, list);
            }
            if (!r.ok || r.target?.kind !== 'peer') return r;
            const st = peerState(r.target.rec);
            const note =
              st === 'listening'
                ? 'It is listening, so it sees the message now.'
                : st === 'online'
                  ? 'It is not listening right now: it sees the message the next time it checks its inbox (the user may have to tell it to run coding inbox).'
                  : 'It looks closed: the message waits in its inbox until it runs coding again.';
            return { ...r, note };
          }
        : undefined,
      skills: () => this.skills.map((s) => ({ name: s.name, description: s.description, path: s.path })),
      sideQuery: async (prompt, signal) => (await this.agent.sideQuery(prompt, { model: this.smallModel(), signal })).text,
    };
  }

  /** Built-in + MCP tools (before per-agent filtering). */
  baseTools(): Tool[] {
    let tools = builtinTools().map((t) => (t.name === 'Agent' ? { ...AgentTool, description: agentToolDescription(this.agentDefs) } : t));
    if (this.nativeWebSearch()) tools = tools.filter((t) => t.name !== 'WebSearch');
    if (this.mcp) {
      for (const info of this.mcp.tools()) {
        if (!isViewTool(info)) {
          tools.push(mcpTool(info, (n, a, s) => this.mcp!.callTool(n, a, { signal: s })));
          continue;
        }
        tools.push(
          mcpTool(info, async (n, a, s) => {
            const r = await this.mcp!.callTool(n, withView(a, this.views.get(n)), { signal: s });
            const v = viewOf(r);
            if (v !== undefined) this.views.set(n, v);
            return explainRefusal(r);
          }),
        );
      }
    }
    return tools;
  }

  tools(): Tool[] {
    return this.baseTools();
  }

  nativeWebSearch(): boolean {
    const p = this.config.webSearch.provider;
    if (p !== 'native' && p !== 'auto') return false;
    if (this.model.format === 'anthropic') return isOfficialAnthropic(this.model.provider.baseUrl) && this.model.reasoning === 'anthropic-adaptive';
    if (this.model.format === 'responses') {
      const base = this.model.provider.baseUrl ?? 'https://api.openai.com/v1';
      return /api\.openai\.com/.test(base);
    }
    return false;
  }

  buildSystem(): string {
    return buildSystemPrompt({
      cwd: this.cwd,
      model: this.model,
      skills: this.skills,
      mcpInstructions: this.mcp ? withComputerTips(this.mcp.instructions(), this.mcp.tools().some((t) => t.server === 'computer')) : undefined,
      override: this.opts.systemPrompt,
      append: this.opts.appendSystemPrompt,
      gitStatus: true,
    });
  }

  smallModel(): ResolvedModel {
    const cfg = this.config;
    const ref = cfg.titles.model ?? cfg.smallModel;
    const m = ref ? resolveModel(cfg, ref) : undefined;
    if (m) return m;
    if (this.model.format === 'anthropic' && isOfficialAnthropic(this.model.provider.baseUrl)) {
      const haiku = resolveModel(cfg, `${this.model.providerKey}:claude-haiku-5-5`);
      if (haiku) return haiku;
    }
    return this.model;
  }

  private clampEffort(e: Effort): Effort {
    const choices = effortChoices(this.model);
    if (choices.length === 0 || choices.includes(e)) return e;
    if (e === 'off') return choices[0]!;
    return choices.includes('high') ? 'high' : choices[choices.length - 1]!;
  }

  // ---- events -------------------------------------------------------------------

  private onAgentEvent(e: AgentEvent): void {
    if (e.type === 'user' && e.tag) this.mailReached(e.tag);
    if (e.type === 'tool_end') {
      const p = (e.call.input as { file_path?: string }).file_path;
      if (p && (e.call.name === 'Read' || e.call.name === 'Edit' || e.call.name === 'Write')) {
        const abs = p.startsWith('/') ? p : join(this.host.cwd, p);
        this.recent = [...this.recent.filter((x) => x !== abs), abs].slice(-30);
      }
    }
    this.emit(e);
  }

  private recordUsage(u: Usage, kind: string, model: ResolvedModel, _sub: boolean): void {
    this.chat.addUsage(u);
    this.chat.append({ t: 'usage', ts: Date.now(), model: model.ref, usage: u, kind });
  }

  private onMail(m: Mail): void {
    this.emit({ type: 'mail', mail: m });
    let text: string;
    let display: string;
    let tag: string | undefined;
    if (m.from.agent) {
      // An agent outside coding (Claude Code…), or the user in a terminal, wrote with the coding command:
      // it gets this turn's answer.
      const who =
        m.from.agent === USER_TERMINAL
          ? `the user, typed in a terminal with the coding command (@${m.from.name}, in ${m.from.cwd})`
          : `${m.from.agent} (@${m.from.name}, an agent outside coding, working in ${m.from.cwd})`;
      // A session that agent opened with `coding spawn` learns who it is from the first message.
      const me = this.live?.record;
      const self =
        me?.spawnedBy === m.from.id && !this.spawnIntroduced
          ? `You are the coding session @${me.name}${this.chat.meta.title !== 'New chat' ? `, chat "${this.chat.meta.title}"` : ''}; @${m.from.name} opened you in a terminal window on the user's screen to help with its work. `
          : '';
      if (self) this.spawnIntroduced = true;
      text =
        `Message from ${who}:\n${m.text}\n\n` +
        `(${self}Your final answer in this turn is sent back to @${m.from.name} by itself, so write it for them too, ` +
        `and do not also send it with SendMessage: it would reach them twice. ` +
        `To write to @${m.from.name} at another time, use SendMessage; ReadSession shows its conversation.)`;
      display = `Message from ${m.from.agent} @${m.from.name}: ${m.text}`;
      tag = m.id;
      this.mailAwaiting.set(m.id, m);
    } else {
      const chat = m.from.title ? `, chat "${m.from.title}"` : '';
      text =
        `Message from session @${m.from.name} (id ${m.from.id}${chat}, ${m.from.cwd}):\n${m.text}\n\n` +
        `(Reply with SendMessage to "${m.from.id}" only when the message asks for something or needs an answer. ` +
        `Do not answer acknowledgements, thanks or goodbyes: the two sessions would keep answering each other.)`;
      display = `Message from @${m.from.name}${m.from.title ? ` (${m.from.title})` : ''}: ${m.text}`;
      if (++this.sessionMail > MAX_SESSION_MAIL) {
        this.heldMail.push(text);
        if (this.heldMail.length === 1) {
          this.emit({
            type: 'notice',
            level: 'warn',
            text: `${MAX_SESSION_MAIL} messages from other sessions arrived since you last wrote, so new ones no longer wake the agent (sessions may be answering each other). They reach it with your next message.`,
          });
        }
        return;
      }
    }
    if (this.agent.busy) this.agent.inject(text, 'mail', display, tag);
    else if (this.config.messaging.autoRespond) void this.submitInjected(text, display, 'mail', tag);
    else this.agent.inject(text, 'mail', display, tag);
  }

  /** A message from an outside agent reached the model: answer it when this turn ends. */
  private mailReached(tag?: string): void {
    const m = tag ? this.mailAwaiting.get(tag) : undefined;
    if (!m) return;
    this.mailAwaiting.delete(m.id);
    this.mailAnswering.push(m);
  }

  private answerMail(r: { text: string; interrupted: boolean; error?: string } | undefined): void {
    const mails = this.mailAnswering;
    const sent = this.sentThisTurn;
    this.sentThisTurn = new Map();
    if (!mails.length) return;
    this.mailAnswering = [];
    const status = !r || r.error ? 'error' : r.interrupted ? 'interrupted' : 'done';
    const text =
      r?.text?.trim() ||
      (status === 'error'
        ? `The turn failed${r?.error ? `: ${r.error}` : ''}.`
        : status === 'interrupted'
          ? 'The user interrupted the turn before it gave an answer.'
          : '(The turn ended without a text answer.)');
    const me = this.live?.record ?? { id: 'unknown', name: 'coding', cwd: this.cwd };
    for (const m of mails) {
      try {
        const title = this.chat.meta.title !== 'New chat' ? this.chat.meta.title : undefined;
        // The agent already wrote this answer to them with SendMessage: one line instead of the same text again.
        const prior = sent.get(m.from.id) ?? [];
        const same = status === 'done' && text.length > 400 ? prior.find((p) => repeats(text, p.text)) : undefined;
        const body = same
          ? `(Its turn has ended. Its answer is the message it sent you at ${clock(same.ts)}, so it is not repeated here.)`
          : text;
        deliver({ id: mailId(), from: { id: me.id, name: me.name, cwd: me.cwd, ...(title ? { title } : {}) }, to: m.from.id, text: body, ts: Date.now(), replyTo: m.id, status, ...(same ? { repeats: true } : {}) });
        this.emit({ type: 'notice', level: 'info', text: `Answer sent to ${m.from.agent ?? 'agent'} @${m.from.name}` });
      } catch (e) {
        this.emit({ type: 'notice', level: 'warn', text: `Could not send the answer to @${m.from.name}: ${(e as Error).message}` });
      }
    }
  }

  private deliverAgentResult(run: RunMeta, text: string): void {
    this.emit({ type: 'agent_delivered', run });
    const how = run.status === 'cancelled' ? 'was stopped' : run.status === 'error' ? 'failed' : 'finished';
    const display = `Background agent "${run.description}" ${how}`;
    if (this.agent.busy) this.agent.inject(text, 'agent', display);
    else void this.submitInjected(text, display, 'agent');
  }

  /** Start a turn from a message that did not come from the editor (mail, background agent). */
  private async submitInjected(text: string, display: string, source: 'mail' | 'agent', tag?: string): Promise<void> {
    if (this.agent.busy || this.runningTurn) {
      this.agent.inject(text, source, display, tag);
      return;
    }
    this.mailReached(tag);
    const msg: Message = { id: newId('m'), role: 'user', parts: [{ type: 'text', text }], ts: Date.now(), display };
    this.emit({ type: 'user', message: msg, source });
    await this.runTurn(msg);
  }

  // ---- turns --------------------------------------------------------------------

  /** Submit what the user typed. Resolves when the turn ends. */
  async submit(input: UserInput, opts: { effort?: Effort } = {}): Promise<void> {
    if (this.agent.busy) {
      this.queue(input);
      return;
    }
    let text = input.text;
    // UserPromptSubmit hooks can block the prompt or add context.
    let hookContext: string | undefined;
    if (this.hooks.has('UserPromptSubmit')) {
      const h = await this.hooks.run('UserPromptSubmit', { prompt: text });
      if (h.block) {
        this.emit({ type: 'notice', level: 'warn', text: `Prompt blocked by hook${h.reason ? `: ${h.reason}` : ''}` });
        return;
      }
      hookContext = h.context;
      // Another prompt may have started a turn while the hook ran (typed here and sent from a phone at once).
      if (this.agent.busy) {
        this.queue(input);
        return;
      }
    }
    const msg = buildUserMessage({ ...input, text }, this.host.cwd, this.readFiles);
    if (hookContext) msg.parts.push({ type: 'text', text: hookContext, synthetic: true });
    this.addModeReminder(msg);
    for (const p of this.agent.takePending()) {
      msg.parts.push({ type: 'text', text: p.text }, ...(p.images ?? []));
      this.mailReached(p.tag);
    }
    this.sessionMail = 0;
    for (const t of this.heldMail.splice(0)) msg.parts.push({ type: 'text', text: t });
    addHistory({ text: input.display, cwd: this.cwd, ts: Date.now(), pastes: input.pastes && Object.keys(input.pastes).length ? input.pastes : undefined });

    const meta = this.chat.meta;
    meta.prompts++;
    meta.lastPrompt = input.display.slice(0, 300);
    meta.firstPrompt ??= input.display.slice(0, 300);
    meta.model = this.model.ref;
    this.maybeTitle();
    let effort = opts.effort;
    if (!effort && /\bultrathink\b/i.test(text)) {
      const choices = effortChoices(this.model);
      effort = choices.includes('max') ? 'max' : choices.includes('xhigh') ? 'xhigh' : undefined;
    }
    this.emit({ type: 'user', message: msg, source: 'prompt' });
    await this.runTurn(msg, effort);
  }

  private addModeReminder(msg: Message): void {
    const prev = this.lastModeSent;
    if (this.mode === 'plan' && prev !== 'plan') msg.parts.push({ type: 'text', text: PLAN_MODE_REMINDER, synthetic: true });
    else if (this.mode !== 'plan' && prev === 'plan') msg.parts.push({ type: 'text', text: PLAN_MODE_OFF_REMINDER, synthetic: true });
    this.lastModeSent = this.mode;
  }

  private async runTurn(msg: Message, effort?: Effort): Promise<void> {
    this.turnId = msg.id;
    this.checkpointed.clear();
    this.turnStart = Date.now();
    this.live?.update({ busy: true });
    this.emit({ type: 'busy', busy: true });
    let interrupted = false;
    let result: { text: string; interrupted: boolean; error?: string } | undefined;
    const p = (async () => {
      try {
        result = await this.agent.run(msg, { effort });
        interrupted = result.interrupted;
      } finally {
        this.chat.meta.workMs += Date.now() - this.turnStart;
        this.chat.saveMeta();
        this.live?.update({ busy: false, title: this.chat.meta.title });
        this.emit({ type: 'busy', busy: false });
      }
    })();
    this.runningTurn = p;
    try {
      await p;
    } finally {
      this.runningTurn = null;
      this.answerMail(result);
    }
    // Messages that arrived after the final answer start the next turn (not after an interrupt:
    // the user is taking over, and queued prompts go back to the input box).
    if (!interrupted && this.agent.hasPending() && !this.agent.busy) {
      const items = this.agent.takePending();
      for (const i of items) this.mailReached(i.tag);
      const next: Message = { id: newId('m'), role: 'user', parts: items.flatMap((i) => [{ type: 'text' as const, text: i.text }, ...(i.images ?? [])]), ts: Date.now(), display: items.map((i) => i.display ?? i.text).join('\n') };
      this.addModeReminder(next);
      for (const i of items) this.emit({ type: 'user', message: { ...next, display: undefined, parts: [{ type: 'text', text: i.display ?? i.text }, ...(i.images ?? [])] }, source: i.source });
      await this.runTurn(next);
    }
  }

  /** Enter while the agent works: delivered after the current tool calls, within the same turn. */
  queue(input: UserInput): void {
    addHistory({ text: input.display, cwd: this.cwd, ts: Date.now(), pastes: input.pastes && Object.keys(input.pastes).length ? input.pastes : undefined });
    this.agent.inject(input.text, 'queue', input.display, undefined, input.images);
    this.control?.touch();
    // If the main agent is waiting on sub-agents, they go on in the background so it reads this now
    // (the user may be asking to stop one).
    this.subagents.detachForeground();
  }

  interrupt(): void {
    this.agent.interrupt();
  }

  /** Run a custom command (/name args): its text is the prompt. Resolves when the turn ends. */
  async runCustomCommand(name: string, args: string): Promise<void> {
    const c = this.commands.find((x) => x.name === name);
    if (!c) throw new SessionError(`Unknown command /${name}`);
    const text = expandCommand(c.body, args, this.cwd);
    if (c.model) {
      try {
        this.setModel(c.model);
      } catch { /* keep the current model */ }
    }
    await this.submit({ text, display: `/${name}${args ? ' ' + args : ''}`, images: [] });
  }

  private shellRuns = new Set<() => void>();
  get shellRunning(): boolean {
    return this.shellRuns.size > 0;
  }
  stopShells(): void {
    for (const stop of this.shellRuns) stop();
  }

  /**
   * `!command` for a window: run in the user's shell without holding anything up. Everybody who looks sees its output as
   * it comes; the agent gets it with the next message, or at its next step.
   */
  runShell(command: string): Promise<number | null> {
    const shell = userShell(this.config.bash.shell);
    const id = newId('sh');
    const started = Date.now();
    this.emit({ type: 'shell', phase: 'start', id, command });
    const child = spawn(shell, ['-c', command], { cwd: this.cwd, env: { ...process.env, PAGER: 'cat', GIT_PAGER: 'cat', GIT_TERMINAL_PROMPT: '0' }, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true });
    const buf = new OutputBuffer();
    let told = 0;
    const onData = (d: Buffer) => {
      buf.push(d);
      if (Date.now() - told < 150) return;
      told = Date.now();
      this.emit({ type: 'shell', phase: 'progress', id, command, text: stripAnsi(buf.last(4000)) });
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const stop = () => {
      try {
        if (process.platform === 'win32') child.kill();
        else process.kill(-child.pid!, 'SIGTERM');
      } catch { /* gone */ }
    };
    this.shellRuns.add(stop);
    const late = setTimeout(stop, this.config.bash.timeoutMs);
    return new Promise((resolve) => {
      let over = false;
      const end = (code: number | null, said?: string) => {
        if (over) return;
        over = true;
        clearTimeout(late);
        this.shellRuns.delete(stop);
        const all = said ?? stripAnsi(buf.text());
        this.agent.inject(shellText(command, all, code), 'system');
        this.emit({ type: 'shell', phase: 'end', id, command, text: all, code, ms: Date.now() - started });
        resolve(code);
      };
      child.on('error', (e) => end(null, e.message));
      child.on('close', (code) => end(code));
    });
  }

  // ---- settings -----------------------------------------------------------------

  setMode(mode: PermissionMode): void {
    this.mode = mode;
    this.emit({ type: 'mode', mode });
  }

  cycleMode(): PermissionMode {
    const cycle = this.config.modeCycle.length ? this.config.modeCycle : (['auto', 'ask', 'plan'] as PermissionMode[]);
    const i = cycle.indexOf(this.mode);
    const next = cycle[(i + 1) % cycle.length]!;
    this.setMode(next);
    return next;
  }

  setModel(ref: string, effort?: Effort): ResolvedModel {
    const m = resolveModel(this.config, ref);
    if (!m) throw new SessionError(`Unknown model "${ref}"`);
    const before = JSON.stringify(serversForModel(this.config, this.model).computer ?? null);
    this.model = m;
    if (this.mcp && JSON.stringify(serversForModel(this.config, m).computer ?? null) !== before) {
      // The next request waits (bounded) for the computer server to come back in the new mode.
      const restart = this.mcp.setServers(serversForModel(this.config, m)).then(() => {
        this.agent.system = this.buildSystem();
      });
      this.mcpReady = Promise.race([restart.catch(() => {}), new Promise<void>((r) => setTimeout(r, 15_000).unref())]);
    }
    this.effort = this.clampEffort(effort ?? this.effort);
    this.agent.effort = this.effort;
    this.agent.setModel(m, this.buildSystem());
    this.chat.meta.model = m.ref;
    this.chat.saveMeta();
    this.live?.update({ model: m.name });
    this.emit({ type: 'model', model: m, effort: this.effort });
    return m;
  }

  setEffort(e: Effort): Effort {
    this.effort = this.clampEffort(e);
    this.agent.effort = this.effort;
    this.emit({ type: 'model', model: this.model, effort: this.effort });
    return this.effort;
  }

  reloadConfig(): void {
    this.loaded = loadConfig(this.cwd);
    setGlobalProxy(this.config.proxy);
    const m = resolveModel(this.config, this.model.ref);
    if (m) {
      this.model = m;
      this.agent.setModel(m, this.agent.system);
    }
  }

  /** Apply the configured MCP servers now (after /mcp or /computer changes). */
  async applyMcpServers(): Promise<void> {
    this.reloadConfig();
    const servers = serversForModel(this.config, this.model);
    if (!this.mcp) {
      if (!this.opts.mcpFactory || !Object.values(servers).some((s) => !s.disabled)) return;
      this.mcp = this.opts.mcpFactory({ ...this.config, mcpServers: servers }, this.cwd);
      await this.mcp.start().catch(() => {});
    } else {
      await this.mcp.setServers(servers);
    }
    // Server instructions are part of the system prompt.
    this.agent.setModel(this.model, this.buildSystem());
  }

  // ---- titles -------------------------------------------------------------------

  userPrompts(): string[] {
    return this.display
      .filter((m) => m.role === 'user' && !m.compactSummary && m.parts.some((p) => p.type === 'text' && !p.synthetic))
      .map((m) => m.display ?? m.parts.filter((p) => p.type === 'text' && !p.synthetic).map((p) => (p as { text: string }).text).join('\n'))
      .filter((t) => t && !t.startsWith('[Request interrupted'));
  }

  private maybeTitle(force = false): void {
    const meta = this.chat.meta;
    if (meta.titleLocked || !this.config.titles.enabled || this.titleBusy) return;
    if (!force && this.titleConfident && meta.title !== 'New chat') return;
    if (!force && meta.prompts > 8) return;
    const prompts = [...this.userPrompts(), meta.lastPrompt ?? ''].filter(Boolean);
    if (!prompts.length) return;
    this.titleBusy = true;
    const model = this.smallModel();
    void this.agent
      .sideQuery(titlePrompt(prompts, meta.title), { model, system: TITLE_SYSTEM, effort: 'low' })
      .then(({ text }) => {
        const t = parseTitle(text);
        if (!t || meta.titleLocked) return;
        this.titleConfident = t.confident;
        if (t.title !== meta.title) this.applyTitle(t.title);
      })
      .catch(() => {
        if (meta.title === 'New chat') this.applyTitle(fallbackTitle(prompts[0]!));
      })
      .finally(() => {
        this.titleBusy = false;
      });
  }

  private applyTitle(title: string): void {
    this.chat.meta.title = title;
    this.chat.saveMeta();
    this.live?.update({ title });
    this.emit({ type: 'title', title });
  }

  /** Manual rename locks the title. An empty name re-enables automatic titles and regenerates one. */
  rename(title: string): void {
    const t = title.trim();
    if (!t) {
      this.chat.meta.titleLocked = false;
      this.titleConfident = false;
      this.maybeTitle(true);
      return;
    }
    this.chat.meta.titleLocked = true;
    this.applyTitle(t);
  }

  // ---- checkpoints & rewind -------------------------------------------------------

  /** Save a file's original content the first time it changes in this turn. */
  checkpoint(absPath: string): void {
    if (!this.turnId || this.checkpointed.has(absPath)) return;
    this.checkpointed.add(absPath);
    let backup: string | null = null;
    if (existsSync(absPath)) {
      backup = join(this.chat.backupsDir, `${newId('b')}`);
      try {
        copyFileSync(absPath, backup);
      } catch {
        backup = null;
      }
    }
    this.chat.append({ t: 'checkpoint', ts: Date.now(), msgId: this.turnId, file: absPath, backup });
  }

  /** User prompts that can be rewound to, newest last. */
  rewindPoints(): Array<{ id: string; text: string; ts: number; files: number }> {
    const events = this.chat.events();
    const filesByTurn = new Map<string, Set<string>>();
    for (const ev of events) if (ev.t === 'checkpoint') (filesByTurn.get(ev.msgId) ?? filesByTurn.set(ev.msgId, new Set()).get(ev.msgId)!).add(ev.file);
    const pts: Array<{ id: string; text: string; ts: number; files: number }> = [];
    for (const m of this.display) {
      if (m.role !== 'user' || m.compactSummary) continue;
      const t = splitShells(m.display ?? m.parts.filter((p) => p.type === 'text' && !p.synthetic).map((p) => (p as { text: string }).text).join('\n')).text;
      if (!t || t.startsWith('[Request interrupted')) continue;
      if (m.parts.every((p) => p.type === 'tool_result' || (p.type === 'text' && p.synthetic))) continue;
      pts.push({ id: m.id, text: t, ts: m.ts, files: 0 });
    }
    // Count files changed from each point onward.
    const order = pts.map((p) => p.id);
    for (let i = 0; i < pts.length; i++) {
      const s = new Set<string>();
      for (const id of order.slice(i)) for (const f of filesByTurn.get(id) ?? []) s.add(f);
      pts[i]!.files = s.size;
    }
    return pts;
  }

  /**
   * Rewind to just before the user message `msgId`.
   * code: restore files changed since then. conversation: drop the messages from there on.
   */
  rewind(msgId: string, opts: { code: boolean; conversation: boolean }): { restored: string[]; prompt?: string } {
    if (this.agent.busy) throw new SessionError('Wait for the current turn to finish (Esc to interrupt).');
    const target = this.display.find((m) => m.id === msgId);
    const restored: string[] = [];
    if (opts.code) {
      const turnIds = new Set<string>();
      let on = false;
      for (const m of this.display) {
        if (m.id === msgId) on = true;
        if (on && m.role === 'user') turnIds.add(m.id);
      }
      const firstBackup = new Map<string, string | null>();
      for (const ev of this.chat.events()) {
        if (ev.t === 'checkpoint' && turnIds.has(ev.msgId) && !firstBackup.has(ev.file)) firstBackup.set(ev.file, ev.backup);
      }
      for (const [file, backup] of firstBackup) {
        try {
          if (backup && existsSync(backup)) {
            mkdirSync(dirname(file), { recursive: true });
            writeFileSync(file, readFileSync(backup));
          } else if (!backup) {
            rmSync(file, { force: true });
          }
          restored.push(file);
          this.readFiles.delete(file);
        } catch { /* leave it */ }
      }
    }
    let prompt: string | undefined;
    if (opts.conversation && target) {
      prompt = splitShells(target.display ?? target.parts.filter((p) => p.type === 'text' && !p.synthetic).map((p) => (p as { text: string }).text).join('\n')).text;
      this.chat.append({ t: 'rewind', ts: Date.now(), to: msgId });
      const r = replay(this.chat.events());
      this.display = r.display;
      this.todos = r.todos;
      this.compactions = r.compactions;
      this.agent.resetMessages(r.context);
      this.lastModeSent = null;
      this.chat.saveMeta();
      this.control?.reset();
    }
    return { restored, prompt };
  }

  // ---- chats --------------------------------------------------------------------

  /** Start a fresh chat in this session (same directory and settings). */
  newChat(): void {
    if (this.agent.busy) this.agent.interrupt();
    this.chat.saveMeta();
    this.chat = new ChatStore(newChatMeta(this.cwd, this.model.ref));
    this.display = [];
    this.todos = [];
    this.compactions = [];
    this.readFiles.clear();
    this.recent = [];
    this.titleConfident = false;
    this.lastModeSent = null;
    this.agent.resetMessages([]);
    this.agent.totalUsage = emptyUsage();
    this.live?.update({ chatId: this.chat.meta.id, title: this.chat.meta.title });
    this.control?.reset();
    this.emit({ type: 'title', title: this.chat.meta.title });
  }

  fork(): ChatStore | undefined {
    this.chat.saveMeta();
    if (!this.chat.exists) return undefined;
    const copy = forkChat(this.chat.meta.id);
    if (!copy) return undefined;
    this.chat = copy;
    this.live?.update({ chatId: copy.meta.id, title: copy.meta.title });
    this.emit({ type: 'title', title: copy.meta.title });
    return copy;
  }

  async compact(instructions?: string): Promise<boolean> {
    if (this.agent.busy) throw new SessionError('Wait for the current turn to finish.');
    this.emit({ type: 'busy', busy: true });
    try {
      return await this.agent.compactNow({ auto: false, instructions });
    } finally {
      this.chat.saveMeta();
      this.emit({ type: 'busy', busy: false });
    }
  }

  // ---- info ---------------------------------------------------------------------

  contextInfo() {
    const limit = effectiveLimit(this.config, this.model);
    const used = this.agent.contextTokens();
    const system = Math.ceil(this.agent.system.length / 4);
    const toolSchemas = this.agent.activeTools();
    const builtin = Math.ceil(JSON.stringify(toolSchemas.filter((t) => t.kind !== 'mcp').map((t) => [t.name, t.description, t.parameters])).length / 4);
    const mcpTools = toolSchemas.filter((t) => t.kind === 'mcp');
    const mcp = mcpTools.length ? Math.ceil(JSON.stringify(mcpTools.map((t) => [t.name, t.description, t.parameters])).length / 4) : 0;
    let messages = 0;
    for (const m of this.agent.messages) messages += estimateMessage(m);
    return {
      used,
      limit,
      window: this.model.context,
      trigger: compactTrigger(this.config, this.model),
      mode: this.config.compact.mode,
      system,
      tools: builtin,
      mcp,
      messages,
      messageCount: this.agent.messages.length,
    };
  }

  usage(): Usage {
    return this.chat.meta.usage;
  }

  usageByModel(): Array<{ model: string; kind: string; usage: Usage }> {
    const map = new Map<string, { model: string; kind: string; usage: Usage }>();
    for (const ev of this.chat.events()) {
      if (ev.t !== 'usage') continue;
      const kind = ev.kind === 'turn' ? 'main' : ev.kind;
      const key = `${ev.model}|${kind}`;
      const cur = map.get(key) ?? { model: ev.model, kind, usage: emptyUsage() };
      cur.usage = {
        input: cur.usage.input + ev.usage.input,
        cacheRead: cur.usage.cacheRead + ev.usage.cacheRead,
        cacheWrite: cur.usage.cacheWrite + ev.usage.cacheWrite,
        output: cur.usage.output + ev.usage.output,
        reasoning: cur.usage.reasoning + ev.usage.reasoning,
        cost: cur.usage.cost + ev.usage.cost,
      };
      map.set(key, cur);
    }
    return [...map.values()];
  }

  runningShells(): number {
    return shells.runningCount();
  }

  async close(): Promise<void> {
    try {
      this.agent.interrupt();
      this.stopShells();
      this.subagents.cancelAll();
      this.chat.saveMeta();
    } catch { /* ignore */ }
    this.control?.close();
    this.live?.close();
    try {
      await this.mcp?.close();
    } catch { /* ignore */ }
  }
}
