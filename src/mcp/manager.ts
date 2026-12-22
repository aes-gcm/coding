// MCP client manager. Connects to the configured MCP servers (stdio, Streamable HTTP, SSE) in parallel, exposes their
// tools to the agent under model-safe names, routes tool calls, and keeps per-server status for the /mcp panel.
//
//  - stdio servers run in their own process group (POSIX), so closing also kills whatever `npx -y …` wrappers started;
//    on Windows, taskkill /T and the process table do that.
//  - Server stderr is appended to <logs>/mcp-<server>.log and never reaches our terminal (it would corrupt the TUI).
//  - Responses are parsed with loose schemas: one odd tool or content block doesn't take a whole server down.
//  - A server that dies keeps its tools listed; the next call to one of them restarts it once.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, renameSync, statSync, type WriteStream } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport, SseError } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { deserializeMessage, serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  ErrorCode,
  LoggingMessageNotificationSchema,
  McpError,
  ResultSchema,
  ToolListChangedNotificationSchema,
  type JSONRPCMessage,
} from '@modelcontextprotocol/sdk/types.js';
import type { JsonSchemaValidator, jsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/types.js';
import type { ImagePart, TextPart } from '../core/types.js';
import { resolveSecret, type McpServerConfig } from '../config/config.js';
import { paths } from '../config/paths.js';
import { getDispatcher, getGlobalProxy, makeFetch } from '../net/http.js';
import { normalizeInputSchema, ToolNameRegistry } from './names.js';
import { killTreeWindows, reapTreeWindows, windowsCommand } from '../util/shell.js';

export { MAX_TOOL_NAME_LENGTH, normalizeInputSchema, qualifyToolName, sanitizeName, ToolNameRegistry } from './names.js';

export interface McpToolInfo {
  server: string;
  /** Original tool name, as the server knows it. */
  name: string;
  /** "mcp__<server>__<tool>", sanitized to [A-Za-z0-9_-], at most 64 chars, unique and stable for the session. */
  qualifiedName: string;
  description: string;
  /** JSON Schema object; always has type 'object' and properties, never a top-level oneOf/anyOf/allOf. */
  inputSchema: Record<string, unknown>;
  /** annotations.readOnlyHint === true */
  readOnly: boolean;
  /** annotations.destructiveHint === true (and not read-only). */
  destructive: boolean;
}

export type McpServerState = 'disabled' | 'connecting' | 'connected' | 'failed' | 'needs-auth';

export interface McpServerStatus {
  name: string;
  state: McpServerState;
  error?: string;
  toolCount: number;
  transport: 'stdio' | 'http' | 'sse';
  serverInfo?: { name: string; version: string };
  instructions?: string;
}

export interface McpCallResult {
  content: Array<TextPart | ImagePart>;
  isError: boolean;
}

export interface McpPromptInfo {
  server: string;
  name: string;
  description?: string;
  arguments?: Array<{ name: string; required?: boolean; description?: string }>;
}

const STDIO_CONNECT_TIMEOUT_MS = 30_000; // a first `npx -y` run downloads the package
const HTTP_CONNECT_TIMEOUT_MS = 15_000;
const START_TIMEOUT_MS = 15_000;
const CALL_TIMEOUT_MS = 10 * 60_000;
const LIST_TIMEOUT_MS = 30_000;
const PROMPT_TIMEOUT_MS = 60_000;
const MAX_LIST_PAGES = 100;
/** One JSON-RPC message per line; a screenshot arrives as a single multi-MB line. */
const MAX_LINE_BYTES = 64 * 1024 * 1024;
const LOG_ROTATE_BYTES = 5 * 1024 * 1024;
const STDERR_TAIL_CHARS = 4000;

const NEEDS_AUTH =
  'Server requires authentication (HTTP 401). OAuth sign-in is not supported; add an Authorization header to this ' +
  'server\'s config, e.g. "headers": { "Authorization": "Bearer ${MY_TOKEN}" }.';

type Kind = 'stdio' | 'http' | 'sse';
type StdioConfig = Extract<McpServerConfig, { command: string }>;
type RemoteConfig = Extract<McpServerConfig, { url: string }>;
type Result = Record<string, unknown>;

// ---- Small helpers ------------------------------------------------------------------------------------------------

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function positive(n: unknown): number | undefined {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : undefined;
}

function fmtMs(ms: number): string {
  if (ms >= 60_000 && ms % 60_000 === 0) return `${ms / 60_000} min`;
  if (ms >= 1000) return `${Math.round(ms / 100) / 10}s`;
  return `${ms}ms`;
}

/** Strip ANSI escapes and control characters: error text ends up in the TUI. */
function clean(s: string): string {
  return s.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|[\x00-\x08\x0b-\x1f\x7f]/g, '');
}

function errText(err: unknown): string {
  let s: string;
  if (err instanceof Error) s = err.message;
  else if (typeof err === 'string') s = err;
  else s = JSON.stringify(err) ?? String(err);
  // Server-side McpErrors already carry the prefix, and the client adds another.
  s = s.replace(/^(?:MCP error -?\d+: )+/, '');
  // undici says only "fetch failed"; the reason (ECONNREFUSED, certificate, DNS, proxy refusal) is in the cause,
  // sometimes two levels down ("Request was cancelled." → "Proxy response (500) ..."). The deepest one is specific.
  let detail = '';
  let cause: unknown = err instanceof Error ? err.cause : undefined;
  for (let depth = 0; cause instanceof Error && depth < 5; depth++) {
    detail = cause.message || (cause as NodeJS.ErrnoException).code || detail;
    cause = cause.cause;
  }
  if (detail && !s.includes(detail)) s += `: ${detail}`;
  // The SDK's HTTP errors carry the status only in `code`.
  if (err instanceof StreamableHTTPError || err instanceof SseError) {
    s = s.replace(/^(Streamable HTTP|SSE) error: /, '');
    const code = err.code;
    if (typeof code === 'number' && code >= 100 && code < 600 && !s.includes(String(code))) s = `HTTP ${code}: ${s}`;
  }
  // An HTML error page says nothing useful in a status line.
  s = clean(s.replace(/<!doctype html[\s\S]*|<html[\s\S]*/i, '(HTML page)')).trim() || 'unknown error';
  return s.length > 1000 ? `${s.slice(0, 1000)}…` : s;
}

const RPC_ERRORS: Record<number, string> = {
  [ErrorCode.ParseError]: 'parse error',
  [ErrorCode.InvalidRequest]: 'invalid request',
  [ErrorCode.MethodNotFound]: 'method not found',
  [ErrorCode.InvalidParams]: 'invalid params',
  [ErrorCode.InternalError]: 'internal error',
};

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Last few non-empty stderr lines, for error messages. */
function tailLines(s: string, maxLines = 6, maxChars = 800): string {
  const lines = clean(s.replace(/\r\n?/g, '\n'))
    .split('\n')
    .map((l) => l.trimEnd())
    .filter(Boolean)
    .slice(-maxLines);
  const out = lines.join('\n');
  return out.length > maxChars ? '…' + out.slice(-maxChars) : out;
}

