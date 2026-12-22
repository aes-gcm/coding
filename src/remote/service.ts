// Starting the background process with the user's login, and keeping it running.
//   macOS    a LaunchAgent (it must run in the user's session to open windows)
//   Linux    a systemd user service
//   Windows  a scheduled task in the user's own session (a Windows service could not show windows)
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { launchEnvArgs } from '../cli/launch-env.js';
import { paths } from '../config/paths.js';
import { system32, userSid } from '../util/win.js';

export const LABEL = 'sh.coding.remote';

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** argv: how to start `coding remote run`. */
export function launchAgent(argv: string[], env: Record<string, string>, logFile: string): string {
  const str = (s: string) => `<string>${xml(s)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${str(LABEL)}
  <key>ProgramArguments</key><array>${argv.map(str).join('')}</array>
  <key>EnvironmentVariables</key><dict>${Object.entries(env).map(([k, v]) => `<key>${xml(k)}</key>${str(v)}`).join('')}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
  <key>WorkingDirectory</key>${str(homedir())}
  <key>StandardOutPath</key>${str(logFile)}
  <key>StandardErrorPath</key>${str(logFile)}
</dict>
</plist>
`;
}

export function systemdUnit(argv: string[], env: Record<string, string>): string {
  const q = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%').replace(/\$/g, '$$$$')}"`;
  return `[Unit]
Description=coding remote control
After=graphical-session.target

[Service]
ExecStart=${argv.map(q).join(' ')}
${Object.entries(env).map(([k, v]) => `Environment=${q(`${k}=${v}`)}\n`).join('')}Restart=always
RestartSec=10

[Install]
WantedBy=default.target
`;
}

