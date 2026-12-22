// The Windows code paths, checked on any system: finding Git Bash, Git Bash's paths, the command line of a new
// Windows Terminal tab or console window, programs found on PATH the way cmd finds them, the process table, the
// rename Windows refuses for a moment, a session that stops when asked to, keys as the Windows console sends
// them, and glyphs Windows Terminal draws in the text colour.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { forPowerShell } from '../build-test/util/win.js';
import { findGitBash, isWslBash, msysToWindows, cmdQuote, cmdProgram, windowsCommand, bashQuote } from '../build-test/util/shell.js';
import { takeLaunchEnv, launchEnvArgs } from '../build-test/cli/launch-env.js';
import { wtArgs } from '../build-test/agent/windows.js';
import { parseProcessTable, ancestors, descendants } from '../build-test/util/processes.js';
import { renameRetrying } from '../build-test/util/fsx.js';
import { ripgrepCandidates } from '../build-test/tools/search.js';
import { KeyParser } from '../build-test/tui/terminal.js';
import { glyphs, keyNames } from '../build-test/tui/symbols.js';
import { TextPrompt } from '../build-test/tui/widgets.js';
import { pastedImageFiles, imageFromFile } from '../build-test/tui/image-files.js';
import { FILE_LIST_SCRIPT } from '../build-test/tui/clipboard.js';
import { holdToTalk } from '../build-test/config/config.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

