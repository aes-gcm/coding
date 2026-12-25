// A new MCP server from one line: a command, or an address.
import type { McpServerConfig } from '../config/config.js';

/** Split a command line into argv (handles quotes). */
export function splitArgs(s: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q: string | null = null;
  let any = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (q) {
      if (ch === q) q = null;
      else if (ch === '\\' && q === '"' && i + 1 < s.length) cur += s[++i];
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      q = ch;
      any = true;
    } else if (/\s/.test(ch)) {
      if (cur || any) out.push(cur);
      cur = '';
      any = false;
    } else if (ch === '\\' && i + 1 < s.length) cur += s[++i];
    else cur += ch;
  }
  if (cur || any) out.push(cur);
  return out;
}

/** The server that a line describes, and what to call it. */
export function serverFrom(line: string): { config: McpServerConfig; name: string } {
  const t = line.trim();
  let config: McpServerConfig;
  let guess: string;
  if (/^https?:\/\//.test(t)) {
    config = { type: /\/sse\/?$/.test(t) ? 'sse' : 'http', url: t };
    guess = new URL(t).hostname.replace(/^(www|mcp|api)\./, '').split('.')[0] ?? 'server';
  } else {
    const argv = splitArgs(t);
    if (!argv[0]) throw new Error('Which command, or which address?');
    config = { command: argv[0], args: argv.slice(1) };
    const pkg = argv.slice(1).find((a) => !a.startsWith('-')) ?? argv[0];
    guess = pkg.replace(/^@[^/]+\//, '').replace(/^(mcp-server-|server-)/, '').replace(/[-_]?mcp$/, '').replace(/@.*$/, '') || 'server';
  }
  return { config, name: guess.replace(/[^A-Za-z0-9_-]/g, '-') };
}
