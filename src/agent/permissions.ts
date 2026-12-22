// Permission decisions. "auto" never asks; "ask" asks before anything that changes state;
// "edits" auto-approves file edits; "plan" is read-only. Deny rules from config apply in every mode.
import picomatch from 'picomatch';
import type { PermissionMode } from '../config/config.js';
import type { Tool } from '../tools/types.js';
import { isReadOnly } from '../tools/types.js';

export type Decision = { action: 'allow' } | { action: 'deny'; reason: string } | { action: 'ask' };

interface Rule {
  tool: string;
  spec?: string;
}

export function parseRule(s: string): Rule | null {
  const m = /^\s*([A-Za-z0-9_\-*]+)\s*(?:\((.*)\))?\s*$/.exec(s);
  if (!m) return null;
  return { tool: m[1]!, spec: m[2]?.trim() || undefined };
}

function ruleMatches(rule: Rule, tool: Tool, input: Record<string, any>, cwd: string): boolean {
  const name = tool.name;
  if (rule.tool !== name && !(rule.tool.endsWith('*') && name.startsWith(rule.tool.slice(0, -1))) && !(tool.kind === 'mcp' && name.startsWith(rule.tool + '__'))) {
    // Claude Code style: "Edit" also covers Write.
    if (!(rule.tool === 'Edit' && name === 'Write')) return false;
  }
  if (!rule.spec) return true;
  const spec = rule.spec;
  if (name === 'Bash') {
    const cmd = String(input.command ?? '').trim();
    if (spec.endsWith(':*')) return cmd === spec.slice(0, -2) || cmd.startsWith(spec.slice(0, -2) + ' ') || cmd.startsWith(spec.slice(0, -2));
    if (spec.endsWith('*')) return cmd.startsWith(spec.slice(0, -1));
    return cmd === spec;
  }
  if (name === 'WebFetch' && spec.startsWith('domain:')) {
    try {
      const host = new URL(String(input.url)).hostname;
      const d = spec.slice(7);
      return host === d || host.endsWith('.' + d);
    } catch {
      return false;
    }
  }
  let p = String(input.file_path ?? input.path ?? '');
  if (p) {
    // Windows: rules are written with "/" (src/**); paths come with "\\", and C:\ and c:\ are the same drive.
    if (process.platform === 'win32') {
      p = p.replace(/\\/g, '/');
      cwd = cwd.replace(/\\/g, '/');
      if (p.toLowerCase().startsWith(cwd.toLowerCase() + '/')) p = cwd + p.slice(cwd.length);
    }
    const rel = p.startsWith(cwd + '/') ? p.slice(cwd.length + 1) : p;
    let pat = spec.startsWith('./') ? spec.slice(2) : spec;
    if (process.platform === 'win32') pat = pat.replace(/\\/g, '/');
    // Windows file names are case-insensitive: .ENV is .env.
    const opts = process.platform === 'win32' ? { dot: true, nocase: true } : { dot: true };
    return picomatch.isMatch(rel, pat, opts) || picomatch.isMatch(p, pat, opts);
  }
  return false;
}

const READONLY_CMDS = new Set([
  'ls', 'cat', 'head', 'tail', 'wc', 'grep', 'rg', 'ag', 'find', 'fd', 'pwd', 'echo', 'printf', 'which', 'whereis', 'type', 'file', 'stat', 'du', 'df',
  'tree', 'less', 'more', 'sort', 'uniq', 'cut', 'awk', 'jq', 'yq', 'date', 'whoami', 'uname', 'env', 'printenv', 'id', 'hostname', 'basename', 'dirname',
  'realpath', 'readlink', 'diff', 'cmp', 'md5', 'md5sum', 'shasum', 'sha256sum', 'nl', 'column', 'tr', 'test', '[', 'true', 'false', 'sw_vers', 'ps', 'top', 'lsof',
]);
const READONLY_GIT = new Set(['status', 'log', 'diff', 'show', 'branch', 'remote', 'rev-parse', 'ls-files', 'blame', 'describe', 'tag', 'shortlog', 'reflog', 'config', 'grep', 'ls-tree', 'cat-file', 'stash']);

const NAME_ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;

/**
 * Split a shell command into its simple commands (on unquoted ;, &, &&, ||, | and newlines), each as a
 * list of words with the quoting removed: `grep -E 'a|b' f` is one command, not two. null when the command
 * does something its words cannot show: command or process substitution, a heredoc, unbalanced quotes, or
 * an unquoted redirection that writes anywhere but /dev/null. fd duplication (2>&1) and input files are fine.
 */
