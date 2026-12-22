// `coding sessions | read | send | inbox | bridge`: the bridge for agents outside coding (Claude Code…).
// Each run registers the caller as a peer, so sessions can see it and write back.
import { watch, rmSync, statSync, readdirSync, renameSync, mkdirSync, type FSWatcher } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { paths } from '../config/paths.js';
import { loadConfig } from '../config/config.js';
import { ChatStore } from '../store/chats.js';
import { sessionArgv, openSessionWindow, ttyOfPid, closeTerminalWindow, runInTerminalTab, type TerminalKind } from '../agent/windows.js';
import {
  identifyCaller,
  listLive,
  listPeers,
  peerState,
  sendMail,
  takeMail,
  readPeer,
  findTarget,
  mailboxDir,
  setListening,
  requestStop,
  type Mail,
  type PeerRecord,
  type LiveRecord,
} from '../store/live.js';
import { readConversation, sessionHeader, peerHeader, tilde } from '../bridge/read.js';
import { bridgeGuide } from '../bridge/guide.js';
import { ancestors, processTableSync } from '../util/processes.js';

export const BRIDGE_COMMANDS = ['sessions', 'read', 'send', 'inbox', 'bridge', 'spawn', 'close', 'restart'] as const;

export interface BridgeIO {
  out: (s: string) => void;
  err: (s: string) => void;
  /** Text piped in (send -), or null when stdin is a terminal. */
  stdin: () => Promise<string | null>;
  /** A person runs the command in a terminal (not an agent). */
  tty?: boolean;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  signal?: AbortSignal;
  /** Opens the window for `spawn` (tests replace it). */
  openWindow?: (cmd: { argv: string[]; env: Record<string, string> }, title: string, cwd: string, pref: TerminalKind) => { ok: boolean; how: string };
  /** How long `spawn` waits for the new session to start, ms. */
  startTimeoutMs?: number;
  /** For `restart` (tests replace them): the terminal device of a process, typing a command in its tab, closing a window. */
  ttyOf?: (pid: number) => string | undefined;
  /** This process and the ones it runs in (tests replace it). */
  ancestors?: () => Set<number>;
  /** How long a Windows session gets to stop by itself before it is killed, ms. */
  stopGraceMs?: number;
  runInTab?: (tty: string, argv: string[], cwd: string) => 'ok' | 'busy' | 'none';
  closeWindow?: (tty: string | undefined) => void;
}

const USAGE = `Usage (see coding bridge for the full guide):
  coding sessions [--json]
  coding read <session> [--last N] [--full]
  coding send <session> <message | -> [--wait] [--timeout <seconds>]
  coding inbox [--wait | --follow] [--peek] [--timeout <seconds>] [--json]
  coding spawn [--name <name>] [--cwd <dir>] [--model <group/model>] [<first message> [--wait]]
  coding close <session>
  coding restart <session>... | --all [--now] [--timeout <seconds>]
  coding bridge
Every command takes --as <name> to choose the name sessions see you as.`;

interface Flags {
  pos: string[];
  as?: string;
  name?: string;
  cwd?: string;
  model?: string;
  json: boolean;
  wait: boolean;
  follow: boolean;
  peek: boolean;
  full: boolean;
  last?: number;
  timeout?: number;
  all: boolean;
  now: boolean;
}

function parse(argv: string[]): Flags | string {
  const f: Flags = { pos: [], json: false, wait: false, follow: false, peek: false, full: false, all: false, now: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const eq = a.indexOf('=');
    const [k, inline] = a.startsWith('--') && eq > 0 ? [a.slice(0, eq), a.slice(eq + 1)] : [a, undefined];
    const value = () => inline ?? argv[++i];
    switch (k) {
      case '--as':
      case '--name':
      case '--cwd':
      case '--model': {
        const v = value();
        if (!v) return `${k} needs a value`;
        f[k.slice(2) as 'as' | 'name' | 'cwd' | 'model'] = v;
        break;
      }
      case '--json': f.json = true; break;
      case '--wait': f.wait = true; break;
      case '--follow': f.follow = true; break;
      case '--peek': f.peek = true; break;
      case '--all': f.all = true; break;
      case '--now': f.now = true; break;
      case '--full': f.full = true; break;
      case '--last':
      case '--timeout': {
        const n = Number(value());
        if (!Number.isFinite(n) || n < 0) return `${k} needs a number`;
        if (k === '--last') f.last = Math.max(1, Math.floor(n));
        else f.timeout = n;
        break;
      }
      case '--':
        f.pos.push(...argv.slice(i + 1));
        i = argv.length;
        break;
      default:
        if (a.startsWith('--') && a.length > 2) return `unknown option ${a}`;
        f.pos.push(a);
    }
  }
  return f;
}

