import { spawn, execFileSync } from 'node:child_process';
import { statSync, readFileSync, existsSync } from 'node:fs';
import { resolve, relative, join, normalize, sep, win32 } from 'node:path';
import fg from 'fast-glob';
import type { Tool } from './types.js';
import { ok, fail } from './types.js';
import { resolvePath, displayPath } from './fs.js';

const isWindows = process.platform === 'win32';

/** Where ripgrep may be: on PATH, else where package managers put it. */
export function ripgrepCandidates(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string[] {
  if (platform !== 'win32') return ['rg', '/opt/homebrew/bin/rg', '/usr/local/bin/rg', '/usr/bin/rg'];
  const dirs = [
    env.LOCALAPPDATA && win32.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'),
    env.USERPROFILE && win32.join(env.USERPROFILE, 'scoop', 'shims'),
    env.ProgramData && win32.join(env.ProgramData, 'chocolatey', 'bin'),
  ].filter((d): d is string => !!d);
  return ['rg', 'rg.exe', ...dirs.map((d) => win32.join(d, 'rg.exe'))];
}

let rgPath: string | null | undefined;
export function ripgrep(): string | null {
  if (rgPath !== undefined) return rgPath;
  rgPath = null;
  for (const cand of ripgrepCandidates()) {
    try {
      execFileSync(cand, ['--version'], { stdio: 'ignore', timeout: 3000, ...(isWindows ? { windowsHide: true } : {}) });
      rgPath = cand;
      break;
    } catch { /* try next */ }
  }
  return rgPath;
}

function runRg(args: string[], cwd: string, signal: AbortSignal, maxBytes = 20 * 1024 * 1024): Promise<{ out: string; code: number | null; err: string }> {
  return new Promise((resolveRun) => {
    const child = spawn(ripgrep()!, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], ...(isWindows ? { windowsHide: true } : {}) });
    let out = '';
    let err = '';
    const onAbort = () => child.kill('SIGTERM');
    signal.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (d: Buffer) => {
      if (out.length < maxBytes) out += d.toString('utf8');
      else child.kill('SIGTERM');
    });
    child.stderr.on('data', (d: Buffer) => {
      if (err.length < 64 * 1024) err += d.toString('utf8');
    });
    child.on('close', (code) => {
      signal.removeEventListener('abort', onAbort);
      resolveRun({ out, code, err });
    });
    child.on('error', (e) => resolveRun({ out, code: 2, err: e.message }));
  });
}

const DEFAULT_IGNORES = ['**/node_modules/**', '**/.git/**', '**/dist/**', '**/build/**', '**/.next/**', '**/target/**', '**/__pycache__/**', '**/.venv/**'];

export const GlobTool: Tool<{ pattern: string; path?: string }> = {
  name: 'Glob',
  kind: 'read',
  readOnly: true,
  description:
    'Find files by glob pattern (e.g. "**/*.ts", "src/**/test_*.py"). Returns matching paths, most recently modified first, respecting .gitignore. ' +
    'Use it to locate files by name; use Grep to search file contents.',
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'Glob pattern' },
      path: { type: 'string', description: 'Directory to search in (default: working directory)' },
    },
    required: ['pattern'],
  },
  title: (i) => `Glob(${i.pattern}${i.path ? ` in ${i.path}` : ''})`,
  async run(input, { host, signal }) {
    const base = resolvePath(input.path ?? '.', host.cwd);
    if (!existsSync(base)) return fail(`Directory does not exist: ${base}`);
    const pattern = String(input.pattern ?? '').trim();
    if (!pattern) return fail('pattern is required');
    let files: string[] = [];
    const rg = ripgrep();
    if (rg) {
      const { out } = await runRg(['--files', '--hidden', '--glob', '!.git', '--glob', pattern.startsWith('/') ? pattern.slice(1) : pattern], base, signal);
      files = out.split('\n').filter(Boolean).map((f) => resolve(base, f));
    } else {
      files = await fg(pattern, { cwd: base, absolute: true, dot: true, ignore: DEFAULT_IGNORES, onlyFiles: true, suppressErrors: true });
      // fast-glob writes C:/Users/…; the rest of coding uses Windows paths.
      if (isWindows) files = files.map((f) => normalize(f));
    }
    const withTime = files.map((f) => {
      try {
        return { f, t: statSync(f).mtimeMs };
      } catch {
        return { f, t: 0 };
      }
    });
    withTime.sort((a, b) => b.t - a.t);
    const limit = 200;
    const shown = withTime.slice(0, limit).map((x) => displayPath(x.f, host.cwd));
    if (shown.length === 0) return ok('No files found', { summary: 'No files found' });
    const more = withTime.length > limit ? `\n(${withTime.length - limit} more files not shown; narrow the pattern)` : '';
    return ok(shown.join('\n') + more, { summary: `Found ${withTime.length} file${withTime.length === 1 ? '' : 's'}` });
  },
};

