// A client of a session's control channel (see protocol.ts).
import { connect, type Socket } from 'node:net';
import { readEndpoint } from './endpoint.js';
import { readLines, sendLine } from './lines.js';
import { PROTOCOL, type Method, type Requests, type ServerMessage } from './protocol.js';

export type ClientMessage = Exclude<ServerMessage, { t: 'res' }>;

export class ControlClient {
  private next = 1;
  private waiting = new Map<number, { resolve: (r: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private closed = false;

  private constructor(private sock: Socket, private o: { onMessage: (m: ClientMessage) => void; onClose?: () => void }) {}

  /** Connect to an open session. Resolves once the session has accepted; its snapshot comes to onMessage first. */
  static connect(sessionId: string, o: { onMessage: (m: ClientMessage) => void; onClose?: () => void; timeoutMs?: number }): Promise<ControlClient> {
    const ep = readEndpoint(sessionId);
    if (!ep) return Promise.reject(new Error('This session cannot be controlled: it runs an older version of coding, or it has closed.'));
    return new Promise((resolve, reject) => {
      const sock = connect(ep.path);
      const c = new ControlClient(sock, o);
      let up = false;
      const fail = (e: Error) => {
        clearTimeout(timer);
        sock.destroy();
        if (!up) reject(e);
      };
      const timer = setTimeout(() => fail(new Error('The session did not answer.')), o.timeoutMs ?? 5000);
      sock.on('connect', () => sendLine(sock, { t: 'hello', v: PROTOCOL, token: ep.token }));
      sock.on('error', fail);
      sock.on('close', () => {
        fail(new Error('The session closed the connection.'));
        c.end();
      });
      readLines(
        sock,
        () => Infinity,
        (raw) => {
          const m = raw as ServerMessage;
          if (m.t === 'res') return c.settle(m);
          o.onMessage(m);
          if (!up && m.t === 'snapshot') {
            up = true;
            clearTimeout(timer);
            resolve(c);
          }
        },
        (why) => fail(new Error(`Bad message from the session: ${why}`)),
      );
    });
  }

  private settle(m: Extract<ServerMessage, { t: 'res' }>): void {
    const w = this.waiting.get(m.id);
    if (!w) return;
    this.waiting.delete(m.id);
    clearTimeout(w.timer);
    if (m.ok) w.resolve(m.r);
    else w.reject(new Error(m.error));
  }

  private end(): void {
    if (this.closed) return;
    this.closed = true;
    for (const w of this.waiting.values()) {
      clearTimeout(w.timer);
      w.reject(new Error('The session closed.'));
    }
    this.waiting.clear();
    this.o.onClose?.();
  }

  request<M extends Method>(m: M, p: Requests[M]['p'], timeoutMs = 20_000): Promise<Requests[M]['r']> {
    if (this.closed) return Promise.reject(new Error('The session closed.'));
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error('The session did not answer.'));
      }, timeoutMs);
      this.waiting.set(id, { resolve: resolve as (r: unknown) => void, reject, timer });
      sendLine(this.sock, { t: 'req', id, m, p });
    });
  }

  close(): void {
    this.sock.destroy();
    this.end();
  }
}
