import { readFileSync } from 'node:fs';
import type { Tool, Question } from './types.js';
import { ok, fail } from './types.js';
import type { Todo } from '../store/chats.js';

export const TodoWriteTool: Tool<{ todos: Todo[] }> = {
  name: 'TodoWrite',
  kind: 'other',
  readOnly: true,
  description:
    'Create or update the task list for the current work. Use it for multi-step tasks (3+ steps) to plan and show progress: ' +
    'send the full list every time, keep exactly one task in_progress while working, and mark tasks completed as soon as they are done. ' +
    'Each todo has content (imperative, e.g. "Run tests"), activeForm (present continuous, e.g. "Running tests") and status (pending | in_progress | completed).',
  parameters: {
    type: 'object',
    properties: {
      todos: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            content: { type: 'string' },
            activeForm: { type: 'string' },
            status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
          },
          required: ['content', 'status'],
        },
      },
    },
    required: ['todos'],
  },
  title: () => 'Update Todos',
  async run(input, { host }) {
    if (!Array.isArray(input.todos)) return fail('todos must be an array');
    const todos: Todo[] = input.todos
      .filter((t) => t && typeof t.content === 'string')
      .map((t) => ({ content: t.content, activeForm: t.activeForm, status: (['pending', 'in_progress', 'completed'].includes(t.status) ? t.status : 'pending') as Todo['status'] }));
    host.setTodos(todos);
    const done = todos.filter((t) => t.status === 'completed').length;
    return ok('Todo list updated. Keep working through it and update statuses as you go.', {
      summary: `${done}/${todos.length} done`,
      display: { kind: 'todos', todos },
    });
  },
};

export const AskUserQuestionTool: Tool<{ questions: Question[] }> = {
  name: 'AskUserQuestion',
  kind: 'interactive',
  readOnly: true,
  description:
    'Ask the user one to four multiple-choice questions and wait for the answers (the user can also type a free-form answer). ' +
    'Use it when a decision genuinely depends on the user\'s preference and you cannot infer it.',
  parameters: {
    type: 'object',
    properties: {
      questions: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            question: { type: 'string' },
            header: { type: 'string', description: 'Very short label (max 12 chars)' },
            options: {
              type: 'array',
              items: { type: 'object', properties: { label: { type: 'string' }, description: { type: 'string' } }, required: ['label'] },
            },
            multiSelect: { type: 'boolean' },
          },
          required: ['question', 'options'],
        },
      },
    },
    required: ['questions'],
  },
  title: (i) => `AskUserQuestion(${(i.questions ?? []).map((q) => q.header ?? q.question).join(', ').slice(0, 60)})`,
  enabled: (h) => !!h.ask,
  async run(input, { host, signal }) {
    if (!host.ask) return ok('The user is not available to answer questions right now. Continue with your best judgment and state your assumptions.');
    const qs = (input.questions ?? []).slice(0, 4);
    if (qs.length === 0) return fail('questions is empty');
    const answers = await host.ask(qs, signal);
    if (!answers) return ok('The user dismissed the questions without answering. Continue with your best judgment, or ask in plain text.');
    const body = qs.map((q) => `Q: ${q.question}\nA: ${answers[q.question] ?? '(no answer)'}`).join('\n\n');
    return ok(`User answers:\n\n${body}`, { summary: Object.values(answers).join(', ').slice(0, 100) });
  },
};

export const ExitPlanModeTool: Tool<{ plan: string }> = {
  name: 'ExitPlanMode',
  kind: 'interactive',
  readOnly: true,
  description:
    'Plan mode only: present your implementation plan (markdown) to the user for approval. ' +
    'Call it once your research is complete and the plan is concrete. If approved, plan mode ends and you implement it.',
  parameters: { type: 'object', properties: { plan: { type: 'string', description: 'The plan, in markdown' } }, required: ['plan'] },
  title: () => 'Plan ready for review',
  enabled: (h) => !!h.approvePlan,
  async run(input, { host, signal }) {
    if (host.mode() !== 'plan') return ok('You are not in plan mode; proceed with the task.');
    if (!host.approvePlan) return ok('Plan recorded. Proceed with implementation.');
    const d = await host.approvePlan(String(input.plan ?? ''), signal);
    if (d.approved) return ok(`The user approved the plan. Plan mode is off (mode: ${d.mode ?? 'auto'}). Implement it now.${d.feedback ? `\nUser notes: ${d.feedback}` : ''}`, { summary: 'Plan approved' });
    return ok(`The user did not approve the plan and wants changes. Stay in plan mode and revise.${d.feedback ? `\nFeedback: ${d.feedback}` : ''}`, { summary: 'Plan needs changes' });
  },
};

