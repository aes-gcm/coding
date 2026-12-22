// The agent loop: request → stream → run tools → repeat, with permissions, hooks, queued messages,
// automatic context management and interruption. Used by the main session and by sub-agents.
import { salvageMarkupCalls } from './markup-calls.js';
import type { Config } from '../config/config.js';
import type { ResolvedModel } from '../config/models.js';
import { computeCost } from '../config/models.js';
import { addUsage, emptyUsage, promptTokens, type Effort, type ImagePart, type Message, type ModelResponse, type Part, type ToolCallPart, type ToolResultPart, type Usage } from '../core/types.js';
import { createProvider, streamWithRetry, AbortedError, ProviderError } from '../providers/index.js';
import type { Provider } from '../providers/base.js';
import type { Tool, ToolDisplay, ToolHost, ToolResult } from '../tools/types.js';
import { fail, isReadOnly, toolSchema } from '../tools/types.js';
import { decide, suggestRule, type PermissionState } from './permissions.js';
import type { Hooks } from './hooks.js';
import { buildSummaryMessage, compactTrigger, effectiveLimit, estimateMessage, estimateTokens, planTruncation, stripThinkingReplay, summaryRequestText, truncationNote } from './compact.js';
import { newId } from '../util/fsx.js';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { paths } from '../config/paths.js';

export type InjectSource = 'queue' | 'mail' | 'agent' | 'hook' | 'system';

/** A message waiting for the running turn. `tag` lets the session know when it reached the model (mail id). */
export interface PendingItem {
  text: string;
  source: InjectSource;
  display?: string;
  tag?: string;
  images?: ImagePart[];
}

const pendingParts = (p: PendingItem): Part[] => [{ type: 'text', text: p.text }, ...(p.images ?? [])];
/** A pending message as the user sees it. */
const pendingShown = (p: PendingItem): Message => ({ id: newId('m'), role: 'user', parts: [{ type: 'text', text: p.display ?? p.text }, ...(p.images ?? [])], ts: Date.now() });

export type AgentEvent =
  | { type: 'request_start' }
  | { type: 'text_delta'; text: string }
  | { type: 'thinking_start' }
  | { type: 'thinking_delta'; text: string }
  | { type: 'tool_input'; id: string; name: string; bytes: number }
  | { type: 'server_tool'; summary: string }
  | { type: 'assistant'; message: Message }
  | { type: 'user'; message: Message; source: InjectSource | 'prompt'; tag?: string }
  | { type: 'tool_start'; call: ToolCallPart; title: string; tool?: Tool }
  | { type: 'tool_progress'; id: string; text: string }
  | { type: 'tool_end'; call: ToolCallPart; title: string; result: ToolResult; ms: number }
  | { type: 'usage'; usage: Usage; turn: Usage }
  | { type: 'retry'; attempt: number; delayMs: number; error: string }
  | { type: 'compact'; phase: 'start' | 'done' | 'error'; kind: 'summarize' | 'truncate'; auto: boolean; before?: number; after?: number; error?: string }
  | { type: 'notice'; level: 'info' | 'warn' | 'error'; text: string }
  | { type: 'turn_end'; ms: number; usage: Usage; interrupted: boolean; error?: string; toolCalls: number };

export interface PermissionRequest {
  tool: Tool;
  input: Record<string, any>;
  title: string;
  preview?: ToolDisplay;
  suggestion: { rule: string; label: string };
  agentLabel?: string;
}
export type PermissionAnswer = { action: 'allow' } | { action: 'allow_always' } | { action: 'deny'; feedback?: string };

export type ContextReplaced =
  | { kind: 'compact'; summary: Message; before: number }
  | { kind: 'truncate'; keepFrom: string; note?: Message; before: number };