describe('Git Bash', () => {
  const GIT = 'C:\\Program Files\\Git';
  const look = (files, where = {}, env = {}) => ({
    env: { ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local', ...env },
    exists: (p) => files.includes(p),
    where: (name) => where[name] ?? [],
  });

  test('found next to the git on PATH, then in the usual install folders', () => {
    const bash = `${GIT}\\bin\\bash.exe`;
    assert.equal(findGitBash(undefined, look([bash], { git: [`${GIT}\\cmd\\git.exe`] })), bash);
    assert.equal(findGitBash(undefined, look([bash], { git: [`${GIT}\\mingw64\\bin\\git.exe`] })), bash, 'git from mingw64\\bin');
    assert.equal(findGitBash(undefined, look([bash])), bash, '%ProgramFiles%\\Git');
    const user = 'C:\\Users\\me\\AppData\\Local\\Programs\\Git\\bin\\bash.exe';
    assert.equal(findGitBash(undefined, look([user])), user, '%LocalAppData%\\Programs\\Git');
    assert.equal(findGitBash(undefined, look([])), null);
  });

  test('the setting first, then CODING_GIT_BASH_PATH; a bare name is looked up on PATH', () => {
    const mine = 'D:\\tools\\git\\bin\\bash.exe';
    const env = 'E:\\git\\bin\\bash.exe';
    const std = `${GIT}\\bin\\bash.exe`;
    const files = [mine, env, std];
    assert.equal(findGitBash(mine, look(files, {}, { CODING_GIT_BASH_PATH: env })), mine);
    assert.equal(findGitBash(undefined, look(files, {}, { CODING_GIT_BASH_PATH: env })), env);
    assert.equal(findGitBash(`"${mine}"`, look(files)), mine, 'quotes around the path');
    assert.equal(findGitBash('D:\\nothing\\bash.exe', look(files)), std, 'a setting that points nowhere is passed over');
    assert.equal(findGitBash('bash', look(files, { bash: ['C:\\Windows\\System32\\bash.exe', mine] })), mine);
  });

  test("WSL's bash is never taken", () => {
    const wsl = ['C:\\Windows\\System32\\bash.exe', 'C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\bash.exe'];
    for (const p of wsl) assert.ok(isWslBash(p), p);
    assert.ok(!isWslBash(`${GIT}\\bin\\bash.exe`));
    assert.equal(findGitBash(wsl[0], look(wsl, { bash: wsl, git: [] }, { CODING_GIT_BASH_PATH: wsl[1] })), null);
    assert.equal(findGitBash('bash', look(wsl, { bash: wsl })), null);
  });

  test('its paths: /c/… and C:/… are C:\\…, /tmp is the temp folder; others stay', () => {
    assert.equal(msysToWindows('/c/Users/me/project'), 'C:\\Users\\me\\project');
    assert.equal(msysToWindows('/d'), 'D:\\');
    assert.equal(msysToWindows('/c/'), 'C:\\');
    assert.equal(msysToWindows('C:/Users/me'), 'C:\\Users\\me');
    assert.equal(msysToWindows('/tmp', 'C:\\Temp'), 'C:\\Temp');
    assert.equal(msysToWindows('/tmp/sub/out.txt', 'C:\\Temp'), 'C:\\Temp\\sub\\out.txt');
    for (const same of ['C:\\Users\\me', 'src/app.ts', '/usr/bin/env', '/cd/x', 'relative']) assert.equal(msysToWindows(same), same);
  });

  test('a path quoted for bash survives quotes', () => {
    assert.equal(bashQuote("C:/Users/O'Brien/x"), `'C:/Users/O'\\''Brien/x'`);
  });
});

describe('a new window on Windows', () => {
  test('--env pairs at the front go to the environment; the rest stays', () => {
    const env = {};
    const rest = takeLaunchEnv(['--env', 'CODING_HOME=C:\\Users\\me\\x=y', '--env', 'CODING_SPAWN=ab12', '--resume', 'c1'], env);
    assert.deepEqual(rest, ['--resume', 'c1']);
    assert.deepEqual(env, { CODING_HOME: 'C:\\Users\\me\\x=y', CODING_SPAWN: 'ab12' });
    const other = {};
    assert.deepEqual(takeLaunchEnv(['--env', 'PATH=x', 'hi'], other), ['--env', 'PATH=x', 'hi'], 'only coding\'s own variables');
    assert.deepEqual(other, {});
    assert.deepEqual(takeLaunchEnv(['send', '--env', 'CODING_HOME=x'], other), ['send', '--env', 'CODING_HOME=x'], 'only at the front');
    assert.deepEqual(launchEnvArgs({ CODING_SPAWN: 't', CODING_ADDRESS: 'Агент 4' }), ['--env', 'CODING_SPAWN=t', '--env', 'CODING_ADDRESS=Агент 4']);
  });

  test('wt: a new tab in this window, with ";" escaped (wt reads it as its next command)', () => {
    assert.deepEqual(wtArgs(['C:\\node.exe', 'coding.js', '--name', 'a;b'], 'Агент 4', 'C:\\work;x'), [
      '-w', '0', 'nt', '-d', 'C:\\work\\;x', '--title', 'Агент 4', 'C:\\node.exe', 'coding.js', '--name', 'a\\;b',
    ]);
  });

  test('cmd: every argument quoted and its special characters escaped', () => {
    assert.equal(cmdQuote('Агент 4'), '^"Агент^ 4^"');
    assert.equal(cmdQuote('a&b|c%PATH%'), '^"a^&b^|c^%PATH^%^"');
    assert.equal(cmdQuote('say "hi"'), '^"say^ \\^"hi\\^"^"');
    assert.equal(cmdQuote('C:\\dir\\'), '^"C:\\dir\\\\^"', 'a trailing backslash is doubled before the closing quote');
    assert.equal(cmdQuote('x&y', true), '^^^"x^^^&y^^^"', 'twice for a batch file that passes it on');
    assert.equal(cmdProgram('C:\\Program Files\\nodejs\\npx.cmd'), 'C:\\Program^ Files\\nodejs\\npx.cmd');
  });
});

describe('programs on PATH, as cmd finds them', () => {
  const env = { Path: 'C:\\nodejs;C:\\tools', PATHEXT: '.COM;.EXE;.BAT;.CMD', ComSpec: 'C:\\Windows\\system32\\cmd.exe' };
  const files = ['C:\\nodejs\\npx', 'C:\\nodejs\\npx.cmd', 'C:\\nodejs\\node.exe', 'C:\\tools\\srv.exe', 'C:\\proj\\node_modules\\.bin\\mcp.cmd', 'C:\\work\\run.bat'];
  const exists = (p) => files.includes(p);

  test('an .exe runs as it is; a .cmd through cmd.exe, with its line as it is', () => {
    assert.deepEqual(windowsCommand('srv', ['--port', '1'], env, 'C:\\work', exists), { file: 'C:\\tools\\srv.exe', args: ['--port', '1'], verbatim: false });
    assert.deepEqual(windowsCommand('node.exe', [], env, 'C:\\work', exists).file, 'C:\\nodejs\\node.exe');
    const npx = windowsCommand('npx', ['-y', 'some-server@1.0'], env, 'C:\\work', exists);
    assert.deepEqual(npx, { file: 'C:\\Windows\\system32\\cmd.exe', args: ['/d', '/s', '/c', '"C:\\nodejs\\npx.cmd ^"-y^" ^"some-server@1.0^""'], verbatim: true });
    assert.match(windowsCommand('C:\\proj\\node_modules\\.bin\\mcp.cmd', ['a&b'], env, 'C:\\work', exists).args[3], /\^\^\^"a\^\^\^&b\^\^\^"/, 'npm shims get it twice');
    assert.equal(windowsCommand('.\\run', [], env, 'C:\\work', exists).args[3], '"C:\\work\\run.bat"', 'a relative path is from the server folder');
  });

  test('nothing found: null (reported as "Command not found")', () => {
    assert.equal(windowsCommand('definitely-not-a-command-xyz', [], env, 'C:\\work', exists), null);
    assert.equal(windowsCommand('C:\\nope\\srv', [], env, 'C:\\work', exists), null);
  });

  test('ripgrep: rg on PATH, then where winget, scoop and Chocolatey put it', () => {
    const c = ripgrepCandidates('win32', { LOCALAPPDATA: 'C:\\L', USERPROFILE: 'C:\\U', ProgramData: 'C:\\P' });
    assert.deepEqual(c, ['rg', 'rg.exe', 'C:\\L\\Microsoft\\WinGet\\Links\\rg.exe', 'C:\\U\\scoop\\shims\\rg.exe', 'C:\\P\\chocolatey\\bin\\rg.exe']);
    assert.deepEqual(ripgrepCandidates('darwin', {}), ['rg', '/opt/homebrew/bin/rg', '/usr/local/bin/rg', '/usr/bin/rg']);
  });
});

describe('the process table', () => {
  // 10 → 20 → 30 (30 started 40, which exited: 40's children keep the id); 50 reuses an old id 99.
  const table = parseProcessTable([
    '10 1 1000', '20 10 2000', '30 20 3000', '41 40 4100', '42 41 4200', '60 30 3500', 'junk line', '99 30 500', '7 7 0',
  ].join('\r\n'));

  test('parsed, and the parents of a process, nearest first', () => {
    assert.equal(table.length, 8);
    assert.deepEqual(table[0], { pid: 10, ppid: 1, created: 1000 });
    assert.deepEqual(ancestors(table, 30), [30, 20, 10]);
    assert.deepEqual(ancestors(table, 7), [7], 'a process that is its own parent');
  });

  test('descendants, also under an exited parent; a reused id is not one', () => {
    assert.deepEqual(descendants(table, 30, 2900), [60], '99 is older than 30: a reused id');
    assert.deepEqual(descendants(table, 40, 4000), [41, 42], '40 has exited; its tree is still found');
    assert.deepEqual(descendants(table, 10, 900), [20, 30, 60]);
  });
});

describe('files on Windows', () => {
  test('a rename refused for a moment (EPERM: a reader has the file open) is tried again', () => {
    let calls = 0;
    const flaky = () => {
      if (++calls < 4) throw Object.assign(new Error('busy'), { code: 'EPERM' });
    };
    renameRetrying('a', 'b', flaky);
    assert.equal(calls, 4);
    assert.throws(() => renameRetrying('a', 'b', () => { throw Object.assign(new Error('gone'), { code: 'ENOENT' }); }), /gone/, 'other errors at once');
    const t0 = Date.now();
    assert.throws(() => renameRetrying('a', 'b', () => { throw Object.assign(new Error('held'), { code: 'EBUSY' }); }, 100), /held/);
    assert.ok(Date.now() - t0 < 1000, 'within its time budget');
  });

  test('a session stops when asked to (Windows has no SIGTERM), and its mail stays for the next one', async () => {
    const { LiveSession, requestStop, deliver, mailId, listLive } = await import('../build-test/store/live.js');
    const s = new LiveSession(mkdtempSync(join(tmpdir(), 'stop-')), { title: 'Stopper' });
    let stopped = 0;
    s.onStop = () => {
      stopped++;
      s.close();
    };
    const got = [];
    s.onMail = (m) => got.push(m.text);
    try {
      deliver({ id: mailId(), from: { id: 'x', name: 'x', cwd: '/' }, to: s.id, text: 'before', ts: Date.now() });
      s.drain();
      assert.deepEqual(got, ['before']);
      requestStop(s.id);
      deliver({ id: mailId(), from: { id: 'x', name: 'x', cwd: '/' }, to: s.id, text: 'after', ts: Date.now() });
      for (let i = 0; i < 100 && !stopped; i++) await sleep(30);
      assert.equal(stopped, 1);
      assert.deepEqual(got, ['before'], 'it stops first');
      assert.ok(!listLive().some((r) => r.id === s.id), 'its record is gone');
    } finally {
      s.close();
    }
  });
});

describe('pasted image files', () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'coding images ')));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const file = (name) => {
    const p = join(dir, name);
    writeFileSync(p, png);
    return p;
  };
  const names = ['plain.png', 'Снимок экрана (1).png', "it's #1, 50%.PNG"];
  const files = names.map(file);
  file('notes.txt');

  test('one path, quoted or not, whatever the name holds', () => {
    for (const p of files) {
      assert.deepEqual(pastedImageFiles(p), [p]);
      assert.deepEqual(pastedImageFiles(`"${p}"\n`), [p]);
    }
    const img = imageFromFile(files[1]);
    assert.equal(img.type, 'image');
    assert.ok(img.data.length > 0);
  });

  test('several files: quoted on one line, or one per line', () => {
    assert.deepEqual(pastedImageFiles(files.map((p) => `"${p}"`).join(' ')), files);
    assert.deepEqual(pastedImageFiles(files.join('\n')), files);
  });

  test('anything else stays text', () => {
    for (const t of ['', 'plain.png', `look at "${files[0]}"`, join(dir, 'missing.png'), join(dir, 'notes.txt'), `"${files[0]}" "${join(dir, 'notes.txt')}"`, dir]) {
      assert.deepEqual(pastedImageFiles(t), [], t);
    }
  });

  test('files copied in Explorer are listed by full path', { skip: process.platform !== 'win32' }, () => {
    // A stand-in Get-Clipboard: the real clipboard is not touched.
    const list = files.map((p) => `'${p.replace(/'/g, "''")}'`).join(',');
    const out = execFileSync('powershell', ['-NoProfile', '-Command', `function Get-Clipboard($Format) { Get-Item -LiteralPath ${list} }; ${FILE_LIST_SCRIPT}`], { env: forPowerShell(), encoding: 'utf8', windowsHide: true });
    assert.deepEqual(pastedImageFiles(out.replace(/\r/g, '')), files);
  });
});

