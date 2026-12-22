// The installer on a clean computer, for continuous integration: a release made here, signed with a key made here, served
// from here, and installed with install.sh or install.ps1.
//   node test/install-check.mjs [--no-node]     without a Node.js on the PATH, so that the installer has to bring one
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const WIN = process.platform === 'win32';
const bare = process.argv.includes('--no-node');
const repo = fileURLToPath(new URL('..', import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'install check '));
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
writeFileSync(join(tmp, 'key.pem'), privateKey.export({ format: 'pem', type: 'pkcs8' }));
execFileSync(process.execPath, ['scripts/release.mjs', join(tmp, 'out'), '--key', join(tmp, 'key.pem')], { cwd: repo, stdio: 'inherit' });
const { version } = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
const server = http.createServer((q, r) => {
  const f = join(tmp, 'out', q.url.split('/').at(-1));
  r.writeHead(existsSync(f) ? 200 : 404).end(existsSync(f) ? readFileSync(f) : '');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));

const home = join(tmp, 'home');
mkdirSync(join(home, 'AppData', 'Local'), { recursive: true });
const hasNode = (d) => existsSync(join(d, WIN ? 'node.exe' : 'node'));
const path = (process.env.PATH ?? process.env.Path ?? '').split(delimiter).filter((d) => d && !(bare && hasNode(d))).join(delimiter);
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(path|psmodulepath)$/i.test(k)));
Object.assign(env, { PATH: path, HOME: home, USERPROFILE: home, LOCALAPPDATA: join(home, 'AppData', 'Local'), SHELL: '/bin/zsh', CODING_INSTALL_BASE: `http://127.0.0.1:${server.address().port}`, CODING_INSTALL_KEY: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64') });
// As people do it: the text of the script, handed to the shell.
const script = join(repo, WIN ? 'install.ps1' : 'install.sh');
const [cmd, args] = WIN ? ['powershell.exe', ['-NoProfile', '-Command', `Get-Content -Raw -LiteralPath '${script}' | iex; coding --version`]] : ['/bin/sh', ['-c', `cat '${script}' | sh && "$HOME/.local/bin/coding" --version`]];
const said = await new Promise((resolve) => {
  const p = spawn(cmd, args, { env, stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  p.stdout.on('data', (d) => (out += d));
  p.on('exit', () => resolve(out));
});
console.log(said);
server.close();
assert.equal(said.trim().split(/\r?\n/).at(-1), version, 'the command starts it');
const root = WIN ? join(home, 'AppData', 'Local', 'Programs', 'coding') : join(home, '.local', 'share', 'coding');
assert.equal(existsSync(join(root, 'node')), bare, 'Node.js is brought only when there is none');
if (WIN && process.env.CI) {
  const user = execFileSync('powershell.exe', ['-NoProfile', '-Command', "[Environment]::GetEnvironmentVariable('Path', 'User')"], { encoding: 'utf8' }).trim();
  assert.equal(user.split(';')[0], join(root, 'bin'), 'the PATH of new terminals');
}
console.log(`installed ${version}${bare ? ', with its own Node.js' : ''}`);
