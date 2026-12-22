// Microphone capture as a stream of mono 16 kHz s16le PCM. ffmpeg is preferred everywhere; sox `rec`
// and `arecord` are fallbacks. Each platform gets an ordered plan of capture commands and the first one
// that delivers audio wins, so e.g. an ffmpeg built without PulseAudio falls through to ALSA.
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { accessSync, constants as fsConstants, statSync } from 'node:fs';
import { basename, delimiter, join } from 'node:path';
import { BYTES_PER_SECOND, SAMPLE_RATE } from './wav.js';
import { killTreeWindows } from '../util/shell.js';

export type RecorderKind = 'ffmpeg' | 'sox' | 'arecord';
export interface RecorderBinary {
  kind: RecorderKind;
  path: string;
}

export type RecorderErrorCode = 'missing' | 'no-data' | 'exited' | 'silent' | 'device';
export class RecorderError extends Error {
  constructor(
    message: string,
    readonly code: RecorderErrorCode,
    /** Tail of the recorder's stderr, when there was one. */
    readonly stderr = '',
  ) {
    super(message);
    this.name = 'RecorderError';
  }
}

export interface CaptureCommand {
  cmd: string;
  args: string[];
  env?: Record<string, string>;
  /** Short description for messages, e.g. `ffmpeg (avfoundation ":default")`. */
  label: string;
}

export interface InputDevice {
  /** Value for the `device` setting. On macOS this is the device name: indices shift when devices come and go. */
  id: string;
  name: string;
  /** The system default input, when the platform tells us. */
  default?: boolean;
}

export interface RecorderOptions {
  /** Platform-specific device id/name; undefined = system default input. */
  device?: string;
  /** Fail if no audio arrives within this many ms of spawning the recorder. */
  firstDataTimeoutMs?: number;
  /** Fail if the first this-many ms of audio are exact digital zeros (blocked or muted microphone). */
  silenceTimeoutMs?: number;
  onStart?: (label: string) => void;
  /** Sample-aligned PCM chunks. */
  onData?: (pcm: Buffer) => void;
  /** 0..1, once per 100 ms of audio. */
  onLevel?: (level: number) => void;
  /** Fatal: the recorder is gone. Never called after stop() or kill(). */
  onError?: (e: RecorderError) => void;
  /** The source ended by itself after delivering audio (not called after stop() or kill()). */
  onEnd?: (info: { code: number | null; signal: string | null; stderr: string }) => void;
}

export interface Recorder {
  /** The capture command in use (for messages). */
  readonly label: string;
  /** PCM bytes delivered so far. */
  readonly capturedBytes: number;
  /** True once any non-zero sample arrived: a blocked macOS microphone delivers exact zeros. */
  readonly sawSignal: boolean;
  /** Graceful stop: SIGINT so the recorder flushes what it captured, SIGKILL if it lingers. */
  stop(): Promise<void>;
  /** Immediate SIGKILL; no further callbacks. */
  kill(): void;
}

// Generous on purpose: a cold AVFoundation start alone can take ~1.8 s (ffmpeg enumerates every capture
// device, loading virtual-camera plugins), and a Bluetooth headset switching to its mic profile adds ~1 s.
export const FIRST_DATA_TIMEOUT_MS = 4000;
export const SILENCE_TIMEOUT_MS = 3000;
const STOP_GRACE_MS = 500;
const LEVEL_WINDOW_SAMPLES = SAMPLE_RATE / 10; // 100 ms per 'level' event

// ---- Test hook ----------------------------------------------------------------------------------

let testCommand: CaptureCommand | null = null;

/**
 * Replace the capture command, e.g. with ffmpeg's lavfi sine source, so tests never open a real
 * microphone (which would raise a macOS permission prompt). Pass null to restore normal behaviour.
 */
export function setRecorderCommandForTests(cmd: string | null, args: string[] = []): void {
  testCommand = cmd ? { cmd, args: [...args], label: basename(cmd) } : null;
}

/** The test override, if one is active. */
export function recorderOverride(): CaptureCommand | null {
  return testCommand;
}

// ---- Binaries -----------------------------------------------------------------------------------

// A shell started from a GUI launcher may lack the package-manager dirs, so look there as well.
const EXTRA_BIN_DIRS = process.platform === 'win32' ? [] : ['/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin', '/usr/bin', '/bin', '/snap/bin'];

