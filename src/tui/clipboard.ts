// Clipboard: paste images (Ctrl+V) and copy text (/copy).
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, rmSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { paths } from '../config/paths.js';
import { shrinkImage } from '../tools/fs.js';
import { pastedImageFiles } from './image-files.js';
import type { ImagePart } from '../core/types.js';
import { forPowerShell } from '../util/win.js';

export function readClipboardImage(): ImagePart | null {
  mkdirSync(paths.tmp, { recursive: true });
  const file = join(paths.tmp, `clip-${process.pid}-${Date.now()}.png`);
  try {
    if (process.platform === 'darwin') {
      execFileSync(
        'osascript',
        [
          '-e', 'set png to (the clipboard as «class PNGf»)',
          '-e', `set f to open for access POSIX file "${file}" with write permission`,
          '-e', 'write png to f',
          '-e', 'close access f',
        ],
        { stdio: 'ignore', timeout: 5000 },
      );
    } else if (process.platform === 'linux') {
      const wl = spawnSync('wl-paste', ['--type', 'image/png'], { timeout: 5000, maxBuffer: 64 * 1024 * 1024 });
      let data = wl.status === 0 ? wl.stdout : null;
      if (!data || !data.length) {
        const x = spawnSync('xclip', ['-selection', 'clipboard', '-t', 'image/png', '-o'], { timeout: 5000, maxBuffer: 64 * 1024 * 1024 });
        data = x.status === 0 ? x.stdout : null;
      }
      if (!data || !data.length) return null;
      const img = shrinkImage(data, 'image/png');
      return { type: 'image', mediaType: img.mediaType, data: img.data.toString('base64'), name: 'clipboard' };
    } else if (process.platform === 'win32') {
      execFileSync('powershell', ['-NoProfile', '-Command', `$i = Get-Clipboard -Format Image; if ($i) { $i.Save('${file}') }`], { env: forPowerShell(), stdio: 'ignore', timeout: 8000 });
    }
    if (!existsSync(file)) return null;
    const raw = readFileSync(file);
    if (!raw.length) return null;
    const img = shrinkImage(raw, 'image/png');
    return { type: 'image', mediaType: img.mediaType, data: img.data.toString('base64'), name: 'clipboard' };
  } catch {
    return null;
  } finally {
    try { rmSync(file, { force: true }); } catch { /* ignore */ }
  }
}

/** Prints the full paths of the files copied in Explorer, one per line. */
export const FILE_LIST_SCRIPT = '[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false; Get-Clipboard -Format FileDropList | ForEach-Object { $_.FullName }';

/** Image files copied in Explorer (Windows): the clipboard then holds the files, not a picture. */
export function clipboardImageFiles(): string[] {
  const r = spawnSync('powershell', ['-NoProfile', '-Command', FILE_LIST_SCRIPT], { env: forPowerShell(), encoding: 'utf8', timeout: 8000, windowsHide: true });
  return r.status === 0 ? pastedImageFiles(r.stdout.replace(/\r/g, '')) : [];
}

export function copyText(text: string): boolean {
  const tries: Array<[string, string[]]> =
    process.platform === 'darwin' ? [['pbcopy', []]]
    : process.platform === 'win32' ? [['clip', []]]
    : [['wl-copy', []], ['xclip', ['-selection', 'clipboard']], ['xsel', ['--clipboard', '--input']]];
  for (const [cmd, args] of tries) {
    const r = spawnSync(cmd, args, { input: text, timeout: 5000 });
    if (r.status === 0) return true;
  }
  // OSC 52 works over SSH in most terminals.
  try {
    process.stdout.write(`\x1b]52;c;${Buffer.from(text).toString('base64')}\x07`);
    return true;
  } catch {
    return false;
  }
}
