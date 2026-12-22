// Face ID (or Touch ID, or the device code) through a passkey.
import { fromB64u, random, toB64u, type Bytes } from '../../src/remote/bytes.js';
import { unlockChallenge } from '../../src/remote/link.js';
import type { Assertion } from '../../src/remote/passkey.js';
import type { LinkRequest } from '../../src/remote/api.js';

const b64 = (b: ArrayBuffer) => toB64u(new Uint8Array(b));

/** A new passkey for this device, made for one connection. */
export async function createPasskey(binding: Bytes): Promise<Pick<LinkRequest, 'credentialId' | 'passkey' | 'created'>> {
  const c = (await navigator.credentials.create({
    publicKey: {
      challenge: await unlockChallenge([binding]),
      rp: { name: 'coding', id: location.hostname },
      user: { id: random(16), name: 'coding', displayName: 'coding' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
      attestation: 'none',
    },
  })) as PublicKeyCredential;
  const r = c.response as AuthenticatorAttestationResponse;
  const spki = r.getPublicKey();
  if (!spki) throw new Error('This device made a passkey of a kind that is not supported.');
  return { credentialId: c.id, passkey: b64(spki), created: { clientDataJSON: b64(r.clientDataJSON), authenticatorData: b64(r.getAuthenticatorData()) } };
}

/** One Face ID for all these connections. */
export async function signIn(credentialId: string, bindings: Bytes[]): Promise<Assertion> {
  const c = (await navigator.credentials.get({
    publicKey: { challenge: await unlockChallenge(bindings), rpId: location.hostname, allowCredentials: [{ type: 'public-key', id: fromB64u(credentialId) }], userVerification: 'required' },
  })) as PublicKeyCredential;
  const r = c.response as AuthenticatorAssertionResponse;
  return { credentialId: c.id, authenticatorData: b64(r.authenticatorData), clientDataJSON: b64(r.clientDataJSON), signature: b64(r.signature), bindings: bindings.map(toB64u) };
}

/** The user closed the Face ID sheet, or it needs a tap first: not an error to show. */
export const cancelled = (e: unknown): boolean => ['NotAllowedError', 'AbortError'].includes((e as Error)?.name);
