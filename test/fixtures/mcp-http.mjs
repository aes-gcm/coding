// HTTP MCP fixture on node:http with a random port.
//   mode 'streamable' (default): Streamable HTTP with sessions at /mcp
//   mode 'sse': a legacy SSE-only server (GET /sse + POST /messages); POST /sse answers 404 like old servers do
// `token` makes every request require "Authorization: Bearer <token>".
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { z } from 'zod';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function makeServer(name) {
  const s = new McpServer({ name, version: '2.0.0' }, { instructions: `${name} instructions` });
  s.registerTool('echo', { inputSchema: { text: z.string() } }, async ({ text }) => ({ content: [{ type: 'text', text: `http echo: ${text}` }] }));
  s.registerTool('screenshot', {}, async () => ({ content: [{ type: 'image', data: PNG, mimeType: 'image/png' }] }));
  return s;
}

export async function startHttpFixture({ mode = 'streamable', token } = {}) {
  const sessions = new Map();
  let requests = 0;
  const srv = http.createServer(async (req, res) => {
    requests++;
    try {
      if (token && req.headers.authorization !== `Bearer ${token}`) {
        res.writeHead(401, { 'content-type': 'application/json', 'www-authenticate': 'Bearer' }).end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      const url = new URL(req.url, 'http://localhost');
      if (mode === 'sse') {
        if (req.method === 'GET' && url.pathname === '/sse') {
          const t = new SSEServerTransport('/messages', res);
          sessions.set(t.sessionId, t);
          res.on('close', () => sessions.delete(t.sessionId));
          await makeServer('sse-fixture').connect(t);
          return;
        }
        if (req.method === 'POST' && url.pathname === '/messages') {
          const t = sessions.get(url.searchParams.get('sessionId'));
          if (!t) {
            res.writeHead(404).end('unknown session');
            return;
          }
          await t.handlePostMessage(req, res);
          return;
        }
        res.writeHead(404).end('not found');
        return;
      }
      const sid = req.headers['mcp-session-id'];
      let t = typeof sid === 'string' ? sessions.get(sid) : undefined;
      if (!t) {
        if (sid) {
          res.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: 'Session not found' }, id: null }));
          return;
        }
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (id) => sessions.set(id, transport),
        });
        transport.onclose = () => {
          if (transport.sessionId) sessions.delete(transport.sessionId);
        };
        await makeServer('http-fixture').connect(transport);
        t = transport;
      }
      await t.handleRequest(req, res);
    } catch (err) {
      if (!res.headersSent) res.writeHead(500).end(String(err));
    }
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  return {
    url: `http://127.0.0.1:${port}/${mode === 'sse' ? 'sse' : 'mcp'}`,
    sessions,
    requests: () => requests,
    /** Forget every session, as a restarted server would. */
    dropSessions() {
      sessions.clear();
    },
    async close() {
      for (const t of sessions.values()) await t.close().catch(() => {});
      sessions.clear();
      srv.closeAllConnections();
      await new Promise((resolve) => srv.close(resolve));
    },
  };
}
