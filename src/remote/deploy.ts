// Puts the relay and the page on the user's Cloudflare account, with Cloudflare's own tool (wrangler). Signing in
// happens in the browser; no key of the account passes through coding.
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installation } from '../update/installed.js';

export interface Deployed {
  /** https://name.account.workers.dev */
  origin: string;
}

export function relayFolder(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 4; i++) {
    if (existsSync(join(dir, 'relay', 'wrangler.jsonc'))) return join(dir, 'relay');
    dir = dirname(dir);
  }
  throw new Error('The files of the site are missing. Install coding again: https://github.com/aes-gcm/coding');
}

function run(cmd: string, args: string[], cwd: string, o: { input?: string; show?: boolean } = {}): Promise<{ code: number; out: string }> {
  return new Promise((resolve, reject) => {
    // npm is a script there, which only a shell starts. Its arguments are ours alone.
    const shell = process.platform === 'win32' && cmd === 'npm';
    const p = spawn(cmd, args, { cwd, shell, stdio: [o.input !== undefined ? 'pipe' : process.stdin.isTTY ? 'inherit' : 'ignore', 'pipe', 'pipe'], env: { ...process.env, PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ''}`, WRANGLER_SEND_METRICS: 'false', FORCE_COLOR: '0' } });
    let out = '';
    for (const s of [p.stdout!, p.stderr!]) {
      s.on('data', (d: Buffer) => {
        out += d;
        if (o.show) process.stdout.write(d);
      });
    }
    p.on('error', reject);
    p.on('close', (code) => resolve({ code: code ?? 1, out }));
    if (o.input !== undefined) p.stdin!.end(o.input);
  });
}

/** Where Cloudflare's tool is: next to the relay in a clone, and once for all versions of a released coding. */
function toolFolder(): string {
  const here = installation();
  return here ? join(here.root, 'tools', 'relay') : relayFolder();
}

const wrangler = (args: string[], o?: { input?: string; show?: boolean }) => run(process.execPath, [join(toolFolder(), 'node_modules', 'wrangler', 'bin', 'wrangler.js'), ...args], relayFolder(), o);
const text = (f: string): string => (existsSync(f) ? readFileSync(f, 'utf8') : '');

async function must(what: string, r: Promise<{ code: number; out: string }>): Promise<string> {
  const { code, out } = await r;
  if (code !== 0) throw new Error(`${what} failed:\n${out.trim().split('\n').slice(-15).join('\n')}`);
  return out;
}

/** `alone`: nobody is there to sign in. */
async function ready(say: (s: string) => void, alone = false): Promise<void> {
  const [from, to] = [relayFolder(), toolFolder()];
  const lock = 'package-lock.json';
  if (!existsSync(join(to, 'node_modules', 'wrangler')) || text(join(from, lock)) !== text(join(to, lock))) {
    say("Installing Cloudflare's tool…");
    if (from !== to) {
      mkdirSync(to, { recursive: true });
      for (const f of ['package.json', lock]) copyFileSync(join(from, f), join(to, f));
    }
    await must('Installing', run('npm', ['ci', '--no-audit', '--no-fund'], to));
  }
  const who = await wrangler(['whoami']);
  if (who.code !== 0 || /not authenticated/i.test(who.out)) {
    if (alone) throw new Error('This computer is not signed in to Cloudflare.');
    say('Cloudflare opens in your browser: sign in and press Allow.');
    await must('Signing in to Cloudflare', wrangler(['login'], { show: true }));
  }
}

export interface Secrets {
  APP_PATH: string;
  RELAY_KEY: string;
  ALLOWED_IPS: string;
}

/** Set the relay's secrets; what is not given stays as it is. Never on a command line, where others could see them. */
export async function setSecrets(secrets: Partial<Secrets>, say: (s: string) => void): Promise<void> {
  await ready(say);
  await putSecrets(secrets);
}

const putSecrets = (secrets: Partial<Secrets>) => must('Saving the settings on Cloudflare', wrangler(['secret', 'bulk'], { input: JSON.stringify(secrets) }));

export async function deploy(secrets: Secrets, say: (s: string) => void, alone = false): Promise<Deployed> {
  await ready(say, alone);
  const root = dirname(relayFolder());
  // Always anew: the page has to fit the coding that is installed now. A release brings it built.
  if (existsSync(join(root, 'scripts', 'build-web.mjs'))) {
    say('Building the page…');
    await must('Building the page', run(process.execPath, ['scripts/build-web.mjs'], root));
  }
  say('Uploading to Cloudflare…');
  // Until its secrets are set, the relay answers nobody.
  const out = await must('Uploading', wrangler(['deploy']));
  const origin = /https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev/.exec(out)?.[0];
  if (!origin) throw new Error(`Cloudflare did not say where the site is. Is a workers.dev address chosen in the dashboard (Workers & Pages)?\n${out.trim().split('\n').slice(-8).join('\n')}`);
  await putSecrets(secrets);
  return { origin };
}
