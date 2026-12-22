// Sub-agents: independent agent loops with their own context, run in-process.
// Each writes a run log that `coding watch <id>` can follow from another terminal.
import type { AgentSpawnRequest, Tool, ToolHost, ToolResult } from '../tools/types.js';
import { ok, fail } from '../tools/types.js';
import type { Config, PermissionMode } from '../config/config.js';
import { resolveModel, type ResolvedModel } from '../config/models.js';
import { addUsage, emptyUsage, type Effort, type Message, type Usage } from '../core/types.js';
import { Agent, type AgentEvent, type PermissionAnswer, type PermissionRequest } from './agent.js';
import type { AgentDefinition, Skill } from './context.js';
import { buildSystemPrompt } from './prompt.js';
import { RunLog, type RunMeta } from '../store/runs.js';
import { newId } from '../util/fsx.js';
import type { Todo } from '../store/chats.js';
import { formatDuration, formatTokens } from '../tui/ansi.js';
import type { Hooks } from './hooks.js';

export interface SubagentEvent {
  type: 'subagent';
  callId: string;
  run: RunMeta;
  activity: string[];
  tokens: number;
  background: boolean;
  phase: 'start' | 'progress' | 'end';
}

export interface SubagentParent {
  config(): Config;
  model(): ResolvedModel;
  effort(): Effort;
  mode(): PermissionMode;
  cwd(): string;
  sessionId?: string;
  chatId?: string;
  tools(): Tool[];
  skills(): Skill[];
  definitions(): AgentDefinition[];
  checkpoint(absPath: string): void;
  requestPermission?(req: PermissionRequest, signal: AbortSignal): Promise<PermissionAnswer>;
  hooks?: Hooks;
  onUsage(u: Usage, model: ResolvedModel): void;
  onEvent(e: SubagentEvent): void;
  /** Background run finished: deliver the result to the main agent. */
  deliver(run: RunMeta, text: string): void;
  proxy(): string | undefined;
  onRunStart?(run: RunMeta): void;
  /** Instructions of the connected MCP servers, for agents that get MCP tools. */
  mcpInstructions?(): Array<{ server: string; text: string }> | undefined;
}

const EXCLUDED = new Set(['Agent', 'StopAgent', 'AskUserQuestion', 'ExitPlanMode', 'SendMessage', 'ListSessions', 'ReadSession', 'RenameSession']);

interface Running {
  meta: RunMeta;
  agent: Agent;
  log: RunLog;
  abort: AbortController;
  /** Set while the main agent waits on this run: lets the run go on in the background instead. */
  detach?: () => void;
}

export class Subagents {
  readonly running = new Map<string, Running>();

  constructor(private parent: SubagentParent) {}

  list(): RunMeta[] {
    return [...this.running.values()].map((r) => r.meta);
  }

  cancel(runId: string): boolean {
    const r = this.running.get(runId);
    if (!r) return false;
    r.abort.abort();
    return true;
  }

  cancelAll(): void {
    for (const r of this.running.values()) r.abort.abort();
  }

  /** Runs the main agent is waiting on. */
  foreground(): RunMeta[] {
    return [...this.running.values()].filter((r) => r.detach).map((r) => r.meta);
  }

  /**
   * Let every run the main agent waits on go on in the background: its Agent call returns at once and the
   * result is delivered later. Used when the user interrupts the turn or sends a message, so neither one
   * throws away an agent's work and the main agent can read the message (and stop the agent if asked).
   */
  detachForeground(): number {
    let n = 0;
    for (const r of this.running.values()) {
      if (!r.detach) continue;
      r.detach();
      n++;
    }
    return n;
  }

  /** StopAgent: stop a run by id (or a unique prefix/suffix of it); without an id, the only running one. */
  stop(id?: string): { ok: boolean; text: string } {
    const runs = [...this.running.values()];
    const list = () => runs.map((x) => `${x.meta.id} ("${x.meta.description}")`).join(', ');
    if (!runs.length) return { ok: false, text: 'No agents are running.' };
    const want = id?.trim();
    let r: Running | undefined;
    if (want) {
      r = this.running.get(want);
      if (!r) {
        const hits = runs.filter((x) => x.meta.id.startsWith(want) || x.meta.id.endsWith(want));
        if (hits.length === 1) r = hits[0];
      }
      if (!r) return { ok: false, text: `No running agent has id "${want}". Running: ${list()}.` };
    } else if (runs.length === 1) {
      r = runs[0]!;
    } else {
      return { ok: false, text: `Several agents are running; give the id of the one to stop: ${list()}.` };
    }
    r.abort.abort();
    return { ok: true, text: `Stopped agent "${r.meta.description}" (${r.meta.id}). Whatever it had found is delivered to you as its result.` };
  }

