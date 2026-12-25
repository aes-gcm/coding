// How the other processes of coding know that the macOS app runs, and how they ask it to open a session: a phone wants a new
// one, or `coding restart` brings one back. Plain files in ~/.coding, which only the user can write:
//   app.json            the app that runs (rewritten as a sign of life)
//   mailbox/app/*.json  what it shall open; it takes each file once
import { mkdirSync, readdirSync, readFileSync, rmSync, watch, type FSWatcher } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { paths } from '../config/paths.js';
import { atomicWriteJson, readJson } from '../util/fsx.js';

export interface AppRecord {
  pid: number;
  version: string;
  started: number;
  updated: number;
}

/** What to open: the options of `coding`, and the token by which the asker finds the session (LiveRecord.spawn). */
export interface OpenRequest {
  cwd: string;
  args: string[];
  env: Record<string, string>;
}

const file = () => join(paths.home, 'app.json');
const door = () => join(paths.mailbox, 'app');
const BEAT_MS = 20_000;

/** The app that runs now, if any. */
export function runningApp(): AppRecord | null {
  const a = readJson<AppRecord | null>(file(), null);
  if (!a || !Number.isInteger(a.pid) || Date.now() - a.updated > 6 * BEAT_MS) return null;
  try {
    process.kill(a.pid, 0);
    return a;
  } catch {
    return null;
  }
}

/** Ask the app to open a session. False when there is none, or not on this system. */
export function openInApp(r: OpenRequest): boolean {
  if (process.platform !== 'darwin' || !runningApp()) return false;
  try {
    atomicWriteJson(join(door(), `${Date.now().toString(36)}${randomBytes(4).toString('hex')}.json`), r, 0o600);
    return true;
  } catch {
    return false;
  }
}

/** The app's side: says that it is there, and hands over what is asked for. Returns how to end it. */
export function keepDoor(version: string, onOpen: (r: OpenRequest) => void): () => void {
  const started = Date.now();
  const say = () => {
    try {
      atomicWriteJson(file(), { pid: process.pid, version, started, updated: Date.now() } satisfies AppRecord, 0o600);
    } catch { /* others open terminals then */ }
  };
  mkdirSync(door(), { recursive: true, mode: 0o700 });
  // Asked of an app that is gone since: whoever asked has given up.
  for (const f of readdirSync(door())) rmSync(join(door(), f), { force: true });
  const take = () => {
    let names: string[];
    try {
      names = readdirSync(door()).filter((f) => f.endsWith('.json') && !f.startsWith('.')).sort();
    } catch {
      return;
    }
    for (const f of names) {
      let r: Partial<OpenRequest> | null = null;
      try {
        r = JSON.parse(readFileSync(join(door(), f), 'utf8')) as Partial<OpenRequest>;
      } catch { /* taken away below */ }
      rmSync(join(door(), f), { force: true });
      if (r && typeof r.cwd === 'string' && Array.isArray(r.args) && r.args.every((a) => typeof a === 'string')) onOpen({ cwd: r.cwd, args: r.args, env: Object.fromEntries(Object.entries(r.env ?? {}).filter(([, v]) => typeof v === 'string')) });
    }
  };
  say();
  const beat = setInterval(say, BEAT_MS);
  const poll = setInterval(take, 1000);
  let watcher: FSWatcher | undefined;
  try {
    watcher = watch(door(), take);
    watcher.on('error', () => { /* polling covers it */ });
  } catch { /* polling covers it */ }
  return () => {
    clearInterval(beat);
    clearInterval(poll);
    watcher?.close();
    if (readJson<AppRecord | null>(file(), null)?.pid === process.pid) rmSync(file(), { force: true });
  };
}
