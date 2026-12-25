// A session without a terminal, for a window of the macOS app: `coding --window-session`. It is the same Session as in the
// terminal, in a process of its own like there. What it shows and what it is told goes through its control channel
// (src/control), so a window that closes, or an app that falls over, takes nothing with it.
import { Session, type SessionOptions } from '../agent/session.js';
import { McpManager } from '../mcp/manager.js';
import { shells } from '../tools/bash.js';

/** How long a session waits for somebody to look at it before it ends by itself: its app is gone, and it rests. */
const ALONE_MS = 60_000;

export interface HostedOptions extends Pick<SessionOptions, 'resume' | 'fork' | 'model' | 'name' | 'effort' | 'mode'> {
  version: string;
  cwd: string;
  /** Whether an app is there; without one an idle session ends. */
  attended?: () => boolean;
  aloneMs?: number;
}

/** Nobody answers here: a client of the control channel does, or the turn is stopped. */
const never = <T>(cancelled: T) => (_: unknown, signal: AbortSignal): Promise<T> => new Promise((r) => signal.addEventListener('abort', () => r(cancelled), { once: true }));

export async function startHosted(o: HostedOptions): Promise<{ session: Session; stop: () => Promise<void>; ended: Promise<void> }> {
  const session = await Session.create({
    cwd: o.cwd,
    ...(o.resume ? { resume: o.resume } : {}),
    ...(o.fork ? { fork: true } : {}),
    ...(o.model ? { model: o.model } : {}),
    ...(o.name ? { name: o.name } : {}),
    ...(o.effort ? { effort: o.effort } : {}),
    ...(o.mode ? { mode: o.mode } : {}),
    place: 'app',
    mcpFactory: (config, cwd) => new McpManager(config.mcpServers, { cwd, clientName: 'coding', clientVersion: o.version }),
    ui: { onEvent: () => {}, requestPermission: never({ action: 'deny' }), ask: never(null), approvePlan: never({ approved: false }) },
  });
  for (const n of session.notices) session.notify('warn', n);
  let over: () => void;
  const ended = new Promise<void>((r) => (over = r));
  let since = Date.now();
  let stopping: Promise<void> | null = null;
  const stop = () => (stopping ??= (async () => {
    clearInterval(timer);
    await Promise.race([session.close(), new Promise((r) => setTimeout(r, 1500))]);
    over();
  })());
  const timer = setInterval(() => {
    // Work goes on without an app: a phone, or the next start of the app, finds it.
    const busy = session.busy || session.shellRunning || session.subagents.running.size > 0 || session.asks.list().length > 0 || shells.runningCount() > 0;
    if (busy || !o.attended || o.attended()) since = Date.now();
    else if (Date.now() - since > (o.aloneMs ?? ALONE_MS)) void stop();
  }, Math.min(5000, (o.aloneMs ?? ALONE_MS) / 4));
  timer.unref();
  return { session, stop, ended };
}

export async function hostedCommand(o: HostedOptions): Promise<number> {
  let h: Awaited<ReturnType<typeof startHosted>>;
  try {
    h = await startHosted(o);
  } catch (e) {
    // The app reads the last line of the log.
    process.stderr.write(`coding: ${(e as Error).message}\n`);
    return 1;
  }
  // The control channel does not keep a process alive, as a terminal does.
  const stay = setInterval(() => {}, 60_000);
  for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(s, () => void h.stop());
  if (h.session.live) h.session.live.onStop = () => void h.stop();
  await h.ended;
  clearInterval(stay);
  return 0;
}