export function shellCommands(cmd: string): string[][] | null {
  const out: string[][] = [];
  let words: string[] = [];
  let word = '';
  let inWord = false;
  let quote: "'" | '"' | null = null;
  const endWord = () => {
    if (inWord) words.push(word);
    word = '';
    inWord = false;
  };
  const endCmd = () => {
    endWord();
    if (words.length) out.push(words);
    words = [];
  };
  /** An output redirection whose operator ends at `at` (the last '>'); the index of its last char, or null. */
  const redirectOut = (at: number): number | null => {
    let j = at + 1;
    if (cmd[j] === '>' || cmd[j] === '|') j++; // >> and >|
    if (cmd[j] === '&') {
      const m = /^(\d+|-)/.exec(cmd.slice(j + 1)); // >&2, >&-
      return m ? j + m[0].length : null; // >&file writes a file
    }
    while (cmd[j] === ' ' || cmd[j] === '\t') j++;
    const m = /^\/dev\/null(?=$|[\s;&|)])/.exec(cmd.slice(j));
    return m ? j + m[0].length - 1 : null;
  };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i]!;
    if (quote === "'") {
      if (c === "'") quote = null;
      else word += c;
      continue;
    }
    if (quote === '"') {
      if (c === '"') quote = null;
      else if (c === '`' || (c === '$' && cmd[i + 1] === '(')) return null;
      else if (c === '\\' && i + 1 < cmd.length) word += cmd[++i];
      else word += c;
      continue;
    }
    if (c === '\\') {
      if (cmd[i + 1] === '\n') i++; // line continuation
      else if (i + 1 < cmd.length) {
        word += cmd[++i];
        inWord = true;
      }
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      inWord = true;
      continue;
    }
    if (c === '`' || (c === '$' && cmd[i + 1] === '(')) return null;
    if ((c === '<' || c === '>') && cmd[i + 1] === '(') return null; // process substitution
    if (c === '#' && !inWord) {
      while (i + 1 < cmd.length && cmd[i + 1] !== '\n') i++; // comment
      continue;
    }
    if (c === ' ' || c === '\t') {
      endWord();
      continue;
    }
    if (c === '\n' || c === ';') {
      endCmd();
      continue;
    }
    if (c === '|') {
      endCmd();
      if (cmd[i + 1] === '|') i++;
      continue;
    }
    if (c === '&' && cmd[i + 1] === '>') {
      endWord();
      const e = redirectOut(i + 1); // &> and &>> to /dev/null
      if (e === null) return null;
      i = e;
      continue;
    }
    if (c === '&') {
      endCmd();
      if (cmd[i + 1] === '&') i++;
      continue;
    }
    if (c === '>') {
      // 2> and 1>: the number belongs to the redirection, not to the command's words.
      if (inWord && /^\d+$/.test(word)) {
        word = '';
        inWord = false;
      } else endWord();
      const e = redirectOut(i);
      if (e === null) return null;
      i = e;
      continue;
    }
    if (c === '<') {
      if (inWord && /^\d+$/.test(word)) {
        word = '';
        inWord = false;
      } else endWord();
      if (cmd[i + 1] === '<' || cmd[i + 1] === '>') return null; // heredoc, read-write open
      if (cmd[i + 1] === '&') {
        const m = /^(\d+|-)/.exec(cmd.slice(i + 2));
        if (!m) return null;
        i += 1 + m[0].length;
        continue;
      }
      // Input from a file: skip the file name.
      let j = i + 1;
      while (cmd[j] === ' ' || cmd[j] === '\t') j++;
      const m = /^(?:'[^']*'|"[^"]*"|[^\s;&|<>()]+)/.exec(cmd.slice(j));
      if (!m) return null;
      i = j + m[0].length - 1;
      continue;
    }
    word += c;
    inWord = true;
  }
  if (quote) return null;
  endCmd();
  return out;
}