function textPart(text: string): TextPart {
  return { type: 'text', text };
}

function errorResult(text: string): McpCallResult {
  return { content: [textPart(text)], isError: true };
}

function abortError(signal: AbortSignal): Error {
  const r: unknown = signal.reason;
  if (r instanceof Error) return r;
  const e = new Error(typeof r === 'string' && r ? r : 'The operation was aborted');
  e.name = 'AbortError';
  return e;
}

/** Settle with `p`, or reject as soon as `signal` aborts (the listener is always removed). */
function raceAbort<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) {
    p.catch(() => { /* handled by whoever owns p */ });
    return Promise.reject(abortError(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError(signal));
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<undefined>((r) => {
    timer = setTimeout(() => r(undefined), ms);
  });
  return Promise.race([p, limit]).finally(() => clearTimeout(timer));
}

class ConnectTimeout extends Error {
  constructor(readonly ms: number) {
    super(`timed out after ${fmtMs(ms)}`);
    this.name = 'TimeoutError';
  }
}

/** An error whose message is ready for the status panel. */
class ConnectError extends Error {
  constructor(message: string, readonly needsAuth = false) {
    super(message);
  }
}

/** `${VAR}`, `${VAR:-default}` and `$VAR` from the environment; unset variables become ''. */
export function expandVars(s: string, env: NodeJS.ProcessEnv = process.env): string {
  return s.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_m, braced: string | undefined, def: string | undefined, bare: string | undefined) => {
    const v = env[(braced ?? bare)!];
    return v !== undefined && v !== '' ? v : (def ?? '');
  });
}

/** A config value: "env:NAME" resolves through resolveSecret (unset → undefined, omitted), anything else is expanded. */
function resolveValue(v: unknown): string | undefined {
  const s = String(v ?? '');
  return s.startsWith('env:') ? resolveSecret(s) : expandVars(s);
}

function resolveMap(m: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(isObj(m) ? m : {})) {
    const r = resolveValue(v);
    if (r !== undefined) out[k] = r;
  }
  return out;
}

function expandHome(p: string): string {
  if (process.platform === 'win32' && p.startsWith('~\\')) return join(homedir(), p.slice(1));
  return p === '~' || p.startsWith('~/') ? join(homedir(), p.slice(1)) : p;
}

