// Turns what the user typed into a model message: @file mentions become attachments,
// pasted images become image parts.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { extname } from 'node:path';
import type { ImagePart, Message, Part } from '../core/types.js';
import { resolvePath, displayPath, shrinkImage } from '../tools/fs.js';
import { newId } from '../util/fsx.js';

export interface UserInput {
  /** Text with paste placeholders expanded. */
  text: string;
  /** What the user saw in the editor (placeholders kept), for history and the transcript. */
  display: string;
  images: ImagePart[];
  /** Paste placeholder id → pasted text, kept in history so recalled prompts keep their pastes. */
  pastes?: Record<string, string>;
}

const IMAGE_EXT: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const MENTION = /(^|\s)@("[^"]+"|[^\s"'`]+)/g;

export function findMentions(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(MENTION)) {
    let p = m[2]!.replace(/^"|"$/g, '');
    p = p.replace(/[),.;:!?]+$/, '');
    if (p) out.push(p);
  }
  return out;
}

export function buildUserMessage(input: UserInput, cwd: string, readFiles: Map<string, number>): Message {
  const parts: Part[] = [{ type: 'text', text: input.text }];
  for (const img of input.images) parts.push(img);
  const seen = new Set<string>();
  for (const mention of findMentions(input.text)) {
    // "@file.ts#L10-20" selects lines.
    const [pathPart, range] = mention.split('#');
    const abs = resolvePath(pathPart!, cwd);
    if (seen.has(abs) || !existsSync(abs)) continue;
    seen.add(abs);
    let st;
    try {
      st = statSync(abs);
    } catch {
      continue;
    }
    const shown = displayPath(abs, cwd);
    if (st.isDirectory()) {
      let entries: string[] = [];
      try {
        entries = readdirSync(abs).filter((e) => e !== '.git' && e !== 'node_modules').sort().slice(0, 200);
      } catch { /* unreadable */ }
      const lines = entries.map((e) => {
        try {
          return statSync(`${abs}/${e}`).isDirectory() ? `${e}/` : e;
        } catch {
          return e;
        }
      });
      parts.push({ type: 'text', synthetic: true, text: `Contents of directory ${shown}:\n${lines.join('\n')}` });
      continue;
    }
    const ext = extname(abs).toLowerCase();
    if (IMAGE_EXT[ext]) {
      const img = shrinkImage(readFileSync(abs), IMAGE_EXT[ext]!);
      parts.push({ type: 'image', mediaType: img.mediaType, data: img.data.toString('base64'), name: shown });
      continue;
    }
    if (st.size > 2 * 1024 * 1024) {
      parts.push({ type: 'text', synthetic: true, text: `${shown} is large (${Math.round(st.size / 1024)} KB); read it with the Read tool as needed.` });
      continue;
    }
    let content = readFileSync(abs, 'utf8');
    if (content.includes('\u0000')) continue;
    let lines = content.split('\n');
    let from = 1;
    const r = range ? /^L?(\d+)(?:-L?(\d+))?$/.exec(range) : null;
    if (r) {
      from = Number(r[1]);
      const to = r[2] ? Number(r[2]) : from;
      lines = lines.slice(from - 1, to);
    } else if (lines.length > 2000) {
      lines = lines.slice(0, 2000);
    }
    content = lines.map((l, i) => `${String(from + i).padStart(6)}\t${l}`).join('\n');
    readFiles.set(abs, st.mtimeMs);
    parts.push({ type: 'text', synthetic: true, text: `Contents of ${shown}${r ? ` (lines ${from}-${from + lines.length - 1})` : ''}:\n${content}` });
  }
  return { id: newId('m'), role: 'user', parts, ts: Date.now(), display: input.display !== input.text ? input.display : undefined };
}
