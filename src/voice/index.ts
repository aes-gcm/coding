// Voice dictation engine: microphone → speech-to-text → live transcript events. The TUI owns the key and
// the display; this module owns capture, streaming, fallbacks and cleanup.
//
// Flow: startVoice() connects the realtime socket (ElevenLabs) and spawns the recorder in parallel. Audio
// captured before the socket opens is buffered, and every byte is also kept for a batch fallback. stop()
// stops the recorder gracefully, commits the last segment, and resolves within timings.stopDeadlineMs.
import { isSecretRef, resolveSecret } from '../config/config.js';
import { describeProxy, getGlobalProxy, isDirect, netFetch, redact } from '../net/http.js';
import {
  ElevenRealtime,
  BATCH_MODELS,
  REALTIME_MODEL,
  apiUrl,
  elevenBase,
  elevenTranscribe,
  elevenUrl,
  errorDetail,
  httpOrigin,
  joinSegments,
  realtimeUrl,
  redirectMessage,
  SttHttpError,
} from './elevenlabs.js';
import { OPENAI_MODELS, openaiBase, openaiTranscribe, openaiUrl } from './openai.js';
import {
  FIRST_DATA_TIMEOUT_MS,
  SILENCE_TIMEOUT_MS,
  RecorderError,
  findRecorder,
  installHint,
  levelFromRms,
  listInputDevices as listDevices,
  macCapturePlan,
  micAccessHint,
  parseArecordList,
  parseAvfoundationDevices,
  parseDshowDevices,
  parsePactlSources,
  parseSystemProfilerAudio,
  pcmLevel,
  prewarmCapture,
  recorderOverride,
  recorderVersion,
  silenceMessage,
  startRecorder,
  type InputDevice,
  type Recorder,
  type RecorderOptions,
} from './recorder.js';
import { BYTES_PER_SECOND } from './wav.js';

export interface VoiceSettings {
  provider: 'elevenlabs' | 'openai';
  /** Literal key or "$ENV" / "env:NAME". */
  apiKey?: string;
  /** Override the STT model id. */
  model?: string;
  /** ISO code; undefined (or "auto") = auto-detect. */
  language?: string;
  /** Words to expect (voiceTerms); ElevenLabs only. */
  terms?: string[];
  /** Stream to the realtime endpoint (live partial text) vs. one batch request on stop. */
  realtime: boolean;
  /** Input device (platform-specific id/name); undefined = system default. */
  device?: string;
  /**
   * Proxy for speech-to-text only: a URL, "direct", or "$ENV" / "env:NAME" / "file:~/path[#NAME]".
   * Undefined: the global proxy, then the environment.
   */
  proxy?: string;
}

export type VoiceState = 'starting' | 'listening' | 'finalizing' | 'done' | 'error';

export interface VoiceSession {
  /** FULL transcript so far (all committed segments + current partial), not a delta. */
  on(event: 'text', cb: (text: string, final: boolean) => void): this;
  /** Mic level 0..1, about 10 times a second, for a VU meter. */
  on(event: 'level', cb: (level: number) => void): this;
  on(event: 'state', cb: (s: VoiceState) => void): this;
  on(event: 'error', cb: (e: Error) => void): this;
  /** Stop capture, flush and finalize; resolves with the final transcript ('' if nothing). Never rejects. */
  stop(): Promise<string>;
  /** Abort immediately: kill the recorder, close sockets, no result and no further events. */
  cancel(): void;
}

export type { InputDevice, Recorder, RecorderOptions } from './recorder.js';

export interface VoiceOptions {
  /** Where the audio comes from instead of this computer's microphone: mono 16 kHz s16le. */
  source?: (on: RecorderOptions) => Recorder;
  /** stop() resolves within this many ms; by default timings.stopDeadlineMs. */
  stopMs?: number;
}

// ---- Timings ------------------------------------------------------------------------------------

export interface VoiceTimings {
  /** stop() resolves within this many ms (plus a little teardown). */
  stopDeadlineMs: number;
  /** Wait for the realtime server to answer the final commit. */
  finalizeMs: number;
  /** Wait for a realtime socket that is still connecting when the user stops. */
  openWaitMs: number;
  /** Extra wait when an automatic server commit may have crossed the final one. */
  raceGraceMs: number;
  /** Uncommitted audio from which that crossing is possible (the server auto-commits every ~36 s). */
  autoCommitRiskMs: number;
  /** The recorder must deliver audio within this many ms. */
  firstDataMs: number;
  /** Fail when the first this-many ms of audio are exact digital zeros. */
  silenceMs: number;
}

