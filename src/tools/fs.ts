import { readFileSync, writeFileSync, statSync, existsSync, mkdirSync, openSync, readSync, closeSync, unlinkSync } from 'node:fs';
import { resolve, dirname, extname, relative, isAbsolute, join, sep } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { structuredPatch } from 'diff';
import type { Tool, ToolHost, ToolDisplay } from './types.js';
import { ok, fail, text } from './types.js';
import { msysToWindows } from '../util/shell.js';

export function resolvePath(p: string, cwd: string): string {
  let s = String(p ?? '').trim();
  if (s === '~') s = homedir();
  else if (s.startsWith('~/')) s = homedir() + s.slice(1);
  else if (process.platform === 'win32') {
    // ~\… too, and what the shell (Git Bash) prints: /c/Users/…, /tmp/….
    if (s.startsWith('~\\')) s = homedir() + s.slice(1);
    else s = msysToWindows(s);
  }
  return isAbsolute(s) ? resolve(s) : resolve(cwd, s);
}

export function displayPath(abs: string, cwd: string): string {
  const rel = relative(cwd, abs);
  if (!rel) return '.';
  if (!rel.startsWith('..') && !isAbsolute(rel)) return rel;
  const home = homedir();
  return abs.startsWith(home + sep) ? '~' + abs.slice(home.length) : abs;
}

const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

const MAX_LINES = 2000;
const MAX_LINE_CHARS = 2000;
const MAX_IMAGE_BYTES = 3_750_000;