/** Locate an executable on PATH (plus the usual package-manager dirs). */
export function which(name: string): string | null {
  const dirs = [...(process.env.PATH ?? '').split(delimiter).filter(Boolean), ...EXTRA_BIN_DIRS];
  // Windows runs only files with an executable extension: a bare "ffmpeg" next to ffmpeg.exe (a shell shim) is not one.
  // And only programs: Node does not start a .cmd or .bat without a shell.
  const exts = process.platform !== 'win32' ? [''] : /\.(exe|com)$/i.test(name) ? [''] : ['.exe', '.com'];
  const seen = new Set<string>();
  for (const dir of dirs) {
    if (seen.has(dir)) continue;
    seen.add(dir);
    for (const ext of exts) {
      const p = join(dir, name + ext);
      try {
        if (!statSync(p).isFile()) continue;
        if (process.platform !== 'win32') accessSync(p, fsConstants.X_OK);
        return p;
      } catch {
        /* not here */
      }
    }
  }
  return null;
}

/** Every usable recorder on this machine, best first. */
export function findRecorders(): RecorderBinary[] {
  const out: RecorderBinary[] = [];
  const ffmpeg = which('ffmpeg');
  if (ffmpeg) out.push({ kind: 'ffmpeg', path: ffmpeg });
  if (process.platform !== 'win32') {
    const rec = which('rec');
    if (rec) out.push({ kind: 'sox', path: rec });
  }
  if (process.platform === 'linux') {
    const arecord = which('arecord');
    if (arecord) out.push({ kind: 'arecord', path: arecord });
  }
  return out;
}

export function findRecorder(): RecorderBinary | null {
  return findRecorders()[0] ?? null;
}

export function installHint(): string {
  switch (process.platform) {
    case 'darwin':
      return 'Install ffmpeg: brew install ffmpeg';
    case 'win32':
      return 'Install ffmpeg: winget install Gyan.FFmpeg (then open a new terminal)';
    default:
      return 'Install ffmpeg (sudo apt install ffmpeg, sudo dnf install ffmpeg, …), or sox / alsa-utils';
  }
}

function missingMessage(): string {
  const looked = process.platform === 'win32' ? 'ffmpeg' : process.platform === 'linux' ? 'ffmpeg, sox rec, arecord' : 'ffmpeg, sox rec';
  return `No audio recorder found (looked for ${looked}). ${installHint()}`;
}

/** macOS attributes microphone access to the terminal app hosting us; name it when we can tell. */
function terminalAppName(): string {
  const known: Record<string, string> = {
    Apple_Terminal: 'Terminal',
    'iTerm.app': 'iTerm',
    vscode: 'your editor (VS Code, Cursor, …)',
    WarpTerminal: 'Warp',
    ghostty: 'Ghostty',
    WezTerm: 'WezTerm',
    Hyper: 'Hyper',
    Tabby: 'Tabby',
  };
  const name = known[process.env.TERM_PROGRAM ?? ''];
  if (name) return name;
  if (process.env.KITTY_WINDOW_ID) return 'kitty';
  if (process.env.ALACRITTY_SOCKET || process.env.ALACRITTY_LOG) return 'Alacritty';
  return 'your terminal app';
}

/** Where to grant microphone access on this platform ('' where there is nothing to say). */
export function micAccessHint(): string {
  switch (process.platform) {
    case 'darwin':
      return `Grant Microphone access to ${terminalAppName()} in System Settings → Privacy & Security → Microphone (if a permission prompt appeared, allow it and try again).`;
    case 'win32':
      return 'Check Settings → Privacy & security → Microphone ("Let desktop apps access your microphone").';
    default:
      return 'Check that the input device works and is not muted (pavucontrol / alsamixer).';
  }
}

/** Last few stderr lines, without ffmpeg's "@ 0x…" context addresses. */
function tail(stderr: string, lines = 3, max = 400): string {
  const t = stderr
    .replace(/ @ 0x[0-9a-f]+/gi, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-lines)
    .join(' | ');
  return t.length > max ? '…' + t.slice(-max) : t;
}

function looksLikeDeviceNotFound(text: string): boolean {
  return /device not found|invalid audio device|no such (audio )?device|could not find|cannot find|unknown input format/i.test(text);
}

/** ffmpeg's avfoundation could not resolve the device spec (as opposed to failing to open the device). */
function avfDeviceRejected(e: RecorderError | null): boolean {
  return !!e && /audio device not found|invalid audio device/i.test(e.stderr || e.message);
}

// ---- Capture plans ------------------------------------------------------------------------------

