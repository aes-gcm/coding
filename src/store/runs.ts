// Sub-agent run logs. Each run writes runs/<id>.json (status, atomically rewritten) and
// runs/<id>.jsonl (append-only event stream) so `coding watch <id>` in another terminal can follow it.
import { join } from 'node:path';
import { readdirSync, statSync, rmSync, appendFileSync } from 'node:fs';
import { paths, ensureDirs } from '../config/paths.js';
import { atomicWriteJson, readJson } from '../util/fsx.js';
import type { Usage } from '../core/types.js';

export interface RunMeta {
  id: string;
  /** Short task description ("Find auth code"). */
  description: string;
  prompt: string;
  type: string;
  model: string;
  parentSession?: string;
  parentChat?: string;
  cwd: string;
  pid: number;
  status: 'running' | 'done' | 'error' | 'cancelled';
  started: number;
  finished?: number;
  result?: string;
  usage?: Usage;
  toolCalls: number;
}

export type RunEvent =
  | { t: 'text'; text: string }
  | { t: 'thinking'; text: string }
  | { t: 'tool'; id: string; title: string; name: string }
  | { t: 'tool_result'; id: string; summary: string; isError?: boolean; output?: string }
  | { t: 'status'; status: RunMeta['status']; result?: string }
  | { t: 'note'; text: string };

export function runFiles(id: string): { meta: string; log: string } {
  return { meta: join(paths.runs, `${id}.json`), log: join(paths.runs, `${id}.jsonl`) };
}

export class RunLog {
  readonly files: { meta: string; log: string };
  constructor(public meta: RunMeta) {
    ensureDirs();
    this.files = runFiles(meta.id);
    this.save();
  }
  save(): void {
    try { atomicWriteJson(this.files.meta, this.meta); } catch { /* ignore */ }
  }
  event(ev: RunEvent): void {
    try { appendFileSync(this.files.log, JSON.stringify({ ts: Date.now(), ...ev }) + '\n'); } catch { /* ignore */ }
  }
  finish(status: RunMeta['status'], result?: string, usage?: Usage): void {
    this.meta.status = status;
    this.meta.finished = Date.now();
    this.meta.result = result;
    this.meta.usage = usage;
    this.save();
    this.event({ t: 'status', status, result });
  }
}

/**
 * The terminal window showing a run (`coding watch`). It registers itself, so Ctrl+X can tell a window
 * that is open from one the user closed.
 */
export interface RunViewer {
  pid: number;
  /** The window's terminal device (/dev/ttys012), used to bring the window to the front. */
  tty?: string;
  started: number;
}

function viewerFile(id: string): string {
  return join(paths.runs, `${id}.viewer`);
}

export function registerViewer(id: string, v: RunViewer): void {
  try {
    ensureDirs();
    atomicWriteJson(viewerFile(id), v);
  } catch { /* the window still works; Ctrl+X may just open a second one */ }
}

export function unregisterViewer(id: string, pid: number): void {
  const cur = readJson<RunViewer | null>(viewerFile(id), null);
  if (cur && cur.pid !== pid) return; // a newer window took over
  try { rmSync(viewerFile(id), { force: true }); } catch { /* ignore */ }
}

/** The run's viewer window, if one is still open (its process is alive). */
export function liveViewer(id: string): RunViewer | null {
  const v = readJson<RunViewer | null>(viewerFile(id), null);
  if (!v || !Number.isInteger(v.pid) || v.pid <= 0) return null;
  try {
    process.kill(v.pid, 0);
    return v;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM' ? v : null;
  }
}

export function readRun(id: string): RunMeta | null {
  return readJson<RunMeta | null>(runFiles(id).meta, null);
}

export function listRuns(opts: { activeOnly?: boolean; limit?: number } = {}): RunMeta[] {
  ensureDirs();
  let files: string[];
  try {
    files = readdirSync(paths.runs).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
  const out: RunMeta[] = [];
  for (const f of files) {
    const m = readJson<RunMeta | null>(join(paths.runs, f), null);
    if (!m) continue;
    if (m.status === 'running') {
      // A run whose process died is no longer running.
      try {
        process.kill(m.pid, 0);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EPERM') m.status = 'cancelled';
      }
    }
    if (opts.activeOnly && m.status !== 'running') continue;
    out.push(m);
  }
  out.sort((a, b) => b.started - a.started);
  return opts.limit ? out.slice(0, opts.limit) : out;
}

/** Delete run logs older than a week. */
export function pruneRuns(maxAgeMs = 7 * 24 * 3600_000): void {
  try {
    const now = Date.now();
    for (const f of readdirSync(paths.runs)) {
      const p = join(paths.runs, f);
      try {
        if (now - statSync(p).mtimeMs > maxAgeMs) rmSync(p, { force: true });
      } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
}
