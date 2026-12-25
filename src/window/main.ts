// `coding --window-engine`: the engine of the macOS app over stdin and stdout, one JSON object per line.
//   app     {t:'req', id, m, p}
//   engine  {t:'ready', …} first; {t:'res', id, ok, r | error}; and what happens by itself (engine.ts)
// It ends when the app does. The sessions do not: they are processes of their own.
import { StringDecoder } from 'node:string_decoder';
import { spawn, type ChildProcess } from 'node:child_process';
import { dirname, resolve as whole } from 'node:path';
import { Engine } from './engine.js';
import { namesHome, shellEnv } from './shell-env.js';
import { paths } from '../config/paths.js';
import type { Service } from '../cli/remote.js';

/** With another home (tests) the background process for phones must not touch the one of the user: a plain child stands in. */
function childService(): Service | undefined {
  if (!process.env.CODING_REMOTE_AS_CHILD) return undefined;
  return {
    install: (argv) => void spawn(argv[0]!, argv.slice(1), { stdio: 'ignore', detached: true }).unref(),
    remove: () => {},
  };
}

export async function engineCommand(version: string): Promise<number> {
  const write = process.stdout.write.bind(process.stdout);
  // Whatever else prints something must not get between the messages.
  process.stdout.write = ((s: string | Uint8Array, ...rest: never[]) => process.stderr.write(s, ...rest)) as typeof process.stdout.write;
  const send = (m: unknown) => void write(JSON.stringify(m) + '\n');
  // Another engine, with the home that the user's shell names: what the terminal uses is what the windows show.
  let other: ChildProcess | null = null;
  const known = process.env.CODING_KEEP_ENVIRONMENT ? Promise.resolve() : shellEnv().then((env) => {
    const { CODING_HOME: home, ...rest } = env ?? {};
    Object.assign(process.env, rest);
    // npx, for MCP servers, when the user has no Node.js: the one of the app comes last.
    const own = dirname(process.execPath);
    const path = (process.env.PATH ?? '/usr/bin:/bin:/usr/sbin:/sbin').split(':');
    if (!path.includes(own)) process.env.PATH = [...path, own].join(':');
    if (!process.env.CODING_HOME && home && whole(home) !== whole(paths.home)) other = spawn(process.execPath, process.argv.slice(1), { stdio: ['pipe', 'inherit', 'inherit'], env: { ...process.env, CODING_HOME: home, CODING_KEEP_ENVIRONMENT: '1' } });
  });
  const service = childService();
  const updates = { ...(process.env.CODING_INSTALL_BASE ? { base: process.env.CODING_INSTALL_BASE } : {}), ...(process.env.CODING_INSTALL_KEY ? { keys: [process.env.CODING_INSTALL_KEY] } : {}) };
  const engine = new Engine({ version, send, ready: known, updates, ...(service ? { service } : {}) });
  process.on('unhandledRejection', (e) => process.stderr.write(`${(e as Error)?.stack ?? String(e)}\n`));
  // Mostly the shell is asked while the windows are there already. When it says where the home is, it comes first.
  if (namesHome()) await known;
  const started = !other;
  if (started) await engine.start();
  return new Promise((resolve) => {
    const hand = () => {
      if (!other) return;
      if (started) engine.stop();
      other.on('exit', (code) => resolve(code ?? 1));
      other.stdin!.on('error', () => {});
    };
    void known.then(hand);
    const end = () => {
      if (other) return void other.stdin!.end();
      engine.stop();
      resolve(0);
    };
    const dec = new StringDecoder('utf8');
    let rest = '';
    process.stdin.on('data', (d: Buffer) => {
      if (other) return void other.stdin!.write(d);
      const lines = (rest + dec.write(d)).split('\n');
      rest = lines.pop()!;
      for (const l of lines) {
        if (!l.trim()) continue;
        let m: { t?: string; id?: number; m?: string; p?: Record<string, unknown> };
        try {
          m = JSON.parse(l) as typeof m;
        } catch {
          continue;
        }
        if (m.t !== 'req' || typeof m.id !== 'number') continue;
        engine.handle(String(m.m), m.p && typeof m.p === 'object' ? m.p : {}).then(
          (r) => send({ t: 'res', id: m.id, ok: true, r: r ?? null }),
          (e: Error) => send({ t: 'res', id: m.id, ok: false, error: e.message || String(e) }),
        );
      }
    });
    process.stdin.on('end', end);
    process.stdin.on('close', end);
    for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(s, end);
  });
}