export const SkillTool: Tool<{ name: string }> = {
  name: 'Skill',
  kind: 'read',
  readOnly: true,
  description: 'Load a skill (a packaged set of instructions listed under "Skills" in your context) by name. Follow its instructions after loading it.',
  parameters: { type: 'object', properties: { name: { type: 'string', description: 'Skill name' } }, required: ['name'] },
  title: (i) => `Skill(${i.name})`,
  enabled: (h) => (h.skills?.() ?? []).length > 0,
  async run(input, { host }) {
    const skills = host.skills?.() ?? [];
    const s = skills.find((x) => x.name === input.name) ?? skills.find((x) => x.name.toLowerCase() === String(input.name).toLowerCase());
    if (!s) return fail(`No skill named "${input.name}". Available: ${skills.map((x) => x.name).join(', ')}`);
    try {
      const body = readFileSync(s.path, 'utf8');
      const dir = s.path.replace(/\/[^/]+$/, '');
      return ok(`Skill "${s.name}" (base directory: ${dir}):\n\n${body}`, { summary: `Loaded skill ${s.name}` });
    } catch (e) {
      return fail(`Failed to load skill: ${(e as Error).message}`);
    }
  },
};

export const ListSessionsTool: Tool<Record<string, never>> = {
  name: 'ListSessions',
  kind: 'read',
  readOnly: true,
  description:
    'List other `coding` sessions currently open on this machine (in other terminals), with their names, working directories and whether they are busy, ' +
    'and the agents outside coding (such as Claude Code) that talk to sessions through the `coding` command. ' +
    'Use SendMessage to talk to any of them and ReadSession to read their recent conversation.',
  parameters: { type: 'object', properties: {} },
  title: () => 'ListSessions',
  enabled: (h) => !!h.listSessions,
  async run(_i, { host }) {
    const list = host.listSessions?.() ?? [];
    const peers = host.listPeers?.() ?? [];
    const me = host.selfSession?.();
    const lines: string[] = [];
    if (me) lines.push(`You are the coding session ${me.name} (id ${me.id}${me.title && me.title !== 'New chat' ? `, chat "${me.title}"` : ''}); it is not in this list.`);
    // The chat title is what the user calls a session ("Агент 3"); the name is its address.
    const chat = (s: { title?: string }) => (s.title && s.title !== 'New chat' ? ` · chat "${s.title}"` : '');
    if (list.length) lines.push('Other coding sessions:', ...list.map((s) => `- ${s.name} (id ${s.id}) · ${s.busy ? 'busy' : 'idle'} · ${s.cwd}${chat(s)}`));
    else lines.push('No other coding sessions are open.');
    if (peers.length) {
      lines.push(
        '',
        'Agents outside coding (they read their messages with the coding command):',
        ...peers.map(
          (p) =>
            `- ${p.name} · ${p.agent} · ${p.state === 'listening' ? 'listening: sees messages at once' : 'not listening: sees messages when it next checks its inbox'} · ${p.cwd}` +
            (p.canRead ? ' · ReadSession can read its conversation' : ''),
        ),
      );
    }
    const n = list.length + peers.length;
    return ok(lines.join('\n'), { summary: n ? `${n} session${n === 1 ? '' : 's'}` : 'No other sessions' });
  },
};

export const SendMessageTool: Tool<{ to: string; message: string }> = {
  name: 'SendMessage',
  kind: 'other',
  readOnly: true,
  description:
    'Send a message to another open `coding` session or to an agent outside coding such as Claude Code (see ListSessions, which also says which session you are), by id or name. ' +
    'A coding session gets it between its tool calls, or starts a new turn if it is idle; replies arrive in your conversation the same way. ' +
    'An outside agent reads it from its inbox.',
  parameters: {
    type: 'object',
    properties: {
      to: { type: 'string', description: 'Target session id or name' },
      message: { type: 'string', description: 'Message text' },
    },
    required: ['to', 'message'],
  },
  title: (i) => `SendMessage(${i.to})`,
  enabled: (h) => !!h.sendMessage,
  async run(input, { host }) {
    const r = host.sendMessage?.(String(input.to ?? ''), String(input.message ?? ''));
    if (!r?.ok) return fail(r?.error ?? 'messaging unavailable');
    return ok(`Message delivered to ${r.delivered ?? input.to}.${r.note ? ` ${r.note}` : ''}`, { summary: `Sent to ${r.delivered ?? input.to}` });
  },
};

