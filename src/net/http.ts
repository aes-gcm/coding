// Proxy-aware networking. Every outgoing request (model APIs, web fetch, speech-to-text, MCP over HTTP,
// catalog refresh) goes through a dispatcher chosen here, so HTTP(S) and SOCKS5 proxies with auth work
// uniformly.
import { Agent, ProxyAgent, EnvHttpProxyAgent, fetch as undiciFetch, type Dispatcher } from 'undici';
import { SocksClient } from 'socks';
import tls from 'node:tls';
import type { Socket } from 'node:net';

const cache = new Map<string, Dispatcher>();

/** "" / "direct" / "none" disable the proxy explicitly; undefined means "use the default". */
export function isDirect(proxy: string | undefined | null): boolean {
  return proxy === '' || proxy === 'direct' || proxy === 'none' || proxy === null;
}

function envProxy(): { http?: string; https?: string; all?: string } {
  const e = process.env;
  return {
    http: e.HTTP_PROXY || e.http_proxy,
    https: e.HTTPS_PROXY || e.https_proxy,
    all: e.ALL_PROXY || e.all_proxy,
  };
}

function socksAgent(url: URL): Dispatcher {
  const type = url.protocol.startsWith('socks4') ? 4 : 5;
  const port = Number(url.port || 1080);
  const userId = url.username ? decodeURIComponent(url.username) : undefined;
  const password = url.password ? decodeURIComponent(url.password) : undefined;
  return new Agent({
    connect: (opts, callback) => {
      const host = opts.hostname;
      const isTls = opts.protocol === 'https:' || opts.protocol === 'wss:';
      const destPort = Number(opts.port) || (isTls ? 443 : 80);
      SocksClient.createConnection({
        proxy: { host: url.hostname, port, type, userId, password },
        command: 'connect',
        destination: { host, port: destPort },
        timeout: 20_000,
      }).then(
        ({ socket }) => {
          if (!isTls) {
            callback(null, socket);
            return;
          }
          const servername = (opts as { servername?: string }).servername || host;
          const secure = tls.connect({ socket, servername, ALPNProtocols: ['http/1.1'] });
          const onError = (err: Error) => callback(err, null);
          secure.once('error', onError);
          secure.once('secureConnect', () => {
            secure.off('error', onError);
            callback(null, secure as unknown as Socket);
          });
        },
        (err: Error) => callback(err, null),
      );
    },
  });
}

function buildDispatcher(proxy: string): Dispatcher {
  const url = new URL(proxy);
  if (url.protocol.startsWith('socks')) return socksAgent(url);
  if (url.protocol === 'http:' || url.protocol === 'https:') {
    const token = url.username
      ? 'Basic ' + Buffer.from(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`).toString('base64')
      : undefined;
    const clean = `${url.protocol}//${url.host}`;
    return new ProxyAgent({ uri: clean, token });
  }
  throw new Error(`Unsupported proxy protocol: ${url.protocol} (use http://, https://, socks5://, socks5h://, socks4://)`);
}

/**
 * Resolve the dispatcher for a request.
 * @param proxy explicit proxy for this provider (undefined = inherit global)
 * @param globalProxy the global config proxy (undefined/"" = fall back to env vars)
 */
export function getDispatcher(proxy?: string | null, globalProxy?: string): Dispatcher {
  let chosen: string | undefined;
  if (proxy !== undefined && proxy !== null) {
    // Per-provider setting: "" / "direct" / "none" bypass every proxy, a URL overrides the global one.
    if (isDirect(proxy)) return direct();
    chosen = proxy;
  } else if (globalProxy === 'direct' || globalProxy === 'none') {
    return direct();
  } else if (globalProxy) {
    chosen = globalProxy;
  }
  if (!chosen) {
    const env = envProxy();
    if (env.http || env.https) {
      const key = 'env-http';
      let d = cache.get(key);
      if (!d) {
        d = new EnvHttpProxyAgent();
        cache.set(key, d);
      }
      return d;
    }
    if (env.all) chosen = env.all;
  }
  if (!chosen) return direct();
  let d = cache.get(chosen);
  if (!d) {
    d = buildDispatcher(chosen);
    cache.set(chosen, d);
  }
  return d;
}

let directAgent: Dispatcher | undefined;
function direct(): Dispatcher {
  if (!directAgent) directAgent = new Agent({ connect: { timeout: 30_000 }, bodyTimeout: 0, headersTimeout: 600_000 });
  return directAgent;
}

export type FetchFn = typeof globalThis.fetch;

/** Local servers (Ollama, LM Studio, vLLM on this machine) are always reached directly, never through a proxy. */
export function isLoopbackUrl(input: unknown): boolean {
  try {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as { url?: string })?.url;
    if (!raw) return false;
    const h = new URL(raw).hostname.replace(/^\[|\]$/g, '');
    return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127\./.test(h);
  } catch {
    return false;
  }
}

/** A fetch bound to a dispatcher (proxy). Long bodies (streams) never time out by themselves. */
export function makeFetch(dispatcher: Dispatcher): FetchFn {
  const f = (input: unknown, init?: Record<string, unknown>) =>
    undiciFetch(input as Parameters<typeof undiciFetch>[0], { ...(init ?? {}), dispatcher: isLoopbackUrl(input) ? direct() : dispatcher } as Parameters<typeof undiciFetch>[1]);
  return f as unknown as FetchFn;
}

let globalProxySetting: string | undefined;
export function setGlobalProxy(p: string | undefined): void {
  globalProxySetting = p;
}
export function getGlobalProxy(): string | undefined {
  return globalProxySetting;
}

/** Fetch for generic traffic (web fetch, catalog, STT): honours the global proxy setting. */
export function netFetch(url: string, init?: RequestInit & { proxy?: string }): Promise<Response> {
  const d = getDispatcher(init?.proxy, globalProxySetting);
  const { proxy: _p, ...rest } = init ?? {};
  return makeFetch(d)(url, rest as RequestInit);
}

export function describeProxy(p: string | undefined): string {
  if (!p) {
    const env = envProxy();
    const e = env.https || env.http || env.all;
    return e ? `env (${redact(e)})` : 'none';
  }
  if (isDirect(p)) return 'direct';
  return redact(p);
}

export function redact(p: string): string {
  try {
    const u = new URL(p);
    // Hide the whole credential: proxy user names are often account ids.
    if (u.username) u.username = '***';
    if (u.password) u.password = '***';
    return u.toString().replace(/\/$/, '');
  } catch {
    return p.replace(/\/\/[^@/]*@/, '//***@');
  }
}
