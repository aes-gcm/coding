// What the QR code (and a recovery code) carries, and the first frame of a connection.
//
// A link: version, the computer's address at the relay, its public key, and a secret. The secret never leaves
// the two devices: the computer finds the open link by an id made from it, and the handshake proves that the
// other side has it. The link stands after the # of the page's address, which browsers do not send to servers.
import { concat, equal, fromB64u, sha256, toB64u, utf8, type Bytes } from './bytes.js';

export const LINK_VERSION = 1;
export const HOST_ID_LEN = 20;
export const DEVICE_ID_LEN = 16;
const KEY_LEN = 32;
const SECRET_LEN = 16;
const LINK_LEN = 1 + HOST_ID_LEN + KEY_LEN + SECRET_LEN;

export interface Link {
  /** The computer's address at the relay. */
  host: Bytes;
  key: Bytes;
  secret: Bytes;
}

export function encodeLink(l: Link): string {
  return toB64u(concat(Uint8Array.of(LINK_VERSION), l.host, l.key, l.secret));
}

/** Reads a link from a scanned or pasted text: the page's address with #p=…, or the code alone. */
export function parseLink(text: string): Link | null {
  const t = text.trim();
  const code = /[#&]p=([A-Za-z0-9_-]+)/.exec(t)?.[1] ?? (/^[A-Za-z0-9_-]+$/.test(t) ? t : null);
  if (!code) return null;
  let b: Bytes;
  try {
    b = fromB64u(code);
  } catch {
    return null;
  }
  if (b.length !== LINK_LEN || b[0] !== LINK_VERSION) return null;
  return { host: b.slice(1, 1 + HOST_ID_LEN), key: b.slice(1 + HOST_ID_LEN, 1 + HOST_ID_LEN + KEY_LEN), secret: b.slice(1 + HOST_ID_LEN + KEY_LEN) };
}

/** The handshake secret and the public name of a link's secret. */
export async function linkKeys(secret: Bytes): Promise<{ psk: Bytes; id: Bytes }> {
  return { psk: await sha256(utf8('coding-remote link key'), secret), id: (await sha256(utf8('coding-remote link id'), secret)).slice(0, DEVICE_ID_LEN) };
}

export const FRAME = { connect: 1, link: 2, accept: 3, refuse: 4 } as const;
export type Refusal = 'unknown-device' | 'unknown-link' | 'bad-handshake' | 'busy' | 'version';

/** First frame of a device: what it wants, its id (or the link's), and the first handshake message. */
export function firstFrame(kind: 'connect' | 'link', id: Bytes, message: Bytes): Bytes {
  return concat(Uint8Array.of(FRAME[kind], LINK_VERSION), id, message);
}

export function parseFirstFrame(b: Bytes): { kind: 'connect' | 'link'; version: number; id: Bytes; message: Bytes } | null {
  const kind = b[0] === FRAME.connect ? 'connect' : b[0] === FRAME.link ? 'link' : null;
  if (!kind || b.length < 2 + DEVICE_ID_LEN + 48) return null;
  return { kind, version: b[1]!, id: b.slice(2, 2 + DEVICE_ID_LEN), message: b.slice(2 + DEVICE_ID_LEN) };
}

/** Ties the handshake to its purpose, the computer and the device: a frame moved elsewhere fails there. */
export function prologue(kind: 'connect' | 'link', host: Bytes, id: Bytes): Bytes {
  return concat(utf8('coding-remote'), Uint8Array.of(LINK_VERSION, FRAME[kind]), host, id);
}

/**
 * What the passkey signs: one Face ID can open several computers, so it covers a list of connection bindings, and
 * each computer looks for its own in it.
 */
export async function unlockChallenge(bindings: Bytes[]): Promise<Bytes> {
  return sha256(utf8('coding-remote unlock'), ...bindings);
}

export async function challengeCovers(challenge: Bytes, bindings: Bytes[], mine: Bytes): Promise<boolean> {
  if (!bindings.length || bindings.length > 50 || bindings.some((b) => b.length !== 32)) return false;
  return bindings.some((b) => equal(b, mine)) && equal(challenge, await unlockChallenge(bindings));
}