const DEFAULT_TIMINGS: VoiceTimings = {
  stopDeadlineMs: 7500,
  finalizeMs: 6000,
  openWaitMs: 3000,
  raceGraceMs: 700,
  autoCommitRiskMs: 25_000,
  firstDataMs: FIRST_DATA_TIMEOUT_MS,
  silenceMs: SILENCE_TIMEOUT_MS,
};
let timings: VoiceTimings = { ...DEFAULT_TIMINGS };

/** Shorten the timeouts in tests; null restores the defaults. */
export function setVoiceTimingsForTests(t: Partial<VoiceTimings> | null): void {
  timings = { ...DEFAULT_TIMINGS, ...(t ?? {}) };
}

// Below 100 ms there is nothing worth sending.
const MIN_AUDIO_BYTES = BYTES_PER_SECOND / 10;
// An all-zero recording shorter than this is just "nothing said"; longer, it is a blocked/muted mic.
const SILENCE_ERROR_BYTES = BYTES_PER_SECOND;
// 12 minutes keeps a batch upload under OpenAI's 25 MB limit; the session finalizes by itself there.
const MAX_AUDIO_BYTES = 12 * 60 * BYTES_PER_SECOND;

// ---- Settings helpers ---------------------------------------------------------------------------

function providerName(s: VoiceSettings): string {
  return s.provider === 'openai' ? 'OpenAI' : 'ElevenLabs';
}

function language(s: VoiceSettings): string | undefined {
  const l = s.language?.trim();
  return l && l.toLowerCase() !== 'auto' ? l : undefined;
}

const LIVE = /realtime|_live\b/i;

/** A configured model that names a realtime model applies to the socket; anything else to batch. */
function realtimeModel(s: VoiceSettings): string {
  const m = s.model?.trim();
  return m && LIVE.test(m) ? m : REALTIME_MODEL;
}

function batchModel(s: VoiceSettings): string | undefined {
  const m = s.model?.trim();
  return m && !LIVE.test(m) ? m : undefined;
}

function envKey(name: string): string | undefined {
  return process.env[name]?.trim() || undefined;
}

/** s.apiKey (literal or "$ENV"/"env:NAME"), else ELEVENLABS_API_KEY / XI_API_KEY, or OPENAI_API_KEY. */
export function resolveVoiceKey(s: VoiceSettings): string | undefined {
  const own = resolveSecret(s.apiKey?.trim() || undefined)?.trim();
  if (own) return own;
  return s.provider === 'openai' ? envKey('OPENAI_API_KEY') : envKey('ELEVENLABS_API_KEY') || envKey('XI_API_KEY');
}

function keySource(s: VoiceSettings): string {
  if (resolveSecret(s.apiKey?.trim() || undefined)?.trim()) {
    const ref = s.apiKey!.trim();
    return ref.startsWith('$') || ref.startsWith('env:') ? `voice.apiKey (${ref})` : 'voice.apiKey';
  }
  if (s.provider === 'openai') return 'OPENAI_API_KEY';
  return envKey('ELEVENLABS_API_KEY') ? 'ELEVENLABS_API_KEY' : 'XI_API_KEY';
}

function keyHint(s: VoiceSettings): string {
  return s.provider === 'openai' ? 'set OPENAI_API_KEY or voice.apiKey' : 'set ELEVENLABS_API_KEY (or XI_API_KEY) or voice.apiKey';
}

function missingKeyMessage(s: VoiceSettings): string {
  return `No ${providerName(s)} API key for voice input: ${keyHint(s)}.`;
}

/**
 * The proxy speech-to-text requests use. `proxy` undefined means the global one. `error` is set when
 * voice.proxy is a reference (file:, env:, $ENV) that resolves to nothing or a value that is not a URL:
 * silently going direct would only bring back the region block the proxy is there to avoid.
 */
