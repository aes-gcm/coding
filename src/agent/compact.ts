// Context management: effective limits, token estimates, summary compaction and truncation planning.
import type { Config } from '../config/config.js';
import type { ResolvedModel } from '../config/models.js';
import type { Message, Part } from '../core/types.js';
import type { Todo } from '../store/chats.js';
import { newId } from '../util/fsx.js';

/** Default cap for long-context models: a 1M window is not filled every turn unless the user asks for it. */
export const AUTO_LIMIT = 400_000;

export function effectiveLimit(config: Config, model: ResolvedModel): number {
  const cl = config.compact.contextLimit;
  if (cl === 'model') return model.context;
  if (typeof cl === 'number' && cl > 0) return Math.min(cl, model.context);
  return Math.min(model.context, AUTO_LIMIT);
}

/** Token count at which auto-compaction (or truncation) kicks in. */
export function compactTrigger(config: Config, model: ResolvedModel): number {
  const limit = effectiveLimit(config, model);
  // When the limit is the whole window, keep room for the response.
  const reserve = limit >= model.context ? Math.min(model.maxOutput, 32_000) : 0;
  const pct = Math.min(100, Math.max(10, config.compact.threshold || 90));
  return Math.floor(((limit - reserve) * pct) / 100);
}

function textTokens(s: string): number {
  // UTF-8 bytes / 4 tracks real tokenizers reasonably across scripts (Latin ~4 chars/token, Cyrillic ~2).
  return Math.ceil(Buffer.byteLength(s, 'utf8') / 4);
}

export function estimatePart(p: Part): number {
  switch (p.type) {
    case 'text':
      return textTokens(p.text);
    case 'image':
      return 1600;
    case 'thinking':
      return textTokens(p.text) + (p.replay ? 200 : 0);
    case 'tool_call':
      return textTokens(p.name) + textTokens(p.rawInput ?? JSON.stringify(p.input ?? {})) + 20;
    case 'tool_result':
      return p.content.reduce((n, c) => n + (c.type === 'text' ? textTokens(c.text) : 1600), 20);
    case 'provider':
      return textTokens(JSON.stringify(p.item ?? '')) / 2;
  }
}

export function estimateMessage(m: Message): number {
  return m.parts.reduce((n, p) => n + estimatePart(p), 8);
}

export function estimateTokens(messages: Message[]): number {
  return messages.reduce((n, m) => n + estimateMessage(m), 0);
}

export const SUMMARY_PROMPT = `Your task is to write a detailed summary of the conversation so far. It will replace the conversation history: the work will continue from this summary alone, so it must keep everything needed to carry on without losing anything — the user's requests and intent, decisions, technical details, code, and the exact state of the work.

Do not call any tools. Reply with the summary only, as plain text, using these sections:

1. Primary request and intent: every explicit request and requirement from the user, in detail.
2. Key technical concepts: technologies, frameworks, APIs and conventions involved.
3. Files and code: each file examined, created or modified, why it matters, and the important code — include full snippets for recent and critical changes.
4. Errors and fixes: problems hit, how they were fixed, and any user feedback about them.
5. Problem solving: what was solved and any troubleshooting still in progress.
6. All user messages: every message the user wrote (not tool results), close to verbatim and in their original language.
7. Pending tasks: everything the user asked for that is not finished.
8. Current work: precisely what was being worked on immediately before this summary, with file names and code.
9. Next step: the next step that directly continues the current work, quoting the most recent user request it serves. Leave this out if the last task was finished and nothing is pending.`;

export function summaryRequestText(instructions?: string): string {
  return instructions?.trim() ? `${SUMMARY_PROMPT}\n\nAdditional instructions for this summary: ${instructions.trim()}` : SUMMARY_PROMPT;
}

export function buildSummaryMessage(summary: string, opts: { midTurn: boolean; todos: Todo[]; recentFiles: string[] }): Message {
  const parts: string[] = [
    'This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.',
    summary.trim(),
  ];
  if (opts.todos.length) {
    parts.push('Current todo list:\n' + opts.todos.map((t) => `- [${t.status === 'completed' ? 'x' : t.status === 'in_progress' ? '~' : ' '}] ${t.content}`).join('\n'));
  }
  if (opts.recentFiles.length) parts.push(`Files accessed recently (read them again before editing):\n${opts.recentFiles.map((f) => `- ${f}`).join('\n')}`);
  if (opts.midTurn) parts.push('Continue the work from where it left off without asking the user any further questions.');
  return { id: newId('m'), role: 'user', parts: [{ type: 'text', text: parts.join('\n\n') }], ts: Date.now(), compactSummary: true };
}

export const TRUNCATION_NOTE = '[Earlier messages were removed to keep the conversation within its context limit.]';

/**
 * Choose where to cut so the remaining messages fit in `target` tokens. Prefers cutting at the start
 * of a user turn; falls back to an assistant message (the caller then prepends a note).
 * `scale` corrects the estimate using real token counts.
 */
export function planTruncation(messages: Message[], target: number, scale = 1): { index: number; needsNote: boolean } | null {
  if (messages.length < 3) return null;
  const sizes = messages.map((m) => estimateMessage(m) * scale);
  let remaining = sizes.reduce((a, b) => a + b, 0);
  if (remaining <= target) return null;
  const isTurnStart = (m: Message) => m.role === 'user' && m.parts.some((p) => p.type !== 'tool_result');
  let fallback: number | null = null;
  // Never cut away the last exchange.
  const maxCut = messages.length - 2;
  for (let i = 1; i <= maxCut; i++) {
    remaining -= sizes[i - 1]!;
    if (remaining > target) continue;
    if (isTurnStart(messages[i]!)) return { index: i, needsNote: false };
    if (fallback === null && messages[i]!.role === 'assistant') fallback = i;
    // Look a little further for a clean turn boundary before settling.
    if (fallback !== null && i - fallback > 40) break;
  }
  if (fallback !== null) return { index: fallback, needsNote: true };
  // Even the last exchange alone is over target: cut as late as possible.
  for (let i = maxCut; i >= 1; i--) if (messages[i]!.role === 'assistant') return { index: i, needsNote: true };
  return null;
}

/** Thinking replayed after earlier history was removed would fail the provider's binding check. */
export function stripThinkingReplay(messages: Message[]): Message[] {
  return messages.map((m) =>
    m.role !== 'assistant' || !m.parts.some((p) => p.type === 'thinking' && p.replay)
      ? m
      : { ...m, parts: m.parts.map((p) => (p.type === 'thinking' && p.replay ? { ...p, replay: undefined } : p)) },
  );
}

export function truncationNote(): Message {
  return { id: newId('m'), role: 'user', parts: [{ type: 'text', text: TRUNCATION_NOTE, synthetic: true }], ts: Date.now() };
}