describe('keys and glyphs in the Windows console', () => {
  test('Space is always held to talk on Windows, so a tap types a space', () => {
    assert.equal(holdToTalk({ key: 'space', mode: 'hold' }, true), true);
    assert.equal(holdToTalk({ key: 'space', mode: 'toggle' }, true), true);
    assert.equal(holdToTalk({ key: 'f5', mode: 'hold' }, true), false);
    // Elsewhere the setting decides, as before.
    assert.equal(holdToTalk({ key: 'space', mode: 'hold' }, false), true);
    assert.equal(holdToTalk({ key: 'space', mode: 'toggle' }, false), false);
  });

  const keys = (chunks, opts) =>
    new Promise((resolve) => {
      const out = [];
      const p = new KeyParser((e) => out.push(e), 5, opts);
      for (const c of chunks) p.feed(c);
      setTimeout(() => resolve(out.map((e) => `${e.key.ctrl ? 'ctrl+' : ''}${e.key.alt ? 'alt+' : ''}${e.key.name}`)), 20);
    });
  const win = { windowsConsole: true };

  test('Backspace is BS there and deletes a character; Ctrl+Backspace is DEL', async () => {
    assert.deepEqual(await keys(['\b', '\x7f', '\x1b\b'], win), ['backspace', 'ctrl+backspace', 'alt+backspace']);
  });
  test("a terminal's own bytes elsewhere: BS is Ctrl+Backspace, DEL is Backspace", async () => {
    assert.deepEqual(await keys(['\b', '\x7f', '\x1b\x7f']), ['ctrl+backspace', 'backspace', 'alt+backspace']);
  });
  test("libuv's F1–F5 are function keys, not text", async () => {
    assert.deepEqual(await keys(['\x1b[[A', '\x1b[[E', '\x1b[17~'], win), ['f1', 'f5', 'f6']);
  });
  test('once a key comes the way only a terminal sends it, DEL is Backspace again', async () => {
    assert.deepEqual(await keys(['\x7f', '\x1b[H', '\x7f', '\b'], win), ['ctrl+backspace', 'home', 'backspace', 'backspace']);
    assert.deepEqual(await keys(['\x1b[1~', '\x1b[4~', '\x1b[A', '\x7f'], win), ['home', 'end', 'up', 'ctrl+backspace'], "libuv's own keys change nothing");
  });
  test('Windows glyphs have no emoji among them; elsewhere they are as before', () => {
    const chars = (g) => Object.values(g).flat().join('');
    assert.deepEqual([...chars(glyphs(true))].filter((c) => /\p{Emoji}/u.test(c)), []);
    assert.deepEqual(glyphs(false), {
      bullet: '⏺',
      spinner: ['·', '✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳', '✢'],
      pause: '⏸',
      doing: '◼',
      ticked: '☑',
      prev: '◀',
      next: '▶',
    });
    assert.equal(keyNames(false).mode, 'shift+tab');
    assert.equal(keyNames(true).mode, 'alt+m');
  });
  test('Ctrl+Enter (Ctrl+J) is a new line in a multi-line prompt', () => {
    let sent = null;
    const p = new TextPrompt({ title: 't', multiline: true, onSubmit: (v) => (sent = v), onCancel: () => {} });
    for (const ch of 'ab') p.key({ name: ch, ctrl: false, alt: false, shift: false, text: ch, sequence: ch });
    p.key({ name: 'j', ctrl: true, alt: false, shift: false, sequence: '\n' });
    p.key({ name: 'c', ctrl: false, alt: false, shift: false, text: 'c', sequence: 'c' });
    p.key({ name: 'enter', ctrl: false, alt: false, shift: false, sequence: '\r' });
    assert.equal(sent, 'ab\nc');
  });
});

