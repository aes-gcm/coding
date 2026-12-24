// ElevenLabs Scribe speech-to-text. Realtime: a WebSocket that streams audio while the user speaks and
// returns live partial text. Batch: one multipart request with the whole recording, used when realtime is
// off and as the fallback when the socket fails. Also holds the small HTTP helpers openai.ts reuses.
import { Blob } from 'node:buffer';
import { FormData, WebSocket } from 'undici';
import { getDispatcher, getGlobalProxy, netFetch } from '../net/http.js';
import { fitTerms } from './terms.js';
import { BYTES_PER_SECOND, SAMPLE_RATE, pcmToWav } from './wav.js';

export const DEFAULT_ELEVENLABS_BASE = 'https://api.elevenlabs.io';
export const REALTIME_MODEL = 'scribe_v3_live';
/** Batch models, newest first: an account or region without the newest falls back to the next. */
export const BATCH_MODELS = ['scribe_v3', 'scribe_v2'];

// ---- Shared HTTP helpers (also used by openai.ts) ------------------------------------------------

export class SttHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(message);
    this.name = 'SttHttpError';
  }
}

/** `${base}/v1${path}`. A base that already ends in /v1 is used as is. */
export function apiUrl(base: string, path: string): string {
  const b = base.replace(/\/+$/, '');
  return (/\/v1$/.test(b) ? b : `${b}/v1`) + path;
}

