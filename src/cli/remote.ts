// `coding remote`: set up remote control, link devices, see what is going on, turn it off.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { encode, renderUnicodeCompact } from 'uqr';
import { loadConfig } from '../config/config.js';
import { paths } from '../config/paths.js';
import { launcher } from '../agent/windows.js';
import { RemoteHost } from '../remote/host.js';
import { deploy, setSecrets } from '../remote/deploy.js';
import { endTask, hasTask, installService, removeService, startTask } from '../remote/service.js';
import { sameProcess } from '../util/processes.js';
import { installation, keepUpToDate } from '../update/installed.js';
import { compareVersions, isVersion } from '../update/release.js';
import { clearStatus, hasRecovery, LINK_MINUTES, listDevices, loadRemote, log, newRemote, openLink, readLog, readStatus, removeDevice, saveRemote, saveSiteVersion, siteVersion, stamp, type RemoteConfig } from '../remote/store.js';
import { forPowerShell } from '../util/win.js';

const USAGE = `coding remote: use coding from your phone

  coding remote                     what is going on
  coding remote setup               set it up: the site, this computer, your phone
  coding remote link                a QR code for one more device
  coding remote devices             linked devices
  coding remote revoke <number>     remove a device (see devices); it is cut off at once
  coding remote on | off            connect, or close everything
  coding remote ips [<address>...]  which addresses the site answers to (* for any)
  coding remote recovery            a new recovery code, for when the phone is lost
  coding remote log                 who connected and what they opened
  coding remote update              upload the site again after an update of coding
  coding remote invite              a code to add another computer
  coding remote join                add this computer; it asks for the code from invite`;

