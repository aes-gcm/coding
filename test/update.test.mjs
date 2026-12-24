// Releases and updates: only what is signed is installed, whole or not at all, and the next start uses it.
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { compareVersions, KEYS, openArchive, readRelease, signedBytes, untar } from '../build-test/update/release.js';
import { current, install, installation, keepUpToDate, latest, launcherOf } from '../build-test/update/installed.js';
import { addToPath, writeCommand } from '../build-test/update/setup.js';

const WIN = process.platform === 'win32';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 8000) => { for (const end = Date.now() + ms; !(await f()); await sleep(15)) if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); };
const temp = (n) => mkdtempSync(join(tmpdir(), `${n}-`));
const pair = generateKeyPairSync('ed25519');
const raw = (k) => k.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
const keys = [raw(pair.publicKey)];

const entry = (name, data, { type = '0', mode = 0o644, size } = {}) => {
  const h = Buffer.alloc(512);
  h.write(name, 0);
  h.write(`${mode.toString(8).padStart(7, '0')}\0`, 100);
  h.write(`${(size ?? data.length).toString(8).padStart(11, '0')}\0`, 124);
  h.write(type, 156);
  return Buffer.concat([h, Buffer.from(data), Buffer.alloc((512 - (data.length % 512)) % 512)]);
};
const program = (v, more = '') => `${more}\nif (process.argv[2] === '--version') console.log('${v}'); else console.log('running ${v}', ...process.argv.slice(2));\n`;
/** A release as scripts/release.mjs makes it, with a program that only says its version. */
function make(version, { code = program(version), node = '18.0.0', key = pair.privateKey } = {}) {
  const archive = gzipSync(Buffer.concat([entry('package.json', '{"type":"module"}'), entry('bin/coding.js', code, { mode: 0o755 }), entry('dist/deep/x.js', '1'), Buffer.alloc(1024)]));
  const release = JSON.stringify({ version, file: `coding-${version}.tar.gz`, size: archive.length, sha256: createHash('sha256').update(archive).digest('hex'), node });
  return { archive, latest: JSON.stringify({ release, signature: sign(null, signedBytes(release), key).toString('base64') }) };
}

const web = { files: new Map(), asked: [] };
const server = http.createServer((q, r) => {
  web.asked.push(q.url);
  const f = web.files.get(q.url);
  r.writeHead(f ? 200 : 404).end(f);
});
let source;
const publish = (version, o) => {
  const m = make(version, o);
  web.files.set('/latest/download/latest.json', m.latest);
  web.files.set(`/download/v${version}/coding-${version}.tar.gz`, m.archive);
  return m;
};
const start = (root, ...a) => execFileSync(process.execPath, [launcherOf(root), ...a], { encoding: 'utf8' }).trim();
before(async () => {
  delete process.env.CODING_NO_UPDATE;
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  source = { base: `http://127.0.0.1:${server.address().port}`, keys };
});
after(() => server.close());
beforeEach(() => {
  web.files.clear();
  web.asked = [];
});