export function resolveVoiceProxy(s: Pick<VoiceSettings, 'proxy'>): { proxy?: string; error?: string } {
  const ref = s.proxy?.trim();
  if (!ref) return {};
  const value = resolveSecret(ref)?.trim();
  if (!value) return { error: `voice.proxy (${ref}) is empty or missing` };
  if (isDirect(value)) return { proxy: 'direct' };
  try {
    const u = new URL(value);
    if (!/^(https?|socks[45]h?):$/.test(u.protocol)) throw new Error(u.protocol);
  } catch {
    return { error: `voice.proxy${isSecretRef(ref) ? ` (${ref})` : ''} is not a proxy URL (http://, https://, socks5://)` };
  }
  return { proxy: value };
}

/** voice.proxy for display: references as written, URLs without credentials, unset as the global proxy. */
export function voiceProxyLabel(s: Pick<VoiceSettings, 'proxy'>): string {
  const ref = s.proxy?.trim();
  if (!ref) return `global (${describeProxy(getGlobalProxy())})`;
  if (isSecretRef(ref) || isDirect(ref)) return ref;
  return redact(ref);
}

function modeDescription(s: VoiceSettings): string {
  if (s.provider === 'openai') {
    const m = s.model?.trim() || `${OPENAI_MODELS[0]} (fallback ${OPENAI_MODELS.slice(1).join(', ')})`;
    return `batch, ${m}${s.realtime ? ' (OpenAI has no live text here; transcribed on stop)' : ''}`;
  }
  const batch = batchModel(s) ?? `${BATCH_MODELS[0]} (fallback ${BATCH_MODELS.slice(1).join(', ')})`;
  return s.realtime ? `realtime ${realtimeModel(s)}, batch fallback ${batch}` : `batch, ${batch}`;
}

function asError(e: unknown): Error {
  return e instanceof Error ? e : new Error(String(e));
}

// ---- Session ------------------------------------------------------------------------------------

type Listener = (...args: any[]) => void;
type EndInfo = { code: number | null; signal: string | null; stderr: string };

