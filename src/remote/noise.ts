// The Noise Protocol Framework (noiseprotocol.org, revision 34) with 25519, AESGCM and SHA256, on WebCrypto: the
// same code runs in Node and in the web page. Two patterns:
//
//   KK      every connection of a linked device: both sides already know each other's key
//   IKpsk1  linking a new device: it knows the computer's key and a one-time secret from the QR code, and
//           sends its own key; without the secret the computer rejects its very first message
//
// Both give fresh keys per connection (forward secrecy). Checked against the published test vectors
// (test/remote-crypto.test.mjs). Private keys stay CryptoKey objects, so the page can keep one it cannot read.
import { concat, sha256, utf8, type Bytes } from './bytes.js';

export interface KeyPair {
  privateKey: CryptoKey;
  /** The raw 32 bytes. */
  publicKey: Bytes;
}

export type PatternName = 'KK' | 'IKpsk1';
type Token = 'e' | 's' | 'ee' | 'es' | 'se' | 'ss' | 'psk';

const PATTERNS: Record<PatternName, { pre: Array<'is' | 'rs'>; messages: Token[][]; psk: boolean }> = {
  KK: { pre: ['is', 'rs'], messages: [['e', 'es', 'ss'], ['e', 'ee', 'se']], psk: false },
  IKpsk1: { pre: ['rs'], messages: [['e', 'es', 's', 'ss', 'psk'], ['e', 'ee', 'se']], psk: true },
};

export const DH_LEN = 32;
export const TAG_LEN = 16;
/** Longest Noise message. */
export const MAX_MESSAGE = 65535;

const EMPTY = new Uint8Array(0);

export async function generateKeyPair(extractable = false): Promise<KeyPair> {
  const k = (await crypto.subtle.generateKey({ name: 'X25519' }, extractable, ['deriveBits'])) as CryptoKeyPair;
  return { privateKey: k.privateKey, publicKey: new Uint8Array(await crypto.subtle.exportKey('raw', k.publicKey)) };
}

/** The 32 private bytes with the header PKCS #8 puts before them. */
const PKCS8 = Uint8Array.from([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20]);

export async function importKeyPair(privateRaw: Uint8Array, publicKey: Bytes): Promise<KeyPair> {
  return { privateKey: await crypto.subtle.importKey('pkcs8', concat(PKCS8, privateRaw), { name: 'X25519' }, false, ['deriveBits']), publicKey };
}

export async function exportPrivate(k: KeyPair): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.exportKey('pkcs8', k.privateKey)).slice(PKCS8.length);
}

async function dh(k: KeyPair, pub: Bytes): Promise<Bytes> {
  if (pub.length !== DH_LEN) throw new Error('Bad public key.');
  const p = await crypto.subtle.importKey('raw', pub, { name: 'X25519' }, false, []);
  // WebCrypto refuses the all-zero result of a low-order public key.
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'X25519', public: p }, k.privateKey, 256));
}

async function hmac(key: Bytes, data: Bytes): Promise<Bytes> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}

async function hkdf(ck: Bytes, ikm: Bytes, n: 2 | 3): Promise<Bytes[]> {
  const temp = await hmac(ck, ikm);
  const out: Bytes[] = [];
  let prev: Bytes = EMPTY;
  for (let i = 1; i <= n; i++) out.push((prev = await hmac(temp, concat(prev, Uint8Array.of(i)))));
  return out;
}

/** One direction of a connection: a key and a counter that both sides keep in step. */
export class CipherState {
  private n = 0;
  private constructor(private key: CryptoKey) {}

