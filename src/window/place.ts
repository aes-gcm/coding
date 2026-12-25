// Which coding the macOS app starts, and how the `coding` of the app gets to the terminal. The app brings a coding and a Node.js
// inside of itself. An installed one (~/.local/share/coding, from install.sh or from an update) is used when it is newer. What
// has to live longer than the app (the command, the background process for phones) never points into the app: it gets the same
// installation that install.sh makes, and install.sh updates or repairs it as its own.
import { constants, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { compareVersions, isVersion } from '../update/release.js';
import { current, installation, launcherOf, put } from '../update/installed.js';
import { addToPath, defaultRoot, writeCommand } from '../update/setup.js';

export const installRoot = (): string => process.env.CODING_INSTALL_ROOT || defaultRoot();
const binFolder = (): string => process.env.CODING_INSTALL_BIN || join(homedir(), '.local', 'bin');

/** The folder of the coding that runs now: with bin/, dist/ and package.json. */
export function ownFolder(from: string = fileURLToPath(import.meta.url)): string {
  let dir = dirname(from);
  for (let i = 0; i < 5; i++) {
    if (existsSync(join(dir, 'bin', 'coding.js')) && existsSync(join(dir, 'package.json'))) return dir;
    dir = dirname(dir);
  }
  throw new Error('The files of coding are missing.');
}

/** How to start the newest coding there is here: the installed one when it is newer than `version`, which runs now. */
export function newest(version: string, own: string = ownFolder()): { argv: string[]; version: string } {
  const root = installRoot();
  const there = current(root);
  if (there && isVersion(version) && compareVersions(there, version) > 0 && existsSync(launcherOf(root))) return { argv: [process.execPath, launcherOf(root)], version: there };
  return { argv: [process.execPath, join(own, 'bin', 'coding.js')], version };
}

function filesOf(dir: string): Map<string, { data: Uint8Array; run: boolean }> {
  const out = new Map<string, { data: Uint8Array; run: boolean }>();
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out.set(relative(dir, p).split(sep).join('/'), { data: readFileSync(p), run: (statSync(p).mode & 0o100) !== 0 });
    }
  };
  walk(dir);
  return out;
}

/** The Node.js of an installation: its own, or, when it has none, a copy of the one that runs now. */
function nodeFor(root: string): string {
  const node = join(root, 'node', 'bin', 'node');
  if (existsSync(node)) return node;
  // From a whole Node.js (bin/, lib/ with npm). On the same disk a copy takes no room.
  const from = dirname(dirname(process.execPath));
  if (!existsSync(join(from, 'lib', 'node_modules', 'npm'))) return process.execPath;
  const made = join(root, `.node-${randomBytes(4).toString('hex')}`);
  try {
    mkdirSync(made, { recursive: true });
    for (const part of ['bin', 'lib', 'LICENSE']) if (existsSync(join(from, part))) cpSync(join(from, part), join(made, part), { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
    renameSync(made, join(root, 'node'));
  } catch (e) {
    rmSync(made, { recursive: true, force: true });
    if (!existsSync(node)) throw e;
  }
  return node;
}

/** An installation that does not need the app: the one that is there, or one made from what the app brought. */
export async function standalone(version: string, own: string = ownFolder()): Promise<{ root: string; node: string }> {
  const root = installation()?.root ?? installRoot();
  const there = current(root);
  if (!there || !existsSync(launcherOf(root)) || (isVersion(version) && compareVersions(version, there) > 0)) {
    if (!isVersion(version)) throw new Error('This coding is not a release and cannot be installed.');
    mkdirSync(join(root, 'versions'), { recursive: true });
    await put(root, version, async () => filesOf(own));
  }
  return { root, node: nodeFor(root) };
}

/** Whether there is a `coding` command: in the usual place, or somewhere on the PATH. */
export function command(env: NodeJS.ProcessEnv = process.env): { path: string } | null {
  for (const d of [binFolder(), ...(env.PATH ?? '').split(':')]) if (d && existsSync(join(d, 'coding'))) return { path: join(d, 'coding') };
  return null;
}

/** Make the command, as install.sh does. Says which file now adds it to the PATH of new terminals, if one had to. */
export async function addCommand(version: string): Promise<{ path: string; profile?: string }> {
  const { root, node } = await standalone(version);
  const dir = writeCommand(root, node, binFolder());
  const profile = addToPath(dir);
  return { path: join(dir, 'coding'), ...(profile ? { profile } : {}) };
}
