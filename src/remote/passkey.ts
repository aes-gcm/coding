// Checks a passkey signature (WebAuthn assertion) on the computer: that Face ID, Touch ID or the device code was
// used just now, on our page, for this very connection.
import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import { equal, fromB64u, fromUtf8, sha256, type Bytes } from './bytes.js';
import { challengeCovers } from './link.js';

export interface Assertion {
  credentialId: string;
  authenticatorData: string;
  clientDataJSON: string;
  signature: string;
  /** Bindings of all the connections this signature opens. */
  bindings: string[];
}

/** The credential's public key (SPKI, base64url), as the browser gives it. Throws unless it is of a kind we accept. */
export function passkeyKey(spki: string): KeyObject {
  const k = createPublicKey({ key: Buffer.from(fromB64u(spki)), format: 'der', type: 'spki' });
  const curve = k.asymmetricKeyDetails?.namedCurve;
  if (k.asymmetricKeyType === 'ec' && curve === 'prime256v1') return k;
  if (k.asymmetricKeyType === 'rsa' && (k.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048) return k;
  if (k.asymmetricKeyType === 'ed25519') return k;
  throw new Error('Unsupported passkey type.');
}

const USER_PRESENT = 0x01;
const USER_VERIFIED = 0x04;

/** Throws, saying why, unless the assertion is good. */
export async function verifyAssertion(a: Assertion, o: { credentialId: string; publicKey: string; origin: string; binding: Bytes }): Promise<void> {
  for (const k of ['credentialId', 'authenticatorData', 'clientDataJSON', 'signature'] as const) if (typeof a?.[k] !== 'string') throw new Error('Incomplete passkey answer.');
  if (!Array.isArray(a.bindings) || a.bindings.some((b) => typeof b !== 'string')) throw new Error('Incomplete passkey answer.');
  if (a.credentialId !== o.credentialId) throw new Error('This passkey does not belong to this device.');
  const clientData = fromB64u(a.clientDataJSON);
  const c = JSON.parse(fromUtf8(clientData)) as { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown };
  if (c.type !== 'webauthn.get') throw new Error('Not a sign-in signature.');
  if (c.origin !== o.origin || c.crossOrigin === true) throw new Error('The signature was made on another site.');
  if (typeof c.challenge !== 'string' || !(await challengeCovers(fromB64u(c.challenge), a.bindings.map(fromB64u), o.binding))) {
    throw new Error('The signature is for another connection.');
  }
  const data = fromB64u(a.authenticatorData);
  if (data.length < 37 || !equal(data.subarray(0, 32), new Uint8Array(createHash('sha256').update(new URL(o.origin).hostname).digest()))) {
    throw new Error('The signature is for another site.');
  }
  const flags = data[32]!;
  if (!(flags & USER_PRESENT) || !(flags & USER_VERIFIED)) throw new Error('Face ID, Touch ID or the device code is required.');
  const key = passkeyKey(o.publicKey);
  const signed = Buffer.concat([data, await sha256(clientData)]);
  if (!verify(key.asymmetricKeyType === 'ed25519' ? null : 'sha256', signed, key, fromB64u(a.signature))) throw new Error('The passkey signature is wrong.');
}
