// Windows process table: who started whom. Windows has no `ps -o ppid=` and no process groups, so the parent of a
// process, and what is left of a tree whose root has exited, come from Win32_Process (ParentProcessId). A child keeps
// the id of its parent after the parent exits, and ids are reused: a process only counts as a descendant when it
// was created after the one it descends from.
import { execFile, execFileSync } from 'node:child_process';
import { forPowerShell } from './win.js';

export interface ProcessInfo {
  pid: number;
  ppid: number;
  /** Creation time, ms since the epoch. */
  created: number;
}

const QUERY =
  "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, $(if ($_.CreationDate) { [DateTimeOffset]::new($_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }) }";
const ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', QUERY];

export function parseProcessTable(text: string): ProcessInfo[] {
  const out: ProcessInfo[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line);
    if (m) out.push({ pid: Number(m[1]), ppid: Number(m[2]), created: Number(m[3]) });
  }
  return out;
}

/** Every process on this Windows machine, or [] when it cannot be read. */
export function processTableSync(): ProcessInfo[] {
  try {
    return parseProcessTable(execFileSync('powershell.exe', ARGS, { env: forPowerShell(), encoding: 'utf8', windowsHide: true, timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch {
    return [];
  }
}

export function processTable(): Promise<ProcessInfo[]> {
  return new Promise((resolve) => {
    try {
      execFile('powershell.exe', ARGS, { env: forPowerShell(), encoding: 'utf8', windowsHide: true, timeout: 15_000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => resolve(err ? [] : parseProcessTable(stdout)));
    } catch {
      resolve([]);
    }
  });
}

/**
 * Windows: whether `pid` is still the process that was running at `at` (ms). Ids are reused soon, so a file that names
 * one may mean another process after a restart. false when the table cannot be read.
 */
export function sameProcess(pid: number, at: number, table: ProcessInfo[] = processTableSync()): boolean {
  const p = table.find((x) => x.pid === pid);
  return !!p && p.created <= at;
}

/** `pid` and the processes it runs in, nearest first (at most `max`). */
export function ancestors(table: ProcessInfo[], pid: number, max = 20): number[] {
  const byPid = new Map(table.map((p) => [p.pid, p]));
  const out = [pid];
  let cur = byPid.get(pid);
  while (cur && out.length < max) {
    const parent = byPid.get(cur.ppid);
    // A parent created after its child is a reused id, not the real parent.
    if (!parent || parent.pid === cur.pid || parent.created > cur.created || out.includes(parent.pid)) break;
    out.push(parent.pid);
    cur = parent;
  }
  return out;
}

/** Everything started by `root` (created since `since`, ms), also after root itself has exited. */
export function descendants(table: ProcessInfo[], root: number, since: number): number[] {
  const kids = new Map<number, ProcessInfo[]>();
  for (const p of table) {
    if (p.pid === p.ppid) continue;
    const list = kids.get(p.ppid);
    if (list) list.push(p);
    else kids.set(p.ppid, [p]);
  }
  const out: number[] = [];
  const queue: Array<{ pid: number; created: number }> = [{ pid: root, created: since }];
  while (queue.length) {
    const { pid, created } = queue.shift()!;
    for (const k of kids.get(pid) ?? []) {
      if (k.created < created || out.includes(k.pid)) continue;
      out.push(k.pid);
      queue.push(k);
    }
  }
  return out;
}