export interface AgentOptions {
  config: () => Config;
  model: ResolvedModel;
  effort: Effort;
  system: string;
  tools: () => Tool[];
  host: ToolHost;
  messages?: Message[];
  permissionState: PermissionState;
  requestPermission?: (req: PermissionRequest, signal: AbortSignal) => Promise<PermissionAnswer>;
  hooks?: Hooks;
  onEvent: (e: AgentEvent) => void;
  onMessage?: (m: Message) => void;
  onContextReplaced?: (ev: ContextReplaced) => void;
  onUsage?: (u: Usage, kind: string, model: ResolvedModel) => void;
  nativeWebSearch?: () => boolean;
  /** Model used for summaries (defaults to the agent's model, which reuses its prompt cache). */
  compactModel?: () => ResolvedModel | undefined;
  recentFiles?: () => string[];
  /** Resolves before the first request (e.g. MCP servers connecting). */
  ready?: () => Promise<void>;
  agentLabel?: string;
  cacheKey?: string;
  proxy?: () => string | undefined;
}

const MAX_RESULT_CHARS = 120_000;

function textOf(parts: Part[]): string {
  return parts.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join('');
}

/** Light validation and coercion of tool input against its JSON schema. */
export function validateInput(schema: Record<string, any>, input: Record<string, any>): string | null {
  const props = (schema.properties ?? {}) as Record<string, any>;
  for (const k of (schema.required ?? []) as string[]) {
    if (input[k] === undefined || input[k] === null) return `Missing required parameter "${k}".`;
  }
  for (const [k, v] of Object.entries(input)) {
    const t = props[k]?.type;
    if (!t || v === undefined || v === null) continue;
    if (t === 'number' || t === 'integer') {
      if (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v))) input[k] = Number(v);
      else if (typeof v !== 'number') return `Parameter "${k}" must be a number.`;
    } else if (t === 'boolean') {
      if (v === 'true' || v === 'false') input[k] = v === 'true';
      else if (typeof v !== 'boolean') return `Parameter "${k}" must be a boolean.`;
    } else if (t === 'string') {
      if (typeof v === 'number' || typeof v === 'boolean') input[k] = String(v);
      else if (typeof v !== 'string') return `Parameter "${k}" must be a string.`;
    } else if (t === 'array') {
      if (typeof v === 'string') {
        try {
          const parsed = JSON.parse(v);
          if (Array.isArray(parsed)) input[k] = parsed;
          else return `Parameter "${k}" must be an array.`;
        } catch {
          return `Parameter "${k}" must be an array.`;
        }
      } else if (!Array.isArray(v)) return `Parameter "${k}" must be an array.`;
    } else if (t === 'object' && (typeof v !== 'object' || Array.isArray(v))) {
      if (typeof v === 'string') {
        try {
          input[k] = JSON.parse(v);
          continue;
        } catch { /* fall through */ }
      }
      return `Parameter "${k}" must be an object.`;
    }
  }
  return null;
}

/** Keep stored displays small: outputs are already in the content. */
function compactDisplay(d: ToolDisplay | undefined): ToolDisplay | undefined {
  if (!d) return undefined;
  if (d.kind === 'output') return { ...d, text: d.text.length > 20_000 ? d.text.slice(0, 20_000) : d.text };
  if (d.kind === 'diff' && d.diff.length > 100_000) return { ...d, diff: d.diff.slice(0, 100_000) };
  return d;
}

function capResult(r: ToolResult): ToolResult {
  let total = 0;
  for (const c of r.content) if (c.type === 'text') total += c.text.length;
  if (total <= MAX_RESULT_CHARS) return r;
  const full = r.content.filter((c) => c.type === 'text').map((c) => (c as { text: string }).text).join('\n');
  let note = '';
  try {
    mkdirSync(paths.tmp, { recursive: true });
    const f = join(paths.tmp, `tool-result-${Date.now()}.txt`);
    writeFileSync(f, full);
    note = ` Full output saved to ${f} (read it in parts if needed).`;
  } catch { /* ignore */ }
  const head = full.slice(0, MAX_RESULT_CHARS * 0.6);
  const tail = full.slice(-MAX_RESULT_CHARS * 0.3);
  const text = `${head}\n\n… [${full.length - head.length - tail.length} characters omitted.${note}] …\n\n${tail}`;
  return { ...r, content: [{ type: 'text', text }, ...r.content.filter((c) => c.type === 'image')] };
}

