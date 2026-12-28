// Texts from files of the phone: plain ones, and Word's, which is a packed folder with the text in one file.
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'' };

async function unpack(b: Uint8Array, name: string): Promise<string | null> {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), dec = new TextDecoder();
  let end = b.length - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) return null;
  for (let at = v.getUint32(end + 16, true), i = v.getUint16(end + 10, true); i > 0 && at + 46 <= b.length; i--) {
    const n = v.getUint16(at + 28, true), size = v.getUint32(at + 20, true), from = v.getUint32(at + 42, true), way = v.getUint16(at + 10, true);
    if (dec.decode(b.subarray(at + 46, at + 46 + n)) === name) {
      const start = from + 30 + v.getUint16(from + 26, true) + v.getUint16(from + 28, true), d = b.slice(start, start + size);
      return dec.decode(way === 0 ? d : new Uint8Array(await new Response(new Blob([d]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer()));
    }
    at += 46 + n + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
  }
  return null;
}
/** Null: this is no text. */
export async function textOf(name: string, b: Uint8Array): Promise<string | null> {
  if (b[0] === 0x50 && b[1] === 0x4b) {
    const x = await unpack(b, 'word/document.xml').catch(() => null);
    return x && x.replace(/<w:tab\/>/g, '\t').replace(/<w:br[^>]*>|<\/w:p>/g, '\n').replace(/<[^>]+>/g, '').replace(/&(\w+);/g, (m, e: string) => ENTITIES[e] ?? m).replace(/\n{3,}/g, '\n\n').trim();
  }
  if (/\.(pdf|docx?|pages|png|jpe?g|heic|zip|xlsx?|pptx?)$/i.test(name)) return null;
  try { const s = new TextDecoder(b[0] === 0xff && b[1] === 0xfe ? 'utf-16le' : 'utf-8', { fatal: true }).decode(b); return s.includes('\0') ? null : /\.html?$/i.test(name) ? s.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '').replace(/<[^>]+>/g, ' ').replace(/[ \t]+/g, ' ').trim() : s.trim(); } catch { return /\.(txt|csv|md)$/i.test(name) ? new TextDecoder('windows-1251').decode(b).trim() : null; }
}