export const RenameSessionTool: Tool<{ name: string }> = {
  name: 'RenameSession',
  kind: 'other',
  readOnly: true,
  description:
    'Name this chat. Other coding sessions and outside agents such as Claude Code see the name next to your address in their session list, so they can tell which session is which. ' +
    'Call it as soon as the user names this session or gives it a role, such as "ты агент 2" or "you are the reviewer", with their words ("Агент 2", "Reviewer"): ' +
    'then when the user tells another session to write to "агент 2", it finds you. Your address does not change.',
  parameters: {
    type: 'object',
    properties: { name: { type: 'string', description: 'The name, in the user\'s words' } },
    required: ['name'],
  },
  title: (i) => `RenameSession(${i.name})`,
  enabled: (h) => !!h.nameSession,
  async run(input, { host }) {
    const name = String(input.name ?? '').trim();
    if (!name) return fail('The name is empty.');
    const r = host.nameSession?.(name);
    if (!r) return fail('Naming is unavailable.');
    return ok(
      `This chat is now called "${r.title}".` +
        (r.address ? ` Other sessions see that name next to your address ${r.address}, and write to you at ${r.address}.` : ''),
      { summary: `Named "${r.title}"` },
    );
  },
};

export const ReadSessionTool: Tool<{ session: string; last?: number }> = {
  name: 'ReadSession',
  kind: 'read',
  readOnly: true,
  description:
    'Read the recent conversation of another `coding` session, or of an outside agent such as Claude Code (see ListSessions), by name or id: ' +
    'user messages, answers and tool calls, oldest first. Long answers are shortened.',
  parameters: {
    type: 'object',
    properties: {
      session: { type: 'string', description: 'Session or agent name or id' },
      last: { type: 'number', description: 'How many entries to show (a user message, or what the assistant did up to the next one). Default 10.' },
    },
    required: ['session'],
  },
  title: (i) => `ReadSession(${i.session})`,
  enabled: (h) => !!h.readSession,
  async run(input, { host }) {
    const last = typeof input.last === 'number' && input.last > 0 ? Math.min(100, Math.floor(input.last)) : 10;
    const r = host.readSession?.(String(input.session ?? ''), last);
    if (!r) return fail('messaging unavailable');
    if (!r.ok) return fail(r.error);
    return ok(r.text, { summary: `Read ${input.session}` });
  },
};

export const StopAgentTool: Tool<{ id?: string }> = {
  name: 'StopAgent',
  kind: 'agent',
  readOnly: true,
  description:
    'Stop a running sub-agent. Use it when the user asks to stop an agent, or when its work is no longer needed. ' +
    'The id is in the Agent tool result (e.g. "keeps working in the background … id 2u9f13093e"). Without an id, stops the only running agent. ' +
    'What the agent found so far is delivered to you as its result.',
  parameters: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'Agent id from the Agent tool result; optional when only one agent is running' },
    },
  },
  title: (i) => `StopAgent(${i.id ?? ''})`,
  enabled: (h) => !!h.stopAgent && h.depth < 1,
  async run(input, { host }) {
    const r = host.stopAgent?.(input.id ? String(input.id) : undefined);
    if (!r) return fail('Sub-agents are not available here.');
    return r.ok ? ok(r.text, { summary: 'Stopped' }) : fail(r.text, { summary: 'Not stopped' });
  },
};

export const AgentTool: Tool<{ description: string; prompt: string; subagent_type?: string; model?: string; run_in_background?: boolean }> = {
  name: 'Agent',
  kind: 'agent',
  readOnly: true,
  description: '', // filled in by the registry with the available agent types
  parameters: {
    type: 'object',
    properties: {
      description: { type: 'string', description: 'Short (3-5 word) description of the task' },
      prompt: { type: 'string', description: 'Complete task for the agent: goal, context, constraints and what to report back' },
      subagent_type: { type: 'string', description: 'Agent type (default: general)' },
      model: { type: 'string', description: 'Optional model override (a configured model name)' },
      run_in_background: { type: 'boolean', description: 'Return immediately; the result is delivered to you when the agent finishes' },
    },
    required: ['description', 'prompt'],
  },
  title: (i) => `Agent(${i.description ?? ''})`,
  enabled: (h) => !!h.spawnAgent && h.depth < 1,
  async run(input, { host, signal, callId }) {
    if (!host.spawnAgent) return fail('Sub-agents are not available here.');
    if (!input.prompt) return fail('prompt is required');
    return host.spawnAgent(
      { description: String(input.description ?? 'task'), prompt: String(input.prompt), type: input.subagent_type, model: input.model, background: !!input.run_in_background },
      signal,
      callId,
    );
  },
};
