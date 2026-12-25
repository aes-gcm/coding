// Where a released coding lives, apart from the user's own data in ~/.coding:
//   <root>/bin/coding.js            starts the version named in `current`; what windows and the login start
//   <root>/current                  the version to start
//   <root>/versions/<version>/      one release, whole
//   <root>/node/                    Node.js, when the installer had to bring it
//   <root>/tools/                   what `coding remote setup` needs from npm
// The root is ~/.local/share/coding, on Windows %LOCALAPPDATA%\Programs\coding. A clone of the repository has none of this and
// is updated with git.
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { atomicWrite } from '../util/fsx.js';
import { netFetch } from '../net/http.js';
import { compareVersions, isVersion, KEYS, openArchive, readRelease, RELEASES, type Release } from './release.js';

export interface Installation {
  root: string;
  /** The version that is running. */
  version: string;
}

/** Set when this is a released coding, not a clone. `from`: a file of it. */
export function installation(from: string = fileURLToPath(import.meta.url)): Installation | null {
  const at = dirname(dirname(from));
  const versions = dirname(at);
  if (basename(versions) !== 'versions' || !isVersion(basename(at)) || !existsSync(join(dirname(versions), 'current'))) return null;
  return { root: dirname(versions), version: basename(at) };
}

const LAUNCHER = `#!/usr/bin/env node
// Starts the version of coding named in the file "current". Updates put new versions next to the old ones.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const start = (v) => join(root, 'versions', v, 'bin', 'coding.js');
let version = '';
try {
  version = readFileSync(join(root, 'current'), 'utf8').trim();
} catch { /* the newest one, below */ }
if (!/^[\\d.]+$/.test(version) || !existsSync(start(version))) {
  version = readdirSync(join(root, 'versions')).filter((v) => /^[\\d.]+$/.test(v) && existsSync(start(v))).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1) ?? '';
  if (!version) {
    console.error('coding is not installed completely. Install it again: https://github.com/aes-gcm/coding');
    process.exit(1);
  }
}
await import(pathToFileURL(start(version)).href);
`;
const MODULE = '{ "type": "module" }\n';
export const launcherOf = (root: string): string => join(root, 'bin', 'coding.js');

