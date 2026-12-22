// The installer, as install.sh and install.ps1 start it once there is a Node.js: puts the newest release in its place
// and the `coding` command on the PATH. Run again, it updates or repairs.
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { current, install, latest, launcherOf, nodeIsEnough, type Source } from './installed.js';

const WINDOWS = process.platform === 'win32';
const home = homedir();
const out = (s = ''): void => void process.stdout.write(s + '\n');
const short = (p: string) => (p.startsWith(home) ? `~${p.slice(home.length)}` : p);

export const defaultRoot = (): string => (WINDOWS ? join(process.env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'Programs', 'coding') : join(home, '.local', 'share', 'coding'));

/** The command itself, a few lines that start node. Returns the folder it is in. */
export function writeCommand(root: string, node: string, bin: string): string {
  if (WINDOWS) {
    const dir = join(root, 'bin');
    writeFileSync(join(dir, 'coding.cmd'), `@echo off\r\nif exist "${node}" ("${node}" "%~dp0coding.js" %*) else (node "%~dp0coding.js" %*)\r\n`);
    return dir;
  }
  mkdirSync(bin, { recursive: true });
  const f = join(bin, 'coding');
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  // A link here belongs to an earlier way to install it: written through, it would change the file it leads to.
  rmSync(f, { force: true });
  writeFileSync(f, `#!/bin/sh\nnode=${q(node)}\n[ -x "$node" ] || node=node\nexec "$node" ${q(launcherOf(root))} "$@"\n`);
  chmodSync(f, 0o755);
  return bin;
}

/** Add `bin` to the PATH of new terminals. Returns the file it changed. */
export function addToPath(bin: string, env: NodeJS.ProcessEnv = process.env, h = home): string | null {
  if ((env.PATH ?? '').split(':').includes(bin)) return null;
  const shell = (env.SHELL ?? '').split('/').at(-1);
  const f = shell === 'fish' ? join(h, '.config', 'fish', 'conf.d', 'coding.fish') : shell === 'zsh' ? join(h, '.zshrc') : shell === 'bash' ? join(h, process.platform === 'darwin' ? '.bash_profile' : '.bashrc') : join(h, '.profile');
  const at = bin.startsWith(h + '/') ? `$HOME${bin.slice(h.length)}` : bin;
  const line = shell === 'fish' ? `fish_add_path "${at}"` : `export PATH="${at}:$PATH"`;
  const now = existsSync(f) ? readFileSync(f, 'utf8') : '';
  if (now.includes(line)) return f;
  mkdirSync(dirname(f), { recursive: true });
  appendFileSync(f, `${now && !now.endsWith('\n') ? '\n' : ''}\n# coding\n${line}\n`);
  return f;
}

export async function setup(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  // For tests, and for a copy of the releases elsewhere.
  const source: Source = { ...(env.CODING_INSTALL_BASE ? { base: env.CODING_INSTALL_BASE } : {}), ...(env.CODING_INSTALL_KEY ? { keys: [env.CODING_INSTALL_KEY] } : {}) };
  const root = env.CODING_INSTALL_ROOT || defaultRoot();
  const bin = env.CODING_INSTALL_BIN || join(home, '.local', 'bin');
  const before = current(root);
  const r = await latest(source);
  if (!nodeIsEnough(r)) throw new Error(`coding ${r.version} needs Node.js ${r.node} or newer; this is ${process.versions.node}.`);
  out(before === r.version ? `coding ${r.version} is installed already; repairing it.` : `Installing coding ${r.version}…`);
  mkdirSync(join(root, 'versions'), { recursive: true });
  await install(root, r, source);
  let old = '';
  try {
    const f = join(bin, 'coding');
    if (!WINDOWS && lstatSync(f).isSymbolicLink()) old = readlinkSync(f);
  } catch { /* none */ }
  const dir = writeCommand(root, env.CODING_NODE || process.execPath, bin);
  out(`Installed in ${short(root)}. It keeps itself up to date.`);
  if (old) out(`The command led to ${short(old)} before. That folder is as it was.`);
  // On Windows install.ps1 does it, which can also change the PATH of the window it runs in.
  const changed = WINDOWS ? null : addToPath(dir, env);
  out();
  out(changed ? `Open a new terminal and run:  coding\n(${short(changed)} now adds ${short(dir)} to the PATH.)` : 'Run it in the folder of a project:  coding');
}
