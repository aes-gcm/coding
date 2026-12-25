// Live sessions and messaging between them, with plain files:
//   live/<sessionId>.json          who is running (rewritten atomically as a heartbeat)
//   peers/<peerId>.json            agents outside coding (Claude Code, …) that use the `coding` command
//                                  to talk to sessions; rewritten each time they run it
//   mailbox/<id>/<msg>.json        one file per message, for a session or a peer; written to a temp name
//                                  and renamed in, so the receiver never sees a partial message. The
//                                  receiver deletes each file after reading it. No locks anywhere.
import { readdirSync, mkdirSync, watch, rmSync, existsSync, type FSWatcher, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import { homedir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { paths, ensureDirs } from '../config/paths.js';
import { atomicWriteJson, readJson, newId, renameRetrying } from '../util/fsx.js';

export interface LiveRecord {
  id: string;
  name: string;
  cwd: string;
  pid: number;
  chatId?: string;
  title?: string;
  model?: string;
  busy: boolean;
  started: number;
  updated: number;
  /** Set when `coding spawn` opened it: the token the spawner waits for, and the spawner's peer id. */
  spawn?: string;
  spawnedBy?: string;
  /** Where it is shown: "app" for a window of the macOS app. Otherwise it is in a terminal. */
  place?: 'app';
}

export interface Sender {
  id: string;
  name: string;
  cwd: string;
  /** Set for agents outside coding: "Claude Code", "external agent", "user (terminal)". */
  agent?: string;
  /** A session's chat title: what the user calls it ("Агент 3"). */
  title?: string;
}

export interface Mail {
  id: string;
  from: Sender;
  to: string;
  text: string;
  ts: number;
  /** This is a session's final answer to the message with this id (sent automatically to outside agents). */
  replyTo?: string;
  /** How the answering turn ended. */
  status?: 'done' | 'interrupted' | 'error';
  /** An answer that only points at a message its sender already sent, instead of repeating it. */
  repeats?: boolean;
}

/** An agent outside coding that talks to its sessions through the `coding` command. */
export interface PeerRecord {
  id: string;
  /** Address: what sessions write to (claude-code, claude-code-2, codex…). */
  name: string;
  agent: string;
  cwd: string;
  /** The agent's own process (Claude Code: CLAUDE_PID), so we know when it has closed. */
  pid?: number;
  /** Claude Code session id and its transcript file, so sessions can read that conversation. */
  sessionId?: string;
  transcript?: string;
  /** Last time it ran a `coding` command. */
  seen: number;
  /** Pid of a running `coding inbox --wait/--follow` for it: it sees new messages at once. */
  listening?: number;
}

/** listening: a `coding inbox --wait/--follow` runs for it; online: its process is alive (or it ran coding lately). */
export type PeerState = 'listening' | 'online' | 'offline';

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function listLive(): LiveRecord[] {
  ensureDirs();
  const out: LiveRecord[] = [];
  let files: string[];
  try {
    files = readdirSync(paths.live);
  } catch {
    return out;
  }
  const now = Date.now();
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    const r = readJson<LiveRecord | null>(join(paths.live, f), null);
    if (!r) continue;
    // Stale: dead process, or no heartbeat for 2 minutes (e.g. a crashed machine sleep).
    if (!alive(r.pid) || now - r.updated > 120_000) {
      try { rmSync(join(paths.live, f), { force: true }); } catch { /* ignore */ }
      try { rmSync(join(paths.mailbox, r.id), { recursive: true, force: true }); } catch { /* ignore */ }
      continue;
    }
    out.push(r);
  }
  return out.sort((a, b) => a.started - b.started);
}

export function peerState(p: PeerRecord, now = Date.now()): PeerState {
  if (p.listening && alive(p.listening)) return 'listening';
  if (p.pid) return alive(p.pid) ? 'online' : 'offline';
  return now - p.seen < 30 * 60_000 ? 'online' : 'offline';
}

/** Peers unseen for a week are forgotten with their mail (a resumed Claude Code session registers again). */
const PEER_TTL = 7 * 24 * 3600_000;

export function listPeers(): PeerRecord[] {
  ensureDirs();
  let files: string[];
  try {
    files = readdirSync(paths.peers);
  } catch {
    return [];
  }
  const now = Date.now();
  const out: PeerRecord[] = [];
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    const p = readJson<PeerRecord | null>(join(paths.peers, f), null);
    if (!p || !p.id || !p.name) continue;
    if (now - p.seen > PEER_TTL && peerState(p, now) === 'offline') {
      try { rmSync(join(paths.peers, f), { force: true }); } catch { /* ignore */ }
      try { rmSync(join(paths.mailbox, p.id), { recursive: true, force: true }); } catch { /* ignore */ }
      continue;
    }
    out.push(p);
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function readPeer(id: string): PeerRecord | null {
  return readJson<PeerRecord | null>(join(paths.peers, `${id}.json`), null);
}

export function savePeer(p: PeerRecord): void {
  ensureDirs();
  atomicWriteJson(join(paths.peers, `${p.id}.json`), p);
}

/** Mark that this process now listens for the peer's mail (pid), or no longer does (undefined). */
export function setListening(id: string, pid: number | undefined): void {
  const p = readPeer(id);
  if (!p) return;
  if (pid) p.listening = pid;
  else if (p.listening === process.pid) delete p.listening;
  else return;
  savePeer(p);
}

export type Target = { kind: 'session'; rec: LiveRecord } | { kind: 'peer'; rec: PeerRecord };

/** A session (id, name, id prefix) or a peer (id, name); sessions win a tie. */
export function findTarget(target: string, exclude?: string): Target | undefined {
  const t = target.replace(/^@/, '').trim();
  if (!t) return undefined;
  const n = nameSlug(t);
  const sessions = listLive().filter((r) => r.id !== exclude);
  const peers = listPeers().filter((p) => p.id !== exclude);
  const s = sessions.find((r) => r.id === t) ?? sessions.find((r) => r.name === t) ?? sessions.find((r) => nameSlug(r.name) === n);
  if (s) return { kind: 'session', rec: s };
  const p = peers.find((r) => r.id === t) ?? peers.find((r) => r.name === t) ?? peers.find((r) => nameSlug(r.name) === n);
  if (p) return { kind: 'peer', rec: p };
  const sp = sessions.find((r) => r.id.startsWith(t));
  return sp ? { kind: 'session', rec: sp } : undefined;
}

export interface SendResult {
  ok: boolean;
  error?: string;
  /** Who got it, for the sender: "name (id)". */
  delivered?: string;
  mailId?: string;
  target?: Target;
}

export function sendMail(from: Sender, target: string, text: string, extra: Pick<Mail, 'replyTo' | 'status'> = {}): SendResult {
  const titled = (r: LiveRecord) => `${r.name}${r.title && r.title !== 'New chat' ? ` "${r.title}"` : ''} (${r.id})`;
  const found = findTarget(target, from.id);
  const t = target.replace(/^@/, '').trim();
  if (!found && t && (t === from.id || nameSlug(t) === nameSlug(from.name) || (t.length >= 4 && from.id.startsWith(t)))) {
    const others = listLive().filter((r) => r.id !== from.id).map(titled);
    return { ok: false, error: `"${target}" is you: this session is ${from.name} (id ${from.id}). Other sessions: ${others.join(', ') || 'none'}` };
  }
  if (!found) {
    const open = [
      ...listLive().filter((r) => r.id !== from.id).map(titled),
      ...listPeers().filter((p) => p.id !== from.id && peerState(p) !== 'offline').map((p) => `${p.name} (${p.agent})`),
    ];
    return { ok: false, error: `No open session "${target}". Open sessions: ${open.join(', ') || 'none'}` };
  }
  const sender: Sender = {
    id: from.id,
    name: from.name,
    cwd: from.cwd,
    ...(from.agent ? { agent: from.agent } : {}),
    ...(from.title && from.title !== 'New chat' ? { title: from.title } : {}),
  };
  const mail: Mail = { id: mailId(), from: sender, to: found.rec.id, text, ts: Date.now(), ...extra };
  deliver(mail);
  const delivered = found.kind === 'peer' ? `${found.rec.name} (${found.rec.agent})` : `${found.rec.name} (${found.rec.id})`;
  return { ok: true, delivered, mailId: mail.id, target: found };
}

let lastMs = 0;
let seq = 0;
/** Sortable in the order this process sent them, also within one millisecond (files are read in name order). */
export function mailId(): string {
  const now = Date.now();
  seq = now === lastMs ? seq + 1 : 0;
  lastMs = now;
  return `m${now.toString(36).padStart(9, '0')}${seq.toString(36).padStart(3, '0')}${randomBytes(3).toString('hex')}`;
}

/** Put a message in its receiver's mailbox (mail.to is a session or peer id). */
export function deliver(mail: Mail): void {
  ensureDirs();
  const dir = join(paths.mailbox, mail.to);
  mkdirSync(dir, { recursive: true });
  const tmp = join(paths.mailbox, `.${randomBytes(6).toString('hex')}.tmp`);
  writeFileSync(tmp, JSON.stringify(mail));
  // Windows: a virus scanner may still hold the file just written.
  if (process.platform === 'win32') renameRetrying(tmp, join(dir, `${mail.id}.json`));
  else renameSync(tmp, join(dir, `${mail.id}.json`));
}

/** Messages waiting for `id`, oldest first. They are removed unless peek; `match` leaves the others alone. */
export function takeMail(id: string, opts: { peek?: boolean; match?: (m: Mail) => boolean } = {}): Mail[] {
  const dir = join(paths.mailbox, id);
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  } catch {
    return [];
  }
  const out: Mail[] = [];
  for (const f of files) {
    const p = join(dir, f);
    let m: Mail | null = null;
    try {
      m = JSON.parse(readFileSync(p, 'utf8')) as Mail;
    } catch { /* corrupt: dropped below */ }
    if (m && opts.match && !opts.match(m)) continue;
    if (!opts.peek) try { rmSync(p, { force: true }); } catch { /* ignore */ }
    if (m) out.push(m);
  }
  return out.sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));
}

