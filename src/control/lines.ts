// JSON objects, one per line, over a socket.
import type { Socket } from 'node:net';
import { StringDecoder } from 'node:string_decoder';

/** Calls `onMessage` for each line. `limit()` is the longest line accepted now; a longer or broken one is `onBad`. */
export function readLines(sock: Socket, limit: () => number, onMessage: (m: unknown) => void, onBad: (why: string) => void): void {
  const dec = new StringDecoder('utf8');
  let parts: string[] = [];
  let size = 0;
  let bad = false;
  const fail = (why: string) => {
    bad = true;
    parts = [];
    onBad(why);
  };
  sock.on('data', (d: Buffer) => {
    if (bad) return;
    let s = dec.write(d);
    for (;;) {
      const nl = s.indexOf('\n');
      const piece = nl < 0 ? s : s.slice(0, nl);
      size += piece.length;
      if (size > limit()) return fail('line too long');
      parts.push(piece);
      if (nl < 0) return;
      const line = parts.join('');
      parts = [];
      size = 0;
      s = s.slice(nl + 1);
      if (!line.trim()) continue;
      let m: unknown;
      try {
        m = JSON.parse(line);
      } catch {
        return fail('not JSON');
      }
      onMessage(m);
      if (sock.destroyed) return;
    }
  });
}

export function sendLine(sock: Socket, m: unknown): void {
  if (!sock.destroyed && sock.writable) sock.write(JSON.stringify(m) + '\n');
}
