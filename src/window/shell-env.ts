// A program that is started from the Dock knows nothing of the user's shell: no PATH with their tools, no keys from their
// profile. So the shell is asked once, as a login shell, what it would give a program. `coding` in a terminal has the same.
import { spawn } from 'node:child_process';
import { userInfo } from 'node:os';

const MARK = '__coding_env__';
/** What belongs to the shell itself, or to this process. */
const OWN = /^(_|PWD|OLDPWD|SHLVL|TERM|TERM_\w+|COLUMNS|LINES|PS1|CODING_\w+|ELECTRON_\w+|XPC_\w+|__\w+)$/;

export function readEnv(out: string): Record<string, string> | null {
  const [, body] = out.split(MARK);
  if (!body) return null;
  try {
    const all = JSON.parse(body) as Record<string, string>;
    return Object.fromEntries(Object.entries(all).filter(([k, v]) => typeof v === 'string' && !OWN.test(k)));
  } catch {
    return null;
  }
}

/** The environment of the user's login shell; null when it does not answer in time. */
export function shellEnv(shell = process.env.SHELL || userInfo().shell || '/bin/zsh', timeoutMs = 8000): Promise<Record<string, string> | null> {
  return new Promise((resolve) => {
    const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
    const say = `process.stdout.write('${MARK}' + JSON.stringify(process.env) + '${MARK}')`;
    const line = `${q(process.execPath)} -e ${q(say)}`;
    // fish and the others all know -i -l -c. A profile can see this name and keep quiet.
    const child = spawn(shell, ['-i', '-l', '-c', line], { stdio: ['ignore', 'pipe', 'ignore'], detached: true, env: { ...process.env, CODING_READS_ENVIRONMENT: '1' } });
    let out = '';
    const end = (v: Record<string, string> | null) => {
      clearTimeout(late);
      resolve(v);
    };
    const late = setTimeout(() => {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch { /* gone */ }
      end(null);
    }, timeoutMs);
    child.stdout.on('data', (d: Buffer) => {
      out += d.toString('utf8');
      // Something the profile started may keep the pipe open.
      if (out.split(MARK).length > 2) {
        end(readEnv(out));
        try {
          process.kill(-child.pid!, 'SIGHUP');
        } catch { /* gone */ }
      }
    });
    child.on('error', () => end(null));
    child.on('close', () => end(readEnv(out)));
  });
}