  private toolsFor(def: AgentDefinition): Tool[] {
    let tools = this.parent.tools().filter((t) => !EXCLUDED.has(t.name));
    if (def.tools?.length && !def.tools.includes('*')) {
      const allow = def.tools;
      tools = tools.filter((t) => allow.some((a) => a === t.name || (a.endsWith('*') && t.name.startsWith(a.slice(0, -1)))));
    }
    if (def.readOnly) tools = tools.filter((t) => t.readOnly === true || t.name === 'Bash' || typeof t.readOnly === 'function');
    return tools;
  }

  async spawn(req: AgentSpawnRequest, signal: AbortSignal, callId: string): Promise<ToolResult> {
    const defs = this.parent.definitions();
    const typeName = (req.type ?? 'general').trim();
    const def = defs.find((d) => d.name === typeName) ?? defs.find((d) => d.name.toLowerCase() === typeName.toLowerCase()) ?? (typeName === 'general-purpose' ? defs[0] : undefined);
    if (!def) return fail(`Unknown agent type "${typeName}". Available: ${defs.map((d) => d.name).join(', ')}`);
    const cfg = this.parent.config();
    const wanted = req.model ?? (def.model && def.model !== 'inherit' ? def.model : undefined) ?? cfg.subagentModel;
    const model = (wanted ? resolveModel(cfg, wanted) : undefined) ?? this.parent.model();
    const effort = ((def.effort as Effort) || this.parent.effort()) as Effort;
    const runId = newId('a').slice(-10);
    const meta: RunMeta = {
      id: runId,
      description: req.description,
      prompt: req.prompt,
      type: def.name,
      model: model.name,
      parentSession: this.parent.sessionId,
      parentChat: this.parent.chatId,
      cwd: this.parent.cwd(),
      pid: process.pid,
      status: 'running',
      started: Date.now(),
      toolCalls: 0,
    };
    const log = new RunLog(meta);
    log.event({ t: 'note', text: `${def.name} agent · ${model.name} · effort ${effort}` });
    const abort = new AbortController();
    let background = !!req.background;
    // Interrupting the main agent's turn does not stop an agent it waits on: the agent goes on in the
    // background (see detachForeground). It is stopped by StopAgent, /agents or closing the session.
    let detachNow: (() => void) | undefined;
    const onParentAbort = () => detachNow?.();
    if (!req.background) signal.addEventListener('abort', onParentAbort, { once: true });

    let todos: Todo[] = [];
    const readFiles = new Map<string, number>();
    const parentMode = this.parent.mode();
    const mode: PermissionMode = def.readOnly ? 'plan' : parentMode === 'plan' ? 'plan' : parentMode;
    const host: ToolHost = {
      config: cfg,
      cwd: this.parent.cwd(),
      readFiles,
      checkpoint: (p) => this.parent.checkpoint(p),
      get todos() {
        return todos;
      },
      setTodos: (t) => {
        todos = t;
      },
      depth: 1,
      agentId: runId,
      mode: () => mode,
    };
    const activity: string[] = [];
    let usage: Usage = emptyUsage();
    let tokens = 0;
    const emitProgress = (phase: SubagentEvent['phase']) =>
      this.parent.onEvent({ type: 'subagent', callId, run: { ...meta }, activity: activity.slice(-3), tokens, background, phase });

    // An agent that gets MCP tools (computer use, …) also gets their servers' instructions.
    const mcpInstructions = this.toolsFor(def).some((t) => t.kind === 'mcp') ? this.parent.mcpInstructions?.() : undefined;
    const system = buildSystemPrompt({ cwd: host.cwd, model, skills: this.parent.skills(), agentPrompt: def.prompt, mcpInstructions });
    let textBuf = '';
    const flushText = () => {
      if (textBuf.trim()) log.event({ t: 'text', text: textBuf });
      textBuf = '';
    };
    const agent = new Agent({
      config: () => this.parent.config(),
      model,
      effort,
      system,
      tools: () => this.toolsFor(def),
      host,
      permissionState: { sessionAllow: [] },
      requestPermission: this.parent.requestPermission ? (r, s) => this.parent.requestPermission!({ ...r, agentLabel: req.description }, s) : undefined,
      hooks: this.parent.hooks,
      agentLabel: req.description,
      proxy: () => this.parent.proxy(),
      onUsage: (u, _kind, m) => {
        usage = addUsage(usage, u);
        this.parent.onUsage(u, m);
      },
      onEvent: (e: AgentEvent) => {
        switch (e.type) {
          case 'text_delta':
            textBuf += e.text;
            break;
          case 'assistant':
            flushText();
            break;
          case 'tool_start':
            flushText();
            meta.toolCalls++;
            activity.push(e.title);
            log.event({ t: 'tool', id: e.call.id, title: e.title, name: e.call.name });
            emitProgress('progress');
            break;
          case 'tool_end': {
            const out = e.result.content.filter((c) => c.type === 'text').map((c) => (c as { text: string }).text).join('\n');
            log.event({ t: 'tool_result', id: e.call.id, summary: e.result.summary ?? '', isError: e.result.isError, output: out.slice(0, 4000) });
            break;
          }
          case 'usage':
            tokens = e.turn.input + e.turn.cacheRead + e.turn.cacheWrite + e.turn.output;
            emitProgress('progress');
            break;
          case 'retry':
            log.event({ t: 'note', text: `Retrying (attempt ${e.attempt}): ${e.error}` });
            break;
          case 'notice':
            log.event({ t: 'note', text: e.text });
            break;
          case 'compact':
            if (e.phase === 'done') log.event({ t: 'note', text: 'Context compacted' });
            break;
          default:
            break;
        }
      },
    });
    const running: Running = { meta, agent, log, abort };
    this.running.set(runId, running);
    this.parent.onRunStart?.(meta);
    emitProgress('start');
    const abortAgent = () => agent.interrupt();
    abort.signal.addEventListener('abort', abortAgent, { once: true });

    const exec = async (): Promise<{ text: string; status: RunMeta['status']; error?: string }> => {
      const user: Message = { id: newId('m'), role: 'user', parts: [{ type: 'text', text: req.prompt }], ts: Date.now() };
      try {
        const r = await agent.run(user);
        flushText();
        if (r.interrupted) return { text: r.text, status: 'cancelled' };
        if (r.error) return { text: r.text, status: 'error', error: r.error };
        return { text: r.text, status: 'done' };
      } catch (e) {
        return { text: '', status: 'error', error: (e as Error).message };
      } finally {
        signal.removeEventListener('abort', onParentAbort);
        abort.signal.removeEventListener('abort', abortAgent);
        this.running.delete(runId);
      }
    };

    const finish = (r: { text: string; status: RunMeta['status']; error?: string }): ToolResult => {
      const ms = Date.now() - meta.started;
      const stats = `${meta.toolCalls} tool use${meta.toolCalls === 1 ? '' : 's'} · ${formatTokens(tokens)} tokens · ${formatDuration(ms)}`;
      log.finish(r.status, r.text || r.error, usage);
      meta.status = r.status;
      meta.finished = Date.now();
      emitProgress('end');
      if (r.status === 'cancelled') return fail(`Agent was interrupted.${r.text ? `\nPartial result:\n${r.text}` : ''}`, { summary: 'Interrupted', display: { kind: 'agent', agentId: runId, summary: `Interrupted · ${stats}` } });
      if (r.status === 'error') return fail(`Agent failed: ${r.error}${r.text ? `\nPartial result:\n${r.text}` : ''}`, { summary: `Failed · ${stats}`, display: { kind: 'agent', agentId: runId, summary: `Failed · ${stats}` } });
      return ok(r.text || '(the agent finished without a final message)', { summary: `Done (${stats})`, display: { kind: 'agent', agentId: runId, summary: `Done (${stats})` } });
    };

    const deliverLater = (done: ReturnType<typeof exec>) =>
      void done.then((r) => {
        const res = finish(r);
        const body = res.content.filter((c) => c.type === 'text').map((c) => (c as { text: string }).text).join('\n');
        this.parent.deliver(meta, `[Background agent "${req.description}" (${runId}) ${r.status === 'done' ? 'finished' : r.status}]\n${body}`);
      });

    if (req.background) {
      deliverLater(exec());
      return ok(`Agent "${req.description}" is running in the background (id ${runId}). Its result will be delivered to you when it finishes; continue with other work meanwhile.`, {
        summary: `Running in background (${runId})`,
        display: { kind: 'agent', agentId: runId, summary: 'Running in background' },
      });
    }

    // Foreground: wait for the result, unless the user interrupts the turn or sends a message first.
    const done = exec();
    const detached = new Promise<null>((resolve) => {
      detachNow = () => resolve(null);
      running.detach = detachNow;
    });
    if (signal.aborted) detachNow?.();
    const first = await Promise.race([done, detached]);
    running.detach = undefined;
    detachNow = undefined;
    if (first) return finish(first);
    background = true;
    log.event({ t: 'note', text: 'Continues in the background: the main agent no longer waits for it' });
    emitProgress('progress');
    deliverLater(done);
    return ok(
      `Agent "${req.description}" (id ${runId}) keeps working in the background: the user interrupted or sent a message, so you no longer wait for it. ` +
        `Its result will be delivered to you when it finishes. If the user asks to stop it, call StopAgent with id "${runId}".`,
      { summary: `Continues in background (${runId})`, display: { kind: 'agent', agentId: runId, summary: 'Continues in background' } },
    );
  }
}
