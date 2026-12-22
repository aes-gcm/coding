// Who gets an answer at all. Everything else sees the same empty 404, so the address says nothing about what is here.

const enc = new TextEncoder();

/** Compares through digests, so the time taken says nothing about how much of a guess was right. */
export async function same(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([a, b].map(async (s) => new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)))));
  let d = 0;
  for (let i = 0; i < 32; i++) d |= x![i]! ^ y![i]!;
  return d === 0;
}

function b64u(b: Uint8Array): string {
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function mac(key: string, text: string | Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, typeof text === 'string' ? enc.encode(text) : text));
}

/**
 * A computer's address is 10 random bytes and 10 bytes of their MAC, so only addresses made with the relay key
 * exist: guesses are turned away here, before they cost anything.
 */
export async function validHostId(id: string, key: string): Promise<boolean> {
  if (!/^[A-Za-z0-9_-]{27}$/.test(id)) return false;
  let raw: Uint8Array;
  try {
    raw = Uint8Array.from(atob(id.replace(/-/g, '+').replace(/_/g, '/') + '='), (c) => c.charCodeAt(0));
  } catch {
    return false;
  }
  if (raw.length !== 20 || b64u(raw) !== id) return false;
  const want = (await mac(key, new Uint8Array([...enc.encode('room:'), ...raw.subarray(0, 10)]))).subarray(0, 10);
  let d = 0;
  for (let i = 0; i < 10; i++) d |= want[i]! ^ raw[10 + i]!;
  return d === 0;
}

/** What a computer shows to take its own place at the relay. */
export async function hostToken(id: string, key: string): Promise<string> {
  return b64u(await mac(key, `host:${id}`));
}

/** An address as 16 bytes (IPv4 as ::ffff:a.b.c.d), or null. */
export function parseIp(s: string): Uint8Array | null {
  const v4 = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i.exec(s);
  if (v4) {
    const p = v4.slice(1).map(Number);
    return p.some((n) => n > 255) ? null : Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255, ...p]);
  }
  if (!/^[0-9a-f:]+$/i.test(s) || (s.match(/::/g) ?? []).length > 1 || /:::/.test(s)) return null;
  const [a, b] = s.split('::') as [string, string | undefined];
  const words = (x: string) => (x ? x.split(':') : []);
  const [h, t] = [words(a), words(b ?? '')];
  const gap = 8 - h.length - t.length;
  if (b === undefined ? gap !== 0 : gap < 1) return null;
  const all = [...h, ...Array<string>(b === undefined ? 0 : gap).fill('0'), ...t];
  if (all.some((w) => !/^[0-9a-f]{1,4}$/i.test(w))) return null;
  return Uint8Array.from(all.flatMap((w) => [parseInt(w, 16) >> 8, parseInt(w, 16) & 255]));
}

/**
 * Whether `ip` is in a list of addresses and ranges (1.2.3.4, 1.2.3.0/24, 2001:db8::/48), separated by spaces, commas
 * or lines. "*" lets every address in; an empty list, none.
 */
export function ipAllowed(ip: string | null, list: string | undefined): boolean {
  const entries = (list ?? '').split(/[\s,;]+/).filter(Boolean);
  if (entries.includes('*')) return true;
  const a = ip ? parseIp(ip) : null;
  if (!a) return false;
  return entries.some((e) => {
    const [addr, len] = e.split('/') as [string, string | undefined];
    const b = parseIp(addr);
    if (!b) return false;
    const v4 = !addr.includes(':');
    let bits = 128;
    if (len !== undefined) {
      if (!/^\d{1,3}$/.test(len) || Number(len) > (v4 ? 32 : 128)) return false;
      bits = Number(len) + (v4 ? 96 : 0);
    }
    for (let i = 0; i < 16; i++) {
      const n = Math.min(8, Math.max(0, bits - i * 8));
      const m = (0xff << (8 - n)) & 0xff;
      if ((a[i]! & m) !== (b[i]! & m)) return false;
    }
    return true;
  });
}