export class Agent {
  messages: Message[];
  model: ResolvedModel;
  effort: Effort;
  system: string;
  provider: Provider;
  busy = false;
  /** Real token count for messages[0..count), from the last response's usage. */
  private known = { tokens: 0, count: 0 };
  private abort?: AbortController;
  private pending: PendingItem[] = [];
  totalUsage: Usage = emptyUsage();

  constructor(private o: AgentOptions) {
    this.messages = o.messages ? [...o.messages] : [];
    this.model = o.model;
    this.effort = o.effort;
    this.system = o.system;
    this.provider = createProvider(o.model, o.proxy?.());
  }

  get config(): Config {
    return this.o.config();
  }

  setModel(model: ResolvedModel, system?: string): void {
    this.model = model;
    this.provider = createProvider(model, this.o.proxy?.());
    if (system) this.system = system;
    this.known = { tokens: 0, count: 0 };
  }

  /** Reset after the context was replaced from outside (rewind, resume). */
  resetMessages(messages: Message[]): void {
    this.messages = [...messages];
    this.known = { tokens: 0, count: 0 };
  }

  private emit(e: AgentEvent): void {
    try {
      this.o.onEvent(e);
    } catch { /* UI errors must not break the loop */ }
  }

  private push(m: Message): void {
    this.messages.push(m);
    this.o.onMessage?.(m);
  }

  activeTools(): Tool[] {
    return this.o.tools().filter((t) => !t.enabled || t.enabled(this.o.host));
  }

  private baseTokens(): number {
    return Math.ceil((this.system.length + JSON.stringify(this.activeTools().map(toolSchema)).length) / 4);
  }

  /** Current context size in tokens: exact up to the last response, estimated after it. */
  contextTokens(): number {
    const count = Math.min(this.known.count, this.messages.length);
    if (count > 0 && this.known.tokens > 0) return this.known.tokens + estimateTokens(this.messages.slice(count));
    return this.baseTokens() + estimateTokens(this.messages);
  }

  contextLimit(): number {
    return effectiveLimit(this.config, this.model);
  }

  /** Queue a message for the running turn (delivered after the current tool calls), or for the next one. */
  inject(text: string, source: InjectSource, display?: string, tag?: string, images?: ImagePart[]): void {
    this.pending.push({ text, source, display, ...(tag ? { tag } : {}), ...(images?.length ? { images } : {}) });
  }

  takePending(): PendingItem[] {
    const p = this.pending;
    this.pending = [];
    return p;
  }

  hasPending(): boolean {
    return this.pending.length > 0;
  }

  /** Display text of queued user messages, oldest first. */
  queued(): string[] {
    return this.pending.filter((p) => p.source === 'queue').map((p) => p.display ?? p.text);
  }

  /** Remove queued user messages (Up arrow pulls them back into the editor). */
  unqueue(): string[] {
    const mine = this.pending.filter((p) => p.source === 'queue');
    this.pending = this.pending.filter((p) => p.source !== 'queue');
    return mine.map((p) => p.display ?? p.text);
  }

  interrupt(): void {
    this.abort?.abort();
  }

  get signal(): AbortSignal | undefined {
    return this.abort?.signal;
  }

  /** Messages that arrived while the model answered, as one user message; each shown as itself. */
  private pendingMessage(): Message | null {
    const items = this.takePending();
    if (!items.length) return null;
    const m: Message = { id: newId('m'), role: 'user', parts: items.flatMap(pendingParts), ts: Date.now(), display: items.map((p) => p.display ?? p.text).join('\n') };
    for (const p of items) {
      this.emit({ type: 'user', message: pendingShown(p), source: p.source, tag: p.tag });
    }
    return m;
  }

