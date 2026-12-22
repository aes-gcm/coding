// What a release is, and how it is known to be genuine: a signed description, and an archive with the hash that the
// description names. coding works without asking, so whoever could slip in an update would have the whole computer. The
// key that signs is not on GitHub.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

/** Public keys (Ed25519, base64) that releases may be signed with. */
export const KEYS = ['KurtPYbp7VWZLILDpI9erBmXd7KRwVyMY2OJ0UwVviU='];
export const RELEASES = 'https://github.com/aes-gcm/coding/releases';

export interface Release {
  version: string;
  file: string;
  size: number;
  sha256: string;
  /** The oldest Node.js it runs on. */
  node: string;
}

const VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;
export const isVersion = (v: string): boolean => VERSION.test(v);

/** Above 0: `a` is newer. */
export function compareVersions(a: string, b: string): number {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number)) as [number[], number[]];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

/** What exactly is signed: never anything another signature of the same key could be about. */
export const signedBytes = (description: string): Buffer => Buffer.from(`coding release\n${description}`);

const publicKey = (raw: string) => createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(raw, 'base64')]), format: 'der', type: 'spki' });

/** Reads latest.json. Throws unless one of `keys` signed it. */
export function readRelease(text: string, keys: string[] = KEYS): Release {
  let j: { release?: unknown; signature?: unknown };
  try {
    j = JSON.parse(text) as typeof j;
  } catch {
    throw new Error('The description of the release cannot be read.');
  }
  const { release, signature } = j ?? {};
  if (typeof release !== 'string' || typeof signature !== 'string') throw new Error('The description of the release cannot be read.');
  const s = Buffer.from(signature, 'base64');
  if (!keys.some((k) => verify(null, signedBytes(release), publicKey(k), s))) throw new Error('The release is not signed by coding. Nothing was installed.');
  const r = JSON.parse(release) as Release;
  if (!isVersion(r.version) || !/^[\w.-]+\.tar\.gz$/.test(r.file) || !/^[0-9a-f]{64}$/.test(r.sha256) || !(r.size > 0) || !isVersion(r.node)) throw new Error('The description of the release is incomplete.');
  return r;
}

/** The files of a release's archive, once it is the one that was signed for. */
export function openArchive(r: Release, archive: Buffer): Map<string, { data: Buffer; run: boolean }> {
  if (archive.length !== r.size || createHash('sha256').update(archive).digest('hex') !== r.sha256) throw new Error('The download is damaged. Nothing was installed.');
  return untar(gunzipSync(archive, { maxOutputLength: 200 * 1024 * 1024 }));
}

/** Plain files of a tar archive. Anything else in it, or a name that leads out of the folder, is refused. */
export function untar(tar: Buffer): Map<string, { data: Buffer; run: boolean }> {
  const out = new Map<string, { data: Buffer; run: boolean }>();
  const text = (from: number, to: number) => tar.toString('utf8', from, to).replace(/\0.*$/s, '');
  for (let at = 0; at + 512 <= tar.length; ) {
    if (!tar[at]) break;
    const prefix = text(at + 345, at + 500);
    const name = (prefix ? `${prefix}/` : '') + text(at, at + 100);
    const size = parseInt(text(at + 124, at + 136).trim() || '0', 8);
    const type = String.fromCharCode(tar[at + 156]!);
    if (type !== '0' || !(size >= 0) || at + 512 + size > tar.length) throw new Error(`The archive holds something unexpected: ${name}`);
    if (!name || name.split('/').some((p) => !p || p === '.' || p === '..') || /[\\:\0]/.test(name)) throw new Error(`The archive holds a bad name: ${name}`);
    out.set(name, { data: tar.subarray(at + 512, at + 512 + size), run: (parseInt(text(at + 100, at + 108).trim() || '0', 8) & 0o100) !== 0 });
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}