/**
 * A request that session `id` stop, as SIGTERM would: Windows has no SIGTERM (process.kill there is TerminateProcess,
 * with no cleanup), so `coding close` and `restart` leave this file in the session's inbox and it exits by itself.
 */
export const STOP_REQUEST = '.stop';

export function requestStop(id: string): void {
  const dir = join(paths.mailbox, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, STOP_REQUEST), String(Date.now()));
}

/**
 * Stop a session and wait until it is gone; an error message if it could not be stopped. SIGTERM, then SIGKILL. On
 * Windows process.kill is TerminateProcess: no cleanup, exit code 1, and the tab stays open on an error; so the
 * session is first asked to stop by itself (requestStop), which closes its Windows Terminal tab, and killed only if
 * it does not.
 */
export async function stopSession(r: LiveRecord, io: { stopGraceMs?: number } = {}, ticks = 40): Promise<string | null> {
  const sleep = (ms: number) => new Promise((x) => setTimeout(x, ms));
  const gone = () => !listLive().some((x) => x.id === r.id);
  if (process.platform === 'win32') {
    // Gone means the process too: its record goes while it is still exiting.
    const ended = () => gone() && !alive(r.pid);
    requestStop(r.id);
    const deadline = Date.now() + (io.stopGraceMs ?? 6000);
    while (!ended() && Date.now() < deadline) await sleep(125);
    if (ended()) return null;
    try {
      process.kill(r.pid);
    } catch (e) {
      if (!gone()) return (e as Error).message;
    }
    for (let i = 0; i < 16 && !ended(); i++) await sleep(125);
    return null;
  }
  try {
    process.kill(r.pid, 'SIGTERM');
  } catch (e) {
    return (e as Error).message;
  }
  for (let i = 0; i < ticks && !gone(); i++) await sleep(125);
  return null;
}

