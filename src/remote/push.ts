// Notifications through the phone's own push service (Web Push). The text is encrypted for the device (RFC 8291,
// aes128gcm), so Apple passes it on without being able to read it; the request is signed with this computer's key
// (VAPID, RFC 8292).
import { createCipheriv, createECDH, createHmac, createPrivateKey, randomBytes, sign, type ECDH } from 'node:crypto';
import { netFetch } from '../net/http.js';
import type { PushSubscription, RemoteConfig } from './store.js';

const hmac = (key: Buffer, ...data: Buffer[]) => createHmac('sha256', key).update(Buffer.concat(data)).digest();
const b64 = (s: string) => Buffer.from(s, 'base64url');

/** The encrypted body. `salt` and `ecdh` are given by tests only. */
export function encryptPush(sub: Pick<PushSubscription, 'p256dh' | 'auth'>, text: string, salt = randomBytes(16), ecdh?: ECDH): Buffer {
  const own = ecdh ?? createECDH('prime256v1');
  if (!ecdh) own.generateKeys();
  const theirs = b64(sub.p256dh);
  const mine = own.getPublicKey();
  const ikm = hmac(hmac(b64(sub.auth), own.computeSecret(theirs)), Buffer.from('WebPush: info\0'), theirs, mine, Buffer.from([1]));
  const prk = hmac(salt, ikm);
  const key = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);
  const c = createCipheriv('aes-128-gcm', key, nonce);
  const body = Buffer.concat([c.update(text, 'utf8'), c.update(Buffer.from([2])), c.final(), c.getAuthTag()]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(4096);
  return Buffer.concat([salt, size, Buffer.from([mine.length]), mine, body]);
}

export function vapidHeader(keys: RemoteConfig['push'], endpoint: string, subject: string, now = Date.now()): string {
  const pub = b64(keys.public);
  const key = createPrivateKey({ key: { kty: 'EC', crv: 'P-256', d: keys.private, x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') }, format: 'jwk' });
  const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const data = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })}`;
  return `vapid t=${data}.${sign('sha256', Buffer.from(data), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}, k=${keys.public}`;
}

export function validSubscription(s: unknown): PushSubscription | null {
  const x = s as Partial<PushSubscription> | null;
  if (!x || typeof x.endpoint !== 'string' || typeof x.p256dh !== 'string' || typeof x.auth !== 'string') return null;
  if (!/^https:\/\//.test(x.endpoint) || x.endpoint.length > 2000 || b64(x.p256dh).length !== 65 || b64(x.auth).length !== 16) return null;
  return { endpoint: x.endpoint, p256dh: x.p256dh, auth: x.auth };
}

export interface Notification {
  title: string;
  body: string;
  /** Opened when tapped: the session. */
  sid?: string;
  /** A newer notification with the same tag replaces this one. */
  tag?: string;
}

/** 'gone': the device no longer takes notifications (the app was removed, or they were turned off). */
export async function sendPush(c: RemoteConfig, sub: PushSubscription, n: Notification): Promise<'sent' | 'gone' | string> {
  // Read by the service worker, or by iOS itself without one (declarative web push).
  const navigate = `${c.site}#${n.sid ? `s=${c.hostId}.${n.sid}` : ''}`;
  const text = JSON.stringify({ web_push: 8030, notification: { title: n.title.slice(0, 120), body: n.body.slice(0, 400), navigate, ...(n.tag ? { tag: n.tag } : {}), silent: false } });
  try {
    const r = await netFetch(sub.endpoint, {
      method: 'POST',
      headers: {
        authorization: vapidHeader(c.push, sub.endpoint, new URL(c.site).origin),
        'content-encoding': 'aes128gcm',
        'content-type': 'application/octet-stream',
        ttl: '43200',
        urgency: 'high',
      },
      body: encryptPush(sub, text) as unknown as BodyInit,
      signal: AbortSignal.timeout(20_000),
    });
    if (r.status === 404 || r.status === 410) return 'gone';
    return r.ok ? 'sent' : `The push service answered ${r.status}.`;
  } catch (e) {
    return (e as Error).message;
  }
}
