// `coding -p "task"`: run one prompt without the interactive UI and print the result.
import { Session, type SessionEvent } from '../agent/session.js';
import { McpManager } from '../mcp/manager.js';
import { emptyUsage, type Effort, type Usage } from '../core/types.js';
import type { PermissionMode } from '../config/config.js';
import { SYM } from '../tui/symbols.js';

export interface HeadlessOptions {
  prompt: string;
  format: 'text' | 'json' | 'stream-json';
  verbose: boolean;
  version: string;
  model?: string;
  effort?: Effort;
  mode?: PermissionMode;
  resume?: string;
  continueLast?: boolean;
  systemPrompt?: string;
  appendSystemPrompt?: string;
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

export async function runHeadless(o: HeadlessOptions): Promise<number> {
  const piped = await readStdin();
  const prompt = [o.prompt, piped.trim() ? `\n<stdin>\n${piped.trimEnd()}\n</stdin>` : ''].join('').trim();
  if (!prompt) {
    process.stderr.write('coding -p: no prompt given (pass it as an argument or on stdin)\n');
    return 2;
  }
  const err = (s: string) => process.stderr.write(s + '\n');
  let finalText = '';
  let turnText = '';
  let usage: Usage = emptyUsage();
  let failed: string | undefined;
  const started = Date.now();
  const onEvent = (e: SessionEvent) => {
    if (o.format === 'stream-json' && e.type !== 'text_delta' && e.type !== 'thinking_delta' && e.type !== 'tool_input') process.stdout.write(JSON.stringify(e) + '\n');
    switch (e.type) {
      case 'text_delta':
        turnText += e.text;
        if (o.format === 'stream-json') process.stdout.write(JSON.stringify({ type: 'text_delta', text: e.text }) + '\n');
        break;
      case 'assistant': {
        const t = e.message.parts.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join('');
        if (t.trim()) finalText = t;
        turnText = '';
        break;
      }
      case 'tool_start':
        if (o.verbose) err(`${SYM.bullet} ${e.title}`);
        break;
      case 'tool_end':
        if (o.verbose) err(`  ⎿  ${e.result.summary ?? (e.result.isError ? 'Error' : 'Done')}`);
        break;
      case 'notice':
        if (e.level === 'error') failed = e.text;
        if (o.verbose || e.level === 'error') err(`${e.level}: ${e.text}`);
        break;
      case 'retry':
        if (o.verbose) err(`retrying (attempt ${e.attempt}): ${e.error}`);
        break;
      case 'turn_end':
        usage = e.usage;
        if (e.error) failed = e.error;
        break;
    }
  };
  let s: Session;
  try {
    s = await Session.create({
      cwd: process.cwd(),
      model: o.model,
      effort: o.effort,
      mode: o.mode ?? 'auto',
      resume: o.resume,
      continueLast: o.continueLast,
      live: false,
      systemPrompt: o.systemPrompt,
      appendSystemPrompt: o.appendSystemPrompt,
      mcpFactory: (config, cwd) => new McpManager(config.mcpServers, { cwd, clientName: 'coding', clientVersion: o.version }),
      ui: { onEvent },
    });
  } catch (e) {
    err(`coding: ${(e as Error).message}`);
    return 1;
  }
  const onSig = () => s.interrupt();
  process.on('SIGINT', onSig);
  try {
    await s.submit({ text: prompt, display: o.prompt || prompt.slice(0, 300), images: [] });
  } catch (e) {
    failed = (e as Error).message;
  }
  process.off('SIGINT', onSig);
  const total = s.usage();
  if (o.format === 'json') {
    process.stdout.write(
      JSON.stringify(
        {
          type: 'result',
          is_error: !!failed,
          result: finalText || turnText,
          error: failed,
          chat_id: s.meta.id,
          model: s.model.ref,
          duration_ms: Date.now() - started,
          usage: { input: usage.input, cached: usage.cacheRead, cache_write: usage.cacheWrite, output: usage.output },
          cost_usd: +total.cost.toFixed(6),
        },
        null,
        2,
      ) + '\n',
    );
  } else if (o.format === 'text') {
    const out = finalText || turnText;
    if (out) process.stdout.write(out.endsWith('\n') ? out : out + '\n');
  }
  await s.close();
  return failed && !finalText ? 1 : 0;
}
