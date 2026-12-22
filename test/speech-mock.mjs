// Stand-ins for the speech-to-text services, for tests of voice input: ElevenLabs (realtime and batch) and OpenAI (batch).
import http from 'node:http';
import crypto from 'node:crypto';

export const KEY = 'test-key-123';

// ---- Minimal WebSocket server framing (RFC 6455) ------------------------------------------------

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function wsFrame(opcode, payload = Buffer.alloc(0)) {
  const len = payload.length;
  let head;
  if (len < 126) head = Buffer.from([0x80 | opcode, len]);
  else if (len < 65536) {
    head = Buffer.alloc(4);
    head[0] = 0x80 | opcode;
    head[1] = 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 0x80 | opcode;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([head, payload]);
}

function closePayload(code) {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(code);
  return b;
}

/** Incremental parser for client frames (masked, possibly fragmented). */
function frameReader(onMessage) {
  let buf = Buffer.alloc(0);
  let fragments = [];
  let fragOpcode = 0;
  return (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const fin = (buf[0] & 0x80) !== 0;
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        off = 10;
      }
      const maskAt = off;
      if (masked) off += 4;
      if (buf.length < off + len) return;
      const payload = Buffer.from(buf.subarray(off, off + len));
      if (masked) for (let i = 0; i < payload.length; i++) payload[i] ^= buf[maskAt + (i & 3)];
      buf = buf.subarray(off + len);
      if (opcode === 0) {
        fragments.push(payload);
        if (fin) {
          onMessage(fragOpcode, Buffer.concat(fragments));
          fragments = [];
        }
      } else if (!fin && opcode < 8) {
        fragOpcode = opcode;
        fragments = [payload];
      } else onMessage(opcode, payload);
    }
  };
}

export function parseWav(buf) {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
  return {
    riffSize: buf.readUInt32LE(4),
    fmtTag: buf.toString('ascii', 12, 16),
    fmtSize: buf.readUInt32LE(16),
    format: buf.readUInt16LE(20),
    channels: buf.readUInt16LE(22),
    sampleRate: buf.readUInt32LE(24),
    byteRate: buf.readUInt32LE(28),
    blockAlign: buf.readUInt16LE(32),
    bits: buf.readUInt16LE(34),
    dataTag: buf.toString('ascii', 36, 40),
    dataBytes: buf.readUInt32LE(40),
    actualData: buf.length - 44,
  };
}

// ---- Mock ElevenLabs (realtime WS + batch) and OpenAI (batch) -----------------------------------

const defaults = () => ({
  segments: ['hello world', 'how are you'],
  autoCommitBytes: Infinity, // emulates the server's periodic automatic commit
  upgradeDelayMs: 0,
  rejectUpgrade: 0, // HTTP status to refuse the WebSocket handshake with
  errorAfterOpen: null, // message_type of an error to send right after the handshake
  silent: false, // accept the socket, then never send anything
  ignoreCommit: false, // send partials but never answer the final commit
  crossedCommit: false, // answer the final commit with two committed_transcripts, 150 ms apart
  commitText: null, // ({ seg, segBytes, total }) => text for committed_transcript
  rejectModels: [],
  batchHang: false,
  batchText: (e) => `batch ${e.wav?.dataBytes} bytes`,
  geoRedirect: false, // answer everything like ElevenLabs answers a blocked region: 302 to a web page
});

export class MockServer {
  constructor() {
    this.sockets = new Set();
    this.reset();
    this.server = http.createServer((req, res) => {
      this.onRequest(req, res).catch((e) => {
        res.writeHead(500);
        res.end(String(e));
      });
    });
    this.server.on('upgrade', (req, socket) => this.onUpgrade(req, socket));
    this.server.on('connection', (s) => {
      this.sockets.add(s);
      s.on('close', () => this.sockets.delete(s));
    });
  }

  async listen() {
    await new Promise((r) => this.server.listen(0, '127.0.0.1', r));
    this.base = `http://127.0.0.1:${this.server.address().port}`;
  }

  reset(cfg = {}) {
    this.cfg = { ...defaults(), ...cfg };
    this.upgrades = [];
    this.sessions = [];
    this.batch = [];
    this.gets = [];
    this.geoPageHits = 0;
  }

  dropAll() {
    for (const s of this.sockets) s.destroy();
  }

  close() {
    this.dropAll();
    return new Promise((r) => this.server.close(r));
  }