const FFMPEG_HEAD = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
// -flush_packets 1: hand every packet to the pipe at once instead of letting the muxer buffer it.
const FFMPEG_OUT = ['-ac', '1', '-ar', String(SAMPLE_RATE), '-flush_packets', '1', '-f', 's16le', '-'];

function ffmpegCommand(path: string, input: string[], label: string): CaptureCommand {
  return { cmd: path, args: [...FFMPEG_HEAD, ...input, ...FFMPEG_OUT], label };
}

function avfCommand(path: string, spec: string): CaptureCommand {
  return ffmpegCommand(path, ['-f', 'avfoundation', '-i', spec], `ffmpeg (avfoundation "${spec}")`);
}

function soxCommand(path: string, device: string | undefined): CaptureCommand {
  return {
    cmd: path,
    args: ['-q', '-t', 'raw', '-r', String(SAMPLE_RATE), '-c', '1', '-b', '16', '-e', 'signed-integer', '-L', '-'],
    // sox reads its default device from AUDIODEV on every platform.
    env: device ? { AUDIODEV: device } : undefined,
    label: device ? `sox rec (${device})` : 'sox rec',
  };
}

function arecordCommand(path: string, device: string | undefined): CaptureCommand {
  return {
    cmd: path,
    args: ['-q', '-t', 'raw', '-f', 'S16_LE', '-c', '1', '-r', String(SAMPLE_RATE), ...(device ? ['-D', device] : []), '-'],
    label: device ? `arecord (${device})` : 'arecord',
  };
}

/** Yields the next command to try, given why the previous one failed; null when out of options. */
type NextCommand = (lastError: RecorderError | null) => Promise<CaptureCommand | null>;
type Step = (lastError: RecorderError | null) => Promise<CaptureCommand | null> | CaptureCommand | null;

/** One-shot steps, tried in order. */
function fromSteps(steps: Step[]): NextCommand {
  let i = 0;
  return async (last) => {
    while (i < steps.length) {
      const c = await steps[i++](last);
      if (c) return c;
    }
    return null;
  };
}

/** Whole plans in order, each until it runs out of commands. */
function chain(plans: NextCommand[]): NextCommand {
  let i = 0;
  return async (last) => {
    while (i < plans.length) {
      const c = await plans[i](last);
      if (c) return c;
      i++;
    }
    return null;
  };
}

function capturePlan(device: string | undefined): NextCommand {
  const override = testCommand;
  if (override) return fromSteps([() => override]);
  const bins = findRecorders();
  if (!bins.length) throw new RecorderError(missingMessage(), 'missing');
  const dev = device?.trim() || undefined;
  const plans: NextCommand[] = [];
  for (const bin of bins) {
    if (bin.kind === 'ffmpeg') {
      if (process.platform === 'darwin') plans.push(macCapturePlan(bin.path, dev));
      else if (process.platform === 'win32') plans.push(fromSteps([() => windowsCommand(bin.path, dev)]));
      else {
        // PulseAudio (also PipeWire's pulse server) first, raw ALSA if ffmpeg lacks pulse or no server runs.
        const input = dev ?? 'default';
        plans.push(
          fromSteps([
            () => ffmpegCommand(bin.path, ['-f', 'pulse', '-i', input], `ffmpeg (pulse "${input}")`),
            () => ffmpegCommand(bin.path, ['-f', 'alsa', '-i', input], `ffmpeg (alsa "${input}")`),
          ]),
        );
      }
    } else if (bin.kind === 'sox') plans.push(fromSteps([() => soxCommand(bin.path, dev)]));
    else plans.push(fromSteps([() => arecordCommand(bin.path, dev)]));
  }
  return chain(plans);
}

/** Device discovery used by the macOS plan; injectable so tests never spawn anything. */
export interface MacDeviceSource {
  listAvfoundation(ffmpeg: string): Promise<Array<{ index: number; name: string }>>;
  profile(): Promise<{ inputs: string[]; defaultInput: string | null }>;
}

/**
 * macOS: ":default" is AVFoundation's default audio device, i.e. the input chosen in System Settings →
 * Sound. Index 0 is not: it is often a Continuity iPhone or virtual device. Only when ffmpeg rejects the
 * spec (an ffmpeg too old for the alias, or a configured name that is not an exact avfoundation name)
 * do we pay ~1 s to list devices and retry by index.
 */