function isBinary(file: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(8192);
    const n = readSync(fd, buf, 0, buf.length, 0);
    for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
    return false;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Downscale large images with the platform's own tools (sips on macOS, ffmpeg elsewhere). */
export function shrinkImage(data: Buffer, mediaType: string, maxSide = 1568): { data: Buffer; mediaType: string } {
  if (data.length <= MAX_IMAGE_BYTES && maxSide >= 4096) return { data, mediaType };
  const name = `coding-img-${process.pid}-${Date.now()}${mediaType === 'image/png' ? '.png' : '.jpg'}`;
  const tmpIn = process.platform === 'win32' ? join(tmpdir(), name) : `${process.env.TMPDIR ?? '/tmp'}/${name}`;
  const tmpOut = tmpIn.replace(/(\.\w+)$/, '-out.jpg');
  try {
    writeFileSync(tmpIn, data);
    if (process.platform === 'darwin') {
      execFileSync('sips', ['-Z', String(maxSide), '-s', 'format', 'jpeg', '-s', 'formatOptions', '80', tmpIn, '--out', tmpOut], { stdio: 'ignore', timeout: 15_000 });
    } else {
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', tmpIn, '-vf', `scale='min(${maxSide},iw)':'min(${maxSide},ih)':force_original_aspect_ratio=decrease`, '-q:v', '4', tmpOut], { stdio: 'ignore', timeout: 15_000 });
    }
    const out = readFileSync(tmpOut);
    if (out.length > 0 && out.length < data.length) return { data: out, mediaType: 'image/jpeg' };
  } catch {
    /* fall through: keep the original */
  } finally {
    for (const f of [tmpIn, tmpOut]) try { if (existsSync(f)) unlinkSync(f); } catch { /* ignore */ }
  }
  return { data, mediaType };
}

function renderNotebook(raw: string): string {
  try {
    const nb = JSON.parse(raw) as { cells?: Array<{ cell_type: string; source: string | string[]; outputs?: any[] }> };
    const out: string[] = [];
    (nb.cells ?? []).forEach((c, i) => {
      const src = Array.isArray(c.source) ? c.source.join('') : c.source;
      out.push(`--- cell ${i + 1} [${c.cell_type}] ---`, src);
      for (const o of c.outputs ?? []) {
        const t = o.text ?? o.data?.['text/plain'];
        if (t) out.push('[output]', Array.isArray(t) ? t.join('') : String(t));
      }
    });
    return out.join('\n');
  } catch {
    return raw;
  }
}

export const ReadTool: Tool<{ file_path: string; offset?: number; limit?: number }> = {
  name: 'Read',
  kind: 'read',
  readOnly: true,
  description:
    'Read a file from the filesystem. Paths may be absolute or relative to the working directory. Returns lines in `cat -n` format (line number, tab, content); ' +
    `by default up to ${MAX_LINES} lines from the start, and lines longer than ${MAX_LINE_CHARS} characters are truncated. Use offset/limit for large files. ` +
    'Reads images (png, jpg, gif, webp) so you can see them, Jupyter notebooks, and PDFs (as text). You can read several files at once by calling the tool in parallel. ' +
    'Always read a file before editing it.',
  parameters: {
    type: 'object',
    properties: {
      file_path: { type: 'string', description: 'Path of the file to read' },
      offset: { type: 'number', description: 'Line number to start from (1-based)' },
      limit: { type: 'number', description: 'Number of lines to read' },
    },
    required: ['file_path'],
  },
  title: (i, h) => `Read(${displayPath(resolvePath(i.file_path, h.cwd), h.cwd)})`,
  async run(input, { host }) {
    if (!input.file_path) return fail('file_path is required');
    const abs = resolvePath(input.file_path, host.cwd);
    let st;
    try {
      st = statSync(abs);
    } catch {
      return fail(`File does not exist: ${abs}`);
    }
    if (st.isDirectory()) return fail(`${abs} is a directory. Use Glob, or Bash with ls, to list it.`);
    const ext = extname(abs).toLowerCase();
    if (IMAGE_TYPES[ext]) {
      const raw = readFileSync(abs);
      const img = shrinkImage(raw, IMAGE_TYPES[ext]!);
      host.readFiles.set(abs, st.mtimeMs);
      return {
        content: [text(`Image ${abs} (${Math.round(raw.length / 1024)} KB)`), { type: 'image', mediaType: img.mediaType, data: img.data.toString('base64'), name: abs }],
        summary: `Read image (${Math.round(raw.length / 1024)} KB)`,
      };
    }
    if (ext === '.pdf') {
      try {
        const out = execFileSync('pdftotext', ['-layout', abs, '-'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 60_000 });
        host.readFiles.set(abs, st.mtimeMs);
        return ok(out.slice(0, 400_000), { summary: `Read PDF (${out.split('\n').length} lines)` });
      } catch {
        return fail('Cannot read PDF: install poppler (pdftotext) to enable PDF reading, e.g. `brew install poppler`.');
      }
    }
    if (st.size > 0 && isBinary(abs)) return fail(`${abs} looks like a binary file (${st.size} bytes); not shown.`);
    let content = readFileSync(abs, 'utf8');
    if (ext === '.ipynb') content = renderNotebook(content);
    host.readFiles.set(abs, st.mtimeMs);
    if (content.length === 0) return ok(`(file ${abs} exists but is empty)`, { summary: 'Read 0 lines (empty)' });
    const lines = content.split('\n');
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
    const start = Math.max(1, Math.floor(input.offset ?? 1));
    const limit = Math.max(1, Math.floor(input.limit ?? MAX_LINES));
    const slice = lines.slice(start - 1, start - 1 + limit);
    if (slice.length === 0) return fail(`offset ${start} is past the end of the file (${lines.length} lines)`);
    const numW = String(start + slice.length - 1).length;
    const body = slice
      .map((l, i) => {
        const n = String(start + i).padStart(Math.max(6, numW), ' ');
        const line = l.length > MAX_LINE_CHARS ? l.slice(0, MAX_LINE_CHARS) + ' …[line truncated]' : l;
        return `${n}\t${line.replace(/\r$/, '')}`;
      })
      .join('\n');
    const end = start + slice.length - 1;
    let note = '';
    if (start > 1 || end < lines.length) note = `\n\n(Showing lines ${start}-${end} of ${lines.length}. Use offset/limit to read other parts.)`;
    return ok(body + note, { summary: `Read ${slice.length} line${slice.length === 1 ? '' : 's'}${end < lines.length || start > 1 ? ` (${start}-${end} of ${lines.length})` : ''}` });
  },
};

function staleCheck(abs: string, host: ToolHost): string | null {
  if (!existsSync(abs)) return null;
  const seen = host.readFiles.get(abs);
  if (seen === undefined) return `You must Read ${abs} before modifying it.`;
  const now = statSync(abs).mtimeMs;
  if (Math.abs(now - seen) > 1) return `${abs} has been modified since you last read it (by the user or a linter). Read it again before modifying it.`;
  return null;
}

export function makeDiff(path: string, before: string, after: string, context = 3): { diff: string; added: number; removed: number } {
  const patch = structuredPatch(path, path, before, after, '', '', { context });
  let added = 0;
  let removed = 0;
  const lines: string[] = [];
  for (const h of patch.hunks) {
    lines.push(`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`);
    for (const l of h.lines) {
      if (l.startsWith('\\')) continue;
      if (l[0] === '+') added++;
      else if (l[0] === '-') removed++;
      lines.push(l);
    }
  }
  return { diff: lines.join('\n'), added, removed };
}

function writeWithDirs(abs: string, content: string): void {
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content);
}

