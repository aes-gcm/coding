// Remote control for coding: serves the page and joins a phone with a computer. It holds no keys and sees no
// content. Everything lives under one secret path, and the page answers only to the listed addresses.
import { hostToken, ipAllowed, same, validHostId } from './access.js';
export { Room } from './room.js';

interface Env {
  ROOMS: DurableObjectNamespace;
  ASSETS: Fetcher;
  /** The secret first part of every address here. */
  APP_PATH?: string;
  RELAY_KEY?: string;
  /** Addresses the page and phones may come from (see ipAllowed). Unset: none. */
  ALLOWED_IPS?: string;
}

const nothing = () => new Response(null, { status: 404, headers: { 'cache-control': 'no-store' } });

function secure(r: Response, url: URL): Response {
  const h = new Headers(r.headers);
  h.set(
    'content-security-policy',
    [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' data: blob:",
      "font-src 'self'",
      "manifest-src 'self'",
      "worker-src 'self'",
      `connect-src 'self' wss://${url.host}`,
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
      "require-trusted-types-for 'script'",
      "trusted-types app",
    ].join('; '),
  );
  h.set('strict-transport-security', 'max-age=31536000');
  h.set('referrer-policy', 'no-referrer');
  h.set('x-content-type-options', 'nosniff');
  h.set('x-frame-options', 'DENY');
  h.set('cross-origin-opener-policy', 'same-origin');
  h.set('cross-origin-resource-policy', 'same-origin');
  h.set('permissions-policy', 'camera=(self), microphone=(self), geolocation=(), publickey-credentials-get=(self), publickey-credentials-create=(self)');
  h.set('x-robots-tag', 'noindex, nofollow');
  h.set('cache-control', 'no-cache');
  return new Response(r.body, { status: r.status, headers: h });
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const [, first = '', ...rest] = url.pathname.split('/');
    // Not set up, or a path too short to be a secret: closed to everyone.
    if (!env.APP_PATH || env.APP_PATH.length < 16 || !env.RELAY_KEY || env.RELAY_KEY.length < 32) return nothing();
    if (!(await same(first, env.APP_PATH))) return nothing();
    const path = rest.join('/');
    const ws = req.headers.get('upgrade')?.toLowerCase() === 'websocket';

    // A computer: known by its token, from any address.
    const host = /^host\/([\w-]+)$/.exec(path)?.[1];
    if (host) {
      if (!ws || !(await validHostId(host, env.RELAY_KEY))) return nothing();
      if (!(await same(req.headers.get('authorization') ?? '', `Bearer ${await hostToken(host, env.RELAY_KEY)}`))) return nothing();
      return room(env, host, 'host', req);
    }

    if (!ipAllowed(req.headers.get('cf-connecting-ip'), env.ALLOWED_IPS)) return nothing();

    const target = /^to\/([\w-]+)$/.exec(path)?.[1];
    if (target) {
      // Only our own page may connect, not another site open in the same browser.
      if (!ws || req.headers.get('origin') !== url.origin || !(await validHostId(target, env.RELAY_KEY))) return nothing();
      return room(env, target, 'phone', req);
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') return nothing();
    if (!rest.length) return new Response(null, { status: 308, headers: { location: `/${first}/`, 'cache-control': 'no-store' } });
    const asset = await env.ASSETS.fetch(new Request(new URL(`/${path}`, url.origin), { method: req.method, headers: req.headers }));
    return asset.ok || asset.status === 304 ? secure(asset, url) : nothing();
  },
} satisfies ExportedHandler<Env>;

function room(env: Env, id: string, role: 'host' | 'phone', req: Request): Promise<Response> {
  const h = new Headers({ upgrade: 'websocket', 'x-role': role });
  const v = req.headers.get('sec-websocket-version');
  if (v) h.set('sec-websocket-version', v);
  return env.ROOMS.get(env.ROOMS.idFromName(id)).fetch(new Request('https://room/', { headers: h }));
}