/** One argument of a Windows command line, quoted as programs read it. */
const winArg = (s: string) => (/[\s"]/.test(s) || !s ? `"${s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"` : s);

/**
 * The scheduled task, for `schtasks /create /xml`. `user`: a SID, or DOMAIN\name. It starts when that user logs on,
 * runs in their session with their normal rights, and has no time limit. The second trigger is what keeps it running:
 * every minute the task is started if it is not running. (RestartOnFailure is not enough: Windows does not count a
 * program that ended, with whatever exit code, as a failure of the task.)
 */
export function scheduledTask(argv: string[], user: string, cwd: string): string {
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Remote control of coding sessions. Turn it off with: coding remote off</Description></RegistrationInfo>
  <Triggers>
    <LogonTrigger><Enabled>true</Enabled><UserId>${xml(user)}</UserId></LogonTrigger>
    <TimeTrigger><Repetition><Interval>PT1M</Interval></Repetition><StartBoundary>2020-01-01T00:00:00</StartBoundary><Enabled>true</Enabled></TimeTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author"><UserId>${xml(user)}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <IdleSettings><StopOnIdleEnd>false</StopOnIdleEnd><RestartOnIdle>false</RestartOnIdle></IdleSettings>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>5</Priority>
    <RestartOnFailure><Interval>PT1M</Interval><Count>255</Count></RestartOnFailure>
  </Settings>
  <Actions Context="Author">
    <Exec><Command>${xml(argv[0]!)}</Command><Arguments>${xml(argv.slice(1).map(winArg).join(' '))}</Arguments><WorkingDirectory>${xml(cwd)}</WorkingDirectory></Exec>
  </Actions>
</Task>
`;
}

const run = (cmd: string, args: string[]): void => void execFileSync(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'], timeout: 20_000 });
const attempt = (cmd: string, args: string[]): boolean => {
  try {
    run(cmd, args);
    return true;
  } catch {
    return false;
  }
};

const plist = () => join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
const unit = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'systemd', 'user', 'coding-remote.service');

function environment(): Record<string, string> {
  const home = process.env.CODING_HOME?.trim();
  // Enough to find the system's own tools; windows get the user's login shell.
  return { PATH: `${dirname(process.execPath)}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`, ...(home ? { CODING_HOME: home } : {}) };
}

// ---- Windows ---------------------------------------------------------------------------

const schtasks = (...args: string[]) => run(system32('schtasks.exe'), args);
/** All users of the computer share the names of tasks. */
const task = () => `coding remote control (${userInfo().username})`;

/** Windows: whether the task exists. */
export const hasTask = (): boolean => attempt(system32('schtasks.exe'), ['/query', '/tn', task()]);

/** Windows: end the running task, if any. Only its console host ends with it; `coding remote run --task` notices that. */
export const endTask = (): boolean => attempt(system32('schtasks.exe'), ['/end', '/tn', task()]);

/** Windows: start the task now, not within a minute. */
export const startTask = (): boolean => attempt(system32('schtasks.exe'), ['/run', '/tn', task()]);

function installTask(argv: string[]): void {
  const home = process.env.CODING_HOME?.trim();
  const [node, script, ...rest] = argv as [string, string, ...string[]];
  // node is a console program. A console host without a window runs it: nothing shows, not even for a moment.
  const all = [system32('conhost.exe'), '--headless', node, script, ...launchEnvArgs(home ? { CODING_HOME: home } : {}), ...rest, '--task'];
  const bad = all.find((a) => /%[^%]+%/.test(a));
  if (bad) throw new Error(`Windows would read a part of this path as a variable: ${bad}`);
  const f = join(paths.tmp, `task-${process.pid}.xml`);
  mkdirSync(paths.tmp, { recursive: true });
  try {
    writeFileSync(f, `\ufeff${scheduledTask(all, userSid(), homedir())}`, { encoding: 'utf16le', mode: 0o600 });
    schtasks('/create', '/tn', task(), '/xml', f, '/f');
    schtasks('/run', '/tn', task());
  } catch (e) {
    // The text is in the language and the code page of the system.
    const why = String((e as { stderr?: Buffer }).stderr ?? e).trim();
    throw new Error(`Windows did not start the background process${why && !why.includes('\ufffd') ? `: ${why}` : '.'}${hasTask() ? '\nIf it was set up in a terminal opened as administrator, use one now as well.' : ''}`);
  } finally {
    rmSync(f, { force: true });
  }
}

/** Install and start it (again). Throws with the reason when it cannot. */
export function installService(argv: string[]): void {
  if (process.platform === 'darwin') {
    const domain = `gui/${userInfo().uid}`;
    mkdirSync(dirname(plist()), { recursive: true });
    writeFileSync(plist(), launchAgent(argv, environment(), join(paths.logs, 'remote.log')), { mode: 0o600 });
    attempt('launchctl', ['bootout', `${domain}/${LABEL}`]);
    // The old one takes a moment to go.
    for (let i = 0; ; i++) {
      try {
        run('launchctl', ['bootstrap', domain, plist()]);
        return;
      } catch (e) {
        if (i >= 10) throw new Error(`macOS did not start the background process: ${String((e as { stderr?: Buffer }).stderr ?? e).trim()}`);
        execFileSync('sleep', ['0.5']);
      }
    }
  }
  if (process.platform === 'linux') {
    mkdirSync(dirname(unit()), { recursive: true });
    writeFileSync(unit(), systemdUnit(argv, environment()), { mode: 0o600 });
    // Windows can only be opened with the desktop's addresses, which the service does not have by itself.
    attempt('systemctl', ['--user', 'import-environment', 'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS']);
    try {
      run('systemctl', ['--user', 'daemon-reload']);
      run('systemctl', ['--user', 'enable', 'coding-remote.service']);
      run('systemctl', ['--user', 'restart', 'coding-remote.service']);
    } catch (e) {
      throw new Error(`systemd did not start the background process: ${String((e as { stderr?: Buffer }).stderr ?? e).trim()}`);
    }
    return;
  }
  if (process.platform === 'win32') return installTask(argv);
  throw new Error('Starting with the computer is not supported on this system yet. Run: coding remote run');
}

export function removeService(): void {
  if (process.platform === 'darwin') {
    attempt('launchctl', ['bootout', `gui/${userInfo().uid}/${LABEL}`]);
    rmSync(plist(), { force: true });
  } else if (process.platform === 'linux' && existsSync(unit())) {
    attempt('systemctl', ['--user', 'disable', '--now', 'coding-remote.service']);
    rmSync(unit(), { force: true });
    attempt('systemctl', ['--user', 'daemon-reload']);
  } else if (process.platform === 'win32') attempt(system32('schtasks.exe'), ['/delete', '/tn', task(), '/f']);
}
