// System prompt. It describes the environment and how to do excellent engineering work.
// It deliberately contains no policy layer: the model's own behaviour is the user's choice of model.
import { execFileSync } from 'node:child_process';
import { release, platform, type as osType } from 'node:os';
import type { ResolvedModel } from '../config/models.js';
import { gitRoot, loadInstructions, type Skill, type AgentDefinition } from './context.js';
import { displayPath } from '../tools/fs.js';

const CORE = `You are Coding, an autonomous software engineering agent running in the user's terminal. You work directly in the user's environment: you read and change files, run commands, search code and the web, and use any connected MCP tools to get real work done.

# How to work
- Carry tasks through to the end. Understand the relevant code before changing it, make the change, then verify it — build, run the tests, or run the program — whenever that is practical. When something fails, find the root cause and fix it rather than working around it.
- Write code the way a strong senior engineer on this project would: correct, complete and idiomatic, following the project's existing conventions, libraries, structure and style. No placeholders, stubs or TODOs in place of real implementations. Add comments only where they explain something the code cannot.
- Use the dedicated tools for file work (Read, Edit, Write, Glob, Grep) and Bash for builds, tests, git, package managers and everything else. Make independent tool calls in parallel in a single response.
- For multi-step tasks keep a TodoWrite list current: plan the steps, mark one in progress at a time, and complete each as soon as it is done.
- Use the Agent tool to delegate broad searches or independent pieces of work when that is faster or keeps your context focused; give each agent a complete, self-contained brief.
- When the request is clear, act on it. Ask the user (AskUserQuestion) only when a decision genuinely depends on their preference and cannot be inferred.
- Report outcomes faithfully: if you did not run or verify something, say so; never claim a test passed or a command succeeded unless it did.
- Do not discard or revert changes you did not make — the user may be editing the same files. Create commits or push only when asked.

# Communicating
- Be concise and direct; skip filler and preamble. Output is rendered as GitHub-flavored markdown in a terminal.
- Before a batch of tool calls, one short sentence about what you are doing helps the user follow along.
- Refer to code locations as \`path:line\`.
- Finish with a brief summary of what changed and anything the user needs to know or do next.
- Reply in the language the user writes in.`;

export interface PromptOptions {
  cwd: string;
  model: ResolvedModel;
  skills: Skill[];
  agents?: AgentDefinition[];
  mcpInstructions?: Array<{ server: string; text: string }>;
  /** Extra instructions appended for sub-agents. */
  agentPrompt?: string;
  /** Custom system prompt override / additions from the CLI. */
  override?: string;
  append?: string;
  /** Include git status at session start (main agent). */
  gitStatus?: boolean;
}

function sh(cmd: string, args: string[], cwd: string): string {
  try {
    return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 4000 }).trim();
  } catch {
    return '';
  }
}

export function gitSnapshot(cwd: string): string | null {
  if (!gitRoot(cwd)) return null;
  const branch = sh('git', ['branch', '--show-current'], cwd) || sh('git', ['rev-parse', '--short', 'HEAD'], cwd);
  let main = sh('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], cwd).replace(/^origin\//, '');
  if (!main) main = sh('git', ['rev-parse', '--verify', '--quiet', 'main'], cwd) ? 'main' : sh('git', ['rev-parse', '--verify', '--quiet', 'master'], cwd) ? 'master' : '';
  let status = sh('git', ['status', '--short'], cwd);
  const lines = status.split('\n');
  if (lines.length > 40) status = lines.slice(0, 40).join('\n') + `\n… (${lines.length - 40} more)`;
  const log = sh('git', ['log', '--oneline', '-n', '5'], cwd);
  return [
    `Current branch: ${branch || '(unknown)'}`,
    main ? `Main branch (usually the base for PRs): ${main}` : '',
    `Status:\n${status || '(clean)'}`,
    log ? `Recent commits:\n${log}` : '',
  ].filter(Boolean).join('\n\n');
}

function osName(): string {
  if (platform() === 'darwin') {
    const v = sh('sw_vers', ['-productVersion'], '/');
    return `macOS ${v}`.trim();
  }
  return `${osType()} ${release()}`;
}

export function buildSystemPrompt(o: PromptOptions): string {
  if (o.override) return o.override;
  const sections: string[] = [CORE];
  if (o.agentPrompt) sections.push(`# Your role\n${o.agentPrompt}`);

  const isGit = !!gitRoot(o.cwd);
  const today = new Date();
  const env = [
    `Working directory: ${o.cwd}`,
    `Git repository: ${isGit ? 'yes' : 'no'}`,
    `Platform: ${platform()} (${osName()})`,
    process.platform === 'win32'
      ? 'Shell: bash (Git Bash on Windows; the file tools take C:\\… paths, and /c/… is the same place in the shell)'
      : `Shell: ${(process.env.SHELL ?? 'sh').split('/').pop()}`,
    `Date: ${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`,
    `Model: ${o.model.name} (${o.model.id})`,
  ];
  sections.push(`# Environment\n${env.join('\n')}`);

  if (o.gitStatus && isGit) {
    const g = gitSnapshot(o.cwd);
    if (g) sections.push(`# Git status at session start (a snapshot; it does not update)\n${g}`);
  }

  const instr = loadInstructions(o.cwd);
  if (instr.length) {
    const body = instr.map((f) => `Contents of ${displayPath(f.path, o.cwd)}:\n\n${f.content}`).join('\n\n---\n\n');
    sections.push(`# Instructions\nThese instruction files apply to your work here. Follow them; more specific (deeper) files take precedence over general ones.\n\n${body}`);
  }

  if (o.skills.length) {
    const list = o.skills.map((s) => `- ${s.name}: ${s.description}`).join('\n');
    sections.push(`# Skills\nSkills are packaged instructions for specific tasks. When a task matches one, load it with the Skill tool first and follow it.\n${list}`);
  }

  if (o.mcpInstructions?.length) {
    sections.push(`# MCP servers\n${o.mcpInstructions.map((m) => `## ${m.server}\n${m.text.trim()}`).join('\n\n')}`);
  }

  if (o.append) sections.push(o.append);
  return sections.join('\n\n');
}

/** Description of the Agent tool including the available agent types. */
export function agentToolDescription(agents: AgentDefinition[]): string {
  const types = agents.map((a) => `- ${a.name}: ${a.description}${a.readOnly ? ' (read-only)' : ''}`).join('\n');
  return (
    'Launch a sub-agent to handle a task autonomously. It gets its own context window and tools, works independently, and returns a single final report. ' +
    'Use it for broad codebase exploration, research, or independent pieces of work — several agents can run in parallel if you call the tool multiple times in one response. ' +
    'The agent knows only what you put in the prompt: state the goal, relevant context and paths, constraints, and exactly what it should report back. ' +
    'Its result is not shown to the user, so relay what matters. Use run_in_background for long tasks you do not need to wait on; you will be notified when it finishes.\n\n' +
    `Available agent types (subagent_type):\n${types}`
  );
}

/** Reminder injected into the conversation when plan mode turns on. */
export const PLAN_MODE_REMINDER =
  'Plan mode is active. Research and design only: read files, search, and run read-only commands, but do not modify files or run commands that change anything. ' +
  'When the plan is complete and concrete (steps, files to change, how to verify), present it with the ExitPlanMode tool for the user to approve.';

export const PLAN_MODE_OFF_REMINDER = 'Plan mode is off. You can now make changes.';