function clock(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function formatMail(m: Mail): string {
  const who = m.from.agent ? `${m.from.agent} @${m.from.name}` : `coding session @${m.from.name}${m.from.title ? ` ("${m.from.title}")` : ''}`;
  const how = m.status === 'interrupted' ? ' (its turn was interrupted)' : m.status === 'error' ? ' (its turn failed)' : '';
  const head = m.replyTo
    ? `── Answer from ${who} to your message ${m.replyTo}${how} · ${clock(m.ts)}`
    : `── Message from ${who} · ${clock(m.ts)} · ${tilde(m.from.cwd)}`;
  return `${head}\n${m.text.trim() || '(empty)'}`;
}

function replyHint(mails: Mail[], as: string): string {
  const names = [...new Set(mails.map((m) => m.from.name))];
  return `(answer with: coding send ${names.length === 1 ? names[0] : '<name>'} "…"${as})`;
}

/** Resolve when a message for `id` that matches arrives (or the timeout/abort/give-up check fires). */
async function waitMail(
  id: string,
  opts: { match?: (m: Mail) => boolean; timeoutMs?: number; signal?: AbortSignal; peek?: boolean; giveUp?: () => string | null },
): Promise<{ mails: Mail[] } | { timeout: true } | { gone: string }> {
  const dir = mailboxDir(id);
  const deadline = opts.timeoutMs ? Date.now() + opts.timeoutMs : Infinity;
  let watcher: FSWatcher | undefined;
  let wake: (() => void) | undefined;
  try {
    watcher = watch(dir, () => wake?.());
    watcher.on('error', () => { /* the poll covers it */ });
  } catch { /* the poll covers it */ }
  try {
    for (let n = 0; ; n++) {
      const mails = takeMail(id, { match: opts.match, peek: true });
      if (mails.length) return { mails };
      if (opts.signal?.aborted || Date.now() >= deadline) return { timeout: true };
      if (n % 10 === 9) {
        const why = opts.giveUp?.();
        if (why) return { gone: why };
      }
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, Math.min(500, Math.max(0, deadline - Date.now())));
        wake = () => {
          clearTimeout(t);
          resolve();
        };
        opts.signal?.addEventListener('abort', () => wake?.(), { once: true });
      });
      wake = undefined;
    }
  } finally {
    watcher?.close();
  }
}

/** Printed first, then removed: a kill between the two leaves the message for the next read. */
function consume(id: string, mails: Mail[], peek: boolean): void {
  if (peek) return;
  for (const m of mails) {
    try { rmSync(join(paths.mailbox, id, `${m.id}.json`), { force: true }); } catch { /* ignore */ }
  }
}