  /** Run one user turn to completion. */
  async run(user: Message, opts: { effort?: Effort } = {}): Promise<{ text: string; usage: Usage; interrupted: boolean; error?: string; toolCalls: number }> {
    if (this.busy) throw new Error('agent is busy');
    this.busy = true;
    const ac = new AbortController();
    this.abort = ac;
    const signal = ac.signal;
    const start = Date.now();
    let turnUsage = emptyUsage();
    let toolCalls = 0;
    let interrupted = false;
    let error: string | undefined;
    let lastText = '';
    const effort = opts.effort ?? this.effort;
    this.push(user);

    const addUsageOf = (u: Usage, kind: string, model: ResolvedModel) => {
      turnUsage = addUsage(turnUsage, u);
      this.totalUsage = addUsage(this.totalUsage, u);
      this.o.onUsage?.(u, kind, model);
      this.emit({ type: 'usage', usage: u, turn: turnUsage });
    };

    try {
      // Every turn: servers may be (re)starting after a model switch or /mcp change.
      if (this.o.ready) await this.o.ready().catch(() => {});
      let stopHookRuns = 0;
      let pauses = 0;
      for (let step = 0; ; step++) {
        if (signal.aborted) throw new AbortedError();
        await this.manageContext(step > 0, signal, addUsageOf);

        let resp: ModelResponse;
        const partial = { text: '' };
        try {
          resp = await this.request(signal, effort, partial);
        } catch (e) {
          if (e instanceof ProviderError && e.contextOverflow && this.config.compact.mode !== 'off') {
            this.emit({ type: 'notice', level: 'warn', text: 'Context limit exceeded; compacting and retrying.' });
            await this.compactNow({ auto: true, midTurn: true, signal, addUsage: addUsageOf, force: true });
            resp = await this.request(signal, effort, partial);
          } else {
            if (e instanceof AbortedError || signal.aborted) {
              if (partial.text.trim()) {
                const m: Message = { id: newId('m'), role: 'assistant', parts: [{ type: 'text', text: partial.text }], ts: Date.now(), model: this.model.ref };
                this.push(m);
                this.emit({ type: 'assistant', message: m });
              }
            }
            throw e;
          }
        }
        addUsageOf(resp.usage, 'turn', this.model);

        if (signal.aborted) {
          // Interrupted as the response completed: keep its text, run nothing, deliver nothing.
          const text = textOf(resp.parts);
          if (text.trim()) {
            const m: Message = { id: newId('m'), role: 'assistant', parts: [{ type: 'text', text }], ts: Date.now(), model: this.model.ref, usage: resp.usage };
            this.push(m);
            this.emit({ type: 'assistant', message: m });
          }
          throw new AbortedError();
        }

        if (resp.stopReason === 'refusal') {
          // Discard partial output of a declined request; nothing from it is run.
          this.emit({ type: 'notice', level: 'error', text: `The model declined this request${resp.stopDetail ? ` (${resp.stopDetail})` : ''}.` });
          break;
        }

        if (!resp.parts.some((p) => p.type === 'tool_call')) {
          // A call written as markup in the reasoning or text (DeepSeek) would otherwise end the turn silently.
          const salvaged = salvageMarkupCalls(resp.parts, new Set(this.activeTools().map((t) => t.name)));
          if (salvaged.length) resp.parts.push(...salvaged);
        }
        const msg: Message = { id: newId('m'), role: 'assistant', parts: resp.parts, ts: Date.now(), model: this.model.ref, usage: resp.usage };
        this.push(msg);
        this.known = { tokens: promptTokens(resp.usage) + resp.usage.output, count: this.messages.length };
        this.emit({ type: 'assistant', message: msg });
        const t = textOf(resp.parts);
        if (t.trim()) lastText = t;

        const calls = resp.parts.filter((p): p is ToolCallPart => p.type === 'tool_call');
        if (calls.length === 0) {
          if (resp.stopReason === 'pause' && pauses++ < 5) continue;
          if (resp.stopReason === 'max_tokens') {
            this.emit({ type: 'notice', level: 'warn', text: 'The response reached the output token limit.' });
          }
          const next = this.pendingMessage();
          if (next) {
            this.push(next);
            continue;
          }
          if (this.o.hooks?.has('Stop') && stopHookRuns < 3) {
            stopHookRuns++;
            const h = await this.o.hooks.run(this.o.agentLabel ? 'SubagentStop' : 'Stop', { stop_hook_active: stopHookRuns > 1 });
            if (h.block && h.reason) {
              const m: Message = { id: newId('m'), role: 'user', parts: [{ type: 'text', text: `Stop hook feedback:\n${h.reason}` }], ts: Date.now() };
              this.push(m);
              this.emit({ type: 'user', message: m, source: 'hook' });
              continue;
            }
          }
          break;
        }

        toolCalls += calls.length;
        const { results, stop } = await this.executeTools(calls, signal, resp.stopReason === 'max_tokens');
        const parts: Part[] = [...results];
        const injected = this.takePending();
        for (const p of injected) parts.push(...pendingParts(p));
        if (signal.aborted) parts.push({ type: 'text', text: '[Request interrupted by user]', synthetic: true });
        const resMsg: Message = { id: newId('m'), role: 'user', parts, ts: Date.now() };
        this.push(resMsg);
        if (injected.length) {
          for (const p of injected) {
            this.emit({ type: 'user', message: pendingShown(p), source: p.source, tag: p.tag });
          }
        }
        if (signal.aborted) throw new AbortedError();
        if (stop) break;
      }
    } catch (e) {
      if (e instanceof AbortedError || signal.aborted) {
        interrupted = true;
        const last = this.messages[this.messages.length - 1];
        if (last && !(last.role === 'user' && last.parts.some((p) => p.type === 'text' && p.text === '[Request interrupted by user]'))) {
          this.push({ id: newId('m'), role: 'user', parts: [{ type: 'text', text: '[Request interrupted by user]', synthetic: true }], ts: Date.now() });
        }
      } else {
        error = (e as Error).message || String(e);
        this.emit({ type: 'notice', level: 'error', text: error });
      }
    } finally {
      this.busy = false;
      this.abort = undefined;
    }
    const ms = Date.now() - start;
    this.emit({ type: 'turn_end', ms, usage: turnUsage, interrupted, error, toolCalls });
    return { text: lastText, usage: turnUsage, interrupted, error, toolCalls };
  }