export function httpOrigin(base: string): string {
  return base.replace(/^ws(s?):\/\//i, 'http$1://');
}

export function wsOrigin(base: string): string {
  return base.replace(/^http(s?):\/\//i, 'ws$1://');
}

/** A readable message from an error body: ElevenLabs `detail`, OpenAI `error`, or the raw text. */
export function errorDetail(body: string): string {
  try {
    const j = JSON.parse(body) as Record<string, unknown> | null;
    const d = j?.detail ?? j?.error;
    if (typeof d === 'string') return d;
    if (Array.isArray(d)) return d.map((x) => (x && typeof x === 'object' && 'msg' in x ? String(x.msg) : JSON.stringify(x))).join('; ');
    if (d && typeof d === 'object') {
      const o = d as Record<string, unknown>;
      const msg = typeof o.message === 'string' ? o.message : typeof o.msg === 'string' ? o.msg : '';
      const code = [o.status, o.code, o.type].find((v) => typeof v === 'string' && v) as string | undefined;
      return [msg, code && `(${code})`].filter(Boolean).join(' ') || JSON.stringify(d);
    }
    if (typeof j?.message === 'string') return j.message;
  } catch {
    /* not JSON */
  }
  if (/^\s*<(!doctype html|html)\b/i.test(body)) {
    // A web page instead of an API answer (a block page, a proxy's error page): its title says enough.
    const title = /<title[^>]*>([^<]*)<\/title>/i.exec(body)?.[1]?.replace(/\s+/g, ' ').trim();
    return title ? `an HTML page "${title}"` : 'an HTML page instead of an API response';
  }
  return body.replace(/\s+/g, ' ').trim().slice(0, 300);
}

/**
 * What a redirect from a speech-to-text API means. ElevenLabs answers requests from regions it does
 * not serve with a redirect to geo-restriction.elevenlabs.io; following it would only fetch that page.
 */
export function redirectMessage(provider: string, status: number, location: string | null): string {
  let host = '';
  try {
    host = location ? new URL(location).host : '';
  } catch {
    /* relative or broken Location */
  }
  if (/geo-restriction|restricted|unavailable/i.test(location ?? '')) {
    return `${provider} is not available from this network: it redirects to ${host || location}. Send voice through a proxy: /voice → Proxy.`;
  }
  return `${provider} HTTP ${status}: redirects to ${location ?? 'nowhere'}`;
}

/** Turn a fetch rejection into a readable error (timeout, abort, or the network cause). */
export function requestError(provider: string, e: unknown, signal?: AbortSignal): Error {
  if (signal?.aborted) {
    const r: unknown = signal.reason;
    return new Error(r instanceof Error && r.name === 'TimeoutError' ? `${provider} request timed out` : `${provider} request aborted`);
  }
  const err = e as (Error & { cause?: { code?: string; message?: string } }) | undefined;
  const cause = err?.cause?.code || err?.cause?.message;
  return new Error(`${provider} request failed: ${cause || err?.message || String(e)}`);
}

/**
 * POST a multipart form through the proxy-aware fetch; JSON body on 2xx, SttHttpError otherwise.
 * `proxy`: this request's proxy (undefined = the global one). Redirects are not followed: an API that
 * redirects is refusing the request (see redirectMessage).
 */
export async function postForm(provider: string, url: string, headers: Record<string, string>, form: FormData, signal?: AbortSignal, proxy?: string): Promise<unknown> {
  let status: number;
  let statusText: string;
  let body: string;
  let location: string | null = null;
  try {
    // undici's FormData, so the body is encoded by the same undici that netFetch uses.
    const res = await netFetch(url, { method: 'POST', headers: { accept: 'application/json', ...headers }, body: form as unknown as RequestInit['body'], signal, redirect: 'manual', proxy });
    status = res.status;
    statusText = res.statusText;
    location = res.headers.get('location');
    body = await res.text();
  } catch (e) {
    throw requestError(provider, e, signal);
  }
  if (status >= 300 && status < 400) throw new SttHttpError(redirectMessage(provider, status, location), status, body);
  if (status < 200 || status >= 300) throw new SttHttpError(`${provider} HTTP ${status}: ${errorDetail(body) || statusText}`, status, body);
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new Error(`${provider} returned a non-JSON response: ${body.slice(0, 200)}`);
  }
}

/** A WAV upload part. */
export function wavBlob(pcm: Buffer): Blob {
  // Buffer.concat (inside pcmToWav) always allocates a plain ArrayBuffer, never a SharedArrayBuffer.
  return new Blob([pcmToWav(pcm) as Uint8Array<ArrayBuffer>], { type: 'audio/wav' });
}

// ---- Endpoints ----------------------------------------------------------------------------------

/** API origin. CODING_ELEVENLABS_BASE overrides it (http(s) or ws(s); tests point it at a local mock). */
export function elevenBase(): string {
  return (process.env.CODING_ELEVENLABS_BASE?.trim() || DEFAULT_ELEVENLABS_BASE).replace(/\/+$/, '');
}

export function elevenUrl(path: string): string {
  return apiUrl(httpOrigin(elevenBase()), path);
}

export function realtimeUrl(o: { model?: string; language?: string; terms?: readonly string[] }): string {
  const u = new URL(apiUrl(wsOrigin(elevenBase()), '/speech-to-text/realtime'));
  u.searchParams.set('model_id', o.model || REALTIME_MODEL);
  u.searchParams.set('audio_format', 'pcm_16000');
  u.searchParams.set('commit_strategy', 'manual');
  // Without the "er" and "um", false starts and coughs. It is off unless asked for.
  u.searchParams.set('no_verbatim', 'true');
  if (o.language) u.searchParams.set('language_code', o.language);
  // One sentence in two languages, as in "сделай commit": each in its own script.
  else if (/v3/.test(u.searchParams.get('model_id')!)) u.searchParams.set('multilang_mode', 'true');
  for (const t of fitTerms(o.terms ?? [])) u.searchParams.append('keyterms', t);
  return u.toString();
}

// ---- Batch --------------------------------------------------------------------------------------

export interface ElevenBatchOptions {
  apiKey: string;
  /** Explicit model id; undefined tries BATCH_MODELS in order. */
  model?: string;
  language?: string;
  /** Words to expect (see terms.ts). */
  terms?: readonly string[];
  signal?: AbortSignal;
  /** This request's proxy (undefined = the global one). */
  proxy?: string;
}

export async function elevenTranscribe(pcm: Buffer, o: ElevenBatchOptions): Promise<string> {
  const models = o.model ? [o.model] : BATCH_MODELS;
  const file = wavBlob(pcm);
  for (let i = 0; ; i++) {
    const form = new FormData();
    form.append('model_id', models[i]);
    // Dictation wants words only, not "(laughs)"-style audio event tags.
    form.append('tag_audio_events', 'false');
    form.append('no_verbatim', 'true');
    for (const t of fitTerms(o.terms ?? [])) form.append('keyterms', t);
    if (o.language) form.append('language_code', o.language);
    form.append('file', file, 'audio.wav');
    try {
      const j = (await postForm('ElevenLabs', elevenUrl('/speech-to-text'), { 'xi-api-key': o.apiKey }, form, o.signal, o.proxy)) as { text?: unknown } | null;
      return typeof j?.text === 'string' ? j.text.trim() : '';
    } catch (e) {
      const modelProblem = e instanceof SttHttpError && e.status >= 400 && e.status < 500 && /model/i.test(e.body);
      if (modelProblem && i + 1 < models.length) continue;
      throw e;
    }
  }
}

// ---- Realtime -----------------------------------------------------------------------------------

// Scripts written without spaces between words: no separator where a segment boundary touches one.
const NO_SPACE_SCRIPT = /[\u3000-\u303f\u3040-\u30ff\u31f0-\u31ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/;

/** Join transcript segments with single spaces (none between CJK segments). */
export function joinSegments(parts: readonly string[]): string {
  let out = '';
  for (const raw of parts) {
    const p = raw.trim();
    if (!p) continue;
    if (out && !NO_SPACE_SCRIPT.test(out[out.length - 1]) && !NO_SPACE_SCRIPT.test(p[0])) out += ' ';
    out += p;
  }
  return out;
}

const MIN_CHUNK_BYTES = BYTES_PER_SECOND / 10; // 100 ms
const MAX_CHUNK_BYTES = BYTES_PER_SECOND / 4; // 250 ms

const ERROR_TYPES = new Set([
  'error',
  'auth_error',
  'quota_exceeded',
  'commit_throttled',
  'rate_limited',
  'queue_overflow',
  'resource_exhausted',
  'session_time_limit_exceeded',
  'input_error',
  'invalid_request',
  'chunk_size_exceeded',
  'insufficient_audio_activity',
  'transcriber_error',
]);

export interface RealtimeOptions {
  apiKey: string;
  model?: string;
  language?: string;
  /** Words to expect (see terms.ts). */
  terms?: readonly string[];
  /** Full transcript so far (committed segments + current partial), on every change. */
  onText?: (text: string) => void;
  /** This connection's proxy (undefined = the global one). */
  proxy?: string;
}

export interface FinishOptions {
  /** Overall budget for finish(). */
  timeoutMs: number;
  /** How long to wait for a socket that is still connecting. */
  openWaitMs: number;
  /** Extra wait for a second commit when an automatic commit may have crossed ours. */
  raceGraceMs: number;
  /**
   * The server commits by itself roughly every 36 s. With at least this much uncommitted audio our final
   * commit may cross an automatic one, and the last segment then arrives in a second committed_transcript.
   */
  autoCommitRiskMs: number;
}

type RealtimeState = 'idle' | 'connecting' | 'open' | 'failed' | 'closed';

export class ElevenRealtime {
  /** Why the session failed, once it has. */
  error: Error | null = null;
  private ws: WebSocket | null = null;
  private state: RealtimeState = 'idle';
  /** Audio captured while the socket was connecting; sent as soon as it opens. */
  private pending: Buffer[] = [];
  private out: Buffer = Buffer.alloc(0);
  private committed: string[] = [];
  private partial = '';
  private lastText = '';
  private commits = 0;
  private bytesSinceCommit = 0;
  private finalizing = false;
  /** Set when the server answers our final commit with "nothing (more) to commit". */
  private commitRefused: string | null = null;
  private readonly waiters = new Set<() => void>();

  constructor(private readonly o: RealtimeOptions) {}

  /** Committed segments plus the current partial. */
  get text(): string {
    return joinSegments(this.partial ? [...this.committed, this.partial] : this.committed);
  }

  connect(): void {
    if (this.state !== 'idle') return;
    this.state = 'connecting';
    let ws: WebSocket;
    try {
      ws = new WebSocket(realtimeUrl(this.o), {
        headers: { 'xi-api-key': this.o.apiKey },
        dispatcher: getDispatcher(this.o.proxy, getGlobalProxy()),
      });
    } catch (e) {
      this.fail(new Error(`ElevenLabs realtime: ${e instanceof Error ? e.message : String(e)}`));
      return;
    }
    this.ws = ws;
    ws.addEventListener('open', () => {
      if (this.state !== 'connecting') return;
      this.state = 'open';
      // Everything said while we were connecting goes out first, so the first words are not lost.
      const backlog = this.pending;
      this.pending = [];
      if (backlog.length) {
        this.out = Buffer.concat([this.out, ...backlog]);
        this.flush(false);
      }
      this.notify();
    });
    ws.addEventListener('message', (ev) => this.onMessage(ev.data));
    ws.addEventListener('error', (ev) => {
      // undici reports a refused handshake (401, 403, 404, …) only as "non-101 status code".
      const msg = (ev as { message?: string }).message;
      this.fail(new Error(`ElevenLabs realtime connection failed${msg ? `: ${msg}` : ''}`));
    });
    ws.addEventListener('close', (ev) => {
      if (this.state === 'closed' || this.state === 'failed') return;
      this.fail(new Error(`ElevenLabs realtime connection closed (${ev.code}${ev.reason ? `: ${ev.reason}` : ''})`));
    });
  }

  /** Queue PCM; buffered while connecting, sent in 100–250 ms chunks once open, dropped after a failure. */
  sendAudio(pcm: Buffer): void {
    if (this.state === 'idle' || this.state === 'connecting') {
      this.pending.push(pcm);
      return;
    }
    if (this.state !== 'open' || this.finalizing) return;
    this.out = this.out.length ? Buffer.concat([this.out, pcm]) : pcm;
    this.flush(false);
  }

  /**
   * Send the remaining audio, commit, and wait for the last segment. Resolves with the full transcript.
   * Rejects when the session failed or never opened, so the caller can fall back to batch. On timeout it
   * resolves with the text so far when there is some (the user already saw it), else rejects.
   */
  async finish(o: FinishOptions): Promise<string> {
    const end = Date.now() + o.timeoutMs;
    if (this.state === 'idle') throw new Error('ElevenLabs realtime: not connected');
    if (this.state === 'connecting') {
      await this.waitFor(() => this.state !== 'connecting', Math.min(o.openWaitMs, end - Date.now()));
      if (this.state === 'connecting') this.fail(new Error('ElevenLabs realtime: connection timed out'));
    }
    if (this.state !== 'open') throw this.error ?? new Error('ElevenLabs realtime: connection closed');
    this.flush(true);
    if (this.bytesSinceCommit === 0) return this.text;
    const before = this.commits;
    const raceRisk = this.bytesSinceCommit >= (o.autoCommitRiskMs / 1000) * BYTES_PER_SECOND;
    this.finalizing = true;
    if (!this.sendJson({ message_type: 'input_audio_chunk', audio_base_64: '', commit: true, sample_rate: SAMPLE_RATE })) {
      throw this.error ?? new Error('ElevenLabs realtime: could not send the commit');
    }
    const answered = await this.waitFor(() => this.commits > before || this.commitRefused !== null || this.state !== 'open', end - Date.now());
    if (this.commits === before && this.error) throw this.error;
    if (!answered) {
      if (this.text) return this.text;
      throw new Error('ElevenLabs realtime: timed out waiting for the final transcript');
    }
    if (raceRisk && this.commits === before + 1 && this.state === 'open') {
      await this.waitFor(() => this.commits > before + 1 || this.state !== 'open', Math.min(o.raceGraceMs, end - Date.now()));
    }
    return this.text;
  }

  /** Close at once (idempotent). */
  close(): void {
    if (this.state === 'closed') return;
    const live = this.state === 'open' || this.state === 'connecting';
    this.state = 'closed';
    this.pending = [];
    this.out = Buffer.alloc(0);
    if (live) {
      try {
        this.ws?.close(1000);
      } catch {
        /* already closing */
      }
    }
    this.notify();
  }

  private fail(e: Error): void {
    if (this.state === 'failed' || this.state === 'closed') return;
    this.state = 'failed';
    this.error = e;
    this.pending = [];
    this.out = Buffer.alloc(0);
    try {
      this.ws?.close();
    } catch {
      /* already closing */
    }
    this.notify();
  }

  private flush(all: boolean): void {
    while (this.out.length >= MIN_CHUNK_BYTES || (all && this.out.length >= 2)) {
      const n = Math.min(this.out.length, MAX_CHUNK_BYTES) & ~1;
      if (!this.sendChunk(this.out.subarray(0, n))) return;
      this.out = this.out.subarray(n);
    }
    if (all) this.out = Buffer.alloc(0);
  }

  private sendChunk(pcm: Buffer): boolean {
    if (!this.sendJson({ message_type: 'input_audio_chunk', audio_base_64: pcm.toString('base64'), commit: false, sample_rate: SAMPLE_RATE })) return false;
    this.bytesSinceCommit += pcm.length;
    return true;
  }

  private sendJson(msg: object): boolean {
    const ws = this.ws;
    if (!ws || this.state !== 'open' || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify(msg));
      return true;
    } catch (e) {
      this.fail(new Error(`ElevenLabs realtime: send failed: ${e instanceof Error ? e.message : String(e)}`));
      return false;
    }
  }

  private onMessage(data: unknown): void {
    if (typeof data !== 'string' || this.state === 'closed') return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(data) as Record<string, unknown>;
    } catch {
      return;
    }
    const type = typeof msg.message_type === 'string' ? msg.message_type : '';
    const text = typeof msg.text === 'string' ? msg.text.trim() : '';
    switch (type) {
      case 'session_started':
      case 'committed_transcript_with_timestamps':
        break;
      case 'partial_transcript':
        // Empty or repeated partials are keepalives, not "the speaker took it back".
        if (text && text !== this.partial) {
          this.partial = text;
          this.emitText();
        }
        break;
      case 'committed_transcript':
        if (text) this.committed.push(text);
        this.partial = '';
        this.commits++;
        this.bytesSinceCommit = 0;
        this.emitText();
        break;
      default:
        if (ERROR_TYPES.has(type) || type.endsWith('_error') || msg.error !== undefined) this.onServerError(type || 'error', msg.error ?? msg.message);
    }
    this.notify();
  }

  private onServerError(type: string, detail: unknown): void {
    // Answers to our final commit that mean "nothing more is coming", not "the session broke".
    if (this.finalizing && (type === 'commit_throttled' || type === 'insufficient_audio_activity')) {
      this.commitRefused = type;
      return;
    }
    // Only our final commit can be throttled; mid-session it would be harmless anyway.
    if (type === 'commit_throttled') return;
    const text = typeof detail === 'string' ? detail : detail === undefined ? '' : JSON.stringify(detail);
    this.fail(new Error(`ElevenLabs realtime ${type}${text ? `: ${text}` : ''}`));
  }

  private emitText(): void {
    const t = this.text;
    if (t === this.lastText) return;
    this.lastText = t;
    try {
      this.o.onText?.(t);
    } catch {
      /* a listener bug must not break the protocol */
    }
  }

  private notify(): void {
    for (const w of [...this.waiters]) w();
  }

  /** Resolve true as soon as `pred` holds (re-checked on every socket event), false after `ms`. */
  private waitFor(pred: () => boolean, ms: number): Promise<boolean> {
    if (pred()) return Promise.resolve(true);
    if (ms <= 0) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const done = (v: boolean) => {
        clearTimeout(timer);
        this.waiters.delete(check);
        resolve(v);
      };
      const check = () => {
        if (pred()) done(true);
      };
      const timer = setTimeout(() => done(pred()), ms);
      this.waiters.add(check);
    });
  }
}