/** Send `text` to `target`; with --wait, also wait for the answer and print it. */
async function deliverAndWait(me: PeerRecord, target: string, text: string, f: Flags, io: BridgeIO, asFlag: string): Promise<number> {
  const sentAt = Date.now();
  const r = sendMail(me, target, text);
  if (!r.ok || !r.target) {
    io.err(r.error ?? 'could not send');
    return 1;
  }
  const t = r.target;
  let what: string;
  if (t.kind === 'session') {
    what = `Sent to coding session ${t.rec.name} (message ${r.mailId}). ` +
      (t.rec.busy ? 'It is working, so its agent reads your message between two steps.' : 'It is idle and starts on it now.');
  } else {
    const st = peerState(t.rec);
    what = `Sent to ${t.rec.agent} @${t.rec.name} (message ${r.mailId}). ` +
      (st === 'listening' ? 'It is listening and sees it now.' : st === 'online' ? 'It sees it the next time it checks its inbox.' : 'It looks closed; the message waits in its inbox.');
  }
  if (!f.wait) {
    io.out(`${what}\n${t.kind === 'session' ? 'When that turn ends, its answer comes to your inbox: coding inbox' + asFlag + ' (or wait with --wait).' : ''}`.trim());
    return 0;
  }
  io.out(`${what} Waiting for the answer…`);
  const timeoutMs = (f.timeout ?? 1800) * 1000;
  const match = t.kind === 'session' ? (m: Mail) => m.replyTo === r.mailId : (m: Mail) => m.from.id === t.rec.id;
  const sid = t.rec.id;
  const res = await waitMail(me.id, {
    match,
    timeoutMs,
    signal: io.signal,
    giveUp: t.kind === 'session' ? () => (listLive().some((x) => x.id === sid) ? null : `Session ${t.rec.name} closed before it answered.`) : undefined,
  });
  if ('gone' in res) {
    io.err(res.gone);
    return 1;
  }
  if ('timeout' in res) {
    io.out(`No answer within ${f.timeout ?? 1800}s. It will be in your inbox when it comes: coding inbox${asFlag}`);
    return 2;
  }
  // What the session wrote to us while it worked comes with its answer, in order: the answer may point at it.
  const during = t.kind === 'session' ? takeMail(me.id, { peek: true, match: (m) => m.from.id === sid && m.ts >= sentAt && !m.replyTo }) : [];
  const all = [...during, ...res.mails].sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));
  io.out(all.map(formatMail).join('\n\n'));
  consume(me.id, all, false);
  return 0;
}

/** This process and the processes it runs in (a coding session running `coding restart` in its shell tool). */
function ancestorPids(): Set<number> {
  // Windows has no `ps -o ppid=`: the parents come from the process table.
  if (process.platform === 'win32') return new Set([process.pid, process.ppid, ...ancestors(processTableSync(), process.pid)]);
  const out = new Set<number>([process.pid]);
  let pid = process.ppid;
  for (let i = 0; i < 20 && pid > 1; i++) {
    out.add(pid);
    try {
      pid = Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).trim());
    } catch {
      break;
    }
  }
  return out;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Stop a session and wait until it is gone; an error message if it could not be stopped. SIGTERM, then SIGKILL. On
 * Windows process.kill is TerminateProcess: no cleanup, exit code 1, and the tab stays open on an error; so the
 * session is first asked to stop by itself (requestStop), which closes its Windows Terminal tab, and killed only if
 * it does not.
 */
