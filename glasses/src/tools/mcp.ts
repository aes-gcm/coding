// MCP over HTTP from a page. The older handshake: every server that lets a page call it still knows it, and some know only that
// one (tried on 28 December 2026).
import { Failure, events, send } from '../core/http.ts';
import type { McpServer } from '../core/settings.ts';
import { t } from '../words/index.ts';

type Json = Record<string, any>;
export interface McpTool { name: string; about: string; input: Json; /** It only looks. */ reads: boolean }

export class Mcp {
  #server: Pick<McpServer, 'name' | 'address' | 'key'>;
  #session = ''; #version = '2025-06-18'; #n = 0;
  #open: Promise<void> | null = null;
  tools: McpTool[] | null = null;
  constructor(s: Pick<McpServer, 'name' | 'address' | 'key'>) { this.#server = s; }

  async #post(message: Json, signal?: AbortSignal): Promise<Json | null> {
    const id = message.id as number | undefined;
    // "There is no such model" would be the wrong words here.
    const a = await send({ name: this.#server.name, url: this.#server.address, json: { jsonrpc: '2.0', ...message }, signal, wait: 60_000, headers: { accept: 'application/json, text/event-stream', ...(this.#open ? { 'mcp-protocol-version': this.#version } : {}), ...(this.#session ? { 'mcp-session-id': this.#session } : {}), ...(this.#server.key ? { authorization: `Bearer ${this.#server.key}` } : {}) } }).catch((e) => { throw e instanceof Failure && e.kind === 'model' ? new Failure('broken', `${this.#server.name}: ${t('badServer')}`, e.code) : e; });
    const s = a.headers.get('mcp-session-id');
    if (s) this.#session = s;
    if (id === undefined) return null;
    const mine = (j: Json): Json | null => { if (j.id !== id) return null; if (j.error) throw new Failure('refused', `${this.#server.name}: ${String(j.error.message ?? '').slice(0, 300)}`, j.error.code); return (j.result ?? {}) as Json; };
    if (/event-stream/.test(a.headers.get('content-type') ?? '')) { for await (const j of events(a, this.#server.name, signal, 60_000)) { const r = mine(j); if (r) return r; } }
    else { const j = (await a.json().catch(() => null)) as Json | Json[] | null; for (const x of Array.isArray(j) ? j : j ? [j] : []) { const r = mine(x); if (r) return r; } }
    throw new Failure('broken', t('badServer'));
  }
  async #ask(method: string, params: Json, signal?: AbortSignal): Promise<Json> { return (await this.#post({ id: ++this.#n, method, params }, signal))!; }

  async open(signal?: AbortSignal): Promise<void> {
    if (!this.#open) {
      const first = this.#ask('initialize', { protocolVersion: this.#version, capabilities: {}, clientInfo: { name: 'coding', version: __VERSION__ } }, signal);
      const all = first.then(async (r) => { if (typeof r.protocolVersion === 'string') this.#version = r.protocolVersion; await this.#post({ method: 'notifications/initialized' }, signal).catch(() => {}); });
      this.#open = all;
      all.catch(() => { this.#open = null; this.#session = ''; });
    }
    return this.#open;
  }
  async list(signal?: AbortSignal): Promise<McpTool[]> {
    if (this.tools) return this.tools;
    await this.open(signal);
    const out: McpTool[] = [];
    for (let cursor: string | undefined, i = 0; i < 5; i++) {
      const r = await this.#ask('tools/list', cursor ? { cursor } : {}, signal);
      for (const x of (r.tools ?? []) as Json[]) out.push({ name: String(x.name), about: String(x.description ?? '').slice(0, 1000), input: x.inputSchema ?? { type: 'object', properties: {} }, reads: x.annotations?.readOnlyHint === true });
      if (!(cursor = r.nextCursor)) break;
    }
    return (this.tools = out);
  }
  /** The words of the answer, and the pictures in it. */
  async call(name: string, input: Json, signal?: AbortSignal): Promise<{ text: string; failed: boolean; pictures: string[] }> {
    await this.open(signal);
    let r: Json;
    try { r = await this.#ask('tools/call', { name, arguments: input }, signal); }
    catch (e) {
      // The server has forgotten who we are: once more from the start.
      if (!(e instanceof Failure) || e.code !== 404 || !this.#session) throw e;
      this.#open = null; this.#session = '';
      await this.open(signal);
      r = await this.#ask('tools/call', { name, arguments: input }, signal);
    }
    const parts = (r.content ?? []) as Json[];
    const text = parts.map((p) => (p.type === 'text' ? p.text : p.type === 'resource' ? p.resource?.text : p.type === 'resource_link' ? `${p.name ?? ''} ${p.uri ?? ''}` : '')).filter(Boolean).join('\n') || (r.structuredContent ? JSON.stringify(r.structuredContent) : '');
    return { text, failed: r.isError === true, pictures: parts.filter((p) => p.type === 'image' && /^image\/(png|jpeg|webp|gif)$/.test(p.mimeType)).map((p) => `data:${p.mimeType};base64,${p.data}`) };
  }
}