class Session implements VoiceSession {
  /** Current state (also reported through 'state'). */
  state: VoiceState = 'starting';
  /** Latest full transcript (also reported through 'text'). */
  text = '';
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly aborter = new AbortController();
  private rec: Recorder | null = null;
  private rt: ElevenRealtime | null = null;
  private key: string | undefined;
  private proxy: string | undefined;
  private audio: Buffer[] = [];
  private audioBytes = 0;
  private stopPromise: Promise<string> | null = null;
  private resolveStop: ((text: string) => void) | null = null;
  private settled = false;
  private result = '';
  private cancelled = false;
  private recorderEnd: EndInfo | null = null;
  private hardTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly s: VoiceSettings, private readonly o: VoiceOptions = {}) {
    // Work starts on the next turn so the caller can attach listeners first.
    setImmediate(() => {
      try {
        this.begin();
      } catch (e) {
        this.settle(null, asError(e));
      }
    });
  }

  on(event: 'text', cb: (text: string, final: boolean) => void): this;
  on(event: 'level', cb: (level: number) => void): this;
  on(event: 'state', cb: (s: VoiceState) => void): this;
  on(event: 'error', cb: (e: Error) => void): this;
  on(event: string, cb: Listener): this {
    let set = this.listeners.get(event);
    if (!set) this.listeners.set(event, (set = new Set()));
    set.add(cb);
    return this;
  }

  off(event: 'text' | 'level' | 'state' | 'error', cb: Listener): this {
    this.listeners.get(event)?.delete(cb);
    return this;
  }

  stop(): Promise<string> {
    if (this.stopPromise) return this.stopPromise;
    if (this.settled) return (this.stopPromise = Promise.resolve(this.result));
    this.stopPromise = new Promise<string>((resolve) => {
      this.resolveStop = resolve;
    });
    void this.finalize();
    return this.stopPromise;
  }

  cancel(): void {
    if (this.cancelled) return;
    this.cancelled = true; // mutes emit() from here on
    if (!this.settled) {
      this.settled = true;
      this.result = '';
    }
    this.teardown();
    this.resolveStop?.('');
    this.listeners.clear();
  }

  private emit(event: string, ...args: unknown[]): void {
    if (this.cancelled) return;
    const set = this.listeners.get(event);
    if (!set) return;
    for (const cb of [...set]) {
      try {
        cb(...args);
      } catch {
        /* a listener bug must not break capture or cleanup */
      }
    }
  }

  private setState(s: VoiceState): void {
    if (this.state === s) return;
    this.state = s;
    this.emit('state', s);
  }

  private begin(): void {
    if (this.settled || this.stopPromise) return;
    this.emit('state', 'starting');
    const key = resolveVoiceKey(this.s);
    if (!key) return this.settle(null, new Error(missingKeyMessage(this.s)));
    const net = resolveVoiceProxy(this.s);
    if (net.error) return this.settle(null, new Error(`${net.error}. Fix it in /voice → Proxy.`));
    this.proxy = net.proxy;
    // Fail before opening a socket when there is nothing to record with.
    if (!this.o.source && !recorderOverride() && !findRecorder()) {
      return this.settle(null, new RecorderError(`No audio recorder found for voice input. ${installHint()}`, 'missing'));
    }
    this.key = key;
    if (this.s.provider !== 'openai' && this.s.realtime) {
      // Connect first: the TLS handshake overlaps the recorder start-up; audio meanwhile is buffered.
      this.rt = new ElevenRealtime({ apiKey: key, model: realtimeModel(this.s), language: language(this.s), terms: this.s.terms, proxy: this.proxy, onText: (t) => this.onLiveText(t) });
      this.rt.connect();
    }
    this.rec = (this.o.source ?? startRecorder)({
      device: this.s.device?.trim() || undefined,
      firstDataTimeoutMs: timings.firstDataMs,
      silenceTimeoutMs: timings.silenceMs,
      onStart: () => {
        if (this.state === 'starting') this.setState('listening');
      },
      onData: (pcm) => this.onAudio(pcm),
      onLevel: (level) => {
        if (this.state === 'listening') this.emit('level', level);
      },
      onError: (e) => {
        // After stop() the recording is over anyway; finalize works with the audio it got.
        if (!this.stopPromise) this.settle(null, e);
      },
      onEnd: (info) => {
        // The source ended by itself (device gone, or a finite test source): finish with what we have.
        this.recorderEnd = info;
        void this.stop();
      },
    });
  }

  private onAudio(pcm: Buffer): void {
    if (this.settled) return;
    if (this.audioBytes + pcm.length > MAX_AUDIO_BYTES) {
      void this.stop();
      return;
    }
    this.audio.push(pcm);
    this.audioBytes += pcm.length;
    this.rt?.sendAudio(pcm);
  }

  private onLiveText(t: string): void {
    if (this.settled) return;
    this.text = t;
    this.emit('text', t, false);
  }

  private async finalize(): Promise<void> {
    const ms = this.o.stopMs ?? timings.stopDeadlineMs;
    const deadline = Date.now() + ms;
    // Last line of defence: whatever is still pending, stop() resolves shortly after the deadline.
    this.hardTimer = setTimeout(() => this.onDeadline(), ms + 250);
    this.setState('finalizing');
    try {
      if (this.rec) await this.rec.stop();
      if (this.settled) return;
      const text = await this.transcribe(deadline);
      const end = this.recorderEnd;
      if (!text && end && end.code !== 0 && end.code !== 255) {
        const how = end.code !== null ? `code ${end.code}` : `signal ${end.signal}`;
        this.settle(null, new Error(`Recording stopped unexpectedly (${this.rec?.label || 'recorder'} exited with ${how})${end.stderr ? `: ${end.stderr}` : ''}`));
        return;
      }
      this.settle(text);
    } catch (e) {
      this.settle(null, asError(e));
    }
  }

  private async transcribe(deadline: number): Promise<string> {
    const rt = this.rt;
    if (this.audioBytes < MIN_AUDIO_BYTES) return '';
    if (this.rec && !this.rec.sawSignal) {
      // Exact zeros: macOS hands a terminal without Microphone permission silence instead of an error.
      if (this.audioBytes >= SILENCE_ERROR_BYTES) throw new RecorderError(this.o.source ? 'The microphone gave only silence.' : silenceMessage(this.rec.label), 'silent');
      return '';
    }
    const pcm = Buffer.concat(this.audio, this.audioBytes);
    if (!rt) return this.batch(pcm, deadline);
    let realtimeError: Error;
    try {
      return await rt.finish({
        timeoutMs: Math.min(timings.finalizeMs, deadline - Date.now()),
        openWaitMs: timings.openWaitMs,
        raceGraceMs: timings.raceGraceMs,
        autoCommitRiskMs: timings.autoCommitRiskMs,
      });
    } catch (e) {
      realtimeError = asError(e);
    } finally {
      rt.close();
    }
    // The live session broke (refused handshake, auth, quota, dropped socket): transcribe the whole
    // recording in one request instead. Only if that fails too is it the user's problem.
    const partial = rt.text;
    try {
      return await this.batch(pcm, deadline);
    } catch (e) {
      if (partial) return partial;
      // A redirect (a region block) explains the realtime failure as well: one message is enough.
      if (e instanceof SttHttpError && e.status >= 300 && e.status < 400) throw e;
      throw new Error(`${asError(e).message} (realtime: ${realtimeError.message})`);
    }
  }

  private async batch(pcm: Buffer, deadline: number): Promise<string> {
    const ms = deadline - Date.now();
    if (ms < 250) throw new Error(`${providerName(this.s)} speech-to-text timed out`);
    const signal = AbortSignal.any([this.aborter.signal, AbortSignal.timeout(ms)]);
    const opts = { apiKey: this.key ?? '', language: language(this.s), signal, proxy: this.proxy };
    if (this.s.provider === 'openai') return openaiTranscribe(pcm, { ...opts, model: this.s.model?.trim() || undefined });
    return elevenTranscribe(pcm, { ...opts, terms: this.s.terms, model: batchModel(this.s) });
  }

  private onDeadline(): void {
    const best = this.rt?.text ?? '';
    if (best) this.settle(best);
    else this.settle(null, new Error(`${providerName(this.s)} speech-to-text timed out`));
  }

  /** Finish exactly once: text (even '') → 'text'(final) + 'done'; null → 'error' + 'error' state. */
  private settle(text: string | null, error?: Error): void {
    if (this.settled) return;
    this.settled = true;
    this.teardown();
    if (text !== null) {
      this.result = text;
      this.text = text;
      this.emit('text', text, true);
      this.setState('done');
    } else {
      this.result = '';
      if (error) this.emit('error', error);
      this.setState('error');
    }
    this.resolveStop?.(this.result);
  }

  private teardown(): void {
    if (this.hardTimer) clearTimeout(this.hardTimer);
    this.hardTimer = null;
    this.rec?.kill();
    this.rt?.close();
    this.aborter.abort();
    this.audio = [];
  }
}