export function macCapturePlan(ffmpeg: string, device: string | undefined, src: MacDeviceSource = { listAvfoundation, profile: macProfile }): NextCommand {
  const direct = !device || device === 'default' ? ':default' : /^\d+$/.test(device) ? `:${device}` : device.includes(':') ? null : `:${device}`;
  return fromSteps([
    () => (direct ? avfCommand(ffmpeg, direct) : null),
    async (last) => {
      if (direct && !avfDeviceRejected(last)) return null;
      let index: number | null;
      try {
        index = await macResolveIndex(ffmpeg, device, src);
      } catch (e) {
        // For a configured device, "not found, available: …" is the useful message; for the default
        // device, ffmpeg's own error from the first attempt is.
        if (device && device !== 'default') throw e;
        return null;
      }
      return index === null || `:${index}` === direct ? null : avfCommand(ffmpeg, `:${index}`);
    },
  ]);
}

async function macResolveIndex(ffmpeg: string, device: string | undefined, src: MacDeviceSource): Promise<number | null> {
  const [devs, profile] = await Promise.all([src.listAvfoundation(ffmpeg), src.profile()]);
  if (!devs.length) throw new RecorderError('No audio input device found (ffmpeg -f avfoundation -list_devices true lists none).', 'device');
  if (!device || device === 'default') {
    const byName = profile.defaultInput ? devs.find((d) => d.name === profile.defaultInput) : undefined;
    const builtIn = devs.find((d) => /built-?in|macbook|imac|mac mini|mac studio|mac pro/i.test(d.name) && !/iphone|ipad/i.test(d.name));
    return (byName ?? builtIn ?? devs[0]).index;
  }
  const hit = matchDevice(devs, device);
  if (!hit) throw new RecorderError(`Input device "${device}" not found. Available: ${devs.map((d) => d.name).join(', ')}`, 'device');
  return hit.index;
}

function matchDevice<T extends { name: string; index?: number }>(devs: T[], query: string): T | undefined {
  const q = query.toLowerCase();
  if (/^\d+$/.test(query)) {
    const byIndex = devs.find((d) => d.index === Number(query));
    if (byIndex) return byIndex;
  }
  return (
    devs.find((d) => d.name === query) ??
    devs.find((d) => d.name.toLowerCase() === q) ??
    devs.find((d) => d.name.toLowerCase().startsWith(q)) ??
    devs.find((d) => d.name.toLowerCase().includes(q))
  );
}

/** dshow has no "default" alias, so take the named device or the first audio device it lists. */
async function windowsCommand(path: string, device: string | undefined): Promise<CaptureCommand> {
  let name = device && device !== 'default' ? device : undefined;
  if (!name) {
    const names = await listDshow(path);
    if (!names.length) throw new RecorderError(`No audio input device found (ffmpeg dshow lists none). ${micAccessHint()}`, 'device');
    name = names[0];
  }
  // dshow buffers 500 ms by default; 50 ms keeps the live transcript responsive.
  return ffmpegCommand(path, ['-f', 'dshow', '-audio_buffer_size', '50', '-i', `audio=${name}`], `ffmpeg (dshow "${name}")`);
}

// ---- Recorder -----------------------------------------------------------------------------------

const liveChildren = new Set<ChildProcess>();
let exitHooked = false;

function track(child: ChildProcess): void {
  liveChildren.add(child);
  if (exitHooked) return;
  exitHooked = true;
  // A child outlives a parent that exits without killing it; never leave a recorder holding the mic.
  process.once('exit', () => {
    for (const c of liveChildren) {
      if (process.platform === 'win32' && c.pid) {
        killTreeWindows(c.pid, true);
        continue;
      }
      try {
        c.kill('SIGKILL');
      } catch {
        /* already gone */
      }
    }
  });
}

/** Map RMS (fraction of full scale) onto 0..1 over -60..0 dBFS: a meter that moves like perceived loudness. */
export function levelFromRms(rms: number): number {
  if (!(rms > 0)) return 0;
  const db = 20 * Math.log10(Math.min(1, rms));
  return Math.max(0, Math.min(1, (db + 60) / 60));
}

/** Meter level (0..1) of a whole s16le buffer. */
export function pcmLevel(pcm: Buffer): number {
  const n = pcm.length >> 1;
  if (!n) return 0;
  let sum = 0;
  for (let i = 0; i < n * 2; i += 2) {
    const v = pcm.readInt16LE(i);
    sum += v * v;
  }
  return levelFromRms(Math.sqrt(sum / n) / 32768);
}