  private async request(signal: AbortSignal, effort: Effort, partial: { text: string }): Promise<ModelResponse> {
    const tools = this.activeTools();
    this.emit({ type: 'request_start' });
    const callNames = new Map<string, { name: string; bytes: number }>();
    return streamWithRetry(this.provider, {
      system: this.system,
      messages: this.messages,
      tools: tools.map(toolSchema),
      effort,
      signal,
      cacheKey: this.o.cacheKey,
      nativeWebSearch: this.o.nativeWebSearch?.() ?? false,
      onEvent: (e) => {
        switch (e.type) {
          case 'text_delta':
            partial.text += e.text;
            this.emit({ type: 'text_delta', text: e.text });
            break;
          case 'thinking_delta':
            this.emit({ type: 'thinking_delta', text: e.text });
            break;
          case 'thinking_start':
            this.emit({ type: 'thinking_start' });
            break;
          case 'tool_call_start':
            callNames.set(e.id, { name: e.name, bytes: 0 });
            this.emit({ type: 'tool_input', id: e.id, name: e.name, bytes: 0 });
            break;
          case 'tool_call_delta': {
            const c = callNames.get(e.id);
            if (c) {
              c.bytes += e.partialJson.length;
              this.emit({ type: 'tool_input', id: e.id, name: c.name, bytes: c.bytes });
            }
            break;
          }
          case 'server_tool':
            this.emit({ type: 'server_tool', summary: e.summary });
            break;
          case 'retry':
            partial.text = '';
            this.emit({ type: 'retry', attempt: e.attempt, delayMs: e.delayMs, error: e.error });
            break;
          default:
            break;
        }
      },
    });
  }

  // ---- tools ----------------------------------------------------------------

  private findTool(name: string): Tool | undefined {
    const tools = this.activeTools();
    return tools.find((t) => t.name === name) ?? tools.find((t) => t.name.toLowerCase() === name.toLowerCase());
  }

  private canBatch(call: ToolCallPart): boolean {
    const tool = this.findTool(call.name);
    if (!tool || call.rawInput !== undefined) return false;
    if (tool.kind === 'interactive') return false;
    if (!isReadOnly(tool, call.input)) return false;
    const cfg = this.config;
    const d = decide(tool, call.input, this.o.host.mode(), cfg.permissions, this.o.permissionState, this.o.host.cwd);
    return d.action === 'allow';
  }