  onUpgrade(req, socket) {
    socket.on('error', () => {});
    const url = new URL(req.url, this.base);
    this.upgrades.push({ url, headers: req.headers });
    const refuse = (status, body) => socket.end(`HTTP/1.1 ${status} Refused\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
    const go = () => {
      if (socket.destroyed) return;
      if (this.cfg.geoRedirect) return socket.end(`HTTP/1.1 302 Moved\r\nLocation: ${this.base}/geo-restriction/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
      if (this.cfg.rejectUpgrade) return refuse(this.cfg.rejectUpgrade, JSON.stringify({ detail: { status: 'invalid_api_key', message: 'Invalid API key' } }));
      if (req.headers['xi-api-key'] !== KEY) return refuse(401, '{"detail":"bad key"}');
      const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + WS_GUID).digest('base64');
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      this.runSession(req, url, socket);
    };
    if (this.cfg.upgradeDelayMs) setTimeout(go, this.cfg.upgradeDelayMs);
    else go();
  }

  runSession(req, url, socket) {
    const cfg = this.cfg;
    const sess = { url, headers: req.headers, messages: [], invalid: [], audioBytes: 0, chunkSizes: [], commitRequests: 0, openedAt: Date.now(), closed: false };
    this.sessions.push(sess);
    socket.on('close', () => (sess.closed = true));
    const send = (obj) => {
      if (!socket.destroyed) socket.write(wsFrame(1, Buffer.from(JSON.stringify(obj))));
    };
    let seg = 0;
    let segBytes = 0;
    let segChunks = 0;
    const segText = () => cfg.segments[seg] ?? '';
    const commit = () => {
      const text = cfg.commitText ? cfg.commitText({ seg, segBytes, total: sess.audioBytes }) : segText();
      send({ message_type: 'committed_transcript', text });
      seg++;
      segBytes = 0;
      segChunks = 0;
    };
    if (cfg.errorAfterOpen) {
      send({ message_type: cfg.errorAfterOpen, error: 'mock failure' });
      setTimeout(() => !socket.destroyed && socket.end(wsFrame(8, closePayload(1008))), 20);
    } else if (!cfg.silent) send({ message_type: 'session_started', session_id: 'mock', config: {} });

    socket.on(
      'data',
      frameReader((opcode, payload) => {
        if (opcode === 8) {
          if (!socket.destroyed) socket.end(wsFrame(8, payload.subarray(0, 2)));
          return;
        }
        if (opcode === 9) return void socket.write(wsFrame(10, payload));
        if (opcode !== 1) return;
        let msg;
        try {
          msg = JSON.parse(payload.toString('utf8'));
        } catch {
          sess.invalid.push('not json');
          return;
        }
        sess.messages.push(msg);
        const valid =
          msg.message_type === 'input_audio_chunk' && typeof msg.audio_base_64 === 'string' && typeof msg.commit === 'boolean' && msg.sample_rate === 16000;
        if (!valid) return void sess.invalid.push(msg);
        const bytes = Buffer.from(msg.audio_base_64, 'base64');
        if (bytes.length) {
          sess.audioBytes += bytes.length;
          sess.chunkSizes.push(bytes.length);
        }
        if (cfg.silent || cfg.errorAfterOpen) return;
        if (bytes.length) {
          segBytes += bytes.length;
          segChunks++;
          // Growing prefix of the segment's words; the whole segment only arrives with the commit.
          const words = segText().split(' ').filter(Boolean);
          const partial = words.slice(0, Math.min(segChunks, Math.max(1, words.length - 1))).join(' ');
          if (partial) {
            send({ message_type: 'partial_transcript', text: partial });
            send({ message_type: 'partial_transcript', text: partial }); // repeated: keepalive
          }
          send({ message_type: 'partial_transcript', text: '' }); // empty: keepalive
          if (segBytes >= cfg.autoCommitBytes) commit();
        }
        if (msg.commit) {
          sess.commitRequests++;
          if (cfg.crossedCommit) {
            // An automatic commit that crossed ours: its segment first, ours a little later.
            commit();
            setTimeout(commit, 150);
          } else if (!cfg.ignoreCommit) commit();
        }
      }),
    );
    socket.on('error', () => {});
  }

  async onRequest(req, res) {
    const url = new URL(req.url, this.base);
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const json = (status, obj) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (url.pathname.startsWith('/geo-restriction')) {
      // The page a blocked region lands on. A client that follows the redirect gets HTML with a 200.
      this.geoPageHits++;
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end('<!DOCTYPE html><html><head><title>Access restricted | ElevenLabs</title></head><body>Not available in your region</body></html>');
    }
    if (this.cfg.geoRedirect) {
      res.writeHead(302, { location: `${this.base}/geo-restriction/`, 'content-type': 'text/html; charset=UTF-8' });
      return res.end('<HTML><HEAD><TITLE>302 Moved</TITLE></HEAD><BODY>The document has moved</BODY></HTML>');
    }
    if (req.method === 'GET' && url.pathname === '/v1/models') {
      this.gets.push({ headers: req.headers });
      const ok = req.headers['xi-api-key'] === KEY || req.headers.authorization === `Bearer ${KEY}`;
      return ok ? json(200, { data: [] }) : json(401, { detail: { status: 'invalid_api_key', message: 'Invalid API key' } });
    }
    const eleven = url.pathname === '/v1/speech-to-text';
    if (req.method !== 'POST' || !(eleven || url.pathname === '/v1/audio/transcriptions')) return json(404, { detail: 'not found' });
    const form = await new Response(body, { headers: { 'content-type': req.headers['content-type'] } }).formData();
    const fields = {};
    let file = null;
    for (const [k, v] of form.entries()) {
      if (typeof v === 'string') (fields[k] ??= []).push(v);
      else file = { name: v.name, type: v.type, buf: Buffer.from(await v.arrayBuffer()) };
    }
    const entry = { path: url.pathname, headers: req.headers, fields, file, wav: file ? parseWav(file.buf) : null };
    this.batch.push(entry);
    if (this.cfg.batchHang) return; // never answer
    if (eleven) {
      if (req.headers['xi-api-key'] !== KEY) return json(401, { detail: { status: 'invalid_api_key', message: 'Invalid API key' } });
      const model = fields.model_id?.[0];
      if (this.cfg.rejectModels.includes(model)) return json(400, { detail: { status: 'invalid_model_id', message: `Model ${model} does not exist` } });
      return json(200, { language_code: 'en', language_probability: 0.99, text: this.cfg.batchText(entry), words: [] });
    }
    if (req.headers.authorization !== `Bearer ${KEY}`) return json(401, { error: { message: 'Incorrect API key provided', type: 'invalid_request_error', code: 'invalid_api_key' } });
    const model = fields.model?.[0];
    if (this.cfg.rejectModels.includes(model)) {
      return json(404, { error: { message: `The model \`${model}\` does not exist or you do not have access to it.`, type: 'invalid_request_error', param: null, code: 'model_not_found' } });
    }
    return json(200, { text: this.cfg.batchText(entry) });
  }
}
