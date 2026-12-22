// Where a session's control channel listens. control/<session id>.json holds the address and a random token:
//   macOS, Linux  a unix socket, in control/ (or a private temp folder when that path is too long for a socket)
//   Windows       a named pipe with a random name; pipes have no useful file permissions, so there the token,
//                 readable only by the user, is what keeps others out
// Only the user can read control/ (0700, files 0600). Whoever can read it could also write to the session's mailbox.
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { paths } from '../config/paths.js';
import { atomicWriteJson, readJson } from '../util/fsx.js';
import { closeToOthers } from '../util/win.js';

export interface Endpoint {
  path: string;
  token: string;
  pid: number;
}

/** sun_path holds 104 bytes on macOS and 108 on Linux, with the closing zero. */
const MAX_SOCKET_PATH = 100;

const fileOf = (id: string) => join(paths.control, `${id}.json`);

export function controlDir(): string {
  const made = mkdirSync(paths.control, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') chmodSync(paths.control, 0o700);
  else if (made) closeToOthers(paths.control);
  return paths.control;
}

export function newEndpoint(id: string): Endpoint {
  const dir = controlDir();
  const token = randomBytes(32).toString('hex');
  if (process.platform === 'win32') return { path: `\\\\.\\pipe\\coding-${randomBytes(16).toString('hex')}`, token, pid: process.pid };
  let path = join(dir, `${id}.sock`);
  // mkdtemp makes a new folder only this user can enter, so nobody can have put a socket there first.
  if (Buffer.byteLength(path) > MAX_SOCKET_PATH) path = join(mkdtempSync(join(tmpdir(), 'coding-')), 's');
  if (Buffer.byteLength(path) > MAX_SOCKET_PATH) path = join(mkdtempSync('/tmp/coding-'), 's');
  return { path, token, pid: process.pid };
}

export function saveEndpoint(id: string, e: Endpoint): void {
  atomicWriteJson(fileOf(id), e, 0o600);
}

export function readEndpoint(id: string): Endpoint | null {
  if (!/^[\w-]+$/.test(id)) return null;
  const e = readJson<Endpoint | null>(fileOf(id), null);
  return e && typeof e.path === 'string' && typeof e.token === 'string' ? e : null;
}

export function removeEndpoint(id: string, e: Endpoint): void {
  try { rmSync(fileOf(id), { force: true }); } catch { /* ignore */ }
  if (process.platform === 'win32') return;
  try { rmSync(e.path, { force: true }); } catch { /* ignore */ }
  if (dirname(e.path) !== paths.control && /[\\/]coding-\w{6}$/.test(dirname(e.path))) {
    try { rmSync(dirname(e.path), { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

/** Remove what killed sessions left behind. */
export function sweepEndpoints(): void {
  let files: string[];
  try {
    files = readdirSync(paths.control);
  } catch {
    return;
  }
  for (const f of files) {
    if (!f.endsWith('.json') || f.startsWith('.')) continue;
    const id = f.slice(0, -5);
    const e = readEndpoint(id);
    if (!e || !Number.isInteger(e.pid)) continue;
    try {
      process.kill(e.pid, 0);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ESRCH') removeEndpoint(id, e);
    }
  }
}
