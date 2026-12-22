// Remote control: how the background process is started with the login, and the small print of `coding remote`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, inflateSync } from 'node:zlib';
import decodeQR from 'qr/decode.js';
import { launchAgent, scheduledTask, systemdUnit } from '../build-test/remote/service.js';
import { _internals } from '../build-test/cli/remote.js';
import * as store from '../build-test/remote/store.js';
import { sameProcess } from '../build-test/util/processes.js';
import { forPowerShell } from '../build-test/util/win.js';
import { closed } from './acl.mjs';

test('the LaunchAgent is a valid property list, whatever the paths hold', () => {
  const x = launchAgent(['/opt/node & co/node', "/Users/me/it's <here>/coding.js", 'remote', 'run'], { PATH: '/bin', CODING_HOME: '/a "b"' }, '/logs/remote.log');
  assert.match(x, /<string>\/opt\/node &amp; co\/node<\/string>/);
  if (process.platform !== 'darwin') return;
  const f = join(mkdtempSync(join(tmpdir(), 'plist-')), 'x.plist');
  writeFileSync(f, x);
  const j = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', f], { encoding: 'utf8' }));
  assert.deepEqual(j.ProgramArguments, ['/opt/node & co/node', "/Users/me/it's <here>/coding.js", 'remote', 'run']);
  assert.deepEqual([j.RunAtLoad, j.KeepAlive, j.LimitLoadToSessionType, j.EnvironmentVariables.CODING_HOME], [true, true, 'Aqua', '/a "b"']);
});

test('the systemd unit keeps special characters as they are', () => {
  const u = systemdUnit(['/usr/bin/node', '/home/me/50% "off" $HOME/coding.js', 'remote', 'run'], { PATH: '/bin' });
  assert.match(u, /^ExecStart="\/usr\/bin\/node" "\/home\/me\/50%% \\"off\\" \$\$HOME\/coding\.js" "remote" "run"$/m);
  assert.match(u, /^Restart=always$/m);
});

test('the scheduled task: in the session of the user, without limits, once, and started again; whatever the paths hold', () => {
  const argv = ['C:\\Windows\\System32\\conhost.exe', '--headless', 'C:\\Program Files\\node & co\\node.exe', 'C:\\plain\\coding.js', '--env', 'CODING_HOME=D:\\Мои <чаты>; 100% ^ "x"\\', 'remote', 'run', '--task'];
  const x = scheduledTask(argv, 'S-1-5-21-1-2-3-1001', 'C:\\Users\\O & O');
  const value = (name) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(x)?.[1];
  assert.deepEqual(['LogonType', 'RunLevel', 'MultipleInstancesPolicy', 'DisallowStartIfOnBatteries', 'StopIfGoingOnBatteries', 'ExecutionTimeLimit', 'StopOnIdleEnd'].map(value), ['InteractiveToken', 'LeastPrivilege', 'IgnoreNew', 'false', 'false', 'PT0S', 'false']);
  assert.match(x, /<LogonTrigger><Enabled>true<\/Enabled><UserId>S-1-5-21-1-2-3-1001<\/UserId><\/LogonTrigger>/, 'only when this user logs on');
  assert.match(x, /<TimeTrigger><Repetition><Interval>PT1M<\/Interval><\/Repetition>/, 'and every minute, in case it ended');
  assert.equal(value('Command'), argv[0]);
  assert.equal(value('Arguments'), '--headless "C:\\Program Files\\node &amp; co\\node.exe" C:\\plain\\coding.js --env "CODING_HOME=D:\\Мои &lt;чаты&gt;; 100% ^ \\"x\\"\\\\" remote run --task');
  assert.equal(value('WorkingDirectory'), 'C:\\Users\\O &amp; O');
});

