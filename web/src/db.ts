// What the page keeps on the device: its key, the passkey's public half, and the computers it is linked to. Nothing of
// a chat is ever kept.
import { random, type Bytes } from '../../src/remote/bytes.js';
import { exportPrivate, generateKeyPair, importKeyPair, type KeyPair } from '../../src/remote/noise.js';

export interface SavedHost {
  /** The computer's address at the relay, and its public key (base64url). */
  id: string;
  key: string;
  name: string;
  /** What the user calls it on this phone. */
  label?: string;
}

/**
 * The device's key under another one. Safari up to iOS 26.2 can save an X25519 key but not read it again: it comes back
 * as null, and the phone would have to be linked anew after every start. AES keys do come back, so the key is kept
 * encrypted with one that cannot be read out. Without Face ID neither opens anything.
 */
interface Sealed {
  publicKey: Bytes;
  seal: CryptoKey;
  iv: Bytes;
  sealed: Bytes;
}

interface Saved {
  /** A plain pair was saved by the first version of this page. */
  device: KeyPair | Sealed;
  credential: { id: string; passkey: string };
  hosts: SavedHost[];
  /** The computer shown last. */
  chosen: string;
  /** The code used last, hashed. */
  spent: string;
}

let opened: Promise<IDBDatabase> | undefined;
function db(): Promise<IDBDatabase> {
  return (opened ??= new Promise((resolve, reject) => {
    let tries = 0;
    const open = () => {
      const r = indexedDB.open('coding', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => {
        clearTimeout(again);
        resolve(r.result);
      };
      r.onerror = () => reject(r.error);
      // Just after a start iOS sometimes never answers; asked once more, it does.
      const again = ++tries < 5 ? setTimeout(open, 1200) : undefined;
    };
    open();
  }));
}

export async function load<K extends keyof Saved>(k: K): Promise<Saved[K] | undefined> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const r = d.transaction('kv').objectStore('kv').get(k);
    r.onsuccess = () => resolve(r.result as Saved[K] | undefined);
    r.onerror = () => reject(r.error);
  });
}

export async function save<K extends keyof Saved>(k: K, v: Saved[K]): Promise<void> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction('kv', 'readwrite');
    t.objectStore('kv').put(v, k);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

let device: Promise<KeyPair | undefined> | undefined;

/** This device's key, if it has one that can be used. */
export function deviceKey(): Promise<KeyPair | undefined> {
  return (device ??= load('device').then(async (d) => {
    if (!d) return undefined;
    if ('privateKey' in d) return d.privateKey ? d : undefined;
    try {
      const raw = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: d.iv }, d.seal, d.sealed));
      return await importKeyPair(raw, d.publicKey);
    } catch {
      // It will not open the next time either: this device has to be linked again.
      return undefined;
    }
  }));
}

export async function newDeviceKey(): Promise<KeyPair> {
  const pair = await generateKeyPair(true);
  const seal = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const raw = await exportPrivate(pair);
  const iv = random(12);
  await save('device', { publicKey: pair.publicKey, seal, iv, sealed: new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, seal, raw)) });
  const made = await importKeyPair(raw, pair.publicKey);
  device = Promise.resolve(made);
  return made;
}
