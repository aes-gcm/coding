// Loads project instructions (AGENTS.md / CLAUDE.md), skills, custom agents and custom commands.
// Claude Code locations (.claude/...) are read too, so existing setups work unchanged.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, basename, resolve } from 'node:path';
import { homedir } from 'node:os';
import { execFileSync } from 'node:child_process';
import YAML from 'yaml';
import { paths, PROJECT_DIR } from '../config/paths.js';
import { userShell } from '../util/shell.js';

export function parseFrontmatter(src: string): { data: Record<string, any>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(src);
  if (!m) return { data: {}, body: src };
  let data: Record<string, any> = {};
  try {
    const parsed = YAML.parse(m[1]!);
    if (parsed && typeof parsed === 'object') data = parsed;
  } catch {
    // Lenient fallback: "key: value" lines.
    for (const line of m[1]!.split('\n')) {
      const kv = /^([\w-]+):\s*(.*)$/.exec(line);
      if (kv) data[kv[1]!] = kv[2];
    }
  }
  return { data, body: src.slice(m[0].length) };
}

export function gitRoot(cwd: string): string | null {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }).trim() || null;
  } catch {
    return null;
  }
}

export interface InstructionFile {
  path: string;
  content: string;
}

const MAX_INSTRUCTIONS = 48 * 1024;

/** Global instructions, then every directory from the repo root down to cwd (AGENTS.md preferred over CLAUDE.md). */
export function loadInstructions(cwd: string): InstructionFile[] {
  const out: InstructionFile[] = [];
  let total = 0;
  const add = (p: string) => {
    try {
      const c = readFileSync(p, 'utf8').trim();
      if (!c || total + c.length > MAX_INSTRUCTIONS) return;
      total += c.length;
      out.push({ path: p, content: c });
    } catch { /* unreadable */ }
  };
  if (existsSync(paths.instructions)) add(paths.instructions);
  else if (existsSync(join(homedir(), '.claude', 'CLAUDE.md'))) add(join(homedir(), '.claude', 'CLAUDE.md'));

  const root = gitRoot(cwd) ?? cwd;
  const dirs: string[] = [];
  let d = resolve(cwd);
  for (;;) {
    dirs.unshift(d);
    if (d === root || d === dirname(d)) break;
    d = dirname(d);
  }
  if (!dirs.includes(root) && cwd.startsWith(root)) dirs.unshift(root);
  for (const dir of dirs) {
    const override = join(dir, 'AGENTS.override.md');
    const agents = join(dir, 'AGENTS.md');
    const claude = join(dir, 'CLAUDE.md');
    if (existsSync(override)) add(override);
    else if (existsSync(agents)) add(agents);
    else if (existsSync(claude)) add(claude);
    const local = join(dir, 'CLAUDE.local.md');
    if (existsSync(local)) add(local);
  }
  return out;
}

/** /memory: the instruction files in use here, and those that could be. */
export function instructionFiles(cwd: string): { loaded: string[]; more: Array<{ path: string; label: string; desc: string }> } {
  const root = gitRoot(cwd) ?? cwd;
  return {
    loaded: loadInstructions(cwd).map((f) => f.path),
    more: [
      { path: join(root, 'AGENTS.md'), label: 'Project instructions', desc: 'shared with the team (commit it)' },
      { path: join(cwd, 'AGENTS.md'), label: 'This folder', desc: 'applies when working in this folder' },
      { path: join(root, 'CLAUDE.local.md'), label: 'Project, private', desc: 'your own notes for this project (gitignore it)' },
      { path: paths.instructions, label: 'Global instructions', desc: 'apply to every project' },
    ],
  };
}

function listMarkdown(dir: string, prefix = ''): Array<{ name: string; path: string }> {
  const out: Array<{ name: string; path: string }> = [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = join(dir, e);
    let st;
    try {
      st = statSync(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) out.push(...listMarkdown(p, prefix ? `${prefix}:${e}` : e));
    else if (e.endsWith('.md')) out.push({ name: (prefix ? `${prefix}:` : '') + basename(e, '.md'), path: p });
  }
  return out;
}

export interface Skill {
  name: string;
  description: string;
  path: string;
  source: string;
}

export function loadSkills(cwd: string): Skill[] {
  const dirs = [
    [join(cwd, PROJECT_DIR, 'skills'), 'project'],
    [paths.skills, 'user'],
    [join(cwd, '.claude', 'skills'), 'project (.claude)'],
    [join(homedir(), '.claude', 'skills'), 'user (.claude)'],
  ] as const;
  const seen = new Set<string>();
  const out: Skill[] = [];
  for (const [dir, source] of dirs) {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const e of entries) {
      const file = join(dir, e, 'SKILL.md');
      if (!existsSync(file)) continue;
      try {
        const { data } = parseFrontmatter(readFileSync(file, 'utf8'));
        const name = String(data.name ?? e);
        if (seen.has(name)) continue;
        seen.add(name);
        out.push({ name, description: String(data.description ?? '').replace(/\s+/g, ' ').slice(0, 600), path: file, source });
      } catch { /* skip */ }
    }
  }
  return out;
}