/** Key for change detection: JSON with sorted object keys. */
function stableKey(v: unknown): string {
  return JSON.stringify(v, (_k, val: unknown) =>
    isObj(val) ? Object.fromEntries(Object.entries(val).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : val,
  );
}

/** Config as given, or an empty (invalid, reported as such) one when it isn't an object. */
function asConfig(v: unknown): McpServerConfig {
  return (isObj(v) ? v : {}) as McpServerConfig;
}

function transportOf(cfg: McpServerConfig): Kind {
  const t = (cfg as { type?: unknown }).type;
  if (t === 'sse') return 'sse';
  if (t === 'http' || t === 'streamable-http' || t === 'streamableHttp') return 'http';
  // Lenient: a bare { url } is a remote server.
  if (t === undefined && typeof (cfg as { url?: unknown }).url === 'string' && !(cfg as { command?: unknown }).command) return 'http';
  return 'stdio';
}

function isLoopback(host: string): boolean {
  return host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || host === '::1' || /^127\./.test(host);
}

function isAuthError(err: unknown): boolean {
  if (err instanceof ConnectError) return err.needsAuth;
  const code = isObj(err) || err instanceof Error ? (err as { code?: unknown }).code : undefined;
  return code === 401 || /\bHTTP 401\b/.test(errText(err));
}

/** Streamable HTTP answered 4xx: likely an old SSE-only server (spec'd backwards-compatibility probe). */
function shouldTrySse(err: unknown): boolean {
  if (!(err instanceof StreamableHTTPError)) return false;
  const code = err.code ?? 0;
  return (code >= 400 && code < 500 && code !== 401) || code === -1;
}

/** 404 on a request with a session: the server dropped the session, so the request was never processed. */
function isSessionGone(err: unknown): boolean {
  if (err instanceof StreamableHTTPError) return err.code === 404;
  return err instanceof Error && /\(HTTP 404\)/.test(err.message);
}

function isConnectionError(err: unknown): boolean {
  if (err instanceof McpError) return err.code === ErrorCode.ConnectionClosed;
  if (err instanceof StreamableHTTPError || err instanceof SseError || err instanceof TypeError) return true;
  const code = err instanceof Error ? (err as NodeJS.ErrnoException).code : undefined;
  if (typeof code === 'string' && /^(E[A-Z]+|UND_ERR)/.test(code)) return true;
  return /not connected|fetch failed|socket|ECONN|EPIPE|Error POSTing/i.test(errText(err));
}

// ---- Content conversion -------------------------------------------------------------------------------------------

function sizeOf(b64: string): string {
  const bytes = Math.floor((b64.length * 3) / 4);
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function sniffImage(b64: string): string | undefined {
  const h = Buffer.from(b64.slice(0, 24), 'base64');
  if (h.length >= 4 && h[0] === 0x89 && h[1] === 0x50 && h[2] === 0x4e && h[3] === 0x47) return 'image/png';
  if (h.length >= 3 && h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff) return 'image/jpeg';
  if (h.subarray(0, 4).toString('latin1') === 'GIF8') return 'image/gif';
  if (h.subarray(0, 4).toString('latin1') === 'RIFF' && h.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return undefined;
}

/**
 * Base64 image → ImagePart. Tolerates data: URLs and line-wrapped base64, and trusts the bytes over the declared type
 * (model APIs reject an image whose bytes don't match its media type).
 */
function toImage(data: unknown, mime: unknown): ImagePart | undefined {
  if (typeof data !== 'string' || !data) return undefined;
  let b64 = data;
  let declared = typeof mime === 'string' ? mime.split(';')[0]!.trim().toLowerCase() : '';
  const m = /^data:([^;,]*)(?:;[^,]*)?,/.exec(b64.slice(0, 200));
  if (m) {
    if (!declared && m[1]) declared = m[1].toLowerCase();
    b64 = b64.slice(m[0].length);
  }
  if (/\s/.test(b64)) b64 = b64.replace(/\s+/g, '');
  if (!b64) return undefined;
  if (declared === 'image/jpg') declared = 'image/jpeg';
  return { type: 'image', mediaType: sniffImage(b64) ?? (declared || 'image/png'), data: b64 };
}

function isImageMime(mime: unknown): boolean {
  return typeof mime === 'string' && mime.toLowerCase().startsWith('image/');
}

function convertBlock(b: unknown): Array<TextPart | ImagePart> {
  if (!isObj(b)) return [];
  const mime = typeof b.mimeType === 'string' ? b.mimeType : '';
  switch (b.type) {
    case 'text':
      return typeof b.text === 'string' && b.text ? [textPart(b.text)] : [];
    case 'image': {
      const img = toImage(b.data, b.mimeType);
      return [img ?? textPart('[image omitted: empty or invalid data]')];
    }
    case 'audio': {
      const size = typeof b.data === 'string' ? `, ${sizeOf(b.data)}` : '';
      return [textPart(`[audio omitted (${mime || 'unknown type'}${size}): audio output is not supported]`)];
    }
    case 'resource': {
      const r = isObj(b.resource) ? b.resource : {};
      const uri = typeof r.uri === 'string' ? r.uri : '';
      const rmime = typeof r.mimeType === 'string' ? r.mimeType : '';
      if (typeof r.text === 'string') return [textPart(r.text)];
      if (typeof r.blob === 'string') {
        const img = isImageMime(rmime) ? toImage(r.blob, rmime) : undefined;
        if (img) return [img];
        return [textPart(`[binary resource ${uri || '(no uri)'} omitted (${rmime || 'unknown type'}, ${sizeOf(r.blob)})]`)];
      }
      return [textPart(`[resource ${uri || '(no uri)'}]`)];
    }
    case 'resource_link': {
      const name = typeof b.name === 'string' && b.name ? b.name : 'resource';
      const uri = typeof b.uri === 'string' ? b.uri : '';
      const desc = typeof b.description === 'string' && b.description ? ` — ${b.description}` : '';
      return [textPart(`[resource link] ${name}: ${uri}${desc}`)];
    }
    default:
      return [textPart(`[unsupported content type: ${String(b.type)}]`)];
  }
}

function toCallResult(res: Result): McpCallResult {
  const content: Array<TextPart | ImagePart> = [];
  for (const b of Array.isArray(res.content) ? res.content : []) content.push(...convertBlock(b));
  if (!content.length) {
    if (isObj(res.structuredContent)) content.push(textPart(JSON.stringify(res.structuredContent, null, 2)));
    // Protocol 2024-10-07 servers answer { toolResult }.
    else if (res.toolResult !== undefined) content.push(textPart(typeof res.toolResult === 'string' ? res.toolResult : JSON.stringify(res.toolResult, null, 2)));
  }
  const isError = res.isError === true;
  if (!content.length) content.push(textPart(isError ? 'The tool reported an error without details.' : '(no output)'));
  return { content, isError };
}

// ---- Logs ---------------------------------------------------------------------------------------------------------

/**
 * Append-only per-server log: stderr of stdio servers plus connection events. Rotated to `.1` past 5 MB, also while
 * writing (a chatty server must not fill the disk during a long session). Write errors are ignored.
 */
class ServerLog {
  readonly path: string;
  private stream?: WriteStream;
  private size = 0;

  constructor(server: string) {
    this.path = join(paths.logs, `mcp-${server.replace(/[^A-Za-z0-9_.-]/g, '_')}.log`);
  }

  open(): void {
    if (this.stream) return;
    try {
      mkdirSync(paths.logs, { recursive: true });
      try {
        this.size = statSync(this.path).size;
      } catch {
        this.size = 0;
      }
      if (this.size > LOG_ROTATE_BYTES) this.rotate();
      const s = createWriteStream(this.path, { flags: 'a', mode: 0o600 });
      s.on('error', () => {
        if (this.stream === s) this.stream = undefined;
      });
      this.stream = s;
    } catch {
      this.stream = undefined;
    }
  }

  write(data: string | Buffer): void {
    if (!this.stream) return;
    this.stream.write(data);
    this.size += typeof data === 'string' ? Buffer.byteLength(data) : data.length;
    if (this.size > LOG_ROTATE_BYTES) {
      // Rename before reopening: the on-disk size lags behind the stream's buffer.
      this.close();
      this.rotate();
      this.open();
    }
  }

  line(text: string): void {
    this.write(`[${new Date().toISOString()}] ${text}\n`);
  }

  close(): void {
    this.stream?.end();
    this.stream = undefined;
  }

  private rotate(): void {
    // An open stream keeps writing to the renamed file (same inode) until it is flushed and closed.
    try {
      renameSync(this.path, `${this.path}.1`);
    } catch { /* e.g. Windows with the file open elsewhere: keep appending */ }
    this.size = 0;
  }
}

// ---- stdio transports ---------------------------------------------------------------------------------------------

interface ExitInfo {
  code: number | null;
  signal: NodeJS.Signals | null;
}

/** What the manager needs from a stdio transport beyond the MCP Transport interface. */
interface StdioProcess extends Transport {
  readonly stderrTail: string;
  readonly exit?: ExitInfo;
}

interface SpawnParams {
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd: string;
  log: ServerLog;
}

function describeExit(exit: ExitInfo): string {
  return exit.signal ? `killed by ${exit.signal}` : `exit code ${exit.code}`;
}

/** Node reports a failed spawn (ENOENT, EACCES) as a 'close' with a negative errno. */
function spawnFailed(exit: ExitInfo): boolean {
  return exit.code !== null && exit.code < 0;
}

const liveGroups = new Set<number>();
let exitHookInstalled = false;

const isWindows = process.platform === 'win32';

function signalGroup(pgid: number, sig: NodeJS.Signals): void {
  // Windows has no groups and no signals: the server and everything it started, at once.
  if (isWindows) return killTreeWindows(pgid);
  try {
    process.kill(-pgid, sig);
  } catch { /* already gone */ }
}

function groupAlive(pgid: number): boolean {
  try {
    process.kill(isWindows ? pgid : -pgid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function trackGroup(pgid: number): void {
  liveGroups.add(pgid);
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  // Last resort when the app exits without close(): don't leave server process groups running.
  process.once('exit', () => {
    if (isWindows) {
      // Only the servers themselves die with this process (Node's job object lets their children break away), so the
      // trees go now, at once, while the servers are still there to find them by: npx.cmd → cmd → node → server.
      if (liveGroups.size) {
        const pids = [...liveGroups].flatMap((g) => ['/PID', String(g)]);
        try {
          spawnSync('taskkill', [...pids, '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 5000 });
        } catch { /* ignore */ }
      }
      return;
    }
    for (const g of liveGroups) signalGroup(g, 'SIGTERM');
  });
}

async function waitFor(cond: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() >= end) return false;
    await sleep(25);
  }
  return true;
}

/**
 * stdio transport. Unlike the SDK's, it starts the server as the leader of a new process group (so close() can
 * signal the whole tree, e.g. npm → sh → node for `npx -y`), inherits the full environment, writes stderr to the
 * server log, and splits stdout into lines in linear time (multi-MB screenshots arrive as one line).
 * Windows: a .cmd (npx…) runs through cmd.exe, the server gets a hidden console of its own, and the tree is stopped
 * with taskkill /T; what a crashed server left running is found in the process table.
 */
class ProcessTransport implements StdioProcess {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  exit?: ExitInfo;
  stderrTail = '';
  private child?: ChildProcess;
  private pgid?: number;
  private partial: Buffer[] = [];
  private partialBytes = 0;
  private closeEmitted = false;
  private stopping?: Promise<void>;
  private started = 0;

  constructor(private readonly params: SpawnParams) {}

  start(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let child: ChildProcess;
      try {
        this.started = Date.now();
        if (isWindows) {
          const cmd = windowsCommand(this.params.command, this.params.args, this.params.env, this.params.cwd);
          if (!cmd) {
            reject(Object.assign(new Error(`spawn ${this.params.command} ENOENT`), { code: 'ENOENT' }));
            return;
          }
          child = spawn(cmd.file, cmd.args, {
            cwd: this.params.cwd,
            env: this.params.env,
            stdio: ['pipe', 'pipe', 'pipe'],
            // A hidden console of its own: nothing the server runs can draw over the TUI or pop up a window.
            windowsHide: true,
            windowsVerbatimArguments: cmd.verbatim,
          });
        } else {
          child = spawn(this.params.command, this.params.args, {
            cwd: this.params.cwd,
            env: this.params.env,
            stdio: ['pipe', 'pipe', 'pipe'],
            // New session + process group: close() signals the whole tree, and the server gets no controlling
            // terminal it could write to behind the TUI's back.
            detached: true,
          });
        }
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      this.child = child;
      child.on('error', (err) => {
        reject(err);
        this.onerror?.(err);
      });
      child.once('spawn', () => {
        if (child.pid) {
          this.pgid = child.pid;
          trackGroup(child.pid);
          // Windows: a pid is soon used again, and the exit hook kills by pid; what the server left behind is found
          // by stop() (reapTreeWindows), which keeps the pid it started with.
          const pid = child.pid;
          if (isWindows) child.once('exit', () => liveGroups.delete(pid));
        }
        resolve();
      });
      child.once('close', (code, signal) => {
        this.exit = { code, signal };
        this.child = undefined;
        if (!spawnFailed(this.exit)) this.params.log.line(`process exited (${describeExit(this.exit)})`);
        this.emitClose();
      });
      child.stdin?.on('error', (err) => this.onerror?.(err));
      child.stdout?.on('data', (chunk: Buffer) => this.onStdout(chunk));
      child.stdout?.on('error', (err) => this.onerror?.(err));
      child.stderr?.on('data', (chunk: Buffer) => this.onStderr(chunk));
      child.stderr?.on('error', () => { /* ignore */ });
    });
  }

  send(message: JSONRPCMessage): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const stdin = this.child?.stdin;
      if (!stdin || !stdin.writable) {
        reject(new Error('Not connected'));
        return;
      }
      stdin.write(serializeMessage(message), (err) => (err ? reject(err) : resolve()));
    });
  }

  close(): Promise<void> {
    this.stopping ??= this.stop();
    return this.stopping;
  }

  private async stop(): Promise<void> {
    const child = this.child;
    const pgid = this.pgid;
    try {
      child?.stdin?.end();
    } catch { /* ignore */ }
    if (pgid !== undefined && isWindows) {
      // EOF first, then taskkill /T while the server still runs; and what it started and left behind (a server that
      // crashed, a wrapper that exited) is found by its parent ids.
      // The process object, not the pid: a pid is soon used again on Windows.
      const gone = () => !child || child.exitCode !== null || child.signalCode !== null;
      if (!(await waitFor(gone, 300))) {
        killTreeWindows(pgid);
        await waitFor(gone, 2000);
      }
      await reapTreeWindows(pgid, this.started - 1000).catch(() => undefined);
      liveGroups.delete(pgid);
    } else if (pgid !== undefined) {
      // EOF first (well-behaved servers exit on it), then SIGTERM, then SIGKILL; always to the whole group, since a
      // wrapper like npx may be gone while the real server lingers.
      const gone = () => !groupAlive(pgid);
      if (!(await waitFor(gone, 300))) {
        signalGroup(pgid, 'SIGTERM');
        if (!(await waitFor(gone, 2000))) {
          signalGroup(pgid, 'SIGKILL');
          await waitFor(gone, 1000);
        }
      }
      liveGroups.delete(pgid);
    }
    if (child && !this.closeEmitted) {
      // 'close' waits for the pipes; a stray process outside the group may still hold them.
      if (!(await waitFor(() => this.closeEmitted, 500))) {
        child.stdout?.destroy();
        child.stderr?.destroy();
      }
    }
    this.emitClose();
  }

  private emitClose(): void {
    if (this.closeEmitted) return;
    this.closeEmitted = true;
    try {
      this.onclose?.();
    } catch (err) {
      this.params.log.line(`onclose handler failed: ${errText(err)}`);
    }
  }

  private onStdout(chunk: Buffer): void {
    let start = 0;
    for (;;) {
      const nl = chunk.indexOf(10, start);
      if (nl === -1) break;
      const piece = chunk.subarray(start, nl);
      const line = this.partial.length ? Buffer.concat([...this.partial, piece]) : piece;
      this.partial = [];
      this.partialBytes = 0;
      start = nl + 1;
      this.onLine(line.toString('utf8'));
    }
    if (start >= chunk.length) return;
    this.partial.push(chunk.subarray(start));
    this.partialBytes += chunk.length - start;
    if (this.partialBytes > MAX_LINE_BYTES) {
      this.partial = [];
      this.partialBytes = 0;
      this.onerror?.(new Error(`server sent a message larger than ${MAX_LINE_BYTES / 1024 / 1024} MB`));
      void this.close();
    }
  }

  private onLine(raw: string): void {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (!line.trim()) return;
    let message: JSONRPCMessage;
    try {
      message = deserializeMessage(line);
    } catch {
      // Servers that log to stdout: keep the line for debugging instead of dropping the connection.
      this.params.log.line(`ignored non-JSON-RPC stdout line: ${line.slice(0, 500)}`);
      return;
    }
    // A throwing handler inside a stream 'data' event would be an uncaught exception.
    try {
      this.onmessage?.(message);
    } catch (err) {
      this.onerror?.(err instanceof Error ? err : new Error(String(err)));
    }
  }

  private onStderr(chunk: Buffer): void {
    this.params.log.write(chunk);
    this.stderrTail = (this.stderrTail + chunk.toString('utf8')).slice(-STDERR_TAIL_CHARS);
  }
}

// ---- Manager ------------------------------------------------------------------------------------------------------

interface Conn {
  client: Client;
  transport: Transport;
  kind: Kind;
  proc?: StdioProcess;
  /** We are closing it: its onclose is expected. */
  closing: boolean;
  tools: McpToolInfo[];
  refreshing?: Promise<void>;
  refreshAgain: boolean;
}

interface Entry {
  name: string;
  config: McpServerConfig;
  key: string;
  state: McpServerState;
  error?: string;
  transport: Kind;
  conn?: Conn;
  /** Bumped by every connect and shutdown, so superseded async work can tell it lost. */
  gen: number;
  pending?: Promise<void>;
  abort?: AbortController;
  /** Last known tools; listed while connected or while an automatic restart is pending. */
  tools: McpToolInfo[];
  serverInfo?: { name: string; version: string };
  instructions?: string;
  /** The live connection died on its own: keep the tools listed and restart once on the next call. */
  autoReconnect: boolean;
  lostReason?: string;
  log: ServerLog;
}

// Results are parsed leniently here, so skip building an Ajv instance per client.
const noValidation: jsonSchemaValidator = {
  getValidator<T>(): JsonSchemaValidator<T> {
    return (input: unknown) => ({ valid: true, data: input as T, errorMessage: undefined });
  },
};

/**
 * One request with its own AbortController. The SDK adds an 'abort' listener to the signal of every request and
 * never removes it, so passing a long-lived caller signal (one agent turn, many calls) would pile up listeners and
 * trigger Node's MaxListenersExceededWarning, which prints over the TUI.
 */
async function sdkRequest(conn: Conn, method: string, params: Record<string, unknown> | undefined, timeout: number, signal?: AbortSignal): Promise<Result> {
  if (signal?.aborted) throw abortError(signal);
  const ac = new AbortController();
  const onAbort = () => ac.abort(signal?.reason);
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    return await conn.client.request(params ? { method, params } : { method }, ResultSchema, { signal: ac.signal, timeout });
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

export class McpManager {
  private readonly entries = new Map<string, Entry>();
  private readonly names = new ToolNameRegistry();
  private readonly cwd: string;
  private readonly onChange?: () => void;
  private readonly clientInfo: { name: string; version: string };
  private closed = false;
  private closing?: Promise<void>;

  constructor(servers: Record<string, McpServerConfig>, opts: { cwd: string; onChange?: () => void; clientName?: string; clientVersion?: string }) {
    this.cwd = opts.cwd;
    this.onChange = opts.onChange;
    this.clientInfo = { name: opts.clientName ?? 'coding', version: opts.clientVersion ?? '0.0.0' };
    for (const [name, config] of Object.entries(isObj(servers) ? servers : {})) this.entries.set(name, this.newEntry(name, asConfig(config)));
  }

  /**
   * Connect every enabled server in parallel. Resolves once all have settled or after `timeoutMs` (default 15 s);
   * servers still connecting carry on in the background and call onChange when they are ready.
   */
  async start(opts: { timeoutMs?: number } = {}): Promise<void> {
    if (this.closed) return;
    const attempts = [...this.entries.values()].filter((e) => !e.config.disabled && e.gen === 0).map((e) => this.connect(e));
    if (!attempts.length) return;
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<void>((r) => {
      timer = setTimeout(r, opts.timeoutMs ?? START_TIMEOUT_MS);
    });
    await Promise.race([Promise.allSettled(attempts), limit]);
    clearTimeout(timer);
  }

  status(): McpServerStatus[] {
    return this.sorted().map((e) => ({
      name: e.name,
      state: e.state,
      ...(e.error ? { error: e.error } : {}),
      toolCount: this.exposed(e) ? e.tools.length : 0,
      transport: e.transport,
      ...(e.serverInfo ? { serverInfo: e.serverInfo } : {}),
      ...(e.instructions ? { instructions: e.instructions } : {}),
    }));
  }

  /** Tools of connected servers (and of crashed ones awaiting their automatic restart), by server name then server order. */
  tools(): McpToolInfo[] {
    return this.sorted()
      .filter((e) => this.exposed(e))
      .flatMap((e) => e.tools);
  }

  hasTool(qualifiedName: string): boolean {
    const ref = this.names.lookup(qualifiedName);
    const e = ref ? this.entries.get(ref.server) : undefined;
    return !!e && this.exposed(e) && e.tools.some((t) => t.qualifiedName === qualifiedName);
  }

  /** Never throws for tool or server failures (isError: true with a message); throws only when `signal` aborts. */
  async callTool(qualifiedName: string, args: Record<string, unknown>, opts: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<McpCallResult> {
    const { signal } = opts;
    if (signal?.aborted) throw abortError(signal);
    const ref = this.names.lookup(qualifiedName);
    const e = ref ? this.entries.get(ref.server) : undefined;
    if (!ref || !e) return errorResult(`Unknown MCP tool: ${qualifiedName}`);
    if (this.closed) return errorResult('MCP servers have been shut down.');
    if (e.config.disabled) return errorResult(`MCP server '${e.name}' is disabled.`);
    let note: string | undefined;
    if (!e.conn || e.state !== 'connected') {
      if (e.pending) {
        await raceAbort(e.pending, signal);
      } else if (e.autoReconnect) {
        const reason = e.lostReason ?? 'connection closed';
        const stdio = e.transport === 'stdio';
        e.log.line(`${stdio ? 'restarting' : 'reconnecting'} for a call to ${ref.tool}`);
        await raceAbort(this.connect(e), signal);
        if (e.conn && e.state === 'connected') {
          note = stdio
            ? `[MCP server '${e.name}' was restarted automatically after it stopped: ${reason}. State from before the restart is gone.]`
            : `[MCP server '${e.name}' was reconnected automatically after it became unreachable: ${reason}. Session state from before may be gone.]`;
        } else {
          return errorResult(`MCP server '${e.name}' ${stdio ? 'stopped and an automatic restart' : 'became unreachable and an automatic reconnect'} failed: ${e.error ?? 'unknown error'}. The user can check it with /mcp.`);
        }
      }
    }
    const conn = e.conn;
    if (!conn || e.state !== 'connected') return errorResult(`MCP server '${e.name}' is not connected${e.error ? `: ${e.error}` : '.'}`);
    if (!conn.tools.some((t) => t.qualifiedName === qualifiedName)) return errorResult(`MCP server '${e.name}' no longer provides the tool '${ref.tool}'.`);
    const result = await this.invoke(e, conn, ref.tool, args, opts, false);
    if (note) result.content.unshift(textPart(note));
    return result;
  }

  /** Close and connect again; resolves when settled (the outcome is in status()). */
  async reconnect(name: string): Promise<void> {
    const e = this.entries.get(name);
    if (!e) throw new Error(`Unknown MCP server: ${name}`);
    if (this.closed || e.config.disabled) return;
    e.autoReconnect = false;
    await this.connect(e);
  }

  /** Apply a new server set: connect new servers, close removed ones, reconnect changed ones. Resolves when settled. */
  async setServers(servers: Record<string, McpServerConfig>): Promise<void> {
    if (this.closed) return;
    if (!isObj(servers)) servers = {};
    const work: Array<Promise<void>> = [];
    for (const [name, e] of [...this.entries]) {
      if (Object.prototype.hasOwnProperty.call(servers, name)) continue;
      this.entries.delete(name);
      work.push(this.shutdown(e, 'failed', 'removed'));
    }
    for (const [name, raw] of Object.entries(servers)) {
      const config = asConfig(raw);
      const e = this.entries.get(name);
      const key = stableKey(config);
      if (e && e.key === key) continue;
      if (!e) {
        const fresh = this.newEntry(name, config);
        this.entries.set(name, fresh);
        if (!config.disabled) work.push(this.connect(fresh));
        continue;
      }
      e.config = config;
      e.key = key;
      e.transport = transportOf(config);
      e.autoReconnect = false;
      work.push(config.disabled ? this.shutdown(e, 'disabled') : this.connect(e));
    }
    this.emit();
    await Promise.allSettled(work);
  }

  /** Server instructions from initialize, for the system prompt. */
  instructions(): Array<{ server: string; text: string }> {
    return this.sorted()
      .filter((e) => this.exposed(e) && e.instructions)
      .map((e) => ({ server: e.name, text: e.instructions! }));
  }

  /** Prompts of every connected server that offers them; a failing server is skipped (and logged). */
  async listPrompts(): Promise<McpPromptInfo[]> {
    const live = this.sorted().filter((e) => e.state === 'connected' && e.conn?.client.getServerCapabilities()?.prompts);
    const lists = await Promise.all(
      live.map(async (e) => {
        try {
          return await this.listServerPrompts(e, e.conn!);
        } catch (err) {
          e.log.line(`prompts/list failed: ${errText(err)}`);
          return [];
        }
      }),
    );
    return lists.flat();
  }

  /** Text of the prompt's messages, joined by blank lines. Throws if the server is unavailable or refuses. */
  async getPrompt(server: string, name: string, args: Record<string, string>): Promise<string> {
    const e = this.entries.get(server);
    if (!e) throw new Error(`Unknown MCP server: ${server}`);
    const conn = e.conn;
    if (!conn || e.state !== 'connected') throw new Error(`MCP server '${server}' is not connected${e.error ? `: ${e.error}` : ''}`);
    let res: Result;
    try {
      res = await sdkRequest(conn, 'prompts/get', { name, arguments: args ?? {} }, PROMPT_TIMEOUT_MS);
    } catch (err) {
      throw new Error(`MCP prompt '${name}' on server '${server}' failed: ${errText(err)}`);
    }
    const parts: string[] = [];
    for (const m of Array.isArray(res.messages) ? res.messages : []) {
      if (!isObj(m)) continue;
      for (const block of Array.isArray(m.content) ? m.content : [m.content]) {
        for (const p of convertBlock(block)) parts.push(p.type === 'text' ? p.text : `[image: ${p.mediaType}]`);
      }
    }
    return parts.join('\n\n');
  }

  /** Path of a server's log file (stderr and connection events). */
  logFile(name: string): string {
    return this.entries.get(name)?.log.path ?? new ServerLog(name).path;
  }

  /** Close every connection and kill every server process group. Idempotent. */
  close(): Promise<void> {
    if (!this.closing) {
      this.closed = true;
      this.closing = Promise.allSettled([...this.entries.values()].map((e) => this.shutdown(e, 'failed', 'closed'))).then(() => undefined);
    }
    return this.closing;
  }

  // ---- internals ----

  private newEntry(name: string, config: McpServerConfig): Entry {
    return {
      name,
      config,
      key: stableKey(config),
      state: config.disabled ? 'disabled' : 'connecting',
      transport: transportOf(config),
      gen: 0,
      tools: [],
      autoReconnect: false,
      log: new ServerLog(name),
    };
  }

  private sorted(): Entry[] {
    return [...this.entries.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  private exposed(e: Entry): boolean {
    return !this.closed && (e.state === 'connected' || e.autoReconnect);
  }

  private emit(): void {
    try {
      this.onChange?.();
    } catch { /* a listener's bug must not break MCP */ }
  }

  /** Start a fresh connection attempt, superseding any in flight. Never rejects: the outcome lands in the status. */
  private connect(e: Entry): Promise<void> {
    e.abort?.abort(new Error('superseded'));
    const gen = ++e.gen;
    const ac = new AbortController();
    e.abort = ac;
    const p: Promise<void> = this.runConnect(e, gen, ac).finally(() => {
      if (e.pending === p) {
        e.pending = undefined;
        e.abort = undefined;
      }
    });
    e.pending = p;
    return p;
  }

  private async runConnect(e: Entry, gen: number, ac: AbortController): Promise<void> {
    const stale = () => gen !== e.gen || this.closed;
    const old = e.conn;
    e.conn = undefined;
    e.state = 'connecting';
    e.error = undefined;
    e.transport = transportOf(e.config);
    this.emit();
    if (old) await this.closeConn(old);
    if (stale()) return;
    const timeoutMs = positive(e.config.timeoutMs) ?? (e.transport === 'stdio' ? STDIO_CONNECT_TIMEOUT_MS : HTTP_CONNECT_TIMEOUT_MS);
    const timer = setTimeout(() => ac.abort(new ConnectTimeout(timeoutMs)), timeoutMs);
    e.log.open();
    try {
      const conn = await this.open(e, ac.signal, timeoutMs);
      if (stale()) {
        await this.closeConn(conn);
        return;
      }
      const info = conn.client.getServerVersion();
      e.conn = conn;
      e.transport = conn.kind;
      e.tools = conn.tools;
      e.serverInfo = info ? { name: info.name, version: info.version } : undefined;
      e.instructions = conn.client.getInstructions()?.trim() || undefined;
      e.state = 'connected';
      e.autoReconnect = false;
      e.lostReason = undefined;
      e.log.line(`connected via ${conn.kind}${info ? ` to ${info.name} ${info.version}` : ''}: ${conn.tools.length} tool(s)`);
    } catch (err) {
      if (stale()) return;
      e.state = isAuthError(err) ? 'needs-auth' : 'failed';
      e.error = err instanceof ConnectError ? err.message : capitalize(errText(err));
      e.autoReconnect = false;
      e.log.line(`connection failed: ${e.error}`);
    } finally {
      clearTimeout(timer);
    }
    this.emit();
  }

  private open(e: Entry, signal: AbortSignal, timeoutMs: number): Promise<Conn> {
    const type = (e.config as { type?: unknown }).type;
    if (type !== undefined && !['stdio', 'http', 'sse', 'streamable-http', 'streamableHttp'].includes(String(type))) {
      return Promise.reject(new ConnectError(`Unsupported transport type '${String(type)}' (use stdio, http or sse)`));
    }
    return e.transport === 'stdio' ? this.openStdio(e, e.config as StdioConfig, signal, timeoutMs) : this.openRemote(e, e.config as RemoteConfig, signal, timeoutMs);
  }

  private async openStdio(e: Entry, cfg: StdioConfig, signal: AbortSignal, timeoutMs: number): Promise<Conn> {
    if (typeof cfg.command !== 'string' || !cfg.command.trim()) throw new ConnectError('Invalid config: "command" is required for stdio servers');
    const command = expandHome(expandVars(cfg.command.trim()));
    const args = (Array.isArray(cfg.args) ? cfg.args : []).map((a) => expandVars(String(a)));
    const cwd = cfg.cwd ? resolvePath(this.cwd, expandHome(expandVars(cfg.cwd))) : this.cwd;
    if (!existsSync(cwd)) throw new ConnectError(`Working directory does not exist: ${cwd}`);
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
    Object.assign(env, resolveMap(cfg.env));
    e.log.line(`starting: ${[command, ...args].join(' ')} (cwd: ${cwd})`);
    const params: SpawnParams = { command, args, env, cwd, log: e.log };
    const proc: StdioProcess = new ProcessTransport(params);
    try {
      return await this.handshake(e, 'stdio', proc, signal, timeoutMs);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      const timedOut = signal.reason instanceof ConnectTimeout;
      let text: string;
      if (timedOut) text = `Timed out after ${fmtMs(timeoutMs)} waiting for the server to start`;
      else if (code === 'ENOENT') text = `Command not found: ${command}`;
      else if (code === 'EACCES') text = `Permission denied running ${command}`;
      else if (proc.exit && !spawnFailed(proc.exit)) text = `Server exited during startup (${describeExit(proc.exit)})`;
      else text = capitalize(errText(err));
      const tail = tailLines(proc.stderrTail);
      throw new ConnectError(`${text}${tail ? `\n${tail}` : ''}\n(log: ${e.log.path})`);
    }
  }

  private async openRemote(e: Entry, cfg: RemoteConfig, signal: AbortSignal, timeoutMs: number): Promise<Conn> {
    if (typeof cfg.url !== 'string' || !cfg.url.trim()) throw new ConnectError('Invalid config: "url" is required for http/sse servers');
    let url: URL;
    try {
      url = new URL(expandVars(cfg.url.trim()));
    } catch {
      throw new ConnectError(`Invalid URL: ${cfg.url}`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new ConnectError(`Unsupported URL scheme ${url.protocol} (use http:// or https://)`);
    const headers = resolveMap(cfg.headers);
    // A local server is never reached through a remote proxy.
    const fetchFn = makeFetch(isLoopback(url.hostname) ? getDispatcher('direct') : getDispatcher(undefined, getGlobalProxy()));
    const attempt = (kind: 'http' | 'sse'): Promise<Conn> => {
      const transport =
        kind === 'http'
          ? new StreamableHTTPClientTransport(url, { fetch: fetchFn, requestInit: { headers } })
          : new SSEClientTransport(url, { fetch: fetchFn, requestInit: { headers } });
      e.log.line(`connecting to ${url.origin}${url.pathname} (${kind === 'http' ? 'Streamable HTTP' : 'SSE'})`);
      return this.handshake(e, kind, transport, signal, timeoutMs);
    };
    const failure = (err: unknown): ConnectError => {
      if (isAuthError(err)) return new ConnectError(NEEDS_AUTH, true);
      if (signal.reason instanceof ConnectTimeout) return new ConnectError(`Timed out after ${fmtMs(timeoutMs)} connecting to ${url.origin}`);
      return new ConnectError(capitalize(errText(err)));
    };
    if (e.transport === 'sse') {
      try {
        return await attempt('sse');
      } catch (err) {
        throw failure(err);
      }
    }
    try {
      return await attempt('http');
    } catch (err) {
      if (signal.aborted || !shouldTrySse(err)) throw failure(err);
      e.log.line(`Streamable HTTP failed (${errText(err)}); falling back to SSE`);
      try {
        return await attempt('sse');
      } catch (err2) {
        if (isAuthError(err2) || signal.aborted) throw failure(err2);
        throw new ConnectError(`Streamable HTTP: ${errText(err)}; SSE fallback: ${errText(err2)}`);
      }
    }
  }

  /** initialize + first tools/list on a fresh transport; on any failure the transport is closed. */
  private async handshake(e: Entry, kind: Kind, transport: Transport, signal: AbortSignal, timeoutMs: number): Promise<Conn> {
    const client = new Client(this.clientInfo, { capabilities: {}, jsonSchemaValidator: noValidation });
    const conn: Conn = { client, transport, kind, closing: false, tools: [], refreshAgain: false };
    if (kind === 'stdio') conn.proc = transport as StdioProcess;
    client.onerror = (err) => e.log.line(`${kind} transport error: ${errText(err)}`);
    client.onclose = () => this.onConnClosed(e, conn);
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => this.onToolsChanged(e, conn));
    client.setNotificationHandler(LoggingMessageNotificationSchema, (n) => {
      const { level, logger, data } = n.params;
      e.log.line(`[${level}]${logger ? ` ${logger}` : ''} ${typeof data === 'string' ? data : JSON.stringify(data)}`);
    });
    try {
      await raceAbort(client.connect(transport, { timeout: timeoutMs }), signal);
      try {
        await raceAbort(this.refreshTools(e, conn), signal);
      } catch (err) {
        // A server without the tools capability may not implement tools/list at all.
        if (client.getServerCapabilities()?.tools || signal.aborted) throw err;
        e.log.line(`tools/list failed (server has no tools capability): ${errText(err)}`);
      }
      return conn;
    } catch (err) {
      await this.closeConn(conn);
      throw err;
    }
  }

  private async closeConn(conn: Conn): Promise<void> {
    conn.closing = true;
    const t = conn.transport;
    // Polite session teardown (HTTP DELETE); never worth waiting long for.
    if (t instanceof StreamableHTTPClientTransport && t.sessionId) await withTimeout(t.terminateSession().catch(() => undefined), 500);
    await conn.client.close().catch(() => undefined);
    // Also reaps what is left of a process group whose leader already exited.
    if (conn.proc) await conn.proc.close().catch(() => undefined);
  }

  /** Close an entry for good (removed, disabled, or manager closing). Waits for in-flight attempts to clean up. */
  private async shutdown(e: Entry, state: McpServerState, error?: string): Promise<void> {
    e.gen++;
    e.abort?.abort(new Error(error ?? 'closed'));
    const conn = e.conn;
    const pending = e.pending;
    e.conn = undefined;
    e.autoReconnect = false;
    e.state = state;
    e.error = error;
    if (state === 'disabled') e.tools = [];
    await Promise.allSettled([conn ? this.closeConn(conn) : undefined, pending]);
    e.log.close();
    if (state === 'disabled' && !this.closed) this.emit();
  }

  private onConnClosed(e: Entry, conn: Conn): void {
    if (conn.closing || e.conn !== conn) return;
    const exit = conn.proc?.exit;
    let reason = 'connection closed';
    if (exit) {
      const tail = tailLines(conn.proc?.stderrTail ?? '', 3, 400).replace(/\n/g, ' | ');
      reason = `server process ${exit.signal ? `was killed by ${exit.signal}` : `exited with code ${exit.code}`}${tail ? ` (stderr: ${tail})` : ''}`;
    }
    this.markLost(e, conn, reason);
  }

  /** A live connection died on its own: keep its tools listed and restart it on the next call to one of them. */
  private markLost(e: Entry, conn: Conn, reason: string): void {
    if (e.conn !== conn) return;
    e.conn = undefined;
    e.state = 'failed';
    e.lostReason = reason;
    e.error = `${capitalize(reason)}. It will be ${e.transport === 'stdio' ? 'restarted' : 'reconnected'} on the next tool call.`;
    e.autoReconnect = true;
    e.log.line(`connection lost: ${reason}`);
    void this.closeConn(conn);
    this.emit();
  }

  private markNeedsAuth(e: Entry, conn: Conn): void {
    if (e.conn !== conn) return;
    e.conn = undefined;
    e.state = 'needs-auth';
    e.error = NEEDS_AUTH;
    e.autoReconnect = false;
    e.log.line('server answered 401; needs authentication');
    void this.closeConn(conn);
    this.emit();
  }

  /** Reconnect once for everyone who saw `conn` fail: later callers join the attempt instead of superseding it. */
  private replaceConn(e: Entry, conn: Conn): Promise<void> {
    if (e.pending) return e.pending;
    if (e.conn && e.conn !== conn && e.state === 'connected') return Promise.resolve();
    return this.connect(e);
  }

  private async invoke(e: Entry, conn: Conn, tool: string, args: Record<string, unknown>, opts: { signal?: AbortSignal; timeoutMs?: number }, retried: boolean): Promise<McpCallResult> {
    const timeoutMs = positive(opts.timeoutMs) ?? CALL_TIMEOUT_MS;
    try {
      const res = await sdkRequest(conn, 'tools/call', { name: tool, arguments: isObj(args) ? args : {} }, timeoutMs, opts.signal);
      return toCallResult(res);
    } catch (err) {
      if (opts.signal?.aborted) throw abortError(opts.signal);
      if (err instanceof McpError && err.code === ErrorCode.RequestTimeout) {
        return errorResult(`MCP tool '${tool}' on server '${e.name}' timed out after ${fmtMs(timeoutMs)}.`);
      }
      if (err instanceof McpError && err.code !== ErrorCode.ConnectionClosed) {
        const kind = RPC_ERRORS[err.code];
        return errorResult(`MCP server '${e.name}' rejected the call to '${tool}'${kind ? ` (${kind})` : ''}: ${errText(err)}`);
      }
      if (isAuthError(err)) {
        this.markNeedsAuth(e, conn);
        return errorResult(`MCP server '${e.name}': ${NEEDS_AUTH}`);
      }
      if (isSessionGone(err) && !retried) {
        e.log.line('session no longer exists on the server; reconnecting and retrying the call');
        await raceAbort(this.replaceConn(e, conn), opts.signal);
        if (e.conn && e.state === 'connected') return this.invoke(e, e.conn, tool, args, opts, true);
        return errorResult(`MCP server '${e.name}' dropped the session and reconnecting failed: ${e.error ?? 'unknown error'}`);
      }
      if (isConnectionError(err)) {
        // For stdio, onConnClosed has usually marked the server already (onclose runs before pending calls reject).
        this.markLost(e, conn, `connection failed (${errText(err)})`);
        const why = e.lostReason ?? errText(err);
        return errorResult(
          e.transport === 'stdio'
            ? `MCP server '${e.name}' stopped during the call: ${why}. It will be restarted automatically on the next call to one of its tools.`
            : `MCP server '${e.name}' became unreachable: ${why}. It will be reconnected automatically on the next call to one of its tools.`,
        );
      }
      return errorResult(`MCP tool '${tool}' on server '${e.name}' failed: ${errText(err)}`);
    }
  }

  // Serialized per connection; a list_changed that arrives mid-refresh triggers one more pass.
  private refreshTools(e: Entry, conn: Conn): Promise<void> {
    if (conn.refreshing) {
      conn.refreshAgain = true;
      return conn.refreshing;
    }
    const run = async (): Promise<void> => {
      do {
        conn.refreshAgain = false;
        conn.tools = this.buildTools(e.name, await this.listAllTools(conn));
        if (e.conn === conn) e.tools = conn.tools;
      } while (conn.refreshAgain && !conn.closing);
    };
    const p = run().finally(() => {
      conn.refreshing = undefined;
    });
    conn.refreshing = p;
    return p;
  }

  private onToolsChanged(e: Entry, conn: Conn): void {
    if (conn.closing) return;
    if (conn.refreshing) {
      conn.refreshAgain = true;
      return;
    }
    // During the handshake the initial listing picks the change up.
    if (e.conn !== conn) return;
    this.refreshTools(e, conn).then(
      () => {
        if (e.conn !== conn) return;
        e.log.line(`tool list changed: ${conn.tools.length} tool(s)`);
        this.emit();
      },
      (err: unknown) => e.log.line(`tools/list after list_changed failed: ${errText(err)}`),
    );
  }

  private async listAllTools(conn: Conn): Promise<unknown[]> {
    const tools: unknown[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const res = await sdkRequest(conn, 'tools/list', cursor ? { cursor } : undefined, LIST_TIMEOUT_MS);
      if (Array.isArray(res.tools)) tools.push(...res.tools);
      const next = res.nextCursor;
      // A repeated cursor would loop forever.
      if (typeof next !== 'string' || !next || seen.has(next)) break;
      seen.add(next);
      cursor = next;
    }
    return tools;
  }

  private buildTools(server: string, raw: unknown[]): McpToolInfo[] {
    const out: McpToolInfo[] = [];
    const seen = new Set<string>();
    for (const t of raw) {
      if (!isObj(t) || typeof t.name !== 'string' || !t.name || seen.has(t.name)) continue;
      seen.add(t.name);
      const ann = isObj(t.annotations) ? t.annotations : {};
      const title = typeof t.title === 'string' ? t.title : typeof ann.title === 'string' ? ann.title : '';
      const desc = typeof t.description === 'string' && t.description.trim() ? t.description : title;
      const { schema, description } = normalizeInputSchema(t.inputSchema, desc);
      const readOnly = ann.readOnlyHint === true;
      out.push({
        server,
        name: t.name,
        qualifiedName: this.names.assign(server, t.name),
        description,
        inputSchema: schema,
        readOnly,
        destructive: !readOnly && ann.destructiveHint === true,
      });
    }
    return out;
  }

  private async listServerPrompts(e: Entry, conn: Conn): Promise<McpPromptInfo[]> {
    const out: McpPromptInfo[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const res = await sdkRequest(conn, 'prompts/list', cursor ? { cursor } : undefined, LIST_TIMEOUT_MS);
      for (const p of Array.isArray(res.prompts) ? res.prompts : []) {
        if (!isObj(p) || typeof p.name !== 'string') continue;
        const info: McpPromptInfo = { server: e.name, name: p.name };
        if (typeof p.description === 'string') info.description = p.description;
        if (Array.isArray(p.arguments)) {
          info.arguments = p.arguments.filter(isObj).flatMap((a) => {
            if (typeof a.name !== 'string') return [];
            const arg: { name: string; required?: boolean; description?: string } = { name: a.name };
            if (typeof a.required === 'boolean') arg.required = a.required;
            if (typeof a.description === 'string') arg.description = a.description;
            return [arg];
          });
        }
        out.push(info);
      }
      const next = res.nextCursor;
      if (typeof next !== 'string' || !next || seen.has(next)) break;
      seen.add(next);
      cursor = next;
    }
    return out;
  }
}
