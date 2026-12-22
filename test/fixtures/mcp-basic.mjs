// Stdio MCP fixture built on McpServer: echo, images, tool errors, slow/cancellable calls, crashes, list_changed,
// a prompt, and process-tree helpers. Switches (argv):
//   --slow-start=MS         wait before answering anything
//   --child                 spawn a grandchild process (same process group) that idles
//   --stubborn-child        same, but the grandchild ignores SIGTERM
//   --stdout-noise          print a non-JSON line on stdout before starting
//   --fail-if-exists=FILE   exit at startup if FILE exists, else create it (restart-fails scenario)
//   --name=NAME             serverInfo.name
import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const opt = (name) => {
  const a = process.argv.find((x) => x === `--${name}` || x.startsWith(`--${name}=`));
  return a === undefined ? undefined : a.includes('=') ? a.slice(a.indexOf('=') + 1) : true;
};

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const failMarker = opt('fail-if-exists');
if (typeof failMarker === 'string') {
  if (existsSync(failMarker)) {
    process.stderr.write('refusing to start twice\n', () => process.exit(2));
    await new Promise(() => {});
  }
  writeFileSync(failMarker, 'started');
}

process.stderr.write(`basic fixture starting (pid ${process.pid})\n`);
if (opt('stdout-noise')) process.stdout.write('this is not JSON-RPC\n');

let child;
if (opt('child') || opt('stubborn-child')) {
  const code = opt('stubborn-child') ? "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)" : 'setInterval(() => {}, 1000)';
  child = spawn(process.execPath, ['-e', code], { stdio: 'ignore' });
}

const slowStart = Number(opt('slow-start') ?? 0);
if (slowStart) await new Promise((r) => setTimeout(r, slowStart));

let cancelled = 0;
const server = new McpServer({ name: String(opt('name') ?? 'basic-fixture'), version: '1.2.3' }, { instructions: 'Use echo to test things.' });

server.registerTool('echo', { description: 'Echo the text back', inputSchema: { text: z.string() }, annotations: { readOnlyHint: true } }, async ({ text }) => ({
  content: [{ type: 'text', text: `echo: ${text}` }],
}));

server.registerTool('screenshot', { description: 'Return an image' }, async () => ({
  content: [
    { type: 'text', text: 'here it is' },
    { type: 'image', data: PNG, mimeType: 'image/png' },
  ],
}));

server.registerTool('big_image', { inputSchema: { mb: z.number() } }, async ({ mb }) => {
  // A PNG signature followed by filler: one multi-MB JSON-RPC line.
  const bytes = Buffer.alloc(Math.round(mb * 1024 * 1024), 7);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes);
  return { content: [{ type: 'image', data: bytes.toString('base64'), mimeType: 'image/png' }] };
});

server.registerTool('fail', { description: 'Tool-level error', annotations: { destructiveHint: true } }, async () => ({
  content: [{ type: 'text', text: 'it broke' }],
  isError: true,
}));

server.registerTool('throws', {}, async () => {
  throw new Error('kaboom');
});

server.registerTool('slow', { inputSchema: { ms: z.number() } }, async ({ ms }, extra) => {
  await new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    extra.signal.addEventListener('abort', () => {
      clearTimeout(t);
      cancelled++;
      reject(new Error('cancelled'));
    });
  });
  return { content: [{ type: 'text', text: `slept ${ms}` }] };
});

server.registerTool('stats', {}, async () => ({ content: [{ type: 'text', text: JSON.stringify({ cancelled }) }] }));

server.registerTool('crash', {}, async () => {
  process.stderr.write('crashing on purpose\n', () => process.exit(3));
  return new Promise(() => {});
});

server.registerTool('stderr', { inputSchema: { kb: z.number() } }, async ({ kb }) => {
  const line = `${'x'.repeat(1023)}\n`;
  for (let i = 0; i < kb; i++) process.stderr.write(line);
  return { content: [{ type: 'text', text: 'written' }] };
});

server.registerTool('add_tool', { inputSchema: { name: z.string() } }, async ({ name }) => {
  server.registerTool(name, { description: 'added at runtime' }, async () => ({ content: [{ type: 'text', text: `${name} works` }] }));
  return { content: [{ type: 'text', text: 'added' }] };
});

server.registerTool('env', { inputSchema: { name: z.string() } }, async ({ name }) => ({
  content: [{ type: 'text', text: JSON.stringify({ value: process.env[name] ?? null, argv: process.argv.slice(2), cwd: process.cwd() }) }],
}));

server.registerTool('pids', {}, async () => ({
  content: [{ type: 'text', text: JSON.stringify({ pid: process.pid, child: child?.pid ?? null }) }],
}));

server.registerPrompt('greet', { description: 'Greet someone', argsSchema: { name: z.string().describe('Who to greet') } }, ({ name }) => ({
  messages: [
    { role: 'user', content: { type: 'text', text: `Hello, ${name}!` } },
    { role: 'assistant', content: { type: 'text', text: 'Nice to meet you.' } },
  ],
}));

await server.connect(new StdioServerTransport());