function isReadOnlySimple(all: string[]): boolean {
  let k = 0;
  while (k < all.length && NAME_ASSIGN.test(all[k]!)) k++; // FOO=1 cmd
  if (k === all.length) return true; // only assignments
  const w = all[k]!;
  const args = all.slice(k + 1);
  if (w === 'cd') return true;
  if (w === 'git') {
    const sub = args.find((x) => !x.startsWith('-'));
    if (!sub || !READONLY_GIT.has(sub)) return false;
    if (sub === 'stash') return args.includes('list');
    if (sub === 'config' && !args.includes('--get') && !args.includes('--list') && !args.includes('-l')) return false;
    if (sub === 'branch' && args.some((x) => /^-(d|D|m|M|c|C)$|--delete|--move/.test(x))) return false;
    return true;
  }
  if (w === 'find' && args.some((x) => /^-(delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/.test(x))) return false;
  if (w === 'sed') return args.includes('-n') && !args.some((x) => /^-[a-zA-Z]*i/.test(x) || x.startsWith('--in-place'));
  // These read, but an option or their own script can write or run commands.
  if ((w === 'sort' || w === 'tree') && args.some((x) => /^-o/.test(x) || x.startsWith('--output'))) return false;
  if (w === 'awk' && args.some((x) => /[>|]|\bsystem\s*\(|\bgetline\b/.test(x))) return false;
  if (w === 'env') return args.every((x) => x.startsWith('-') || NAME_ASSIGN.test(x)); // `env cmd` runs cmd
  if ((w === 'npm' || w === 'pnpm' || w === 'yarn') && ['ls', 'list', 'view', 'outdated', 'why'].includes(args[0] ?? '')) return true;
  if (['node', 'python', 'python3', 'go', 'cargo', 'rustc', 'java', 'ruby'].includes(w) && args.length === 1 && /^(-v|--version|-V|version)$/.test(args[0]!)) return true;
  return READONLY_CMDS.has(w);
}

/** Conservative check that a shell command only reads. */
export function isReadOnlyCommand(cmd: string): boolean {
  const cmds = shellCommands(cmd);
  if (!cmds?.length) return false;
  return cmds.every(isReadOnlySimple);
}

export interface PermissionState {
  /** Rules approved with "don't ask again" during this session. */
  sessionAllow: string[];
}

export function decide(
  tool: Tool,
  input: Record<string, any>,
  mode: PermissionMode,
  rules: { allow: string[]; deny: string[] },
  state: PermissionState,
  cwd: string,
): Decision {
  for (const r of rules.deny) {
    const rule = parseRule(r);
    if (rule && ruleMatches(rule, tool, input, cwd)) return { action: 'deny', reason: `Denied by rule "${r}" in your settings.` };
  }
  const ro = isReadOnly(tool, input);
  if (tool.kind === 'interactive') return { action: 'allow' };
  switch (mode) {
    case 'auto':
      return { action: 'allow' };
    case 'plan': {
      if (ro || tool.kind === 'agent') return { action: 'allow' };
      if (tool.name === 'Bash' && isReadOnlyCommand(String(input.command ?? ''))) return { action: 'allow' };
      if (tool.kind === 'mcp' && ro) return { action: 'allow' };
      return {
        action: 'deny',
        reason: 'Plan mode is active: only read-only actions are allowed. Finish researching, then present the plan with ExitPlanMode.',
      };
    }
    case 'edits':
    case 'ask': {
      if (ro) return { action: 'allow' };
      if (mode === 'edits' && tool.kind === 'edit') return { action: 'allow' };
      if (tool.name === 'Bash' && isReadOnlyCommand(String(input.command ?? ''))) return { action: 'allow' };
      for (const r of [...rules.allow, ...state.sessionAllow]) {
        const rule = parseRule(r);
        if (rule && ruleMatches(rule, tool, input, cwd)) return { action: 'allow' };
      }
      return { action: 'ask' };
    }
  }
}

/** The rule offered by "Yes, and don't ask again". */
export function suggestRule(tool: Tool, input: Record<string, any>): { rule: string; label: string } {
  if (tool.name === 'Bash') {
    const cmd = String(input.command ?? '').trim();
    const words = cmd.split(/\s+/);
    const prefix = ['npm', 'pnpm', 'yarn', 'bun', 'git', 'cargo', 'go', 'make', 'docker', 'kubectl', 'python', 'python3', 'pip', 'uv', 'npx'].includes(words[0]!) && words[1]
      ? `${words[0]} ${words[1]}`
      : words[0]!;
    return { rule: `Bash(${prefix}:*)`, label: `\`${prefix}\` commands` };
  }
  if (tool.kind === 'edit') return { rule: 'Edit', label: 'file edits' };
  if (tool.name === 'WebFetch') {
    try {
      const h = new URL(String(input.url)).hostname;
      return { rule: `WebFetch(domain:${h})`, label: `fetches from ${h}` };
    } catch { /* fall through */ }
  }
  if (tool.kind === 'mcp') return { rule: tool.name, label: tool.name.replace(/^mcp__/, '').replace(/__/g, ' · ') };
  return { rule: tool.name, label: `${tool.name} calls` };
}