export const WriteTool: Tool<{ file_path: string; content: string }> = {
  name: 'Write',
  kind: 'edit',
  readOnly: false,
  description:
    'Write a file, creating parent directories as needed and overwriting any existing file. ' +
    'If the file already exists you must Read it first. Prefer Edit for changing existing files; use Write for new files or complete rewrites.',
  parameters: {
    type: 'object',
    properties: {
      file_path: { type: 'string', description: 'Path of the file to write' },
      content: { type: 'string', description: 'Full content of the file' },
    },
    required: ['file_path', 'content'],
  },
  title: (i, h) => `Write(${displayPath(resolvePath(i.file_path, h.cwd), h.cwd)})`,
  async preview(i, h) {
    const abs = resolvePath(i.file_path, h.cwd);
    const before = existsSync(abs) ? readFileSync(abs, 'utf8') : '';
    const d = makeDiff(displayPath(abs, h.cwd), before, String(i.content ?? ''));
    return { kind: 'diff', path: abs, diff: d.diff, added: d.added, removed: d.removed, created: !existsSync(abs) };
  },
  async run(input, { host }) {
    if (!input.file_path) return fail('file_path is required');
    if (typeof input.content !== 'string') return fail('content must be a string');
    const abs = resolvePath(input.file_path, host.cwd);
    const stale = staleCheck(abs, host);
    if (stale) return fail(stale);
    const existed = existsSync(abs);
    const before = existed ? readFileSync(abs, 'utf8') : '';
    host.checkpoint(abs);
    try {
      writeWithDirs(abs, input.content);
    } catch (e) {
      return fail(`Failed to write ${abs}: ${(e as Error).message}`);
    }
    host.readFiles.set(abs, statSync(abs).mtimeMs);
    const d = makeDiff(displayPath(abs, host.cwd), before, input.content);
    const lines = input.content.split('\n').length;
    const display: ToolDisplay = { kind: 'diff', path: abs, diff: d.diff, added: d.added, removed: d.removed, created: !existed };
    return ok(existed ? `Updated ${abs}` : `Created ${abs} (${lines} lines)`, {
      summary: existed ? `Wrote ${lines} lines (+${d.added} -${d.removed})` : `Created file with ${lines} lines`,
      display,
    });
  },
};

function countOccurrences(hay: string, needle: string): number {
  if (!needle) return 0;
  let n = 0;
  let i = hay.indexOf(needle);
  while (i !== -1) {
    n++;
    i = hay.indexOf(needle, i + needle.length);
  }
  return n;
}

const QUOTES: Array<[RegExp, string]> = [
  [/[\u2018\u2019]/g, "'"],
  [/[\u201C\u201D]/g, '"'],
];
function normalizeQuotes(s: string): string {
  return QUOTES.reduce((acc, [re, r]) => acc.replace(re, r), s);
}

/** Find a whitespace-insensitive match to give the model a useful hint. */
function nearMiss(content: string, oldString: string): string | null {
  const want = oldString.split('\n').map((l) => l.trim()).filter(Boolean);
  if (want.length === 0) return null;
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.trim() !== want[0]) continue;
    let k = 0;
    let j = i;
    while (j < lines.length && k < want.length) {
      if (!lines[j]!.trim()) {
        j++;
        continue;
      }
      if (lines[j]!.trim() !== want[k]) break;
      j++;
      k++;
    }
    if (k === want.length) return `A similar block exists at lines ${i + 1}-${j} but whitespace/indentation differs. Read those lines and copy them exactly.`;
  }
  return null;
}

export function applyEdit(content: string, oldString: string, newString: string, replaceAll: boolean): { ok: true; content: string; count: number } | { ok: false; error: string } {
  let oldS = oldString;
  let newS = newString;
  let count = countOccurrences(content, oldS);
  if (count === 0 && content.includes('\r\n') && !oldS.includes('\r\n')) {
    const o = oldS.replace(/\n/g, '\r\n');
    if (countOccurrences(content, o) > 0) {
      oldS = o;
      newS = newS.replace(/\n/g, '\r\n');
      count = countOccurrences(content, oldS);
    }
  }
  if (count === 0) {
    const nq = normalizeQuotes(content);
    const oq = normalizeQuotes(oldS);
    if (nq !== content || oq !== oldS) {
      const idx = nq.indexOf(oq);
      if (idx !== -1 && countOccurrences(nq, oq) === 1) {
        oldS = content.slice(idx, idx + oq.length);
        count = 1;
      }
    }
  }
  if (count === 0) {
    const hint = nearMiss(content, oldString);
    return { ok: false, error: `old_string was not found in the file.${hint ? ' ' + hint : ' Make sure it matches the file exactly, including whitespace.'}` };
  }
  if (count > 1 && !replaceAll) {
    return { ok: false, error: `old_string matches ${count} places. Include more surrounding lines to make it unique, or set replace_all to change every occurrence.` };
  }
  const next = replaceAll ? content.split(oldS).join(newS) : content.replace(oldS, () => newS);
  return { ok: true, content: next, count };
}