/** The version that starts next. */
export function current(root: string): string | undefined {
  try {
    const v = readFileSync(join(root, 'current'), 'utf8').trim();
    return isVersion(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

export interface Source {
  /** Where releases are. */
  base?: string;
  keys?: string[];
  proxy?: string;
  signal?: AbortSignal;
}

async function get(url: string, s: Source, limit: number): Promise<Buffer> {
  const r = await netFetch(url, { signal: s.signal ?? AbortSignal.timeout(120_000), headers: { 'user-agent': 'coding' }, ...(s.proxy ? { proxy: s.proxy } : {}) });
  if (!r.ok) throw new Error(r.status === 404 ? 'No release was found.' : `GitHub answered ${r.status}.`);
  const b = Buffer.from(await r.arrayBuffer());
  if (b.length > limit) throw new Error('The download is larger than it should be.');
  return b;
}

/** The newest release. */
export const latest = async (s: Source = {}): Promise<Release> => readRelease((await get(`${s.base ?? RELEASES}/latest/download/latest.json`, s, 64 * 1024)).toString('utf8'), s.keys ?? KEYS);

/** Whether this Node.js is new enough for a release. */
export const nodeIsEnough = (r: Release): boolean => compareVersions(process.versions.node, r.node) >= 0;

/** Download a release, try it, and make it the one that starts next. */
export async function install(root: string, r: Release, s: Source = {}): Promise<void> {
  if (!nodeIsEnough(r)) throw new Error(`coding ${r.version} needs Node.js ${r.node} or newer; this is ${process.versions.node}. Run the installer again: it brings its own.`);
  await put(root, r.version, async () => openArchive(r, await get(`${s.base ?? RELEASES}/download/v${r.version}/${r.file}`, s, 100 * 1024 * 1024)));
}

/** Put the files of a version in their place, if they are not there yet, and make it the one that starts next. */
export async function put(root: string, version: string, bring: () => Promise<Map<string, { data: Uint8Array; run: boolean }>>): Promise<void> {
  const versions = join(root, 'versions');
  const place = join(versions, version);
  if (!existsSync(join(place, 'bin', 'coding.js'))) {
    const files = await bring();
    // Made next to its place and moved there whole: several sessions may do this at once.
    const made = join(versions, `.new-${randomBytes(6).toString('hex')}`);
    try {
      for (const [name, f] of files) {
        const to = join(made, ...name.split('/'));
        mkdirSync(dirname(to), { recursive: true });
        writeFileSync(to, f.data);
        if (f.run) chmodSync(to, 0o755);
      }
      const says = await run(join(made, 'bin', 'coding.js'));
      if (says !== version) throw new Error(`coding ${version} does not start on this computer. Nothing was changed.`);
      try {
        renameSync(made, place);
      } catch (e) {
        if (!existsSync(join(place, 'bin', 'coding.js'))) throw e;
      }
    } finally {
      rmSync(made, { recursive: true, force: true });
    }
  }
  // Without it Node looks further up, and a package.json in the home folder makes it warn at every start.
  const kind = join(root, 'package.json');
  if (read(kind) !== MODULE) atomicWrite(kind, MODULE);
  if (read(launcherOf(root)) !== LAUNCHER) atomicWrite(launcherOf(root), LAUNCHER, 0o755);
  atomicWrite(join(root, 'current'), `${version}\n`);
  tidy(root, version);
}

const read = (f: string): string | undefined => {
  try {
    return readFileSync(f, 'utf8');
  } catch {
    return undefined;
  }
};

const run = (script: string): Promise<string> => new Promise((resolve) => {
  execFile(process.execPath, [script, '--version'], { encoding: 'utf8', timeout: 30_000, windowsHide: true }, (e, out) => resolve(e ? '' : out.trim()));
});

/** Older versions go, except the last two and the one that is running. (A running coding is in memory whole.) */
function tidy(root: string, now: string): void {
  const keep = new Set([now, installation()?.version]);
  const versions = join(root, 'versions');
  try {
    const old = readdirSync(versions).filter((v) => isVersion(v) && !keep.has(v)).sort(compareVersions);
    for (const v of old.slice(0, -2)) rmSync(join(versions, v), { recursive: true, force: true });
    for (const f of readdirSync(versions)) if (f.startsWith('.new-') && Date.now() - statSync(join(versions, f)).mtimeMs > 3_600_000) rmSync(join(versions, f), { recursive: true, force: true });
  } catch { /* the next time */ }
}

/** When somebody last asked GitHub; all sessions of a user share it. */
const asked = (root: string): number => {
  try {
    return statSync(join(root, 'asked')).mtimeMs;
  } catch {
    return 0;
  }
};
const askNow = (root: string): void => {
  const f = join(root, 'asked');
  try {
    if (existsSync(f)) utimesSync(f, new Date(), new Date());
    else writeFileSync(f, '');
  } catch { /* asked again sooner */ }
};

/**
 * Keep a released coding up to date while it runs: at the start and every few hours the newest release is installed for the
 * next start, quietly. `ready` is told the version once it is there, whoever installed it. A clone does nothing.
 */
export function keepUpToDate(o: Source & { enabled: () => boolean; ready: (version: string) => void; failed?: (e: Error) => void; here?: Installation | null; firstMs?: number; everyMs?: number; askEveryMs?: number; startAgeMs?: number }): () => void {
  const here = o.here === undefined ? installation() : o.here;
  if (!here || process.env.CODING_NO_UPDATE) return () => {};
  let told = '';
  let busy = false;
  let first = true;
  const look = async () => {
    if (busy) return;
    busy = true;
    try {
      // At a start it is asked again, but not by ten windows opened one after another.
      const due = Date.now() - asked(here.root) > (first ? (o.startAgeMs ?? 5 * 60_000) : (o.askEveryMs ?? 4 * 3_600_000));
      first = false;
      const newer = (v: string | undefined) => v !== undefined && compareVersions(v, here.version) > 0;
      if (due && o.enabled()) {
        askNow(here.root);
        const r = await latest(o);
        if (newer(r.version) && compareVersions(r.version, current(here.root) ?? '0.0.0') > 0) await install(here.root, r, o);
      }
      const next = current(here.root);
      if (newer(next) && next !== told) o.ready((told = next!));
    } catch (e) {
      // No network, most of the time. It is tried again.
      o.failed?.(e as Error);
    }
    busy = false;
  };
  const start = setTimeout(() => void look(), o.firstMs ?? 1500);
  const again = setInterval(() => void look(), o.everyMs ?? 60_000);
  start.unref();
  again.unref();
  return () => {
    clearTimeout(start);
    clearInterval(again);
  };
}