describe('what is accepted', () => {
  test('versions in order', () => {
    assert.ok(compareVersions('0.10.0', '0.9.9') > 0 && compareVersions('1.0.0', '0.99.99') > 0 && compareVersions('1.2.3', '1.2.3') === 0 && compareVersions('1.2.3', '1.2.4') < 0);
  });

  test('only what one of the keys signed', () => {
    const m = make('1.0.0');
    assert.equal(readRelease(m.latest, keys).version, '1.0.0');
    assert.throws(() => readRelease(m.latest, KEYS), /not signed by coding/, 'the key that ships is another one');
    const other = generateKeyPairSync('ed25519');
    assert.throws(() => readRelease(make('1.0.0', { key: other.privateKey }).latest, keys), /not signed/);
    const j = JSON.parse(m.latest);
    assert.throws(() => readRelease(JSON.stringify({ ...j, release: j.release.replace('1.0.0', '9.0.0') }), keys), /not signed/);
    // The same bytes, signed for something else.
    assert.throws(() => readRelease(JSON.stringify({ release: j.release, signature: sign(null, Buffer.from(j.release), pair.privateKey).toString('base64') }), keys), /not signed/);
    for (const bad of ['', '{}', 'null', '[]', '{"release":1}', '<html>']) assert.throws(() => readRelease(bad, keys), /cannot be read/, bad);
  });

  test('a signed description that names something else than a file is refused too', () => {
    const signed = (o) => { const release = JSON.stringify({ version: '1.0.0', file: 'a.tar.gz', size: 1, sha256: 'a'.repeat(64), node: '20.0.0', ...o }); return JSON.stringify({ release, signature: sign(null, signedBytes(release), pair.privateKey).toString('base64') }); };
    assert.ok(readRelease(signed({}), keys));
    for (const o of [{ version: '../1' }, { version: '1.0' }, { file: '../a.tar.gz' }, { file: 'a.zip' }, { sha256: 'x' }, { size: 0 }, { node: '' }]) assert.throws(() => readRelease(signed(o), keys), /incomplete/, JSON.stringify(o));
  });

  test('an archive that is not the one described', () => {
    const m = make('1.0.0');
    const r = readRelease(m.latest, keys);
    assert.deepEqual([...openArchive(r, m.archive).keys()], ['package.json', 'bin/coding.js', 'dist/deep/x.js']);
    const changed = Buffer.from(m.archive);
    changed[100] ^= 1;
    assert.throws(() => openArchive(r, changed), /damaged/);
    assert.throws(() => openArchive(r, m.archive.subarray(1)), /damaged/);
  });

  test('names that lead out of the folder, links and cut off files', () => {
    for (const name of ['../x', 'a/../../x', '/etc/x', 'a//b', './x', 'a\\..\\x', 'C:x']) assert.throws(() => untar(entry(name, 'x')), /bad name/, name);
    for (const type of ['1', '2', '5', 'x']) assert.throws(() => untar(entry('x', '', { type })), /something unexpected/, type);
    assert.throws(() => untar(entry('x', 'abc', { size: 5000 })), /something unexpected/);
  });
});

describe('installing', () => {
  test('the first one, and the next one: the same command starts what is current', async () => {
    const root = temp('root');
    publish('0.1.0');
    await install(root, await latest(source), source);
    assert.equal(start(root, 'a b', '--c'), 'running 0.1.0 a b --c');
    if (!WIN) assert.ok(statSync(join(root, 'versions/0.1.0/bin/coding.js')).mode & 0o100);
    publish('0.2.0');
    await install(root, await latest(source), source);
    assert.deepEqual([current(root), start(root, '--version')], ['0.2.0', '0.2.0']);
    assert.deepEqual(installation(join(root, 'versions/0.2.0/dist/coding.js')), { root, version: '0.2.0' });
    assert.equal(installation(join(root, 'dist/coding.js')), null);
    assert.equal(installation(), null, 'this is a clone');
  });

  test('a package.json in the home folder does not make Node.js warn at every start', async () => {
    const home = temp('home');
    writeFileSync(join(home, 'package.json'), '{"name":"mine"}');
    const root = join(home, 'share', 'coding');
    publish('0.1.0');
    await install(root, await latest(source), source);
    const r = spawnSync(process.execPath, [launcherOf(root), '--version'], { encoding: 'utf8' });
    assert.deepEqual([r.stdout.trim(), r.stderr], ['0.1.0', '']);
  });

  test('a damaged download, or a version that does not start, changes nothing', async () => {
    const root = temp('root');
    publish('0.1.0');
    await install(root, await latest(source), source);
    publish('0.2.0');
    web.files.set('/download/v0.2.0/coding-0.2.0.tar.gz', Buffer.from('nonsense'));
    await assert.rejects(install(root, await latest(source), source), /damaged/);
    publish('0.3.0', { code: 'throw new Error("no")' });
    await assert.rejects(install(root, await latest(source), source), /does not start on this computer\. Nothing was changed/);
    publish('0.4.0', { node: '99.0.0' });
    await assert.rejects(install(root, await latest(source), source), /needs Node\.js 99\.0\.0/);
    assert.deepEqual([start(root, '--version'), readdirSync(join(root, 'versions'))], ['0.1.0', ['0.1.0']]);
  });

  test('several sessions at once', async () => {
    const root = temp('root');
    publish('0.1.0');
    const r = await latest(source);
    await Promise.all(Array.from({ length: 6 }, () => install(root, r, source)));
    assert.deepEqual([start(root, '--version'), readdirSync(join(root, 'versions'))], ['0.1.0', ['0.1.0']]);
  });

  test('old versions go, but not the last two', async () => {
    const root = temp('root');
    for (const v of ['0.1.0', '0.2.0', '0.9.0', '0.10.0', '0.11.0']) {
      publish(v);
      await install(root, await latest(source), source);
    }
    assert.deepEqual(readdirSync(join(root, 'versions')).sort(), ['0.10.0', '0.11.0', '0.9.0']);
  });

  test('without a readable "current" the newest one starts', async () => {
    const root = temp('root');
    for (const v of ['0.9.0', '0.10.0']) {
      publish(v);
      await install(root, await latest(source), source);
    }
    for (const bad of ['', '../../x', '7.7.7']) {
      writeFileSync(join(root, 'current'), bad);
      assert.equal(start(root, '--version'), '0.10.0', bad);
    }
  });
});