  private async executeTools(calls: ToolCallPart[], signal: AbortSignal, truncated: boolean): Promise<{ results: ToolResultPart[]; stop: boolean }> {
    const results: ToolResultPart[] = new Array(calls.length);
    let stop = false;
    let i = 0;
    while (i < calls.length) {
      if (stop || signal.aborted) {
        const c = calls[i]!;
        results[i] = {
          type: 'tool_result',
          callId: c.id,
          name: c.name,
          content: [{ type: 'text', text: stop ? 'Not run: the user rejected an earlier action in this batch.' : 'Interrupted by user.' }],
          isError: true,
        };
        i++;
        continue;
      }
      const batch: number[] = [];
      let j = i;
      while (j < calls.length && batch.length < 10 && this.canBatch(calls[j]!)) batch.push(j++);
      if (batch.length > 1) {
        await Promise.all(
          batch.map(async (k) => {
            results[k] = (await this.runOne(calls[k]!, signal, truncated && k === calls.length - 1)).part;
          }),
        );
        i = j;
      } else {
        const r = await this.runOne(calls[i]!, signal, truncated && i === calls.length - 1);
        results[i] = r.part;
        if (r.stop) stop = true;
        i++;
      }
    }
    return { results, stop };
  }

  private async runOne(call: ToolCallPart, signal: AbortSignal, mayBeTruncated: boolean): Promise<{ part: ToolResultPart; stop?: boolean }> {
    const host = this.o.host;
    const start = Date.now();
    const tool = this.findTool(call.name);
    let title = call.name;
    const finish = (result: ToolResult, stop?: boolean): { part: ToolResultPart; stop?: boolean } => {
      const capped = capResult(result);
      this.emit({ type: 'tool_end', call, title, result: capped, ms: Date.now() - start });
      return {
        part: {
          type: 'tool_result',
          callId: call.id,
          name: call.name,
          content: capped.content.length ? capped.content : [{ type: 'text', text: '(no output)' }],
          isError: capped.isError,
          summary: capped.summary,
          display: compactDisplay(capped.display),
        },
        stop,
      };
    };
    if (!tool) {
      this.emit({ type: 'tool_start', call, title });
      return finish(fail(`Unknown tool "${call.name}". Available tools: ${this.activeTools().map((t) => t.name).join(', ')}`));
    }
    try {
      title = tool.title(call.input as any, host);
    } catch { /* keep name */ }
    if (call.rawInput !== undefined) {
      this.emit({ type: 'tool_start', call, title });
      return finish(
        fail(
          mayBeTruncated
            ? 'This tool call was cut off because the response reached the output token limit, so its arguments are incomplete. Retry with a smaller input (for example, write a large file in several steps).'
            : 'The tool arguments were not valid JSON. Retry the call with valid JSON arguments.',
        ),
      );
    }
    const input = call.input as Record<string, any>;
    const invalid = validateInput(tool.parameters, input);
    if (invalid) {
      this.emit({ type: 'tool_start', call, title });
      return finish(fail(`Invalid input for ${tool.name}: ${invalid}`));
    }

    // Hooks may block, or approve without asking.
    let forced: 'allow' | 'deny' | 'ask' | undefined;
    if (this.o.hooks?.has('PreToolUse')) {
      const h = await this.o.hooks.run('PreToolUse', { tool_name: tool.name, tool_input: input }, tool.name);
      if (h.block || h.permission === 'deny') {
        this.emit({ type: 'tool_start', call, title });
        return finish(fail(`Blocked by a PreToolUse hook${h.reason ? `: ${h.reason}` : '.'}`));
      }
      forced = h.permission;
    }

    const cfg = this.config;
    let d = forced === 'allow' ? ({ action: 'allow' } as const) : decide(tool, input, host.mode(), cfg.permissions, this.o.permissionState, host.cwd);
    if (forced === 'ask' && d.action === 'allow') d = { action: 'ask' };
    if (d.action === 'deny') {
      this.emit({ type: 'tool_start', call, title });
      return finish(fail(d.reason));
    }
    if (d.action === 'ask') {
      if (!this.o.requestPermission) {
        this.emit({ type: 'tool_start', call, title });
        return finish(fail('This action needs the user\'s approval, but no one is available to approve it. Switch to auto mode to allow it.'));
      }
      let preview: ToolDisplay | undefined;
      try {
        preview = await tool.preview?.(input, host);
      } catch { /* no preview */ }
      const suggestion = suggestRule(tool, input);
      const ans = await this.o.requestPermission({ tool, input, title, preview, suggestion, agentLabel: this.o.agentLabel }, signal);
      if (ans.action === 'deny') {
        this.emit({ type: 'tool_start', call, title });
        const fb = ans.feedback?.trim();
        return finish(
          fail(fb ? `The user rejected this action and said: ${fb}` : 'The user rejected this action. Stop and wait for the user\'s next instruction.', { summary: 'Rejected by user' }),
          !fb,
        );
      }
      if (ans.action === 'allow_always' && !this.o.permissionState.sessionAllow.includes(suggestion.rule)) this.o.permissionState.sessionAllow.push(suggestion.rule);
    }

    this.emit({ type: 'tool_start', call, title, tool });
    let result: ToolResult;
    try {
      result = await tool.run(input, {
        host,
        signal,
        callId: call.id,
        progress: (text) => this.emit({ type: 'tool_progress', id: call.id, text }),
      });
    } catch (e) {
      result = signal.aborted ? fail('Interrupted by user.') : fail(`${tool.name} failed: ${(e as Error).message}`);
    }

    if (this.o.hooks?.has('PostToolUse')) {
      const h = await this.o.hooks.run('PostToolUse', { tool_name: tool.name, tool_input: input, tool_response: { content: result.content.filter((c) => c.type === 'text'), isError: !!result.isError } }, tool.name);
      const extra = [h.block ? h.reason : undefined, h.context].filter(Boolean).join('\n');
      if (extra) result = { ...result, content: [...result.content, { type: 'text', text: `\n[Hook feedback]\n${extra}` }] };
    }
    return finish(result);
  }

