// One computer's meeting point: its connection, and those of the phones that want to reach it. Messages between them
// are encrypted end to end; this only moves them, and keeps nothing.
//
//   phone → room     binary frames, passed to the computer with the phone's number (4 bytes) in front
//   computer → room  binary frames with a phone's number in front, passed to that phone without it
//   room → phone     {"t":"host","on":true|false}: whether the computer is connected; true starts a new handshake
//   room → computer  {"t":"open"|"close","c":number}, {"t":"replaced"} when the computer has connected anew;
//   computer → room  {"t":"kick","c":number}
//
// "ping" is answered with "pong" without waking the room.

interface Tag {
  role: 'host' | 'phone';
  c: number;
}

export const MAX_PHONES = 16;
/** Longest frame: one Noise message, the first frame's header and some room. */
const MAX_FRAME = 66_000;

export const CLOSE = { replaced: 4000, kicked: 4001, full: 4002 } as const;

export class Room implements DurableObject {
  constructor(private state: DurableObjectState) {
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  private host(except?: WebSocket): WebSocket | undefined {
    return this.state.getWebSockets('host').find((w) => w !== except && w.readyState === WebSocket.OPEN);
  }

  private phones(): WebSocket[] {
    return this.state.getWebSockets('phone').filter((w) => w.readyState === WebSocket.OPEN);
  }

  fetch(req: Request): Response {
    const role = req.headers.get('x-role') === 'host' ? 'host' : 'phone';
    const { 0: client, 1: server } = new WebSocketPair();
    if (role === 'host') {
      const old = this.state.getWebSockets('host');
      this.state.acceptWebSocket(server, ['host']);
      server.serializeAttachment({ role, c: 0 } satisfies Tag);
      for (const w of old) {
        // The computer connected again before the old connection was noticed to be dead.
        this.tellPhones(false);
        // Said in words too: a close from here can take some 10 s to reach the other side.
        send(w, { t: 'replaced' });
        close(w, CLOSE.replaced, 'replaced');
      }
      for (const p of this.phones()) send(server, { t: 'open', c: tagOf(p).c });
      this.tellPhones(true);
    } else {
      const phones = this.phones();
      if (phones.length >= MAX_PHONES) {
        server.accept();
        server.close(CLOSE.full, 'too many connections');
        return new Response(null, { status: 101, webSocket: client });
      }
      const used = new Set(phones.map((p) => tagOf(p).c));
      let c = 0;
      while (!c || used.has(c)) c = crypto.getRandomValues(new Uint32Array(1))[0]!;
      this.state.acceptWebSocket(server, ['phone', `c${c}`]);
      server.serializeAttachment({ role, c } satisfies Tag);
      const host = this.host();
      if (host) send(host, { t: 'open', c });
      send(server, { t: 'host', on: !!host });
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws: WebSocket, m: string | ArrayBuffer): void {
    const tag = tagOf(ws);
    if (typeof m === 'string') {
      if (tag.role !== 'host') return;
      try {
        const j = JSON.parse(m) as { t?: string; c?: number };
        if (j.t === 'kick') for (const p of this.state.getWebSockets(`c${j.c}`)) close(p, CLOSE.kicked, 'closed by the computer');
      } catch { /* not for us */ }
      return;
    }
    if (m.byteLength > MAX_FRAME) return close(ws, 1009, 'frame too long');
    if (tag.role === 'host') {
      if (m.byteLength < 4) return;
      const c = new DataView(m).getUint32(0);
      for (const p of this.state.getWebSockets(`c${c}`)) deliver(p, m.slice(4));
      return;
    }
    const host = this.host();
    if (!host) return;
    const out = new Uint8Array(4 + m.byteLength);
    new DataView(out.buffer).setUint32(0, tag.c);
    out.set(new Uint8Array(m), 4);
    deliver(host, out.buffer);
  }

  webSocketClose(ws: WebSocket, code: number): void {
    close(ws, code === 1005 || code === 1006 ? 1000 : code, '');
    this.left(ws);
  }

  webSocketError(ws: WebSocket): void {
    this.left(ws);
  }

  private left(ws: WebSocket): void {
    const tag = tagOf(ws);
    const host = this.host(ws);
    if (tag.role === 'phone') {
      if (host) send(host, { t: 'close', c: tag.c });
    } else if (!host) this.tellPhones(false);
  }

  private tellPhones(on: boolean): void {
    for (const p of this.phones()) send(p, { t: 'host', on });
  }
}

const tagOf = (ws: WebSocket): Tag => ws.deserializeAttachment() as Tag;

function deliver(ws: WebSocket, m: string | ArrayBuffer): void {
  try {
    ws.send(m);
  } catch { /* it is closing; its close event follows */ }
}

const send = (ws: WebSocket, m: unknown): void => deliver(ws, JSON.stringify(m));

function close(ws: WebSocket, code: number, why: string): void {
  try {
    ws.close(code, why);
  } catch { /* closed already, or a code that may not be sent */ }
}
