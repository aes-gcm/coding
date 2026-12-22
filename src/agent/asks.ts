// Things the agent waits on a person for: a permission, a question, a plan to approve. The terminal shows
// them as prompts; a remote client connected to the session (src/control) can answer the same ones. The first
// answer wins, and the prompt closes everywhere else.
import type { PermissionAnswer, PermissionRequest } from './agent.js';
import type { PlanDecision, Question } from '../tools/types.js';
import { newId } from '../util/fsx.js';

export type Answers = Record<string, string> | null;

export type AskBody =
  | {
      kind: 'permission';
      tool: string;
      title: string;
      /** Bash: the command and what the agent says it does. */
      command?: string;
      description?: string;
      diff?: { path: string; diff: string; added: number; removed: number; created: boolean };
      /** Anything else: a preview, or the input as JSON. */
      text?: string;
      /** What "don't ask again" would cover. */
      always: string;
      /** The sub-agent that asks, when it is not the main agent. */
      agent?: string;
    }
  | { kind: 'question'; questions: Question[] }
  | { kind: 'plan'; plan: string };

export type Ask = AskBody & { id: string; ts: number };

const MAX_TEXT = 60_000;
const cut = (s: string, max = MAX_TEXT) => (s.length > max ? `${s.slice(0, max)}\n… (${s.length - max} more characters)` : s);

export function permissionBody(req: PermissionRequest): AskBody {
  const base = { kind: 'permission' as const, tool: req.tool.name, title: cut(req.title, 500), always: req.suggestion.label, ...(req.agentLabel ? { agent: req.agentLabel } : {}) };
  if (req.tool.name === 'Bash') {
    const d = req.input.description;
    return { ...base, command: cut(String(req.input.command ?? '')), ...(d ? { description: cut(String(d), 1000) } : {}) };
  }
  const p = req.preview;
  if (p?.kind === 'diff') return { ...base, diff: { path: p.path, diff: cut(p.diff), added: p.added, removed: p.removed, created: p.created } };
  if (p?.kind === 'text') return { ...base, text: cut(p.text) };
  return { ...base, text: cut(JSON.stringify(req.input, null, 2)) };
}

interface Open {
  ask: Ask;
  answer: (value: unknown) => void;
}

export class Asks {
  private open = new Map<string, Open>();

  /** `onChange` runs whenever an ask opens or closes. */
  constructor(private onChange: (e: { opened?: Ask; closed?: string }) => void) {}

  list(): Ask[] {
    return [...this.open.values()].map((o) => o.ask);
  }

  /**
   * Ask through `local` (the terminal's prompt) and any remote client at once. `local` gets a signal that is
   * aborted when the ask was answered elsewhere, or when the turn stops; `cancelled` is the answer in the
   * latter case.
   */
  run<T>(body: AskBody, signal: AbortSignal, cancelled: T, local: (signal: AbortSignal) => Promise<T>): Promise<T> {
    // Stopped while the prompt was being prepared: nobody is asked.
    if (signal.aborted) return Promise.resolve(cancelled);
    const ask: Ask = { ...body, id: newId('q'), ts: Date.now() };
    const ac = new AbortController();
    return new Promise<T>((resolve, reject) => {
      const close = (): boolean => {
        if (!this.open.delete(ask.id)) return false;
        signal.removeEventListener('abort', onAbort);
        this.onChange({ closed: ask.id });
        return true;
      };
      // Not answered in the terminal: its prompt is still open, and closes.
      const elsewhere = (value: T) => {
        if (!close()) return;
        resolve(value);
        ac.abort();
      };
      const onAbort = () => elsewhere(cancelled);
      signal.addEventListener('abort', onAbort, { once: true });
      this.open.set(ask.id, { ask, answer: (v) => elsewhere(v as T) });
      this.onChange({ opened: ask });
      local(ac.signal).then(
        (value) => {
          if (close()) resolve(value);
        },
        (e) => {
          if (close()) reject(e);
        },
      );
    });
  }

  /** Answer an ask from outside the terminal. Throws when the answer does not fit it or it is not open. */
  answer(id: string, raw: unknown): void {
    const o = this.open.get(id);
    if (!o) throw new Error('This was already answered.');
    o.answer(checkAnswer(o.ask, raw));
  }
}

/** An answer from a client, checked against what was asked. */
export function checkAnswer(ask: AskBody, raw: unknown): PermissionAnswer | Answers | PlanDecision {
  const a = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const feedback = typeof a.feedback === 'string' && a.feedback.trim() ? a.feedback : undefined;
  if (ask.kind === 'permission') {
    if (a.action === 'allow' || a.action === 'allow_always') return { action: a.action };
    if (a.action === 'deny') return { action: 'deny', ...(feedback ? { feedback } : {}) };
    throw new Error('Expected action: allow, allow_always or deny.');
  }
  if (ask.kind === 'plan') {
    if (a.approved === true) return { approved: true, mode: a.mode === 'ask' ? 'ask' : 'auto' };
    if (a.approved === false) return { approved: false, ...(feedback ? { feedback } : {}) };
    throw new Error('Expected approved: true or false.');
  }
  if (a.answers === null) return null;
  const given = a.answers;
  if (!given || typeof given !== 'object' || Array.isArray(given)) throw new Error('Expected answers: an answer per question, or null to dismiss.');
  const out: Record<string, string> = {};
  for (const q of ask.questions) {
    const v = (given as Record<string, unknown>)[q.question];
    if (typeof v !== 'string') throw new Error(`No answer to "${q.question}".`);
    out[q.question] = v;
  }
  return out;
}