/** Start dictation. Returns at once; work starts on the next turn, so attach listeners right away. */
export function startVoice(s: VoiceSettings, o?: VoiceOptions): VoiceSession {
  return new Session(s, o);
}

/**
 * Optional: call when voice input is enabled (e.g. at startup) so the first dictation starts faster. On
 * macOS a cold capture start takes ~1–2 s; this enumerates devices in the background to absorb it. It never
 * records, so there is no permission prompt and no microphone indicator.
 */
export function prewarmVoice(): void {
  prewarmCapture();
}

// ---- Diagnostics --------------------------------------------------------------------------------

/** Input devices, best effort. On macOS ids are device names (indices shift when devices come and go). */
export function listInputDevices(): Promise<InputDevice[]> {
  return listDevices();
}

async function probeEndpoint(s: VoiceSettings, key: string | undefined, proxy: string | undefined): Promise<{ ok: boolean; line: string }> {
  const name = providerName(s);
  const openai = s.provider === 'openai';
  const url = openai ? openaiUrl('/models') : elevenUrl('/models');
  const origin = openai ? openaiBase() : httpOrigin(elevenBase());
  const headers: Record<string, string> = {};
  if (key) {
    if (openai) headers.authorization = `Bearer ${key}`;
    else headers['xi-api-key'] = key;
  }
  const t0 = Date.now();
  const signal = AbortSignal.timeout(6000);
  try {
    // A cheap authenticated GET: proves DNS, proxy and TLS work and, with a key, that the key is accepted.
    // Redirects are not followed: an API that redirects is refusing us (ElevenLabs sends blocked regions
    // to a web page), and following it would report that page as a working API.
    const res = await netFetch(url, { method: 'GET', headers, signal, redirect: 'manual', proxy });
    const body = await res.text().catch(() => '');
    const where = `${origin} (HTTP ${res.status}, ${Date.now() - t0} ms)`;
    if (res.status >= 300 && res.status < 400) {
      return { ok: false, line: `✗ ${redirectMessage(name, res.status, res.headers.get('location'))}` };
    }
    if (res.ok) return { ok: true, line: `✓ ${name} API reachable: ${where}${key ? ', key accepted' : ''}` };
    if (key && (res.status === 401 || res.status === 403)) {
      if (/missing_permissions/i.test(body)) {
        return { ok: true, line: `✓ ${name} API reachable: ${where}; the key is restricted (${errorDetail(body)}), fine if it allows speech-to-text` };
      }
      return { ok: false, line: `✗ ${name} API rejected the key: ${where}: ${errorDetail(body)}` };
    }
    if (res.status >= 500) return { ok: true, line: `! ${name} API reachable but answering ${res.status}: ${where}` };
    return { ok: true, line: `✓ ${name} API reachable: ${where}` };
  } catch (e) {
    const err = e as Error & { cause?: { code?: string; message?: string } };
    const why = signal.aborted ? 'timed out after 6 s' : err?.cause?.code || err?.cause?.message || err?.message || String(e);
    return { ok: false, line: `✗ cannot reach ${name} API at ${origin}: ${why}` };
  }
}

