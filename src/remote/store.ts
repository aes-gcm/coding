// What remote control keeps on this computer, in ~/.coding/remote (0700, files 0600), as plain JSON:
//   config.json    the site, this computer's address and keys
//   devices/<id>.json  a linked device: its public key and passkey. Written once, when it is linked; removing the
//                      file removes the device. Nothing else ever writes it, so nothing can bring it back.
//   state/<id>.json    what changes about a device (last used, notifications); grants nothing
//   links/<id>.json    an open link (a QR code on the screen) or the recovery code; whoever deletes it has taken it
//   status.json    what the background process is doing, for `coding remote`
//   log.jsonl      who connected and what they opened or changed
// The background process and the `coding remote` command both use these at the same time, without locks: no file is
// read, changed and written back by both.
import { chmodSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { createHmac, createECDH, randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { paths } from '../config/paths.js';
import { appendLine, atomicWriteJson, readJson, readJsonl } from '../util/fsx.js';
import { closeToOthers } from '../util/win.js';
import { fromB64u, toB64u } from './bytes.js';
import { encodeLink, linkKeys } from './link.js';
import { exportPrivate, generateKeyPair, importKeyPair, type KeyPair } from './noise.js';

export interface RemoteConfig {
  v: 1;
  /** Remote control is on: the background process stays connected. */
  on: boolean;
  /** The page, with its secret path and a slash at the end. */
  site: string;
  /** Shared by the user's computers and their relay. */
  relayKey: string;
  /** This computer's address at the relay (see relay/src/access.ts). */
  hostId: string;
  key: { private: string; public: string };
  /** For notifications (VAPID, P-256). */
  push: { private: string; public: string };
  name: string;
  /** Addresses the page answers to; kept here to set the relay's secret. */
  ips: string;
  /** A device not used for this long has to show Face ID again; at the latest after `maxHours`. */
  idleMinutes: number;
  maxHours: number;
  /** Keep the computer awake while it is on mains power. */
  keepAwake: boolean;
}

export interface PushSubscription {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface Device {
  /** Made from its key (deviceId). */
  id: string;
  name: string;
  key: string;
  credentialId: string;
  /** The passkey's public key (SPKI). */
  passkey: string;
  added: number;
  seen: number;
  push?: PushSubscription;
}

export interface OpenLink {
  id: string;
  secret: string;
  kind: 'link' | 'recovery';
  /** Recovery codes do not expire; they work once. */
  expires?: number;
  /** The device it was made on; it is worth nothing once that device is removed. */
  by?: string;
}

export interface Status {
  pid: number;
  version: string;
  started: number;
  connected: boolean;
  since: number;
  phones: number;
  error?: string;
}

export interface LogEntry {
  ts: number;
  what: string;
  device?: string;
}

export const LINK_MINUTES = 10;

/** The version of the page that this computer uploaded last; none when another computer looks after the site. */
export const siteVersion = (): string | undefined => {
  const v = readJson<{ version?: unknown }>(file('site.json'), {}).version;
  return typeof v === 'string' ? v : undefined;
};
export const saveSiteVersion = (version: string): void => save('site.json', { version });

const file = (name: string) => join(paths.remote, name);
const save = (name: string, v: unknown) => {
  const made = mkdirSync(paths.remote, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') chmodSync(paths.remote, 0o700);
  else if (made) closeToOthers(paths.remote);
  atomicWriteJson(file(name), v, 0o600);
};
const ID = /^[\w-]{16,40}$/;
/** The files of a folder, by id. */
function each<T>(folder: string): Array<[string, T]> {
  let names: string[];
  try {
    names = readdirSync(file(folder));
  } catch {
    return [];
  }
  const out: Array<[string, T]> = [];
  for (const n of names) {
    const id = n.endsWith('.json') ? n.slice(0, -5) : '';
    const v = ID.test(id) ? readJson<T | null>(file(join(folder, n)), null) : null;
    if (v && typeof v === 'object') out.push([id, v]);
  }
  return out;
}
/** True for the one caller that removed it. */
function take(name: string): boolean {
  try {
    unlinkSync(file(name));
    return true;
  } catch {
    return false;
  }
}

export function loadRemote(): RemoteConfig | null {
  const c = readJson<RemoteConfig | null>(file('config.json'), null);
  return c && c.v === 1 && c.site && c.relayKey && c.hostId && c.key?.private ? c : null;
}

export const saveRemote = (c: RemoteConfig): void => save('config.json', c);

/** A new address at the relay: random, and marked with the relay key. */
export function newHostId(relayKey: string): string {
  const raw = randomBytes(10);
  const mac = createHmac('sha256', relayKey).update('room:').update(raw).digest().subarray(0, 10);
  return Buffer.concat([raw, mac]).toString('base64url');
}

export const hostToken = (c: Pick<RemoteConfig, 'relayKey' | 'hostId'>): string => createHmac('sha256', c.relayKey).update(`host:${c.hostId}`).digest('base64url');

export async function newRemote(o: { site: string; relayKey: string; ips: string; name?: string }): Promise<RemoteConfig> {
  const k = await generateKeyPair(true);
  const p = createECDH('prime256v1');
  p.generateKeys();
  // Node leaves out leading zeros of the private number.
  const priv = Buffer.concat([Buffer.alloc(32), p.getPrivateKey()]).subarray(-32);
  return {
    v: 1,
    on: true,
    site: o.site,
    relayKey: o.relayKey,
    hostId: newHostId(o.relayKey),
    key: { private: toB64u(await exportPrivate(k)), public: toB64u(k.publicKey) },
    push: { private: priv.toString('base64url'), public: p.getPublicKey().toString('base64url') },
    name: o.name ?? hostname().replace(/\.(local|lan|home)$/i, ''),
    ips: o.ips,
    idleMinutes: 15,
    maxHours: 12,
    keepAwake: true,
  };
}

export const hostKey = (c: RemoteConfig): Promise<KeyPair> => importKeyPair(fromB64u(c.key.private), fromB64u(c.key.public));

// ---- devices ---------------------------------------------------------------------

type Identity = Omit<Device, 'seen' | 'push'>;
type DeviceState = Pick<Device, 'seen' | 'push'>;

const identity = (id: string): Identity | null => (ID.test(id) ? readJson<Identity | null>(file(join('devices', `${id}.json`)), null) : null);
const stateOf = (id: string): DeviceState => readJson<DeviceState | null>(file(join('state', `${id}.json`)), null) ?? { seen: 0 };
const whole = (d: Identity): Device => {
  const s = stateOf(d.id);
  return { ...d, seen: s.seen || d.added, ...(s.push ? { push: s.push } : {}) };
};

export const listDevices = (): Device[] =>
  each<Identity>('devices')
    .filter(([id, d]) => d.id === id && typeof d.key === 'string')
    .map(([, d]) => whole(d))
    .sort((a, b) => a.added - b.added);

export const getDevice = (id: string): Device | undefined => {
  const d = identity(id);
  return d && d.id === id && typeof d.key === 'string' ? whole(d) : undefined;
};

export function putDevice({ seen, push, ...d }: Device): void {
  save(join('state', `${d.id}.json`), { seen, ...(push ? { push } : {}) } satisfies DeviceState);
  save(join('devices', `${d.id}.json`), d);
}

/** Changes what is not part of the device's identity. */
export function updateDevice(id: string, patch: Partial<DeviceState>): void {
  if (!getDevice(id)) return;
  const { push, ...rest } = { ...stateOf(id), ...patch };
  save(join('state', `${id}.json`), { ...rest, ...(push ? { push } : {}) });
}

export function removeDevice(id: string): boolean {
  if (!ID.test(id) || !take(join('devices', `${id}.json`))) return false;
  take(join('state', `${id}.json`));
  return true;
}

// ---- links -------------------------------------------------------------------------

/** Links that can still be used. */
function allLinks(): OpenLink[] {
  const now = Date.now();
  return each<OpenLink>('links')
    .map(([, l]) => l)
    .filter((l) => {
      if ((l.expires === undefined || l.expires > now) && (l.by === undefined || getDevice(l.by))) return true;
      take(join('links', `${l.id}.json`));
      return false;
    });
}

/** A new link, as the address to put in a QR code. A new recovery code replaces the old one. */
export async function openLink(c: RemoteConfig, kind: OpenLink['kind'], by?: string): Promise<{ url: string; code: string; expires?: number }> {
  const secret = crypto.getRandomValues(new Uint8Array(16));
  const expires = kind === 'link' ? Date.now() + LINK_MINUTES * 60_000 : undefined;
  const link: OpenLink = { id: toB64u((await linkKeys(secret)).id), secret: toB64u(secret), kind, ...(expires ? { expires } : {}), ...(by ? { by } : {}) };
  // One QR code at a time, one recovery code at a time.
  for (const l of allLinks()) if (l.kind === kind) take(join('links', `${l.id}.json`));
  save(join('links', `${link.id}.json`), link);
  const code = encodeLink({ host: fromB64u(c.hostId), key: fromB64u(c.key.public), secret });
  return { url: `${c.site}#p=${code}`, code, ...(expires ? { expires } : {}) };
}

export const findLink = (id: string): OpenLink | undefined => allLinks().find((l) => l.id === id);

/** Takes a link: true for one caller only, since it works once. */
export const takeLink = (id: string): boolean => ID.test(id) && take(join('links', `${id}.json`));

export const hasRecovery = (): boolean => allLinks().some((l) => l.kind === 'recovery');

// ---- status and log ------------------------------------------------------------------

export const saveStatus = (s: Status): void => save('status.json', s);

/** The status of a running background process. */
export function readStatus(): Status | null {
  const s = readJson<Status | null>(file('status.json'), null);
  if (!s || !Number.isInteger(s.pid)) return null;
  try {
    process.kill(s.pid, 0);
    return s;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM' ? s : null;
  }
}

export const clearStatus = (): void => rmSync(file('status.json'), { force: true });

/** Control characters, and ones that show nothing or turn the text around. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\u2028\u2029]/gu;
export const printable = (s: string): string => s.replace(UNSEEN, '');

export function log(what: string, device?: string): void {
  try {
    if (mkdirSync(paths.remote, { recursive: true, mode: 0o700 }) && process.platform === 'win32') closeToOthers(paths.remote);
    const f = file('log.jsonl');
    try {
      if (statSync(f).size > 1024 * 1024) renameSync(f, file('log.old.jsonl'));
    } catch { /* no log yet */ }
    appendLine(f, { ts: Date.now(), what: printable(what).slice(0, 500), ...(device ? { device: printable(device) } : {}) } satisfies LogEntry);
    if (process.platform !== 'win32') chmodSync(f, 0o600);
  } catch { /* the log must not stop the work */ }
}

export const readLog = (): LogEntry[] => readJsonl<LogEntry>(file('log.jsonl'));

/** Changes when the file does; for noticing what the command changed. */
export function stamp(name: 'config.json'): string {
  try {
    return readFileSync(file(name), 'utf8');
  } catch {
    return '';
  }
}