describe('by itself', () => {
  const fresh = async () => {
    const root = temp('root');
    publish('0.1.0');
    await install(root, await latest(source), source);
    web.asked = [];
    return { root, version: '0.1.0' };
  };
  const watch = (here, o = {}) => {
    const told = [];
    const failed = [];
    const stop = keepUpToDate({ ...source, here, enabled: () => true, ready: (v) => told.push(v), failed: (e) => failed.push(e.message), firstMs: 0, everyMs: 40, askEveryMs: 60, startAgeMs: 0, ...o });
    return { told, failed, stop };
  };

  test('a new release is there for the next start, and is told once', async () => {
    const here = await fresh();
    publish('0.2.0');
    const w = watch(here);
    await until(() => w.told.length, 'the news');
    await sleep(200);
    w.stop();
    assert.deepEqual([w.told, start(here.root, '--version')], [['0.2.0'], '0.2.0']);
  });

  test('nothing new: nothing is told or downloaded; an older one is not gone back to', async () => {
    const here = await fresh();
    let w = watch(here);
    await until(() => web.asked.length > 1, 'questions');
    w.stop();
    assert.ok(web.asked.every((u) => u.endsWith('latest.json')));
    publish('0.0.9');
    w = watch(here);
    await sleep(200);
    w.stop();
    assert.deepEqual([w.told, start(here.root, '--version')], [[], '0.1.0']);
  });

  test('turned off, or in a clone: nobody is asked', async () => {
    const here = await fresh();
    publish('0.2.0');
    const off = watch(here, { enabled: () => false });
    const clone = watch(null);
    process.env.CODING_NO_UPDATE = '1';
    const none = watch(here);
    delete process.env.CODING_NO_UPDATE;
    await sleep(200);
    for (const w of [off, clone, none]) w.stop();
    assert.deepEqual([web.asked, off.told, clone.told, none.told], [[], [], [], []]);
  });

  test('ten windows opened together ask once; all hear of it', async () => {
    const here = await fresh();
    publish('0.2.0');
    const all = Array.from({ length: 10 }, () => watch(here, { startAgeMs: 60_000, askEveryMs: 60_000 }));
    // The first install has just asked nobody: there is no trace of a question yet.
    await until(() => all.every((w) => w.told.length), 'all of them');
    for (const w of all) w.stop();
    assert.equal(web.asked.filter((u) => u.endsWith('latest.json')).length, 1);
  });

  test('no network, or a forged release: it goes on as it is', async () => {
    const here = await fresh();
    publish('0.2.0', { key: generateKeyPairSync('ed25519').privateKey });
    const w = watch(here);
    await until(() => w.failed.length, 'the refusal');
    web.files.clear();
    await until(() => w.failed.some((f) => /No release was found/.test(f)), 'the missing file');
    w.stop();
    assert.match(w.failed[0], /not signed by coding/);
    assert.deepEqual([w.told, start(here.root, '--version')], [[], '0.1.0']);
  });
});