/** Human-readable checks: recorder, input device, key, endpoint. Never records and never sends audio. */
export async function voiceDoctor(s: VoiceSettings): Promise<{ ok: boolean; lines: string[] }> {
  const lines: string[] = [];
  let ok = true;
  const key = resolveVoiceKey(s);
  const net = resolveVoiceProxy(s);
  const override = recorderOverride();
  const bin = override ? null : findRecorder();
  // Device listing (~1 s on macOS) and the network probe run in parallel.
  const [version, devices, probe] = await Promise.all([
    bin ? recorderVersion(bin).catch(() => '') : Promise.resolve(''),
    bin ? listDevices() : Promise.resolve([] as InputDevice[]),
    net.error ? Promise.resolve({ ok: false, line: `✗ ${net.error}; nothing was sent` }) : probeEndpoint(s, key, net.proxy),
  ]);

  if (override) lines.push(`✓ recorder: test override (${override.label})`);
  else if (bin) lines.push(`✓ recorder: ${version || bin.kind} (${bin.path})`);
  else {
    ok = false;
    lines.push(`✗ recorder: none found. ${installHint()}`);
  }

  if (bin) {
    const dev = s.device?.trim();
    if (!dev || dev === 'default') {
      const def = devices.find((d) => d.default);
      lines.push(`✓ input: system default${def ? ` (${def.name})` : ''}`);
    } else {
      const hit = /^\d+$/.test(dev) && process.platform === 'darwin' ? devices[Number(dev)] : devices.find((d) => d.id === dev || d.name === dev);
      if (hit) lines.push(`✓ input: ${hit.name}`);
      else if (devices.length) lines.push(`! input: "${dev}" is not in the device list; recording may fail`);
      else lines.push(`  input: ${dev}`);
    }
    if (devices.length) lines.push(`  devices: ${devices.map((d) => (d.default ? `${d.name} (default)` : d.name)).join(', ')}`);
  }

  if (key) lines.push(`✓ API key: ${keySource(s)}`);
  else {
    ok = false;
    lines.push(`✗ API key: missing; ${keyHint(s)}`);
  }

  if (!net.error) lines.push(`  proxy: ${voiceProxyLabel(s)}`);
  lines.push(probe.line);
  if (!probe.ok) ok = false;

  lines.push(`  mode: ${modeDescription(s)}${language(s) ? `, language ${language(s)}` : ', language auto'}`);
  if (process.platform === 'darwin') lines.push(`  macOS: ${micAccessHint().replace(/ \(if a permission prompt.*\)\.$/, '.')}`);
  return { ok, lines };
}

// ---- Test hooks (not for app use) ---------------------------------------------------------------

export { setRecorderCommandForTests } from './recorder.js';
export { pcmToWav, wavHeader } from './wav.js';

/** Pure helpers exposed for unit tests. */
export const voiceInternals = {
  apiUrl,
  joinSegments,
  levelFromRms,
  macCapturePlan,
  pcmLevel,
  parseArecordList,
  parseAvfoundationDevices,
  parseDshowDevices,
  parsePactlSources,
  parseSystemProfilerAudio,
  realtimeUrl,
};