test('Windows accepts the scheduled task, and gives the program its arguments unchanged', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
  const name = `coding test ${process.pid}`;
  const f = join(mkdtempSync(join(tmpdir(), 'task-')), 'x.xml');
  const args = ['--env', 'CODING_HOME=D:\\Мои <чаты> & co; 100% ^\\', 'C:\\plain\\'];
  // Made, looked at and removed; never started: the time trigger is turned off.
  writeFileSync(f, `\ufeff${scheduledTask([process.execPath, ...args], execFileSync('whoami', ['/user', '/fo', 'csv', '/nh'], { encoding: 'latin1', env: { ...process.env, PATH: `${process.env.SystemRoot}\\System32` } }).match(/S-1-[\d-]+/)[0], tmpdir()).replace('</StartBoundary><Enabled>true', '</StartBoundary><Enabled>false')}`, 'utf16le');
  try {
    execFileSync('schtasks', ['/create', '/tn', name, '/xml', f, '/f'], { stdio: 'pipe' });
    const back = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding = [Text.Encoding]::UTF8; $t = Get-ScheduledTask -TaskName '${name}'; $t.Actions[0].Arguments; $t.Principal.LogonType; $t.Principal.RunLevel; $t.Settings.ExecutionTimeLimit; $t.Triggers.Count`], { encoding: 'utf8', env: forPowerShell() }).trim().split(/\r?\n/);
    assert.deepEqual(back, ['--env "CODING_HOME=D:\\Мои <чаты> & co; 100% ^\\\\" C:\\plain\\', 'Interactive', 'Limited', 'PT0S', '2']);
  } finally {
    execFileSync('schtasks', ['/delete', '/tn', name, '/f'], { stdio: 'ignore' });
    rmSync(join(f, '..'), { recursive: true, force: true });
  }
});

test('Windows: a status names a process only if that one was there when it was written', () => {
  const table = [{ pid: 8, ppid: 1, created: 1000 }];
  assert.deepEqual([sameProcess(8, 1500, table), sameProcess(8, 900, table), sameProcess(9, 1500, table), sameProcess(8, 1500, [])], [true, false, false, false]);
});

test('Windows: the folder of Windows Terminal is put on the PATH, once', () => {
  const { withWindowsApps } = _internals;
  const apps = 'C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps';
  assert.equal(withWindowsApps('C:\\Windows;D:\\x', apps), `C:\\Windows;D:\\x;${apps}`);
  assert.equal(withWindowsApps('', apps), apps);
  for (const has of [`${apps.toUpperCase()}\\;C:\\Windows`, `C:\\Windows; ${apps}`]) assert.equal(withWindowsApps(has, apps), has);
});

test('Windows: the folder of the keys is closed to other users', { skip: process.platform !== 'win32' && 'Windows only' }, async () => {
  store.saveRemote(await store.newRemote({ site: 'https://x.y.workers.dev/p/', relayKey: 'k'.repeat(64), ips: '*' }));
  const r = join(process.env.CODING_HOME, 'remote');
  closed([r, join(r, 'config.json')]);
});

test('addresses for the site', () => {
  const { cleanIps } = _internals;
  assert.equal(cleanIps(['1.2.3.4, 5.6.7.8', '1.2.3.4\n2001:db8::/48']), '1.2.3.4 5.6.7.8 2001:db8::/48');
  assert.equal(cleanIps(['*']), '*');
  assert.equal(cleanIps([]), '');
  for (const bad of ['example.com', '1.2.3', 'a b']) assert.throws(() => cleanIps([bad]), /is not an address/);
});

const longUrl = `https://coding.some-account-name.workers.dev/${'x'.repeat(22)}/#p=${'A'.repeat(92)}`;

test('the QR code fits a terminal of 80 columns', () => {
  const lines = _internals.qr(longUrl).split('\n').map((l) => l.replace(/\x1b\[[\d;]*m/g, ''));
  assert.ok(lines.every((l) => [...l].length <= 64), String([...lines[0]].length));
  assert.ok(lines.length <= 32);
});

test('the QR code in the terminal is dark on light, and reads as the address', () => {
  const grey = { '38;5;231': 255, '48;5;16': 0 };
  const rows = _internals.qr(longUrl).split('\n').map((l) => /^ {2}\x1b\[(38;5;\d+);(48;5;\d+)m(.*)\x1b\[0m$/.exec(l));
  const [light, dark] = [grey[rows[0][1]], grey[rows[0][2]]];
  assert.ok(light > dark);
  const half = { ' ': [dark, dark], '█': [light, light], '▀': [light, dark], '▄': [dark, light] };
  const squares = rows.flatMap((r) => [0, 1].map((i) => [...r[3]].map((c) => half[c][i])));
  assert.ok(squares[0].every((x) => x === light), 'a light margin');
  assert.equal(readSquares(squares), longUrl);
});

test('the picture of the QR code is a PNG that reads as the address', () => {
  const png = _internals.qrPicture(longUrl);
  assert.equal(png.subarray(0, 8).toString('latin1'), '\x89PNG\r\n\x1a\n');
  const parts = {};
  for (let at = 8; at < png.length; ) {
    const n = png.readUInt32BE(at);
    const body = png.subarray(at + 4, at + 8 + n);
    assert.equal(png.readUInt32BE(at + 8 + n), crc32(body), 'checksum');
    parts[body.subarray(0, 4)] = body.subarray(4);
    at += 12 + n;
  }
  const side = parts.IHDR.readUInt32BE(0);
  assert.deepEqual([parts.IHDR.readUInt32BE(4), ...parts.IHDR.subarray(8)], [side, 8, 0, 0, 0, 0]);
  const raw = inflateSync(parts.IDAT);
  assert.equal(raw.length, side * (side + 1));
  const rows = Array.from({ length: side }, (_, y) => [...raw.subarray(y * (side + 1) + 1, (y + 1) * (side + 1))]);
  assert.equal(readSquares(rows, 1), longUrl);
});

/** Read a QR code from rows of grey values, each drawn `k` dots wide and high. */
function readSquares(rows, k = 8) {
  const [width, height] = [rows[0].length * k, rows.length * k];
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set([...Array(3).fill(rows[Math.floor(y / k)][Math.floor(x / k)]), 255], (y * width + x) * 4);
  return decodeQR({ width, height, data });
}

test("a computer's address carries the relay's mark; its token follows from both", async () => {
  const c = await store.newRemote({ site: 'https://x.y.workers.dev/p/', relayKey: 'k'.repeat(64), ips: '*' });
  const raw = Buffer.from(c.hostId, 'base64url');
  assert.equal(raw.length, 20);
  assert.deepEqual(raw.subarray(10), createHmac('sha256', c.relayKey).update('room:').update(raw.subarray(0, 10)).digest().subarray(0, 10));
  assert.equal(store.hostToken(c), createHmac('sha256', c.relayKey).update(`host:${c.hostId}`).digest('base64url'));
  assert.equal(Buffer.from(c.push.private, 'base64url').length, 32);
  assert.notEqual((await store.newRemote({ site: c.site, relayKey: c.relayKey, ips: '*' })).hostId, c.hostId);
});