describe('the command', () => {
  test('it starts coding, also when its Node.js has gone; a link that was there is replaced, not followed', { skip: WIN && 'Unix only' }, async () => {
    const root = temp("it's a root");
    publish('0.1.0');
    await install(root, await latest(source), source);
    const bin = temp('bin');
    const clone = join(temp('clone'), 'coding.js');
    writeFileSync(clone, 'mine');
    symlinkSync(clone, join(bin, 'coding'));
    writeCommand(root, process.execPath, bin);
    const run = (env) => execFileSync(join(bin, 'coding'), ['x y'], { encoding: 'utf8', env }).trim();
    assert.equal(run({ PATH: '/usr/bin:/bin' }), 'running 0.1.0 x y');
    assert.equal(readFileSync(clone, 'utf8'), 'mine');
    writeCommand(root, '/gone/node', bin);
    assert.equal(run({ PATH: `${join(process.execPath, '..')}:/usr/bin:/bin` }), 'running 0.1.0 x y');
  });

  test('on Windows', { skip: !WIN && 'Windows only' }, async () => {
    const root = temp('it is a root');
    publish('0.1.0');
    await install(root, await latest(source), source);
    const dir = writeCommand(root, process.execPath, '');
    assert.equal(execFileSync('cmd.exe', ['/d', '/s', '/c', `""${join(dir, 'coding.cmd')}" "x y""`], { encoding: 'utf8', windowsVerbatimArguments: true }).trim(), 'running 0.1.0 x y');
  });

  test('the PATH of new terminals, once, in the file of the shell', { skip: WIN && 'Unix only' }, () => {
    const h = temp('home');
    const bin = join(h, '.local', 'bin');
    writeFileSync(join(h, '.zshrc'), 'alias a=b');
    for (let i = 0; i < 2; i++) assert.equal(addToPath(bin, { PATH: '/bin', SHELL: '/bin/zsh' }, h), join(h, '.zshrc'));
    assert.equal(readFileSync(join(h, '.zshrc'), 'utf8'), 'alias a=b\n\n# coding\nexport PATH="$HOME/.local/bin:$PATH"\n');
    assert.match(readFileSync(addToPath(bin, { PATH: '/bin', SHELL: '/usr/bin/fish' }, h), 'utf8'), /fish_add_path "\$HOME\/\.local\/bin"/);
    assert.equal(addToPath(bin, { PATH: `/bin:${bin}`, SHELL: '/bin/zsh' }, h), null);
    assert.match(addToPath(bin, { PATH: '/bin' }, h), /\.profile$/);
  });

  test('install.sh, with a release as it is really made', { skip: WIN && 'Unix only' }, async () => {
    const repo = fileURLToPath(new URL('..', import.meta.url));
    const out = temp('release');
    const key = join(temp('key'), 'key.pem');
    writeFileSync(key, pair.privateKey.export({ format: 'pem', type: 'pkcs8' }));
    execFileSync(process.execPath, ['scripts/release.mjs', out, '--key', key], { cwd: repo, stdio: 'pipe' });
    const { version } = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
    for (const f of ['latest.json', 'install.mjs']) web.files.set(`/latest/download/${f}`, readFileSync(join(out, f)));
    web.files.set(`/download/v${version}/coding-${version}.tar.gz`, readFileSync(join(out, `coding-${version}.tar.gz`)));
    const home = temp('home');
    const env = { HOME: home, SHELL: '/bin/zsh', PATH: `${join(process.execPath, '..')}:/usr/bin:/bin`, CODING_INSTALL_BASE: source.base, CODING_INSTALL_KEY: keys[0] };
    const sh = () => new Promise((ok, no) => { const p = execFile('/bin/sh', { env, encoding: 'utf8' }, (e, so, se) => (e ? no(new Error(se || so)) : ok(so))); p.stdin.end(readFileSync(join(repo, 'install.sh'))); });
    const said = await sh();
    assert.match(said, new RegExp(`Installing coding ${version}…[\\s\\S]*Open a new terminal and run: {2}coding`));
    const run = (...a) => execFileSync(join(home, '.local/bin/coding'), a, { encoding: 'utf8', env: { ...env, CODING_NO_UPDATE: '1' } }).trim();
    assert.equal(run('--version'), version);
    assert.match(run('--help'), /coding update/);
    const place = join(home, '.local/share/coding/versions', version);
    assert.ok(existsSync(join(place, 'relay/public/app.js')) && existsSync(join(place, 'LICENSE')));
    assert.match(readFileSync(join(place, 'LICENSES-OF-OTHERS.txt'), 'utf8'), /preact .*\(MIT\)/);
    assert.match(await sh(), /is installed already; repairing it/);
    env.CODING_INSTALL_KEY = '';
    await assert.rejects(sh(), /not signed by coding/, 'the real key did not sign this one');
  });
});