type Attempt = 'live' | { error: RecorderError; retry: boolean };

class RecorderImpl implements Recorder {
  label = '';
  capturedBytes = 0;
  sawSignal = false;
  private child: ChildProcess | null = null;
  private started = false;
  private stopping = false;
  /** A terminal callback fired (or kill()); nothing else may be reported. */
  private finished = false;
  private stopPromise: Promise<void> | null = null;
  private carry: Buffer | null = null;
  private sumSq = 0;
  private samples = 0;

  constructor(private readonly o: RecorderOptions) {
    // Defer, so callbacks never fire before startRecorder() has returned.
    queueMicrotask(() => {
      this.run().catch((e: unknown) => this.fail(asRecorderError(e)));
    });
  }

  stop(): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    this.stopping = true;
    // this.child is cleared on 'close', i.e. only after stdout has drained. A child that already exited
    // may still have audio in the pipe, so wait for 'close' even then.
    const child = this.child;
    if (!child) {
      this.stopPromise = Promise.resolve();
      return this.stopPromise;
    }
    this.stopPromise = new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(force);
        clearTimeout(giveUp);
        resolve();
      };
      const force = setTimeout(() => this.killChild(child), STOP_GRACE_MS);
      const giveUp = setTimeout(finish, STOP_GRACE_MS + 500);
      child.once('close', finish);
      try {
        // ffmpeg, sox and arecord flush and exit on SIGINT. Windows has no signals: this terminates, the whole
        // tree, since ffmpeg.exe may be a shim (Chocolatey, scoop) that started the real one and left it running.
        if (process.platform === 'win32') killTreeWindows(child.pid!);
        else child.kill('SIGINT');
      } catch {
        finish();
      }
    });
    return this.stopPromise;
  }

  kill(): void {
    this.finished = true;
    this.stopping = true;
    if (this.child) this.killChild(this.child);
  }

  private killChild(child: ChildProcess): void {
    if (process.platform === 'win32' && child.pid) return killTreeWindows(child.pid);
    try {
      child.kill('SIGKILL');
    } catch {
      /* already gone */
    }
  }

  private fail(e: RecorderError): void {
    if (this.finished) return;
    this.finished = true;
    if (this.child) this.killChild(this.child);
    this.o.onError?.(e);
  }

  private async run(): Promise<void> {
    let next: NextCommand;
    try {
      next = capturePlan(this.o.device);
    } catch (e) {
      this.fail(asRecorderError(e));
      return;
    }
    const failures: Failure[] = [];
    for (;;) {
      if (this.stopping || this.finished) return;
      let cmd: CaptureCommand | null;
      try {
        cmd = await next(failures.at(-1)?.error ?? null);
      } catch (e) {
        this.fail(asRecorderError(e));
        return;
      }
      if (this.stopping || this.finished) return;
      if (!cmd) {
        this.fail(summarize(failures));
        return;
      }
      const r = await this.attempt(cmd);
      if (r === 'live' || this.stopping || this.finished) return;
      failures.push({ label: cmd.label, error: r.error });
      if (!r.retry) {
        this.fail(r.error);
        return;
      }
    }
  }

  /** Spawn one capture command; settles 'live' on the first audio or with the reason it failed before that. */
  private attempt(cmd: CaptureCommand): Promise<Attempt> {
    return new Promise<Attempt>((resolve) => {
      let settled = false;
      const settle = (v: Attempt) => {
        if (settled) return;
        settled = true;
        resolve(v);
      };
      this.label = cmd.label;
      let child: ChildProcess;
      try {
        child = spawn(cmd.cmd, cmd.args, {
          stdio: ['ignore', 'pipe', 'pipe'],
          env: cmd.env ? { ...process.env, ...cmd.env } : process.env,
          windowsHide: true,
        });
      } catch (e) {
        settle({ error: spawnError(cmd, e), retry: true });
        return;
      }
      this.child = child;
      track(child);
      let stderr = '';
      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (s: string) => {
        stderr = (stderr + s).slice(-4000);
      });
      child.stderr?.on('error', () => {});
      child.stdout?.on('error', () => {});

      const waitMs = this.o.firstDataTimeoutMs ?? FIRST_DATA_TIMEOUT_MS;
      const timer = setTimeout(() => {
        if (this.started) return;
        this.killChild(child);
        const t = tail(stderr);
        const secs = Math.round(waitMs / 100) / 10;
        settle({
          error: new RecorderError(`No audio from the microphone after ${secs} s (${cmd.label}). ${micAccessHint()}${t ? ` Recorder said: ${t}` : ''}`, 'no-data', t),
          retry: false,
        });
      }, waitMs);

      child.stdout?.on('data', (chunk: Buffer) => {
        if (this.finished || this.child !== child) return;
        if (!this.started) {
          this.started = true;
          clearTimeout(timer);
          settle('live');
          this.o.onStart?.(cmd.label);
        }
        this.push(chunk);
      });
      child.on('error', (e) => {
        // Spawn failure (ENOENT, EACCES); 'close' may not follow, so forget the child here.
        clearTimeout(timer);
        liveChildren.delete(child);
        if (this.child === child) this.child = null;
        settle({ error: spawnError(cmd, e), retry: true });
      });
      child.on('close', (code, signal) => {
        clearTimeout(timer);
        liveChildren.delete(child);
        if (this.child === child) this.child = null;
        if (!settled) {
          settle({ error: earlyExitError(cmd, code, signal, stderr), retry: true });
          return;
        }
        if (!this.started || this.finished || this.stopping) return;
        this.finished = true;
        this.o.onEnd?.({ code, signal, stderr: tail(stderr) });
      });
    });
  }

  private push(chunk: Buffer): void {
    let b = chunk;
    // Keep chunks sample-aligned: a pipe read can split a 2-byte sample.
    if (this.carry) {
      b = Buffer.concat([this.carry, b]);
      this.carry = null;
    }
    if (b.length & 1) {
      this.carry = Buffer.from(b.subarray(b.length - 1));
      b = b.subarray(0, b.length - 1);
    }
    if (!b.length) return;
    for (let i = 0; i < b.length; i += 2) {
      const v = b.readInt16LE(i);
      if (v !== 0) this.sawSignal = true;
      this.sumSq += v * v;
      if (++this.samples >= LEVEL_WINDOW_SAMPLES) {
        const rms = Math.sqrt(this.sumSq / this.samples) / 32768;
        this.sumSq = 0;
        this.samples = 0;
        this.o.onLevel?.(levelFromRms(rms));
      }
    }
    this.capturedBytes += b.length;
    this.o.onData?.(b);
    const silenceBytes = ((this.o.silenceTimeoutMs ?? SILENCE_TIMEOUT_MS) / 1000) * BYTES_PER_SECOND;
    if (!this.sawSignal && !this.stopping && this.capturedBytes >= silenceBytes) {
      this.fail(new RecorderError(silenceMessage(this.label), 'silent'));
    }
  }
}

