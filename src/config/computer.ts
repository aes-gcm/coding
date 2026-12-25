// Computer use: which MCP servers can do it, and which one is chosen. The words around it are in tui/computer.ts and in the
// macOS app.
//  Cua Driver          best quality: screenshots + accessibility, acts in the background without taking the pointer.
//                      A model without image input gets its text-only tools instead (the session switches the
//                      mode with the model, see serversForModel).
//  munim-computer-use  fewer tokens: accessibility tree first (about half the tokens per read), screenshots to verify.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { loadConfig, setGlobalKey, type McpServerConfig } from './config.js';
import { paths } from './paths.js';

/** The name of the server in the settings. */
export const COMPUTER_SERVER = 'computer';
export const MUNIM = 'munim-computer-use@0.20.1';
export const CUA_INSTALL = 'curl -fsSL https://cua.ai/driver/install.sh | /bin/bash';
export const CUA_INSTALL_WINDOWS = 'irm https://cua.ai/driver/install.ps1 | iex';
const isWindows = process.platform === 'win32';

export function which(cmd: string): string | null {
  if (isWindows) {
    // `where` lists every match, CRLF-separated; npx also has an extensionless shell script next to npx.cmd.
    const r = spawnSync('where', [cmd], { encoding: 'utf8', windowsHide: true });
    const hits = r.status === 0 ? r.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [];
    return hits.find((p) => /\.(exe|cmd|bat|com)$/i.test(p)) ?? null;
  }
  const r = spawnSync('command', ['-v', cmd], { encoding: 'utf8', shell: true });
  const out = r.status === 0 ? r.stdout.trim().split('\n')[0] : '';
  if (out) return out;
  for (const p of [join(homedir(), '.local/bin', cmd), `/usr/local/bin/${cmd}`, `/opt/homebrew/bin/${cmd}`]) if (existsSync(p)) return p;
  return null;
}

export interface ComputerBackend {
  id: string;
  label: string;
  description: string;
  server?: (bin: string | null) => McpServerConfig;
}

export const COMPUTER_BACKENDS: ComputerBackend[] = [
  {
    id: 'cua-driver',
    label: 'Cua Driver: best quality',
    description: 'screenshots + accessibility tree, Chrome pages as text; text-only tools for models without image input',
    server: (bin) => ({ command: bin ?? 'cua-driver', args: ['mcp'] }),
  },
  {
    id: 'munim',
    label: 'munim-computer-use: fewer tokens',
    description: 'accessibility tree with element ids first (~1-3K tokens per read), screenshots only to check; no browser tools',
    server: () => ({ command: 'npx', args: ['-y', MUNIM], env: { COMPUTER_USE_BROWSER: '0' } }),
  },
  { id: 'off', label: 'Off', description: 'no computer control' },
];

/** Write the choice into the user's settings. The sessions apply it (applyMcpServers). */
export function chooseComputer(id: string, bin: string | null = null): void {
  const backend = COMPUTER_BACKENDS.find((b) => b.id === id);
  if (!backend) throw new Error(`There is no way to control the computer named "${id}".`);
  const global = loadConfig(paths.home).global;
  const servers = { ...((global.mcpServers as Record<string, McpServerConfig>) ?? {}) };
  if (backend.server) servers[COMPUTER_SERVER] = backend.server(bin);
  else delete servers[COMPUTER_SERVER];
  setGlobalKey('mcpServers', servers);
  setGlobalKey('computerUse', { ...((global.computerUse as object) ?? {}), backend: id });
}