const out = (s = ''): void => void process.stdout.write(s + '\n');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function ago(ts: number): string {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 90) return 'just now';
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129_600) return `${Math.round(s / 3600)} h ago`;
  return new Date(ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Dark on light, in colours that themes of the terminal do not change. The blocks are drawn for the light squares. */
function qr(url: string): string {
  return renderUnicodeCompact(url, { ecc: 'L', border: 2 })
    .split('\n')
    .map((l) => `  \x1b[38;5;231;48;5;16m${l}\x1b[0m`)
    .join('\n');
}

async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

function need(): RemoteConfig {
  const c = loadRemote();
  if (!c) throw new Error('Remote control is not set up. Run: coding remote setup');
  return c;
}

export const cleanIps = (list: string[]): string => {
  const all = list.join(' ').split(/[\s,;]+/).filter(Boolean);
  for (const a of all) if (a !== '*' && !/^(\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?|[0-9a-f:]*:[0-9a-f:.]*(\/\d{1,3})?)$/i.test(a)) throw new Error(`"${a}" is not an address.`);
  return [...new Set(all)].join(' ');
};

/** `cli`: how to start coding, when it is not the one that runs now. */
function runArgv(cli: string[] | null = launcher()): string[] {
  const l = cli;
  if (!l) throw new Error('The coding command was not found.');
  return [...l, 'remote', 'run'];
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * Windows: wait until the background process has ended. It does by itself within about 2 s when the settings change or
 * its task ends; killed, it could not say goodbye to the devices.
 */
async function ended(): Promise<void> {
  const s = readStatus();
  if (!s) return;
  for (let i = 0; i < 25 && alive(s.pid); i++) await sleep(200);
  if (alive(s.pid) && sameProcess(s.pid, s.started)) try { process.kill(s.pid, 'SIGKILL'); } catch { /* gone */ }
  clearStatus();
}

type Say = (s: string) => void;
/** Who starts the background process with the login; tests replace it. */
export interface Service {
  install(argv: string[]): void;
  remove(): void;
}
const SYSTEM: Service = { install: installService, remove: removeService };

export async function startService(say: Say = out, cli?: string[], service: Service = SYSTEM): Promise<void> {
  // Windows starts a task only once: the old one goes first.
  if (process.platform === 'win32' && endTask()) await ended();
  service.install(runArgv(cli));
  say('Connecting…');
  for (let i = 0; i < 100; i++) {
    const s = readStatus();
    if (s?.connected) return say('This computer is connected.');
    await sleep(200);
  }
  const s = readStatus();
  say(`Not connected yet${s?.error ? `: ${s.error}` : ''}. It keeps trying; see: coding remote`);
}

/** The checksum of PNG. Node has it too, but only since 20.15. */
function crc32(b: Buffer): number {
  let c = ~0;
  for (const x of b) {
    c ^= x;
    for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return ~c >>> 0;
}

/** The code as a picture: 16 dots a square, with the wide margin that cameras look for. */
function qrPicture(url: string): Buffer {
  const { data, size } = encode(url, { ecc: 'M', border: 4 });
  const dots = 16;
  const row = (y: number) => Buffer.concat([Buffer.of(0), Buffer.from(data[y]!.flatMap((dark) => Array<number>(dots).fill(dark ? 0 : 255)))]);
  const pixels = Buffer.concat(Array.from({ length: size * dots }, (_, y) => row(Math.floor(y / dots))));
  const chunk = (type: string, body: Buffer) => {
    const b = Buffer.concat([Buffer.from(type, 'latin1'), body]);
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(body.length);
    sum.writeUInt32BE(crc32(b));
    return Buffer.concat([length, b, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size * dots, 0);
  head.writeUInt32BE(size * dots, 4);
  head[8] = 8; // bits a dot; the zeros after it: grey, no interlacing
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

/** Show a picture in the program this computer has for it. */
function showPicture(f: string): void {
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return;
  const [cmd, args] = process.platform === 'darwin' ? ['/usr/bin/open', [f]] : process.platform === 'win32' ? [join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe'), [f]] : ['xdg-open', [f]];
  spawn(cmd as string, args as string[], { stdio: 'ignore', detached: true }).on('error', () => { /* the code is in the terminal too */ }).unref();
}

async function link(c: RemoteConfig): Promise<void> {
  const before = new Set(listDevices().map((d) => d.id));
  const l = await openLink(c, 'link');
  // For the user only, like everything in this folder, and gone as soon as the code is of no use.
  const picture = join(paths.remote, 'code.png');
  const remove = () => rmSync(picture, { force: true });
  const leave = () => process.exit(1);
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  process.once('exit', remove);
  for (const s of signals) process.once(s, leave);
  out();
  out(qr(l.url));
  out();
  if (process.stdout.isTTY) {
    try {
      writeFileSync(picture, qrPicture(l.url), { mode: 0o600 });
      showPicture(picture);
      out('  The code also opens as a picture, which is easier to scan.\n');
    } catch { /* the one above does it too */ }
  }
  out('  Is coding on the phone already? Open it, tap "Scan the code" and point the phone at the code.');
  out('  If not, scan it with the iPhone camera, open the page and follow the steps there.');
  out('  An empty page means that the phone\'s address is not on the list: turn on its VPN, or see: coding remote ips');
  out(`  The code works once, for ${LINK_MINUTES} minutes. Waiting (Ctrl+C to stop waiting)…`);
  try {
    while (Date.now() < l.expires!) {
      const d = listDevices().find((x) => !before.has(x.id));
      if (d) return out(`\n  Linked: ${d.name}`);
      await sleep(500);
    }
    out('\n  The code has run out. For a new one: coding remote link');
  } finally {
    remove();
    process.off('exit', remove);
    for (const s of signals) process.off(s, leave);
  }
}

async function recovery(c: RemoteConfig): Promise<void> {
  const l = await openLink(c, 'recovery');
  out('\nRecovery code. Keep it in your password manager: with it, a new phone can be linked from anywhere, once.');
  out('Whoever has it can control this computer. Any earlier code no longer works.\n');
  out(`  ${l.code}\n`);
}

const secretsOf = (c: RemoteConfig) => ({ APP_PATH: new URL(c.site).pathname.replace(/\//g, ''), RELAY_KEY: c.relayKey, ALLOWED_IPS: c.ips });

/** Puts the site on the user's Cloudflare account, and this computer's keys into its settings. */
export async function newSite(ips: string, version: string, say: Say = out): Promise<RemoteConfig> {
  const APP_PATH = randomBytes(17).toString('base64url').slice(0, 22);
  const relayKey = randomBytes(32).toString('hex');
  const { origin } = await deploy({ APP_PATH, RELAY_KEY: relayKey, ALLOWED_IPS: ips }, say);
  const c = await newRemote({ site: `${origin}/${APP_PATH}/`, relayKey, ips });
  saveRemote(c);
  saveSiteVersion(version);
  log('Set up');
  say('The site is up.');
  return c;
}

async function setup(argv: string[], version: string): Promise<void> {
  let c = loadRemote();
  if (!c) {
    let ips = cleanIps(argv);
    if (!ips) {
      ips = cleanIps([await ask('Which addresses may open the site? (separated by spaces; * for any) ')]);
      if (!ips) throw new Error('No addresses: nobody could open the site.');
    }
    c = await newSite(ips, version);
  } else out('Remote control is set up already; linking a device.');
  await startService();
  if (!hasRecovery()) await recovery(c);
  await link(c);
}

/** Closes everything: the background process ends, and nothing starts it again. */
export async function turnOff(service: Service = SYSTEM): Promise<void> {
  saveRemote({ ...need(), on: false });
  service.remove();
  if (process.platform === 'win32') await ended();
  else {
    const s = readStatus();
    if (s) try { process.kill(s.pid); } catch { /* gone */ }
    for (let i = 0; i < 25 && readStatus(); i++) await sleep(200);
    if (readStatus()) try { process.kill(s!.pid, 'SIGKILL'); } catch { /* gone */ }
  }
  log('Turned off');
}

/** Which addresses the site answers to. */
export async function changeIps(ips: string, say: Say = out): Promise<void> {
  const c = need();
  await setSecrets({ ALLOWED_IPS: ips }, say);
  saveRemote({ ...c, ips });
  // Windows would start it again within a minute.
  if (process.platform === 'win32' && c.on && hasTask()) {
    await ended();
    startTask();
  }
  log('Changed the allowed addresses');
}

/** A code of a computer that is set up (`invite`), and what this computer keeps then. */
export async function joinWith(code: string): Promise<RemoteConfig> {
  if (loadRemote()) throw new Error('This computer is set up already.');
  let site: unknown, relayKey: unknown, ips: unknown;
  try {
    [site, relayKey, ips] = JSON.parse(Buffer.from(code.trim(), 'base64url').toString('utf8')) as unknown[];
  } catch { /* checked below */ }
  if (typeof site !== 'string' || !/^https:\/\/[^/]+\/[\w-]{16,}\/$/.test(site) || typeof relayKey !== 'string' || relayKey.length < 32 || typeof ips !== 'string') throw new Error('This is not a code from: coding remote invite');
  const c = await newRemote({ site, relayKey, ips });
  saveRemote(c);
  log('Joined');
  return c;
}
export const inviteCode = (c: RemoteConfig): string => Buffer.from(JSON.stringify([c.site, c.relayKey, c.ips])).toString('base64url');

function status(): void {
  const c = loadRemote();
  if (!c) return out(`Remote control is not set up.\n\n${USAGE}`);
  const s = readStatus();
  out(!c.on ? 'Remote control is off (coding remote on).' : s?.connected ? `Connected since ${new Date(s.since).toLocaleString('en-GB')} as "${c.name}".` : s ? `Not connected${s.error ? `: ${s.error}` : ''}. It keeps trying.` : 'On, but the background process is not running. Run: coding remote on');
  out(`Site       ${c.site}`);
  out(`Addresses  ${c.ips || 'none'}`);
  devices();
  if (!hasRecovery()) out('No recovery code. Make one with: coding remote recovery');
}

function devices(): void {
  const all = listDevices();
  if (!all.length) return out('Devices    none (coding remote link)');
  for (const [i, d] of all.entries()) out(`${i ? '          ' : 'Devices   '} ${i + 1}. ${d.name} · linked ${ago(d.added)} · last used ${ago(d.seen)}${d.push ? ' · notifications on' : ''}`);
}

/**
 * Windows: PowerShell that keeps the computer awake for as long as process `pid` runs, only on mains power (which can
 * come and go). Nothing is left of it afterwards: Windows drops the request with the thread that made it.
 */
function awakeScript(pid: number): string {
  return [
    `$p = Get-Process -Id ${pid}`,
    `$k = Add-Type -PassThru -Namespace Coding -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f); [DllImport("kernel32.dll")] public static extern bool GetSystemPowerStatus(byte[] s);'`,
    '$s = New-Object byte[] 12',
    // ES_CONTINUOUS (2147483648), with ES_SYSTEM_REQUIRED (1) on mains power. The screen may still turn off.
    'do { [void]$k::GetSystemPowerStatus($s); [void]$k::SetThreadExecutionState($(if ($s[0] -eq 1) { 2147483649 } else { 2147483648 })) } until ($p.WaitForExit(20000))',
  ].join('; ');
}

function keepAwake(): ChildProcess | undefined {
  let p: ChildProcess;
  // -s: only on mains power; -w: ends with this process.
  if (process.platform === 'darwin') p = spawn('/usr/bin/caffeinate', ['-s', '-w', String(process.pid)], { stdio: 'ignore' });
  else if (process.platform === 'win32') p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', awakeScript(process.pid)], { env: forPowerShell(), stdio: 'ignore', windowsHide: true });
  else return undefined;
  p.on('error', () => { /* it may sleep then */ });
  return p;
}

/** Windows: a task's output goes nowhere by itself, so what is printed goes to logs/remote.log. */
function printToLog(): void {
  const f = join(paths.logs, 'remote.log');
  const write = (s: unknown, enc?: unknown, cb?: unknown): boolean => {
    try {
      appendFileSync(f, `${new Date().toISOString()} ${String(s)}`);
    } catch { /* it must not stop the work */ }
    const then = typeof enc === 'function' ? enc : cb;
    if (typeof then === 'function') then();
    return true;
  };
  try {
    if (statSync(f).size > 1024 * 1024) truncateSync(f);
  } catch { /* no log yet */ }
  process.stdout.write = process.stderr.write = write as typeof process.stdout.write;
  process.on('uncaughtExceptionMonitor', (e: unknown) => void write(`${(e as Error)?.stack ?? String(e)}\n`));
}

/** Windows Terminal is started by its alias, which is in this folder; a task's PATH may lack it. */
function withWindowsApps(path: string, dir: string): string {
  const same = (p: string) => p.trim().replace(/\\+$/, '').toLowerCase();
  return path.split(';').some((p) => same(p) === same(dir)) ? path : [path, dir].filter(Boolean).join(';');
}

/** After an update the page is uploaded again, by the computer that did it before. */
async function refreshSite(c: RemoteConfig, version: string): Promise<void> {
  const last = siteVersion();
  if (!installation() || !last || !isVersion(last) || compareVersions(version, last) <= 0) return;
  try {
    await deploy(secretsOf(c), () => {}, true);
    saveSiteVersion(version);
    log(`Updated the site to ${version}`);
  } catch (e) {
    log(`The site was not updated (${(e as Error).message.split('\n')[0]}). Run: coding remote update`);
  }
}

/** The background process. `task`: started by the scheduled task on Windows. */
async function serve(version: string, task = false): Promise<number> {
  const c = loadRemote();
  if (!c) throw new Error('Remote control is not set up. Run: coding remote setup');
  const other = readStatus();
  // Windows ends it without a goodbye when the user logs off, so the status may be an old one whose number another
  // process has by now.
  if (other && other.pid !== process.pid && (process.platform !== 'win32' || sameProcess(other.pid, other.started))) throw new Error(`It is running already (process ${other.pid}).`);
  if (!c.on) return 0;
  const host = new RemoteHost(c, { version, proxy: loadConfig(paths.home).config.proxy });
  const awake = c.keepAwake ? keepAwake() : undefined;
  if (task) process.env.PATH = withWindowsApps(process.env.PATH ?? '', join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Microsoft', 'WindowsApps'));
  // Ending the task ends only this, its console host.
  const conhost = task ? process.ppid : 0;
  // A released coding: the next version is installed here too, and this process makes way for it.
  let next = '';
  const stopUpdates = keepUpToDate({
    proxy: loadConfig(paths.home).config.proxy,
    enabled: () => loadConfig(paths.home).config.autoUpdate !== false,
    ready: (v) => (next = v),
  });
  const updateSite = setTimeout(() => void refreshSite(c, version), 20_000);
  const settings = stamp('config.json');
  const code = fileURLToPath(import.meta.url);
  const built = statSync(code).mtimeMs;
  await host.start();
  return new Promise((resolve) => {
    let done = false;
    const end = () => {
      if (done) return;
      done = true;
      clearInterval(timer);
      clearTimeout(updateSite);
      stopUpdates();
      host.stop();
      awake?.kill();
      clearStatus();
      // Frames on their way (a goodbye) still leave.
      setTimeout(() => resolve(0), 300);
    };
    for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(s, end);
    const timer = setInterval(() => {
      host.check();
      // Changed settings or an updated coding: end, and be started again with them.
      let now = built;
      try {
        now = statSync(code).mtimeMs;
      } catch { /* being replaced */ }
      if (stamp('config.json') !== settings || ((now !== built || next) && host.idle) || (conhost && !alive(conhost))) end();
    }, 2000);
  });
}

export async function remoteCommand(argv: string[], version: string): Promise<number> {
  const [cmd, ...rest] = argv;
  try {
    switch (cmd) {
      case undefined:
      case 'status':
        status();
        return 0;
      case 'run':
        if (process.platform === 'win32' && rest[0] === '--task') {
          printToLog();
          return await serve(version, true);
        }
        return await serve(version);
      case 'setup':
        await setup(rest, version);
        return 0;
      case 'link':
        await link(need());
        return 0;
      case 'devices':
        devices();
        return 0;
      case 'revoke': {
        need();
        const want = rest.join(' ').trim().toLowerCase();
        const all = listDevices();
        const named = all.filter((x) => x.name.toLowerCase() === want);
        const d = named.length === 1 ? named[0] : /^\d+$/.test(want) ? all[Number(want) - 1] : undefined;
        if (!want || !d) throw new Error(`Which device? ${all.map((x, i) => `${i + 1}. ${x.name}`).join(', ') || 'None is linked.'}`);
        removeDevice(d.id);
        log(`Removed ${d.name}`, 'this computer');
        out(`${d.name} is removed and can no longer connect.`);
        return 0;
      }
      case 'on': {
        const c = need();
        saveRemote({ ...c, on: true });
        await startService();
        return 0;
      }
      case 'off': {
        await turnOff();
        out('Remote control is off. Nothing can connect until: coding remote on');
        if (process.platform === 'win32' && hasTask()) throw new Error('Its scheduled task could not be removed; it does nothing now. It was made in a terminal opened as administrator: run this again in one.');
        return 0;
      }
      case 'ips': {
        const c = need();
        const ips = cleanIps(rest);
        if (!ips) {
          out(c.ips || 'none');
          return 0;
        }
        await changeIps(ips);
        out(`The site answers to: ${ips}`);
        return 0;
      }
      case 'recovery':
        await recovery(need());
        return 0;
      case 'log':
        for (const e of readLog().slice(-50)) out(`${new Date(e.ts).toLocaleString('en-GB')}  ${e.what}${e.device ? ` · ${e.device}` : ''}`);
        return 0;
      case 'update': {
        const c = need();
        await deploy(secretsOf(c), out);
        saveSiteVersion(version);
        out('The site is up to date.');
        return 0;
      }
      case 'invite': {
        const c = need();
        out('On the other computer, run: coding remote join\nIt asks for this code (keep it to yourself):\n');
        out(`  ${inviteCode(c)}\n`);
        return 0;
      }
      case 'join': {
        if (loadRemote()) throw new Error('This computer is set up already.');
        // Asked for, not an argument: other users of the computer can see command lines, and shells keep them.
        if (rest.length) throw new Error('Run it without the code; it asks for it.');
        const c = await joinWith(await ask('The code from coding remote invite: '));
        await startService();
        await recovery(c);
        await link(c);
        return 0;
      }
      case 'help':
      case '--help':
      case '-h':
        out(USAGE);
        return 0;
      default:
        throw new Error(`Unknown command "${cmd}".\n\n${USAGE}`);
    }
  } catch (e) {
    process.stderr.write(`coding remote: ${(e as Error).message}\n`);
    return 1;
  }
}

export const _internals = { qr, qrPicture, cleanIps, awakeScript, withWindowsApps };