function asRecorderError(e: unknown): RecorderError {
  if (e instanceof RecorderError) return e;
  return new RecorderError(e instanceof Error ? e.message : String(e), 'exited');
}

function spawnError(cmd: CaptureCommand, e: unknown): RecorderError {
  const err = e as NodeJS.ErrnoException;
  if (err?.code === 'ENOENT') return new RecorderError(`Audio recorder not found: ${cmd.cmd}. ${installHint()}`, 'missing');
  return new RecorderError(`Could not start ${cmd.label}: ${err?.message ?? String(e)}`, 'exited');
}

function earlyExitError(cmd: CaptureCommand, code: number | null, signal: string | null, stderr: string): RecorderError {
  const t = tail(stderr);
  const notFound = looksLikeDeviceNotFound(stderr);
  const how = code !== null ? `code ${code}` : `signal ${signal}`;
  // A missing device is not a permission problem; anything else on macOS most likely is.
  const hint = notFound ? (process.platform === 'darwin' ? ' Check System Settings → Sound → Input.' : '') : ` ${micAccessHint()}`;
  return new RecorderError(`${cmd.label} exited (${how}) before capturing any audio${t ? `: ${t}` : ''}.${hint}`, 'exited', t);
}

/** For a recording that was all exact zeros. */
export function silenceMessage(label: string): string {
  const what = process.platform === 'darwin' ? `${micAccessHint()} Also check that the input is not muted.` : 'Check that the input device is not muted.';
  return `The microphone delivers only silence (${label || 'recorder'}). ${what}`;
}

interface Failure {
  label: string;
  error: RecorderError;
}

/** Report the first (preferred) method's failure, naming the fallbacks that failed too. */
function summarize(failures: Failure[]): RecorderError {
  if (!failures.length) return new RecorderError(missingMessage(), 'missing');
  const [first, ...rest] = failures;
  if (!rest.length) return first.error;
  return new RecorderError(`${first.error.message} (also tried: ${rest.map((f) => f.label).join(', ')})`, first.error.code, first.error.stderr);
}