export interface AgentDefinition {
  name: string;
  description: string;
  prompt: string;
  tools?: string[];
  model?: string;
  effort?: string;
  readOnly?: boolean;
  source: string;
}

export const BUILTIN_AGENTS: AgentDefinition[] = [
  {
    name: 'general',
    description: 'General-purpose agent for multi-step tasks: research, code changes, running commands. The default.',
    prompt:
      'You are a sub-agent working on a task delegated by the main agent. Complete it fully and autonomously using your tools. ' +
      'When you are done, reply with a concise report of what you did and found: key facts, file paths with line numbers, and anything the main agent must know. ' +
      'Your final message is the only thing the main agent sees.',
    source: 'built-in',
  },
  {
    name: 'explore',
    description: 'Fast read-only agent for exploring a codebase: finding files, searching code, answering questions about how things work. Say how thorough to be.',
    prompt:
      'You are a read-only exploration sub-agent. Search and read the codebase efficiently (Glob, Grep, Read; parallel calls where possible) to answer the question you were given. ' +
      'Do not modify anything. Report findings concisely with file paths and line numbers; quote only the code that matters.',
    readOnly: true,
    source: 'built-in',
  },
  {
    name: 'plan',
    description: 'Read-only agent that researches and designs an implementation plan: steps, files to change, risks.',
    prompt:
      'You are a read-only planning sub-agent. Research the codebase as needed and produce a concrete, step-by-step implementation plan: the files to change, the approach, edge cases and how to verify. ' +
      'Do not modify anything.',
    readOnly: true,
    source: 'built-in',
  },
];

export function loadAgentDefinitions(cwd: string): AgentDefinition[] {
  const out = [...BUILTIN_AGENTS];
  const dirs = [
    [join(cwd, PROJECT_DIR, 'agents'), 'project'],
    [paths.agents, 'user'],
    [join(cwd, '.claude', 'agents'), 'project (.claude)'],
    [join(homedir(), '.claude', 'agents'), 'user (.claude)'],
  ] as const;
  for (const [dir, source] of dirs) {
    for (const f of listMarkdown(dir)) {
      try {
        const { data, body } = parseFrontmatter(readFileSync(f.path, 'utf8'));
        const name = String(data.name ?? f.name);
        if (out.some((a) => a.name === name)) continue;
        const tools = typeof data.tools === 'string' ? data.tools.split(',').map((s: string) => s.trim()).filter(Boolean) : Array.isArray(data.tools) ? data.tools : undefined;
        out.push({ name, description: String(data.description ?? '').slice(0, 500), prompt: body.trim(), tools, model: data.model, effort: data.effort, source });
      } catch { /* skip */ }
    }
  }
  return out;
}

export interface CustomCommand {
  name: string;
  description: string;
  argumentHint?: string;
  body: string;
  path: string;
  source: string;
  model?: string;
}

export function loadCustomCommands(cwd: string): CustomCommand[] {
  const dirs = [
    [join(cwd, PROJECT_DIR, 'commands'), 'project'],
    [paths.commands, 'user'],
    [join(cwd, '.claude', 'commands'), 'project (.claude)'],
    [join(homedir(), '.claude', 'commands'), 'user (.claude)'],
  ] as const;
  const out: CustomCommand[] = [];
  const seen = new Set<string>();
  for (const [dir, source] of dirs) {
    for (const f of listMarkdown(dir)) {
      if (seen.has(f.name)) continue;
      try {
        const { data, body } = parseFrontmatter(readFileSync(f.path, 'utf8'));
        seen.add(f.name);
        const firstLine = body.trim().split('\n')[0] ?? '';
        out.push({
          name: f.name,
          description: String(data.description ?? firstLine.replace(/^#+\s*/, '')).slice(0, 120),
          argumentHint: data['argument-hint'] ? String(data['argument-hint']) : undefined,
          body,
          path: f.path,
          source,
          model: data.model ? String(data.model) : undefined,
        });
      } catch { /* skip */ }
    }
  }
  return out;
}

/** Expand $ARGUMENTS / $1..$9 and inline !`command` output in a custom command body. */
export function expandCommand(body: string, args: string, cwd: string): string {
  const positional = args.match(/"[^"]*"|'[^']*'|\S+/g)?.map((a) => a.replace(/^["']|["']$/g, '')) ?? [];
  let s = body.replace(/\$ARGUMENTS/g, args).replace(/\$(\d)/g, (_, n) => positional[Number(n) - 1] ?? '');
  s = s.replace(/!`([^`]+)`/g, (_, cmd: string) => {
    try {
      // Windows: Git Bash, as for the Bash tool.
      const shell = process.platform === 'win32' ? userShell() : process.env.SHELL || '/bin/bash';
      return execFileSync(shell, ['-c', cmd], { cwd, encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'], ...(process.platform === 'win32' ? { windowsHide: true } : {}) }).trim();
    } catch (e) {
      return `(command failed: ${(e as Error).message.split('\n')[0]})`;
    }
  });
  if (!/\$ARGUMENTS/.test(body) && args.trim()) s += `\n\nArguments: ${args}`;
  return s;
}