/** The inbox directory for `id` (created), for watching. */
export function mailboxDir(id: string): string {
  const dir = join(paths.mailbox, id);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * An address: Latin letters, digits, dot, dash and underscore, so it types the same in any terminal
 * ("Claude Code", "claude code" and "@claude-code" are all "claude-code"). What people call a session
 * ("Агент 3") is its chat title, shown next to the address.
 */
export function nameSlug(s: string): string {
  return s.toLowerCase().replace(/^@/, '').replace(/[^a-z0-9._-]+/g, '-').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
}

/**
 * Who is running the `coding` command from outside a session, registered as a peer. Claude Code is
 * recognised by its environment (one peer per Claude Code session, named claude-code, claude-code-2…);
 * anything else is named by --as (default "agent").
 */
export function identifyCaller(opts: { as?: string; cwd: string; env?: NodeJS.ProcessEnv; tty?: boolean; save?: boolean }): PeerRecord {
  const env = opts.env ?? process.env;
  const sid = env.CLAUDE_CODE_SESSION_ID?.trim() || undefined;
  const claude = !!sid || env.CLAUDECODE === '1';
  // A person typing in a terminal is not an agent: sessions see them as the user.
  const human = !claude && !!opts.tty;
  const wanted = opts.as ? nameSlug(opts.as) || undefined : undefined;
  const base = wanted ?? (claude ? 'claude-code' : human ? 'user' : 'agent');
  const pid = claude ? Number(env.CLAUDE_PID) || undefined : undefined;
  const id = wanted || !sid ? `x-${base}` : claudeCodeId(sid, pid, opts.cwd);
  const prev = readPeer(id);
  const taken = new Set([
    ...listLive().map((r) => r.name),
    ...listPeers().filter((p) => p.id !== id && peerState(p) !== 'offline').map((p) => p.name),
  ]);
  let name = wanted ?? prev?.name ?? base;
  if (taken.has(name)) for (let i = 2; ; i++) if (!taken.has(`${name}-${i}`)) { name = `${name}-${i}`; break; }
  let transcript = prev?.transcript && prev.sessionId === sid && existsSync(prev.transcript) ? prev.transcript : undefined;
  if (sid && !transcript) transcript = findClaudeTranscript(sid, env);
  const rec: PeerRecord = {
    id,
    name,
    agent: claude ? 'Claude Code' : human ? USER_TERMINAL : 'external agent',
    cwd: opts.cwd,
    ...(pid ? { pid } : {}),
    ...(sid ? { sessionId: sid } : {}),
    ...(transcript ? { transcript } : {}),
    seen: Date.now(),
    ...(prev?.listening && alive(prev.listening) ? { listening: prev.listening } : {}),
  };
  if (opts.save !== false) savePeer(rec);
  return rec;
}

/**
 * The address of a Claude Code chat. It follows the coordinator rather than one chat, so mail is not left
 * in the box of a chat it has left: the address this chat already had; else that of the same Claude Code
 * process (the user switched chats in its window); else that of a closed Claude Code in the same folder;
 * else a new one. (--as NAME gives a fixed address instead: x-NAME.)
 */
function claudeCodeId(sid: string, pid: number | undefined, cwd: string): string {
  const own = `cc-${sid.replace(/[^a-z0-9]/gi, '').slice(0, 12).toLowerCase()}`;
  const peers = listPeers().filter((p) => p.id.startsWith('cc-'));
  const hit =
    peers.find((p) => p.sessionId === sid) ??
    (pid ? peers.find((p) => p.pid === pid) : undefined) ??
    peers.filter((p) => p.cwd === cwd && peerState(p) === 'offline').sort((a, b) => b.seen - a.seen)[0];
  if (hit) return hit.id;
  // Our own address may have moved on with another chat that is still open: take a longer one.
  const taken = readPeer(own);
  if (taken && taken.sessionId !== sid && peerState(taken) !== 'offline') return `cc-${sid.replace(/[^a-z0-9]/gi, '').slice(0, 24).toLowerCase()}`;
  return own;
}

/** The `agent` of a person who used the coding command in a terminal. */
export const USER_TERMINAL = 'user (terminal)';

/** Claude Code keeps each session's transcript as projects/<folder>/<session id>.jsonl. */
function findClaudeTranscript(sid: string, env: NodeJS.ProcessEnv): string | undefined {
  const root = join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');
  let dirs: string[];
  try {
    dirs = readdirSync(root);
  } catch {
    return undefined;
  }
  for (const d of dirs) {
    const f = join(root, d, `${sid}.jsonl`);
    if (existsSync(f)) return f;
  }
  return undefined;
}

/** This process's presence in the registry, plus its inbox. */
export class LiveSession {
  readonly record: LiveRecord;
  private timer?: NodeJS.Timeout;
  private poll?: NodeJS.Timeout;
  private watcher?: FSWatcher;
  private inbox: string;
  private closed = false;
  onMail?: (m: Mail) => void;
  /** A stop request came (see requestStop): leave as on SIGTERM, with exit code 0 so the terminal tab closes. */
  onStop: () => void = () => process.exit(0);

  constructor(cwd: string, opts: { chatId?: string; title?: string; model?: string; spawn?: string; spawnedBy?: string; name?: string; place?: 'app' } = {}) {
    ensureDirs();
    const id = newId('s').slice(-10);
    // A restarted session asks for its old address, so the others still reach it by that name.
    const { name: wanted, ...rest } = opts;
    const name = wanted && !namesInUse().has(wanted) ? wanted : uniqueName(cwd);
    this.record = { id, name, cwd, pid: process.pid, busy: false, started: Date.now(), updated: Date.now(), ...rest };
    this.inbox = join(paths.mailbox, id);
    mkdirSync(this.inbox, { recursive: true });
    this.write();
    this.timer = setInterval(() => this.write(), 20_000);
    this.timer.unref();
    try {
      this.watcher = watch(this.inbox, () => this.drain());
      this.watcher.on('error', () => { /* polling covers it */ });
    } catch { /* polling covers it */ }
    this.poll = setInterval(() => this.drain(), 2000);
    this.poll.unref();
    const cleanup = () => this.close();
    process.once('exit', cleanup);
  }

  get id(): string {
    return this.record.id;
  }

  update(patch: Partial<LiveRecord>): void {
    let changed = false;
    for (const [k, v] of Object.entries(patch)) {
      if ((this.record as any)[k] !== v) {
        (this.record as any)[k] = v;
        changed = true;
      }
    }
    if (changed) this.write();
  }

  private write(): void {
    if (this.closed) return;
    this.record.updated = Date.now();
    try {
      atomicWriteJson(join(paths.live, `${this.record.id}.json`), this.record);
    } catch { /* ignore */ }
  }

  others(): LiveRecord[] {
    return listLive().filter((r) => r.id !== this.record.id);
  }

  send(target: string, text: string, extra: Pick<Mail, 'replyTo' | 'status'> = {}): SendResult {
    return sendMail(this.record, target, text, extra);
  }

  private draining = false;
  drain(): void {
    if (this.draining || this.closed) return;
    this.draining = true;
    try {
      let names: string[];
      try {
        names = readdirSync(this.inbox);
      } catch {
        return;
      }
      if (names.includes(STOP_REQUEST)) {
        try { rmSync(join(this.inbox, STOP_REQUEST), { force: true }); } catch { /* ignore */ }
        this.onStop();
        return;
      }
      const files = names.filter((f) => f.endsWith('.json')).sort();
      for (const f of files) {
        const p = join(this.inbox, f);
        let mail: Mail | null = null;
        try {
          mail = JSON.parse(readFileSync(p, 'utf8')) as Mail;
        } catch { /* partial or corrupt: drop it */ }
        try { rmSync(p, { force: true }); } catch { /* ignore */ }
        if (mail && this.onMail) this.onMail(mail);
      }
    } finally {
      this.draining = false;
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    clearInterval(this.poll);
    this.watcher?.close();
    try { rmSync(join(paths.live, `${this.record.id}.json`), { force: true }); } catch { /* ignore */ }
    try { rmSync(this.inbox, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

function namesInUse(): Set<string> {
  return new Set([...listLive().map((r) => r.name), ...listPeers().filter((p) => peerState(p) !== 'offline').map((p) => p.name)]);
}

function uniqueName(cwd: string): string {
  const base = nameSlug(basename(cwd) || 'root').slice(0, 24) || 'session';
  const taken = namesInUse();
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

export { existsSync };
