// Makes a release: node scripts/release.mjs <out folder> [--key <file>] [--publish <notes file>]
// The folder gets the archive, its signed description (latest.json) and the installer. The version is package.json's.
// The key that signs is in ~/.config/coding-release/key.pem, on the computer of the maintainer only; the public half
// is in src/update/release.ts. Without it nobody can publish an update that installed copies accept, also not with
// access to the repository.
//   node scripts/release.mjs --files <folder>   only the files of the program, unsigned: mac/build.sh puts them into the app
import { build } from 'esbuild';
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args.splice(args.indexOf(name), 2)[1] : undefined);
const keyFile = option('--key') ?? join(homedir(), '.config', 'coding-release', 'key.pem');
const notes = option('--publish');
const filesOnly = option('--files');
const out = filesOnly ?? args[0];
if (!out) throw new Error('Where to? node scripts/release.mjs <out folder>');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const { version } = pkg;
const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim();
if (notes) {
  if (git('status', '--porcelain')) throw new Error('There are changes that are not committed.');
  git('fetch', '-q', 'origin');
  if (git('rev-parse', 'HEAD') !== git('rev-parse', 'origin/main')) throw new Error('This is not what is on GitHub (origin/main).');
}

const load = async (entry) => {
  const r = await build({ entryPoints: [join(root, entry)], bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'error' });
  return import(`data:text/javascript;base64,${Buffer.from(r.outputFiles[0].text).toString('base64')}`);
};
const { KEYS, openArchive, readRelease, signedBytes } = await load('src/update/release.ts');
const key = filesOnly ? null : createPrivateKey(readFileSync(keyFile));
const publicKey = key && createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
if (notes && !KEYS.includes(publicKey)) throw new Error('Installed copies do not know this key (KEYS in src/update/release.ts).');

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const node = (...a) => execFileSync(process.execPath, a, { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
node('scripts/build-web.mjs');

// ---- the program, and what it is made of ----------------------------------------------------------------------------

const bundled = await build({
  entryPoints: [join(root, 'src/main.ts')], bundle: true, platform: 'node', format: 'esm', target: 'node20', legalComments: 'none', logLevel: 'warning', write: false, metafile: true, absWorkingDir: root,
  define: { __CODING_VERSION__: JSON.stringify(version) },
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
const page = await build({ entryPoints: [join(root, 'web/src/main.tsx')], bundle: true, write: false, metafile: true, absWorkingDir: root, outdir: 'x', jsx: 'automatic', jsxImportSource: 'preact', logLevel: 'error', define: { MARK: '[]' } });
const packages = new Set([...Object.keys(bundled.metafile.inputs), ...Object.keys(page.metafile.inputs)].map((f) => /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(f)?.[1]).filter(Boolean));
const licenses = [...packages].sort().map((dir) => {
  const p = JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'));
  const f = readdirSync(join(root, dir)).find((x) => /^(licen[sc]e|copying)/i.test(x));
  if (!f && !p.license) throw new Error(`${p.name} has no license.`);
  return `${p.name} ${p.version} (${typeof p.license === 'string' ? p.license : 'see below'})\n\n${f ? readFileSync(join(root, dir, f), 'utf8').trim() : `Licensed under ${p.license}.`}`;
});

// ---- the archive -----------------------------------------------------------------------------------------------------

const files = new Map();
const add = (name, data, run = false) => files.set(name, { data: Buffer.from(data), run });
const addFolder = (dir) => {
  for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
    const p = `${dir}/${e.name}`;
    if (e.isDirectory()) addFolder(p);
    else add(p, readFileSync(join(root, p)));
  }
};
add('package.json', JSON.stringify({ name: pkg.name, version, type: 'module', license: pkg.license, bin: pkg.bin, engines: pkg.engines }, null, 2) + '\n');
add('bin/coding.js', readFileSync(join(root, 'bin/coding.js')), true);
add('dist/coding.js', bundled.outputFiles[0].contents);
for (const f of ['LICENSE', 'README.md']) add(f, readFileSync(join(root, f)));
add('LICENSES-OF-OTHERS.txt', `coding contains the work of others:\n\n${licenses.join(`\n\n${'-'.repeat(80)}\n\n`)}\n`);
for (const f of ['package.json', 'package-lock.json', 'wrangler.jsonc', 'tsconfig.json']) if (existsSync(join(root, 'relay', f))) add(`relay/${f}`, readFileSync(join(root, 'relay', f)));
for (const d of ['relay/src', 'relay/public']) addFolder(d);

if (filesOnly) {
  for (const [name, { data, run }] of files) {
    mkdirSync(dirname(join(out, name)), { recursive: true });
    writeFileSync(join(out, name), data, { mode: run ? 0o755 : 0o644 });
  }
  console.log(`coding ${version}: ${files.size} files in ${out}`);
  process.exit(0);
}

/** A plain tar: no owner, no dates, so that the same files always give the same archive. */
function tar(entries) {
  const parts = [];
  for (const [name, { data, run }] of entries) {
    if (Buffer.byteLength(name) > 100) throw new Error(`Too long a name for the archive: ${name}`);
    const h = Buffer.alloc(512);
    const octal = (n, at, len) => h.write(n.toString(8).padStart(len - 1, '0'), at, 'ascii');
    h.write(name, 0);
    octal(run ? 0o755 : 0o644, 100, 8);
    octal(0, 108, 8);
    octal(0, 116, 8);
    octal(data.length, 124, 12);
    octal(0, 136, 12);
    h.write('        0', 148, 'ascii');
    h.write('ustar\x0000', 257, 'latin1');
    h.write(`${h.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
    parts.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  return Buffer.concat([...parts, Buffer.alloc(1024)]);
}
const archive = gzipSync(tar([...files].sort(([a], [b]) => (a < b ? -1 : 1))), { level: 9 });
const file = `coding-${version}.tar.gz`;
const release = JSON.stringify({ version, file, size: archive.length, sha256: createHash('sha256').update(archive).digest('hex'), node: '22.19.0' });
const latest = JSON.stringify({ release, signature: sign(null, signedBytes(release), key).toString('base64') }, null, 1) + '\n';
writeFileSync(join(out, file), archive);
writeFileSync(join(out, 'latest.json'), latest);

// Read back as an installed copy will.
const back = openArchive(readRelease(latest, [publicKey]), readFileSync(join(out, file)));
if (back.size !== files.size) throw new Error('The archive does not read back.');

await build({ entryPoints: [join(root, 'src/update/setup-main.ts')], outfile: join(out, 'install.mjs'), bundle: true, minify: true, platform: 'node', format: 'esm', target: 'node20', legalComments: 'none', logLevel: 'warning', banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" } });

const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;
console.log(`coding ${version}: ${files.size} files, ${mb(archive.length)}, installer ${mb(statSync(join(out, 'install.mjs')).size)}, ${packages.size} packages of others`);

if (notes) {
  execFileSync('gh', ['release', 'create', `v${version}`, ...[file, 'latest.json', 'install.mjs'].map((f) => join(out, f)), '--target', git('rev-parse', 'HEAD'), '--title', `coding ${version}`, '--notes-file', notes], { cwd: root, stdio: 'inherit' });
}