  static async create(k: Bytes): Promise<CipherState> {
    return new CipherState(await crypto.subtle.importKey('raw', k, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']));
  }

  private params(ad: Bytes): AesGcmParams {
    // The counter never repeats: a connection ends long before 2^53 messages.
    if (this.n >= Number.MAX_SAFE_INTEGER) throw new Error('Too many messages.');
    const iv = new Uint8Array(12);
    new DataView(iv.buffer).setBigUint64(4, BigInt(this.n++));
    return { name: 'AES-GCM', iv, additionalData: ad, tagLength: 128 };
  }

  /** The counter is taken when this is called, so calls may overlap. */
  async encrypt(plain: Bytes, ad: Bytes = EMPTY): Promise<Bytes> {
    return new Uint8Array(await crypto.subtle.encrypt(this.params(ad), this.key, plain));
  }

  /** Throws unless this is exactly the next message of the other side: nothing changed, repeated, or left out. */
  async decrypt(data: Bytes, ad: Bytes = EMPTY): Promise<Bytes> {
    return new Uint8Array(await crypto.subtle.decrypt(this.params(ad), this.key, data));
  }
}

export interface HandshakeOptions {
  pattern: PatternName;
  initiator: boolean;
  prologue: Bytes;
  s: KeyPair;
  /** The other side's static key, where the pattern needs it known in advance. */
  rs?: Bytes;
  psk?: Bytes;
  /** Tests only: a fixed ephemeral key. */
  e?: KeyPair;
}

export interface Established {
  send: CipherState;
  receive: CipherState;
  /** Unique to this connection and equal on both sides: what a passkey signs, to be worthless on any other. */
  binding: Bytes;
  /** The other side's static key. */
  remote: Bytes;
}

export class Handshake {
  private h!: Bytes;
  private ck!: Bytes;
  private cipher: CipherState | null = null;
  private e?: KeyPair;
  private re?: Bytes;
  private rs?: Bytes;
  private step = 0;
  private broken = false;
  private readonly pattern;

  private constructor(private o: HandshakeOptions) {
    this.pattern = PATTERNS[o.pattern];
    this.rs = o.rs;
  }

  static async create(o: HandshakeOptions): Promise<Handshake> {
    const hs = new Handshake(o);
    if (hs.pattern.psk && o.psk?.length !== 32) throw new Error('This handshake needs a 32-byte secret.');
    const name = utf8(`Noise_${o.pattern}_25519_AESGCM_SHA256`);
    hs.h = name.length <= 32 ? concat(name, new Uint8Array(32 - name.length)) : await sha256(name);
    hs.ck = hs.h;
    await hs.mixHash(o.prologue);
    for (const p of hs.pattern.pre) {
      const mine = (p === 'is') === o.initiator;
      const k = mine ? o.s.publicKey : hs.rs;
      if (!k) throw new Error('The other side\'s key is needed.');
      await hs.mixHash(k);
    }
    return hs;
  }

  private async mixHash(d: Uint8Array): Promise<void> {
    this.h = await sha256(this.h, d);
  }

  private async mixKey(ikm: Bytes): Promise<void> {
    const [ck, k] = await hkdf(this.ck, ikm, 2);
    this.ck = ck!;
    this.cipher = await CipherState.create(k!);
  }

  private async mixKeyAndHash(ikm: Bytes): Promise<void> {
    const [ck, th, k] = await hkdf(this.ck, ikm, 3);
    this.ck = ck!;
    await this.mixHash(th!);
    this.cipher = await CipherState.create(k!);
  }

  private async encryptAndHash(plain: Bytes): Promise<Bytes> {
    const c = this.cipher ? await this.cipher.encrypt(plain, this.h) : plain;
    await this.mixHash(c);
    return c;
  }

  private async decryptAndHash(data: Bytes): Promise<Bytes> {
    const p = this.cipher ? await this.cipher.decrypt(data, this.h) : data;
    await this.mixHash(data);
    return p;
  }

  private async mixDh(t: Token): Promise<void> {
    // The first letter is the initiator's key, the second the responder's.
    const [mine, theirs] = this.o.initiator ? [t[0], t[1]] : [t[1], t[0]];
    const k = mine === 'e' ? this.e : this.o.s;
    const pub = theirs === 'e' ? this.re : this.rs;
    if (!k || !pub) throw new Error('Handshake out of order.');
    await this.mixKey(await dh(k, pub));
  }

  private next(write: boolean): Token[] {
    const m = this.pattern.messages[this.step];
    if (this.broken || !m || (this.step % 2 === 0) !== (this.o.initiator === write)) throw new Error('Handshake out of order.');
    this.step++;
    // Until this message is through, a failure ends the handshake.
    this.broken = true;
    return m;
  }

  async write(payload: Bytes = EMPTY): Promise<Bytes> {
    const out: Bytes[] = [];
    for (const t of this.next(true)) {
      if (t === 'e') {
        this.e = this.o.e ?? (await generateKeyPair());
        out.push(this.e.publicKey);
        await this.mixHash(this.e.publicKey);
        if (this.pattern.psk) await this.mixKey(this.e.publicKey);
      } else if (t === 's') out.push(await this.encryptAndHash(this.o.s.publicKey));
      else if (t === 'psk') await this.mixKeyAndHash(this.o.psk!);
      else await this.mixDh(t);
    }
    out.push(await this.encryptAndHash(payload));
    this.broken = false;
    return concat(...out);
  }

  async read(data: Bytes): Promise<Bytes> {
    if (data.length > MAX_MESSAGE) throw new Error('Message too long.');
    let at = 0;
    const take = (n: number): Bytes => {
      if (at + n > data.length) throw new Error('Message too short.');
      return data.slice(at, (at += n));
    };
    for (const t of this.next(false)) {
      if (t === 'e') {
        this.re = take(DH_LEN);
        await this.mixHash(this.re);
        if (this.pattern.psk) await this.mixKey(this.re);
      } else if (t === 's') this.rs = await this.decryptAndHash(take(DH_LEN + (this.cipher ? TAG_LEN : 0)));
      else if (t === 'psk') await this.mixKeyAndHash(this.o.psk!);
      else await this.mixDh(t);
    }
    const payload = await this.decryptAndHash(data.slice(at));
    this.broken = false;
    return payload;
  }

  async finish(): Promise<Established> {
    if (this.broken || this.step !== this.pattern.messages.length || !this.rs) throw new Error('The handshake is not finished.');
    const [a, b] = await hkdf(this.ck, EMPTY, 2);
    const [first, second] = [await CipherState.create(a!), await CipherState.create(b!)];
    return { send: this.o.initiator ? first : second, receive: this.o.initiator ? second : first, binding: this.h, remote: this.rs };
  }
}
