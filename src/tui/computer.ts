// /computer: computer use through MCP servers (config/computer.ts says which).
import type { App } from './app.js';
import { selectOne, confirm } from './pickers.js';
import { theme, dim } from './ansi.js';
import { chooseComputer, COMPUTER_BACKENDS as BACKENDS, COMPUTER_SERVER as SERVER, CUA_INSTALL, CUA_INSTALL_WINDOWS, MUNIM, which } from '../config/computer.js';

const isWindows = process.platform === 'win32';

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

  if (pick === 'off') {
    chooseComputer('off');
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

  chooseComputer(pick, bin);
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