/** Start capturing at once; audio and failures arrive through the callbacks. */
export function startRecorder(opts: RecorderOptions): Recorder {
  return new RecorderImpl(opts);
}

// ---- Device listing -----------------------------------------------------------------------------

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runTool(cmd: string, args: string[], timeoutMs: number, env?: Record<string, string>): Promise<RunResult> {
  return new Promise((resolve) => {
    try {
      const child = execFile(
        cmd,
        args,
        { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 << 20, encoding: 'utf8', env: env ? { ...process.env, ...env } : process.env },
        (err, stdout, stderr) => {
          const c = err ? (err as { code?: unknown }).code : 0;
          resolve({ code: typeof c === 'number' ? c : -1, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
        },
      );
      child.stdin?.end();
    } catch (e) {
      resolve({ code: -1, stdout: '', stderr: e instanceof Error ? e.message : String(e) });
    }
  });
}

/** Audio devices from `ffmpeg -f avfoundation -list_devices true -i ""` (printed on stderr). */
export function parseAvfoundationDevices(out: string): Array<{ index: number; name: string }> {
  const devs: Array<{ index: number; name: string }> = [];
  let audio = false;
  for (const line of out.split(/\r?\n/)) {
    if (/AVFoundation audio devices:/i.test(line)) {
      audio = true;
      continue;
    }
    if (/AVFoundation video devices:/i.test(line)) {
      audio = false;
      continue;
    }
    if (!audio) continue;
    const m = /^\[AVFoundation[^\]]*\]\s*\[(\d+)\]\s+(.*\S)\s*$/.exec(line);
    if (m) devs.push({ index: Number(m[1]), name: m[2] });
  }
  return devs;
}

/** Audio device names from `ffmpeg -list_devices true -f dshow -i dummy`; handles the old and new formats. */
export function parseDshowDevices(out: string): string[] {
  const names: string[] = [];
  let audioSection = false;
  for (const line of out.split(/\r?\n/)) {
    if (/DirectShow audio devices/i.test(line)) {
      audioSection = true;
      continue;
    }
    if (/DirectShow video devices/i.test(line)) {
      audioSection = false;
      continue;
    }
    if (/Alternative name/i.test(line)) continue;
    const m = /"([^"]+)"\s*(?:\(([^)]*)\))?\s*$/.exec(line);
    if (!m) continue;
    const isAudio = m[2] !== undefined ? /audio/i.test(m[2]) : audioSection;
    if (isAudio && !names.includes(m[1])) names.push(m[1]);
  }
  return names;
}

/** Input device names and the default input from `system_profiler SPAudioDataType -json`. */
export function parseSystemProfilerAudio(json: string): { inputs: string[]; defaultInput: string | null } {
  const inputs: string[] = [];
  let defaultInput: string | null = null;
  try {
    const data = JSON.parse(json) as { SPAudioDataType?: Array<{ _items?: Array<Record<string, unknown>> }> };
    for (const group of data.SPAudioDataType ?? []) {
      for (const item of group._items ?? []) {
        const name = typeof item._name === 'string' ? item._name : '';
        if (!name || !item.coreaudio_device_input) continue;
        inputs.push(name);
        if (item.coreaudio_default_audio_input_device === 'spaudio_yes') defaultInput = name;
      }
    }
  } catch {
    /* not JSON: no information */
  }
  return { inputs, defaultInput };
}

/** Sources from `LC_ALL=C pactl list sources`, without the monitors of output devices. */
export function parsePactlSources(out: string): InputDevice[] {
  const devs: InputDevice[] = [];
  let cur: { id?: string; name?: string } | null = null;
  const flush = () => {
    if (cur?.id && !cur.id.endsWith('.monitor')) devs.push({ id: cur.id, name: cur.name || cur.id });
  };
  for (const line of out.split(/\r?\n/)) {
    if (/^Source #\d+/.test(line)) {
      flush();
      cur = {};
      continue;
    }
    if (!cur) continue;
    const m = /^\s+(Name|Description):\s*(.*\S)\s*$/.exec(line);
    if (m && m[1] === 'Name') cur.id = m[2];
    else if (m && m[1] === 'Description') cur.name = m[2];
  }
  flush();
  return devs;
}