export const EditTool: Tool<{ file_path: string; old_string: string; new_string: string; replace_all?: boolean }> = {
  name: 'Edit',
  kind: 'edit',
  readOnly: false,
  description:
    'Replace exact text in a file. Read the file first. old_string must match the file exactly (including indentation) and be unique unless replace_all is true; ' +
    'include enough surrounding context to make it unique. Do not include the line-number prefix from Read output. ' +
    'Use replace_all to rename something throughout the file. With an empty old_string on a file that does not exist, creates the file with new_string.',
  parameters: {
    type: 'object',
    properties: {
      file_path: { type: 'string', description: 'Path of the file to modify' },
      old_string: { type: 'string', description: 'Exact text to replace' },
      new_string: { type: 'string', description: 'Replacement text (must differ from old_string)' },
      replace_all: { type: 'boolean', description: 'Replace every occurrence (default false)' },
    },
    required: ['file_path', 'old_string', 'new_string'],
  },
  title: (i, h) => `Update(${displayPath(resolvePath(i.file_path, h.cwd), h.cwd)})`,
  async preview(i, h) {
    const abs = resolvePath(i.file_path, h.cwd);
    if (!existsSync(abs)) {
      const d = makeDiff(displayPath(abs, h.cwd), '', String(i.new_string ?? ''));
      return { kind: 'diff', path: abs, diff: d.diff, added: d.added, removed: d.removed, created: true };
    }
    const before = readFileSync(abs, 'utf8');
    const r = applyEdit(before, String(i.old_string ?? ''), String(i.new_string ?? ''), !!i.replace_all);
    if (!r.ok) return { kind: 'text', text: r.error };
    const d = makeDiff(displayPath(abs, h.cwd), before, r.content);
    return { kind: 'diff', path: abs, diff: d.diff, added: d.added, removed: d.removed, created: false };
  },
  async run(input, { host }) {
    if (!input.file_path) return fail('file_path is required');
    const abs = resolvePath(input.file_path, host.cwd);
    const oldS = String(input.old_string ?? '');
    const newS = String(input.new_string ?? '');
    if (oldS === newS) return fail('old_string and new_string are identical; nothing to change.');
    if (!existsSync(abs)) {
      if (oldS !== '') return fail(`File does not exist: ${abs}`);
      host.checkpoint(abs);
      writeWithDirs(abs, newS);
      host.readFiles.set(abs, statSync(abs).mtimeMs);
      const d = makeDiff(displayPath(abs, host.cwd), '', newS);
      return ok(`Created ${abs}`, { summary: `Created file with ${newS.split('\n').length} lines`, display: { kind: 'diff', path: abs, diff: d.diff, added: d.added, removed: d.removed, created: true } });
    }
    const stale = staleCheck(abs, host);
    if (stale) return fail(stale);
    const before = readFileSync(abs, 'utf8');
    if (oldS === '') return fail('old_string is empty but the file exists. Provide the text to replace, or use Write to overwrite the file.');
    const r = applyEdit(before, oldS, newS, !!input.replace_all);
    if (!r.ok) return fail(r.error);
    host.checkpoint(abs);
    writeFileSync(abs, r.content);
    host.readFiles.set(abs, statSync(abs).mtimeMs);
    const d = makeDiff(displayPath(abs, host.cwd), before, r.content);
    const summary = `${d.added} addition${d.added === 1 ? '' : 's'} and ${d.removed} removal${d.removed === 1 ? '' : 's'}${r.count > 1 ? ` (${r.count} places)` : ''}`;
    // Give the model the edited region with line numbers so it can chain edits without re-reading.
    const snippet = editedSnippet(r.content, newS);
    return ok(`Updated ${abs}${r.count > 1 ? ` (${r.count} replacements)` : ''}.${snippet ? `\n${snippet}` : ''}`, {
      summary,
      display: { kind: 'diff', path: abs, diff: d.diff, added: d.added, removed: d.removed, created: false },
    });
  },
};

function editedSnippet(content: string, newS: string): string {
  if (!newS) return '';
  const idx = content.indexOf(newS);
  if (idx === -1) return '';
  const startLine = content.slice(0, idx).split('\n').length;
  const lines = content.split('\n');
  const from = Math.max(1, startLine - 3);
  const to = Math.min(lines.length, startLine + newS.split('\n').length + 2);
  if (to - from > 60) return '';
  return 'Result:\n' + lines.slice(from - 1, to).map((l, i) => `${String(from + i).padStart(6)}\t${l}`).join('\n');
}
