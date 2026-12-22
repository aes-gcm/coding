// Image files pasted or dropped into the prompt on Windows: the terminal types their paths.
import { readFileSync, statSync } from 'node:fs';
import { extname, isAbsolute } from 'node:path';
import { shrinkImage } from '../tools/fs.js';
import type { ImagePart } from '../core/types.js';

const TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.jfif': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };

function isImageFile(p: string): boolean {
  if (!isAbsolute(p) || !TYPES[extname(p).toLowerCase()]) return false;
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * The image files a pasted text names: one full path (spaces allowed, quoted or not), or several, each quoted if it
 * has spaces. Empty if the text is anything else, so it stays text.
 */
export function pastedImageFiles(text: string): string[] {
  const t = text.trim();
  const whole = t.replace(/^(["'])(.*)\1$/, '$2');
  if (isImageFile(whole)) return [whole];
  const lines = t.split('\n').map((l) => l.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);
  if (lines.length > 1 && lines.every(isImageFile)) return lines;
  const words = (t.match(/"[^"]*"|\S+/g) ?? []).map((w) => w.replace(/^"(.*)"$/, '$1'));
  return words.length > 1 && words.every(isImageFile) ? words : [];
}

export function imageFromFile(p: string): ImagePart {
  const img = shrinkImage(readFileSync(p), TYPES[extname(p).toLowerCase()]!);
  return { type: 'image', mediaType: img.mediaType, data: img.data.toString('base64'), name: p };
}