/** Capture PCMs from `arecord -L`: an unindented id followed by indented description lines. */
export function parseArecordList(out: string): InputDevice[] {
  const devs: InputDevice[] = [];
  let cur: InputDevice | null = null;
  for (const line of out.split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (!/^\s/.test(line)) {
      cur = line.trim() === 'null' ? null : { id: line.trim(), name: line.trim() };
      if (cur) devs.push(cur);
    } else if (cur && cur.name === cur.id) {
      cur.name = line.trim();
    }
  }
  return devs;
}

async function listAvfoundation(ffmpeg: string): Promise<Array<{ index: number; name: string }>> {
  // Only enumerates devices; it never opens one, so it cannot trigger a permission prompt.
  const r = await runTool(ffmpeg, ['-hide_banner', '-nostdin', '-f', 'avfoundation', '-list_devices', 'true', '-i', ''], 8000);
  return parseAvfoundationDevices(r.stderr + '\n' + r.stdout);
}

let prewarmed = false;

/**
 * Warm the capture stack without recording: on macOS the first AVFoundation start after a while is slow
 * (~1–2 s) and a throwaway device enumeration absorbs that. Never opens a device, so no permission prompt
 * and no microphone indicator. Best effort, once per process.
 */
export function prewarmCapture(): void {
  if (prewarmed || testCommand || process.platform !== 'darwin') return;
  prewarmed = true;
  const ffmpeg = which('ffmpeg');
  if (!ffmpeg) return;
  try {
    // Output is not needed, and unref() keeps this from delaying the app's exit.
    const child = spawn(ffmpeg, ['-hide_banner', '-nostdin', '-f', 'avfoundation', '-list_devices', 'true', '-i', ''], { stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
  } catch {
    /* best effort */
  }
}

async function macProfile(): Promise<{ inputs: string[]; defaultInput: string | null }> {
  const r = await runTool('/usr/sbin/system_profiler', ['SPAudioDataType', '-json'], 6000);
  return parseSystemProfilerAudio(r.stdout);
}

async function listDshow(ffmpeg: string): Promise<string[]> {
  const r = await runTool(ffmpeg, ['-hide_banner', '-nostdin', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], 8000);
  return parseDshowDevices(r.stderr + '\n' + r.stdout);
}

async function listMac(): Promise<InputDevice[]> {
  const ffmpeg = which('ffmpeg');
  const [avf, profile] = await Promise.all([ffmpeg ? listAvfoundation(ffmpeg) : Promise.resolve(null), macProfile()]);
  // Names, not indices: an index shifts whenever a device (e.g. a Continuity iPhone) comes or goes.
  const names = avf?.length ? avf.map((d) => d.name) : profile.inputs;
  return names.map((name) => (name === profile.defaultInput ? { id: name, name, default: true } : { id: name, name }));
}

async function listLinux(): Promise<InputDevice[]> {
  const pactl = which('pactl');
  if (pactl) {
    const [list, def] = await Promise.all([runTool(pactl, ['list', 'sources'], 4000, { LC_ALL: 'C' }), runTool(pactl, ['get-default-source'], 4000, { LC_ALL: 'C' })]);
    const devs = parsePactlSources(list.stdout);
    const defName = def.code === 0 ? def.stdout.trim() : '';
    if (devs.length) return devs.map((d) => (d.id === defName ? { ...d, default: true } : d));
  }
  const arecord = which('arecord');
  if (arecord) return parseArecordList((await runTool(arecord, ['-L'], 4000)).stdout);
  return [];
}

async function listWindows(): Promise<InputDevice[]> {
  const ffmpeg = which('ffmpeg');
  if (!ffmpeg) return [];
  return (await listDshow(ffmpeg)).map((name) => ({ id: name, name }));
}

/** Input devices, best effort: [] when nothing can be listed. */
export async function listInputDevices(): Promise<InputDevice[]> {
  try {
    if (process.platform === 'darwin') return await listMac();
    if (process.platform === 'win32') return await listWindows();
    return await listLinux();
  } catch {
    return [];
  }
}

/** First line of `<recorder> --version`, e.g. "ffmpeg version 7.1". */
export async function recorderVersion(bin: RecorderBinary): Promise<string> {
  const r = await runTool(bin.path, bin.kind === 'ffmpeg' ? ['-hide_banner', '-version'] : ['--version'], 4000);
  const line = (r.stdout || r.stderr).split(/\r?\n/).find((l) => l.trim());
  return line?.trim().replace(/\s+Copyright.*$/i, '') ?? '';
}
