// Small filesystem helpers. All state files are written atomically (write temp + rename) so a crash or
// a concurrent reader never sees a half-written file. Logs are append-only, one writer per file.
import { writeFileSync, renameSync, readFileSync, existsSync, appendFileSync, mkdirSync, rmSync, openSync, closeSync, fsyncSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';

export function atomicWrite(file: string, data: string | Uint8Array, mode?: number): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = join(dirname(file), `.${randomBytes(6).toString('hex')}.tmp`);
  writeFileSync(tmp, data, mode !== undefined ? { mode } : undefined);
  try {
    if (process.platform === 'win32') renameRetrying(tmp, file);
    else renameSync(tmp, file);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw e;
  }
}

const pause = new Int32Array(new SharedArrayBuffer(4));

/**
 * Windows refuses to replace a file while another process has it open (EPERM, EACCES or EBUSY): a session reading
 * the registry, a virus scanner. That lasts milliseconds, so the rename is tried again for up to about 2 s.
 */
export function renameRetrying(from: string, to: string, rename: (a: string, b: string) => void = renameSync, budgetMs = 2000): void {
  const end = Date.now() + budgetMs;
  for (let i = 0; ; i++) {
    try {
      rename(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if ((code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') || Date.now() >= end) throw e;
      Atomics.wait(pause, 0, 0, Math.min(2 + i * 2, 50));
    }
  }
}

export function atomicWriteJson(file: string, value: unknown, mode?: number): void {
  atomicWrite(file, JSON.stringify(value, null, 2) + '\n', mode);
}

export function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

export function readText(file: string): string | null {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

export function appendLine(file: string, value: unknown): void {
  appendFileSync(file, JSON.stringify(value) + '\n');
}

/** Append and fsync — used for conversation logs where losing the tail would hurt. */
export function appendLineDurable(file: string, value: unknown): void {
  const fd = openSync(file, 'a');
  try {
    appendFileSync(fd, JSON.stringify(value) + '\n');
    try { fsyncSync(fd); } catch { /* not all filesystems support it */ }
  } finally {
    closeSync(fd);
  }
}

/** Parse a JSONL file, skipping a torn final line if the process died mid-write. */
export function readJsonl<T>(file: string): T[] {
  if (!existsSync(file)) return [];
  const text = readFileSync(file, 'utf8');
  const out: T[] = [];
  let start = 0;
  while (start < text.length) {
    let end = text.indexOf('\n', start);
    if (end === -1) end = text.length;
    const line = text.slice(start, end).trim();
    start = end + 1;
    if (!line) continue;
    try {
      out.push(JSON.parse(line) as T);
    } catch {
      // torn or corrupt line: skip
    }
  }
  return out;
}

export function newId(prefix = ''): string {
  // Time-sortable: base36 millis + random suffix.
  const t = Date.now().toString(36).padStart(9, '0');
  return prefix + t + randomBytes(4).toString('hex');
}