  // ---- context management -----------------------------------------------------

  private async manageContext(midTurn: boolean, signal: AbortSignal, addUsageOf: (u: Usage, kind: string, m: ResolvedModel) => void): Promise<void> {
    const cfg = this.config;
    if (cfg.compact.mode === 'off') return;
    if (this.contextTokens() <= compactTrigger(cfg, this.model)) return;
    if (cfg.compact.mode === 'truncate') {
      if (!this.truncate(true)) await this.compactNow({ auto: true, midTurn, signal, addUsage: addUsageOf });
    } else {
      await this.compactNow({ auto: true, midTurn, signal, addUsage: addUsageOf });
    }
  }

  /** Drop the oldest messages so the context comes down to `keep`% of the limit. */
  truncate(auto: boolean): boolean {
    const cfg = this.config;
    const limit = effectiveLimit(cfg, this.model);
    const target = Math.max(4000, Math.floor((limit * Math.min(90, Math.max(10, cfg.compact.keep || 50))) / 100) - this.baseTokens());
    let scale = 1;
    const count = Math.min(this.known.count, this.messages.length);
    if (count > 0 && this.known.tokens > 0) {
      const est = this.baseTokens() + estimateTokens(this.messages.slice(0, count));
      if (est > 0) scale = Math.min(4, Math.max(0.25, this.known.tokens / est));
    }
    const plan = planTruncation(this.messages, target, scale);
    if (!plan) return false;
    const before = this.contextTokens();
    const keepFrom = this.messages[plan.index]!.id;
    const note = plan.needsNote ? truncationNote() : undefined;
    this.messages = stripThinkingReplay(note ? [note, ...this.messages.slice(plan.index)] : this.messages.slice(plan.index));
    this.known = { tokens: 0, count: 0 };
    this.o.onContextReplaced?.({ kind: 'truncate', keepFrom, note, before });
    this.emit({ type: 'compact', phase: 'done', kind: 'truncate', auto, before, after: this.contextTokens() });
    return true;
  }