interface GrepInput {
  pattern: string;
  path?: string;
  glob?: string;
  type?: string;
  output_mode?: 'content' | 'files_with_matches' | 'count';
  '-i'?: boolean;
  '-n'?: boolean;
  '-A'?: number;
  '-B'?: number;
  '-C'?: number;
  multiline?: boolean;
  head_limit?: number;
}

export const GrepTool: Tool<GrepInput> = {
  name: 'Grep',
  kind: 'read',
  readOnly: true,
  description:
    'Search file contents with a regular expression (ripgrep syntax), respecting .gitignore. ' +
    'output_mode: "files_with_matches" (default, paths only), "content" (matching lines; supports -n, -A/-B/-C context), or "count". ' +
    'Filter files with glob (e.g. "*.ts", "**/*.{js,jsx}") or type (e.g. "py", "rust"). Use multiline for patterns spanning lines. ' +
    'Escape regex metacharacters for literal searches (e.g. "interface\\{\\}").',
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'Regular expression to search for' },
      path: { type: 'string', description: 'File or directory to search (default: working directory)' },
      glob: { type: 'string', description: 'Glob filter for files' },
      type: { type: 'string', description: 'File type filter (ripgrep --type)' },
      output_mode: { type: 'string', enum: ['content', 'files_with_matches', 'count'] },
      '-i': { type: 'boolean', description: 'Case insensitive' },
      '-n': { type: 'boolean', description: 'Show line numbers (content mode, default true)' },
      '-A': { type: 'number', description: 'Lines of context after each match' },
      '-B': { type: 'number', description: 'Lines of context before each match' },
      '-C': { type: 'number', description: 'Lines of context around each match' },
      multiline: { type: 'boolean', description: 'Let patterns span lines (. matches newlines)' },
      head_limit: { type: 'number', description: 'Return at most this many lines/entries' },
    },
    required: ['pattern'],
  },
  title: (i) => `Search(${JSON.stringify(i.pattern)}${i.path ? ` in ${i.path}` : ''}${i.glob ? ` ${i.glob}` : ''})`,
  async run(input, { host, signal }) {
    const pattern = String(input.pattern ?? '');
    if (!pattern) return fail('pattern is required');
    const target = resolvePath(input.path ?? '.', host.cwd);
    if (!existsSync(target)) return fail(`Path does not exist: ${target}`);
    const mode = input.output_mode ?? 'files_with_matches';
    const limit = Math.max(1, Math.floor(input.head_limit ?? (mode === 'content' ? 400 : 200)));
    const rg = ripgrep();
    let lines: string[];
    if (rg) {
      const args = ['--hidden', '--glob', '!.git', '--no-heading', '--color', 'never', '--max-columns', '500', '--max-columns-preview'];
      if (input['-i']) args.push('-i');
      if (input.multiline) args.push('-U', '--multiline-dotall');
      if (input.glob) for (const g of String(input.glob).split(/\s+/).filter(Boolean)) args.push('--glob', g);
      if (input.type) args.push('--type', String(input.type));
      if (mode === 'files_with_matches') args.push('-l');
      else if (mode === 'count') args.push('-c');
      else {
        if (input['-n'] !== false) args.push('-n');
        if (input['-C'] !== undefined) args.push('-C', String(input['-C']));
        if (input['-A'] !== undefined) args.push('-A', String(input['-A']));
        if (input['-B'] !== undefined) args.push('-B', String(input['-B']));
      }
      args.push('--', pattern, target);
      const { out, code, err } = await runRg(args, host.cwd, signal);
      if (code === 2 && !out) return fail(`grep error: ${err.trim().split('\n')[0]}`);
      lines = out.split('\n').filter(Boolean);
      // Windows files often end their lines with CRLF; ripgrep keeps the CR.
      if (isWindows) lines = lines.map((l) => l.replace(/\r$/, ''));
    } else {
      lines = await jsGrep(pattern, target, input, mode, signal);
    }
    if (lines.length === 0) return ok('No matches found', { summary: 'No matches' });
    // Make paths relative to the working directory to save tokens.
    const rel = (l: string) => (l.startsWith(host.cwd + sep) ? l.slice(host.cwd.length + 1) : l);
    let shown = lines.map(rel);
    if (mode === 'files_with_matches') {
      const withTime = shown.map((f) => {
        try {
          return { f, t: statSync(resolve(host.cwd, f)).mtimeMs };
        } catch {
          return { f, t: 0 };
        }
      });
      withTime.sort((a, b) => b.t - a.t);
      shown = withTime.map((x) => x.f);
    }
    const total = shown.length;
    const more = total > limit ? `\n(${total - limit} more not shown; refine the search or raise head_limit)` : '';
    const summary =
      mode === 'files_with_matches' ? `Found ${total} file${total === 1 ? '' : 's'}`
      : mode === 'count' ? `Counts in ${total} file${total === 1 ? '' : 's'}`
      : `Found ${total} line${total === 1 ? '' : 's'}`;
    return ok(shown.slice(0, limit).join('\n') + more, { summary });
  },
};