export async function stopSession(r: LiveRecord, io: Pick<BridgeIO, 'stopGraceMs'> = {}, ticks = 40): Promise<string | null> {
  const gone = () => !listLive().some((x) => x.id === r.id);
  if (process.platform === 'win32') {
    // Gone means the process too: its record goes while it is still exiting.
    const ended = () => gone() && !pidAlive(r.pid);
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

/**
 * Stop a session and open its chat again with the coding there is now: same chat, title, folder and address.
 * It waits for the running turn to end unless --now. A session the user started in their own Terminal window
 * comes back in that window; one opened by spawn gets a new window in place of its old one.
 */
async function restartOne(r: LiveRecord, f: Flags, io: BridgeIO, callerCwd: string): Promise<boolean> {
  const label = `${r.name}${r.title && r.title !== 'New chat' ? ` ("${r.title}")` : ''}`;
  if (!r.chatId) {
    io.err(`coding restart: ${label} has no chat to open again.`);
    return false;
  }
  const gone = () => !listLive().some((x) => x.id === r.id);
  if (r.busy && !f.now) {
    io.out(`${label} is working; it restarts when its turn ends (--now interrupts it).`);
    const deadline = Date.now() + (f.timeout ?? 1800) * 1000;
    for (;;) {
      const cur = listLive().find((x) => x.id === r.id);
      if (!cur) {
        io.err(`coding restart: ${label} closed while it worked; open it again with: coding -r ${r.chatId}`);
        return false;
      }
      if (!cur.busy) break;
      if (Date.now() > deadline || io.signal?.aborted) {
        io.err(`coding restart: ${label} is still working after ${f.timeout ?? 1800}s; not restarted (--now interrupts it).`);
        return false;
      }
      await sleep(250);
    }
  }
  const tty = (io.ttyOf ?? ttyOfPid)(r.pid);
  const failed = await stopSession(r, io);
  if (failed) {
    io.err(`coding restart: could not stop ${label}: ${failed}`);
    return false;
  }
  if (!gone()) {
    try { process.kill(r.pid, 'SIGKILL'); } catch { /* gone meanwhile */ }
    for (let i = 0; i < 16 && !gone(); i++) await sleep(125);
  }
  const token = randomBytes(6).toString('hex');
  // A chat without a message yet is not on disk: it comes back as a new chat with the same name.
  const saved = !!ChatStore.open(r.chatId)?.exists;
  const title = r.title && r.title !== 'New chat' ? r.title : undefined;
  const cmd = sessionArgv({
    ...(saved ? { resume: r.chatId } : title ? { name: title } : {}),
    address: r.name,
    spawn: token,
    ...(r.spawnedBy ? { spawnedBy: r.spawnedBy } : {}),
  });
  if (!cmd) {
    io.err(`coding restart: ${label} is stopped, but the coding command cannot be found to start it again: coding -r ${r.chatId}`);
    return false;
  }
  let how = '';
  if (tty && !r.spawnedBy) {
    const run = io.runInTab ?? runInTerminalTab;
    for (let i = 0; i < 20; i++) {
      const res = run(tty, cmd.argv, r.cwd);
      if (res === 'ok') how = 'its own window';
      if (res !== 'busy') break;
      await sleep(200);
    }
  }
  if (!how) {
    const pref = loadConfig(r.cwd || callerCwd).config.watch.terminal;
    const opened = (io.openWindow ?? openSessionWindow)(cmd, r.title ?? r.name, r.cwd, pref);
    if (!opened.ok) {
      io.err(`coding restart: ${label} is stopped, but no window opened (${opened.how}). Open it again with: coding -r ${r.chatId}`);
      return false;
    }
    how = `a new ${opened.how}`;
    (io.closeWindow ?? closeTerminalWindow)(tty);
  }
  const deadline = Date.now() + (io.startTimeoutMs ?? 45_000);
  let rec = listLive().find((x) => x.spawn === token);
  while (!rec) {
    if (Date.now() > deadline || io.signal?.aborted) {
      io.err(`coding restart: ${label} was stopped and started again in ${how}, but it did not come up within ${Math.round((io.startTimeoutMs ?? 45_000) / 1000)}s. Look at the window.`);
      return false;
    }
    await sleep(250);
    rec = listLive().find((x) => x.spawn === token);
  }
  // Mail that reached the old session after it stopped goes to the new one.
  const old = mailboxDir(r.id);
  try {
    const files = readdirSync(old).filter((x) => x.endsWith('.json'));
    if (files.length) {
      const dir = mailboxDir(rec.id);
      mkdirSync(dir, { recursive: true });
      for (const x of files) try { renameSync(join(old, x), join(dir, x)); } catch { /* taken meanwhile */ }
    }
    rmSync(old, { recursive: true, force: true });
  } catch { /* no old mailbox */ }
  const addr = rec.name === r.name ? `same address ${rec.name}` : `its address is now ${rec.name} (${r.name} was taken)`;
  const chat = saved ? 'chat resumed' : `its chat had no messages yet, so it starts a new one${title ? ` named "${title}"` : ''}`;
  io.out(`Restarted ${label} in ${how}: ${chat}, ${addr}, id ${rec.id}.`);
  return true;
}

export async function bridgeCommand(cmd: string, argv: string[], io: BridgeIO): Promise<number> {
  const f = parse(argv);
  if (typeof f === 'string') {
    io.err(`coding ${cmd}: ${f}\n\n${USAGE}`);
    return 1;
  }
  const cwd = io.cwd ?? process.cwd();
  // Only commands that need a return address register the caller; looking around leaves no trace.
  const me = identifyCaller({ as: f.as, cwd, env: io.env, tty: io.tty, save: ['send', 'inbox', 'spawn', 'close', 'restart'].includes(cmd) });
  const asFlag = me.id.startsWith('x-') && me.name !== 'agent' ? ` --as ${me.name}` : '';

  switch (cmd) {
    case 'bridge':
      io.out(bridgeGuide(me));
      return 0;

    case 'sessions': {
      const sessions = listLive();
      const peers = listPeers().filter((p) => p.id === me.id || peerState(p) !== 'offline');
      const registered = peers.some((p) => p.id === me.id);
      if (f.json) {
        io.out(JSON.stringify({
          you: { name: me.name, agent: me.agent },
          sessions: sessions.map((r) => ({ name: r.name, id: r.id, busy: r.busy, cwd: r.cwd, title: r.title, model: r.model, chatId: r.chatId, pid: r.pid, ...(r.spawnedBy ? { spawnedBy: r.spawnedBy } : {}) })),
          agents: peers.map((p) => ({ name: p.name, agent: p.agent, state: peerState(p), cwd: p.cwd, you: p.id === me.id || undefined })),
        }, null, 2));
        return 0;
      }
      const lines: string[] = [];
      if (sessions.length) {
        lines.push('Coding sessions');
        for (const r of sessions) lines.push(`  ${sessionHeader(r)}`);
      } else lines.push('No coding sessions are open (the user starts one by running coding in a terminal).');
      if (peers.length) {
        lines.push('', 'Agents outside coding');
        for (const p of peers) lines.push(`  ${peerHeader(p)}${p.id === me.id ? '  ← you' : ''}`);
      }
      if (!registered) lines.push('', `You will be @${me.name} (${me.agent}) once you send a message or read your inbox.`);
      io.out(lines.join('\n'));
      return 0;
    }

    case 'read': {
      const target = f.pos[0];
      if (!target) {
        io.err(`coding read: which session? (see coding sessions)\n\n${USAGE}`);
        return 1;
      }
      const r = readConversation(target, { last: f.last, full: f.full });
      if (!r.ok) {
        io.err(r.error);
        return 1;
      }
      io.out(r.text);
      return 0;
    }

    case 'send': {
      const [target, ...words] = f.pos;
      if (!target) {
        io.err(`coding send: who to? (see coding sessions)\n\n${USAGE}`);
        return 1;
      }
      let text = words.join(' ');
      if (text === '-' || (!text && words.length === 0)) text = (await io.stdin()) ?? '';
      text = text.trim();
      if (!text) {
        io.err('coding send: the message is empty.');
        return 1;
      }
      return deliverAndWait(me, target, text, f, io, asFlag);
    }

    case 'spawn': {
      const dir = resolve(cwd, f.cwd ?? '.');
      try {
        if (!statSync(dir).isDirectory()) throw new Error();
      } catch {
        io.err(`coding spawn: no folder ${dir}`);
        return 1;
      }
      const token = randomBytes(6).toString('hex');
      const cmdline = sessionArgv({ name: f.name, model: f.model, spawn: token, spawnedBy: me.id });
      if (!cmdline) {
        io.err('coding spawn: cannot find the coding command to start.');
        return 1;
      }
      const pref = loadConfig(dir).config.watch.terminal;
      const opened = (io.openWindow ?? openSessionWindow)(cmdline, f.name ?? 'coding', dir, pref);
      if (!opened.ok) {
        io.err(`coding spawn: could not open a terminal window (${opened.how}).`);
        return 1;
      }
      const deadline = Date.now() + (io.startTimeoutMs ?? 45_000);
      let rec = listLive().find((r) => r.spawn === token);
      while (!rec) {
        if (Date.now() > deadline || io.signal?.aborted) {
          io.err(`coding spawn: a ${opened.how} opened, but no session started in it within ${Math.round((io.startTimeoutMs ?? 45_000) / 1000)}s. Look at the window.`);
          return 1;
        }
        await new Promise((r) => setTimeout(r, 250));
        rec = listLive().find((r) => r.spawn === token);
      }
      io.out(`Opened a new coding session in a ${opened.how} on the user's screen: ${sessionHeader(rec)}`);
      let text = f.pos.join(' ');
      if (text === '-') text = (await io.stdin()) ?? '';
      text = text.trim();
      if (!text) {
        io.out(`Give it work with: coding send ${rec.name} "…"${asFlag} · close it with: coding close ${rec.name}${asFlag}`);
        return 0;
      }
      return deliverAndWait(me, rec.id, text, f, io, asFlag);
    }

    case 'restart': {
      const open = listLive();
      let targets: LiveRecord[] = [];
      if (f.all) targets = open;
      else {
        if (!f.pos.length) {
          io.err(`coding restart: which sessions? Name them, or use --all (see coding sessions)\n\n${USAGE}`);
          return 1;
        }
        for (const t of f.pos) {
          const found = findTarget(t, me.id);
          if (!found || found.kind !== 'session') {
            io.err(`No open coding session "${t}". See coding sessions.`);
            return 1;
          }
          if (!targets.some((r) => r.id === found.rec.id)) targets.push(found.rec);
        }
      }
      // A session running this command would stop it halfway: it is left out of --all, and refused by name.
      const mine = (io.ancestors ?? ancestorPids)();
      const self = targets.filter((r) => mine.has(r.pid));
      if (self.length && !f.all) {
        io.err(`coding restart: ${self[0]!.name} is the session running this command; it cannot restart itself. Ask the user, or another agent.`);
        return 1;
      }
      targets = targets.filter((r) => !mine.has(r.pid));
      if (!targets.length) {
        io.err('coding restart: no other coding session is open.');
        return 1;
      }
      const results = await Promise.all(targets.map((r) => restartOne(r, f, io, cwd)));
      return results.every(Boolean) ? 0 : 1;
    }

    case 'close': {
      const target = f.pos[0];
      if (!target) {
        io.err(`coding close: which session? (see coding sessions)\n\n${USAGE}`);
        return 1;
      }
      const found = findTarget(target, me.id);
      if (!found || found.kind !== 'session') {
        io.err(`No open coding session "${target}". See coding sessions.`);
        return 1;
      }
      const r = found.rec;
      if (r.spawnedBy !== me.id) {
        const by = r.spawnedBy ? `@${readPeer(r.spawnedBy)?.name ?? r.spawnedBy}` : 'the user';
        io.err(`coding close only closes sessions you started with coding spawn; ${r.name} was started by ${by}. Ask the user to close it.`);
        return 1;
      }
      const tty = ttyOfPid(r.pid);
      const failed = await stopSession(r, io);
      if (failed) {
        io.err(`coding close: could not stop ${r.name}: ${failed}`);
        return 1;
      }
      closeTerminalWindow(tty);
      io.out(`Closed coding session ${r.name}${r.title && r.title !== 'New chat' ? ` ("${r.title}")` : ''}. Its chat is saved: coding -r ${r.chatId ?? ''}`.trim());
      return 0;
    }

    case 'inbox': {
      const print = (mails: Mail[]) => {
        if (f.json) for (const m of mails) io.out(JSON.stringify(m));
        else io.out(`${mails.map(formatMail).join('\n\n')}\n${replyHint(mails, asFlag)}`);
        consume(me.id, mails, f.peek);
      };
      if (!f.wait && !f.follow) {
        const mails = takeMail(me.id, { peek: true });
        if (!mails.length) {
          if (!f.json) io.out('No messages.');
        }
        else print(mails);
        return 0;
      }
      setListening(me.id, process.pid);
      try {
        const timeoutMs = f.timeout ? f.timeout * 1000 : undefined;
        for (;;) {
          const res = await waitMail(me.id, { timeoutMs, signal: io.signal });
          if (!('mails' in res)) {
            if (io.signal?.aborted) return 0;
            if (!f.json) io.out(`No messages within ${f.timeout}s.`);
            return 2;
          }
          print(res.mails);
          if (!f.follow) return 0;
          if (f.peek) return 0; // following without removing would print the same message forever
        }
      } finally {
        setListening(me.id, undefined);
      }
    }

    default:
      io.err(USAGE);
      return 1;
  }
}

export async function runBridgeCli(cmd: string, argv: string[]): Promise<number> {
  const ac = new AbortController();
  const stop = () => ac.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  process.once('SIGHUP', stop);
  const code = await bridgeCommand(cmd, argv, {
    out: (s) => process.stdout.write(s.endsWith('\n') ? s : s + '\n'),
    err: (s) => process.stderr.write(s.endsWith('\n') ? s : s + '\n'),
    tty: !!process.stdin.isTTY && !!process.stdout.isTTY,
    stdin: async () => {
      if (process.stdin.isTTY) return null;
      const chunks: Buffer[] = [];
      for await (const c of process.stdin) chunks.push(c as Buffer);
      return Buffer.concat(chunks).toString('utf8');
    },
    signal: ac.signal,
  });
  // Pipes are asynchronous on macOS: let the output drain before the caller exits.
  await new Promise<void>((r) => process.stdout.write('', () => r()));
  await new Promise<void>((r) => process.stderr.write('', () => r()));
  return code;
}

