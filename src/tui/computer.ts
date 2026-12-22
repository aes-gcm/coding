// /computer: computer use through MCP servers.
//  Cua Driver          best quality: screenshots + accessibility, acts in the background without taking the pointer.
//                      A model without image input gets its text-only tools instead (the session switches the
//                      mode with the model, see serversForModel).
//  munim-computer-use  fewer tokens: accessibility tree first (about half the tokens per read), screenshots to verify.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import type { App } from './app.js';
import { selectOne, confirm } from './pickers.js';
import { theme, dim } from './ansi.js';
import { loadConfig, setGlobalKey, type McpServerConfig } from '../config/config.js';

const SERVER = 'computer';
const MUNIM = 'munim-computer-use@0.20.1';
const CUA_INSTALL = 'curl -fsSL https://cua.ai/driver/install.sh | /bin/bash';
const CUA_INSTALL_WINDOWS = 'irm https://cua.ai/driver/install.ps1 | iex';
const isWindows = process.platform === 'win32';

function which(cmd: string): string | null {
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

interface Backend {
  id: string;
  label: string;
  description: string;
  server?: (bin: string | null) => McpServerConfig;
}

const BACKENDS: Backend[] = [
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

export async function computerCommand(app: App): Promise<void> {
  const s = app.session;
  if (!s) return;
  const cur = s.config.computerUse.backend === 'cua-driver-text' ? 'cua-driver' : s.config.computerUse.backend;
  const cua = which('cua-driver');
  const npx = which('npx');
  // munim-computer-use drives macOS (its accessibility API); it has nothing for Windows.
  const munimHere = !isWindows;
  const pick = await selectOne<string>(app, {
    title: 'Computer use',
    subtitle: 'Lets the agent see and operate apps on this computer through an MCP server. Your mouse and keyboard stay yours.',
    items: BACKENDS.map((b) => ({
      label: b.label + (b.id === cur ? theme.accent(' ●') : ''),
      value: b.id,
      description: b.description,
      detail: b.id.startsWith('cua') ? (cua ? 'installed' : 'not installed') : b.id === 'munim' ? (!munimHere ? theme.warning('macOS only') : npx ? 'runs via npx' : theme.warning('needs Node/npx')) : '',
    })),
    initial: Math.max(0, BACKENDS.findIndex((b) => b.id === cur)),
    numbered: true,
  });
  if (!pick) return;
  const backend = BACKENDS.find((b) => b.id === pick)!;
  const global = loadConfig(s.cwd).global;
  const servers = { ...((global.mcpServers as Record<string, McpServerConfig>) ?? {}) };

  if (pick === 'off') {
    delete servers[SERVER];
    setGlobalKey('mcpServers', servers);
    setGlobalKey('computerUse', { ...((global.computerUse as object) ?? {}), backend: 'off' });
    await s.applyMcpServers();
    app.notice('Computer use off', 'success');
    return;
  }

  let bin: string | null = null;
  if (pick.startsWith('cua')) {
    bin = cua;
    if (!bin) {
      const ok = await confirm(app, 'Install Cua Driver', 'Cua Driver is not installed. Install it now?', [`  ${dim('Runs the official installer:')} ${isWindows ? CUA_INSTALL_WINDOWS : CUA_INSTALL}`, `  ${dim('Docs: https://cua.ai/docs/cua-driver')}`], 'Install', 'Cancel');
      if (!ok) return;
      if (isWindows) app.runInTerminal('powershell', ['-NoProfile', '-Command', CUA_INSTALL_WINDOWS]);
      else app.runInTerminal('/bin/bash', ['-c', CUA_INSTALL]);
      bin = which('cua-driver');
      if (!bin) {
        app.notice('Cua Driver was not found after the install. Open a new terminal (PATH may have changed) and run /computer again.', 'error');
        return;
      }
    }
    if (process.platform === 'darwin') {
      const grant = await confirm(app, 'Permissions', 'Cua Driver needs Accessibility and Screen Recording permission. Open the permission prompts now?', [], 'Grant permissions', 'Skip (already granted)');
      if (grant) app.runInTerminal(bin, ['permissions', 'grant']);
    }
  } else if (pick === 'munim') {
    if (!munimHere) {
      app.notice('munim-computer-use works on macOS only. On Windows, use Cua Driver.', 'error');
      return;
    }
    if (!npx) {
      app.notice('munim-computer-use runs through npx; install Node.js first.', 'error');
      return;
    }
    if (process.platform === 'darwin') {
      const grant = await confirm(app, 'Permissions', 'munim-computer-use needs Accessibility and Screen Recording permission. Request them now?', [], 'Request permissions', 'Skip (already granted)');
      if (grant) app.runInTerminal(npx, ['-y', MUNIM, 'request-permissions']);
    }
  }

  servers[SERVER] = backend.server!(bin);
  setGlobalKey('mcpServers', servers);
  setGlobalKey('computerUse', { ...((global.computerUse as object) ?? {}), backend: pick });
  app.flash('Starting the computer-use server…', 20_000);
  await s.applyMcpServers();
  const st = s.mcp?.status().find((x) => x.name === SERVER);
  if (st?.state === 'connected') {
    const mode = pick === 'cua-driver' && !s.model.vision ? ` · text-only (${s.model.name} has no image input)` : '';
    app.notice(`Computer use on: ${backend.label.split(':')[0]}${mode} · ${st.toolCount} tools. Ask for things like "open Notes and write down today's tasks".`, 'success');
  } else {
    app.notice(`Computer use: the server is ${st?.state ?? 'not running'}${st?.error ? `: ${st.error}` : ''}. /mcp shows its status and log.`, st?.state === 'failed' ? 'error' : 'warn');
  }
}