async function jsGrep(pattern: string, target: string, input: GrepInput, mode: string, signal: AbortSignal): Promise<string[]> {
  let re: RegExp;
  try {
    re = new RegExp(pattern, (input['-i'] ? 'i' : '') + (input.multiline ? 's' : ''));
  } catch (e) {
    return [`Invalid regex: ${(e as Error).message}`];
  }
  let files: string[];
  if (statSync(target).isFile()) files = [target];
  else files = await fg(input.glob ? (input.glob.includes('/') ? input.glob : `**/${input.glob}`) : '**/*', { cwd: target, absolute: true, dot: true, ignore: DEFAULT_IGNORES, onlyFiles: true, suppressErrors: true });
  if (isWindows) files = files.map((f) => normalize(f));
  const out: string[] = [];
  for (const f of files) {
    if (signal.aborted || out.length > 5000) break;
    let content: string;
    try {
      const st = statSync(f);
      if (st.size > 5 * 1024 * 1024) continue;
      content = readFileSync(f, 'utf8');
      if (content.includes('\u0000')) continue;
    } catch {
      continue;
    }
    if (mode === 'files_with_matches') {
      if (re.test(content)) out.push(f);
      continue;
    }
    const lines = isWindows ? content.split(/\r?\n/) : content.split('\n');
    let count = 0;
    lines.forEach((l, i) => {
      if (re.test(l)) {
        count++;
        if (mode === 'content') out.push(`${f}:${input['-n'] === false ? '' : `${i + 1}:`}${l.slice(0, 500)}`);
      }
    });
    if (mode === 'count' && count) out.push(`${f}:${count}`);
  }
  return out;
}

export function relativeTo(base: string, p: string): string {
  return relative(base, p) || '.';
}
export { join };
