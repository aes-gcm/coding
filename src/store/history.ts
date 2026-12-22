// Prompt history shared by all sessions: one JSON line per submitted prompt, appended with O_APPEND
// (small appends are atomic on local filesystems, so concurrent sessions never corrupt it).
import { appendFileSync, statSync, openSync, readSync, closeSync, existsSync, renameSync } from 'node:fs';
import { paths, ensureDirs } from '../config/paths.js';
import { readJsonl } from '../util/fsx.js';

export interface HistoryEntry {
  text: string;
  cwd: string;
  ts: number;
  /** Paste placeholder id → full pasted text, so recalled prompts keep their pastes. */
  pastes?: Record<string, string>;
}

const MAX_FILE = 8 * 1024 * 1024;
const MAX_ENTRY = 200_000;

export function addHistory(entry: HistoryEntry): void {
  if (!entry.text.trim()) return;
  ensureDirs();
  let e = entry;
  if (JSON.stringify(e).length > MAX_ENTRY) e = { ...entry, pastes: undefined };
  if (JSON.stringify(e).length > MAX_ENTRY) return;
  try {
    appendFileSync(paths.history, JSON.stringify(e) + '\n');
    rotateIfNeeded();
  } catch { /* history is best-effort */ }
}

function rotateIfNeeded(): void {
  try {
    if (statSync(paths.history).size > MAX_FILE) renameSync(paths.history, paths.history + '.1');
  } catch { /* ignore */ }
}

/** Read the newest entries first (reads at most the last `maxBytes` of the file). */
export function readHistory(opts: { cwd?: string; limit?: number; maxBytes?: number } = {}): HistoryEntry[] {
  const file = paths.history;
  if (!existsSync(file)) return [];
  const maxBytes = opts.maxBytes ?? 2 * 1024 * 1024;
  let entries: HistoryEntry[];
  const size = statSync(file).size;
  if (size <= maxBytes) entries = readJsonl<HistoryEntry>(file);
  else {
    const fd = openSync(file, 'r');
    try {
      const buf = Buffer.alloc(maxBytes);
      readSync(fd, buf, 0, maxBytes, size - maxBytes);
      const text = buf.toString('utf8');
      entries = [];
      for (const line of text.slice(text.indexOf('\n') + 1).split('\n')) {
        if (!line.trim()) continue;
        try { entries.push(JSON.parse(line)); } catch { /* skip */ }
      }
    } finally {
      closeSync(fd);
    }
  }
  entries.reverse();
  const out: HistoryEntry[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    if (opts.cwd && e.cwd !== opts.cwd) continue;
    if (seen.has(e.text)) continue;
    seen.add(e.text);
    out.push(e);
    if (opts.limit && out.length >= opts.limit) break;
  }
  return out;
}