describe('Windows-only, on Windows', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
  test('the Bash tool runs Git Bash: cd carries over as a Windows path, and a stopped command stops', async () => {
    const { BashTool } = await import('../build-test/tools/bash.js');
    const { defaultConfig } = await import('../build-test/config/config.js');
    const dir = mkdtempSync(join(tmpdir(), 'win-bash-'));
    writeFileSync(join(dir, 'f.txt'), 'x');
    const host = { config: defaultConfig(), cwd: dir };
    const run = (command, signal = new AbortController().signal) => BashTool.run({ command }, { host, signal, progress: () => {} });
    const text = (r) => r.content.map((c) => c.text ?? '').join('');
    const r = await run('mkdir -p "sub dir" && cd "sub dir" && pwd && uname -s');
    assert.ok(!r.isError, text(r));
    assert.match(text(r), /^\/.*\/sub dir\nMINGW64_NT/, 'Git Bash, not WSL');
    assert.equal(host.cwd, realpathSync.native(join(dir, 'sub dir')), 'a Windows path (the long form of an 8.3 name like ADMINI~1)');
    assert.equal(text(await run('ls ..')).trim().split('\n').sort().join(','), 'f.txt,sub dir');
    assert.equal(text(await run(`printf 'a\\r\\nb\\r\\n'; cmd //c "echo c"`)), 'a\nb\nc', 'CRLF from Windows programs reaches the model as LF');
    const ac = new AbortController();
    const t0 = Date.now();
    setTimeout(() => ac.abort(), 500);
    const slow = await run('sleep 20; echo done', ac.signal);
    assert.ok(Date.now() - t0 < 5000, `stopped at once (${Date.now() - t0} ms)`);
    assert.match(text(slow), /interrupted/);
    assert.deepEqual(readdirSync(dir).sort(), ['f.txt', 'sub dir']);
  });

  test('hooks run in Git Bash; a hook past its timeout is stopped with what it started', async () => {
    const { Hooks } = await import('../build-test/agent/hooks.js');
    const dir = mkdtempSync(join(tmpdir(), 'win-hook-'));
    const hooks = (command, timeout) =>
      new Hooks(() => ({ PreToolUse: [{ matcher: 'Bash', hooks: [{ command, ...(timeout ? { timeout } : {}) }] }] }), () => ({ session_id: 's', transcript_path: 't', cwd: dir }));
    const blocked = await hooks(`grep -q 'rm -rf' && { echo "blocked in $(basename "$CODING_PROJECT_DIR")" >&2; exit 2; }`).run('PreToolUse', { tool_input: { command: 'rm -rf /' } }, 'Bash');
    assert.deepEqual(blocked, { block: true, messages: [], reason: `blocked in ${dir.split('\\').pop()}` });
    const t0 = Date.now();
    await hooks('sleep 20; echo late', 1).run('PreToolUse', { tool_input: {} }, 'Bash');
    assert.ok(Date.now() - t0 < 5000, `the hook was stopped at its timeout (${Date.now() - t0} ms)`);
  });
});

test('Windows PowerShell is started without the modules of PowerShell 7', () => {
  assert.deepEqual(forPowerShell({ Path: 'a', PSModulePath: 'b', PSMODULEPATH: 'c', X: 'd' }), { Path: 'a', X: 'd' });
});