  /** Summarize the conversation and continue from the summary. */
  async compactNow(opts: { auto: boolean; midTurn?: boolean; instructions?: string; signal?: AbortSignal; addUsage?: (u: Usage, kind: string, m: ResolvedModel) => void; force?: boolean }): Promise<boolean> {
    if (this.messages.length < 2 && !opts.force) return false;
    const before = this.contextTokens();
    const model = this.o.compactModel?.() ?? this.model;
    const provider = model.ref === this.model.ref ? this.provider : createProvider(model, this.o.proxy?.());
    const signal = opts.signal ?? new AbortController().signal;
    this.emit({ type: 'compact', phase: 'start', kind: 'summarize', auto: opts.auto, before });
    if (this.o.hooks?.has('PreCompact')) await this.o.hooks.run('PreCompact', { trigger: opts.auto ? 'auto' : 'manual', custom_instructions: opts.instructions ?? '' });
    const ask: Message = { id: newId('m'), role: 'user', parts: [{ type: 'text', text: summaryRequestText(opts.instructions) }], ts: Date.now() };
    const tools = this.activeTools().map(toolSchema);
    const call = async (msgs: Message[], withTools: boolean) =>
      streamWithRetry(provider, { system: this.system, messages: [...msgs, ask], tools: withTools ? tools : [], effort: model.ref === this.model.ref ? this.effort : 'medium', signal, cacheKey: this.o.cacheKey });
    let resp: ModelResponse;
    try {
      try {
        resp = await call(this.messages, true);
      } catch (e) {
        if (!(e instanceof ProviderError && e.contextOverflow)) throw e;
        // Too big even to summarize: drop the oldest part first.
        this.truncate(true);
        resp = await call(this.messages, true);
      }
      let text = textOf(resp.parts).trim();
      if (!text) {
        resp = await call(this.messages, false);
        text = textOf(resp.parts).trim();
      }
      if (!text) throw new Error('the model returned an empty summary');
      const u = { ...resp.usage, cost: resp.usage.cost || computeCost(resp.usage, model) };
      if (opts.addUsage) opts.addUsage(u, 'compact', model);
      else {
        this.totalUsage = addUsage(this.totalUsage, u);
        this.o.onUsage?.(u, 'compact', model);
      }
      const summary = buildSummaryMessage(text, { midTurn: !!opts.midTurn, todos: this.o.host.todos, recentFiles: this.o.recentFiles?.() ?? [] });
      this.messages = [summary];
      this.known = { tokens: 0, count: 0 };
      this.o.onContextReplaced?.({ kind: 'compact', summary, before });
      this.emit({ type: 'compact', phase: 'done', kind: 'summarize', auto: opts.auto, before, after: this.contextTokens() });
      return true;
    } catch (e) {
      if (e instanceof AbortedError || signal.aborted) throw e instanceof AbortedError ? e : new AbortedError();
      const msg = (e as Error).message;
      this.emit({ type: 'compact', phase: 'error', kind: 'summarize', auto: opts.auto, error: msg });
      // Summaries failed; fall back to truncation so the session can go on.
      if (opts.auto) this.truncate(true);
      return false;
    }
  }

  /** Run a one-off side question with no tools (titles, WebFetch condensing). */
  async sideQuery(prompt: string, opts: { model?: ResolvedModel; system?: string; signal?: AbortSignal; effort?: Effort } = {}): Promise<{ text: string; usage: Usage }> {
    const model = opts.model ?? this.model;
    const provider = model.ref === this.model.ref ? this.provider : createProvider(model, this.o.proxy?.());
    const resp = await streamWithRetry(
      provider,
      {
        system: opts.system ?? 'You are a helpful assistant. Answer precisely and concisely.',
        messages: [{ id: newId('m'), role: 'user', parts: [{ type: 'text', text: prompt }], ts: Date.now() }],
        tools: [],
        effort: opts.effort ?? 'low',
        signal: opts.signal,
      },
      3,
    );
    this.o.onUsage?.(resp.usage, 'side', model);
    return { text: textOf(resp.parts).trim(), usage: resp.usage };
  }

  estimateMessage(m: Message): number {
    return estimateMessage(m);
  }
}
