// Stdio MCP fixture on the low-level Server: full control over tools/list (two pages, odd names, a top-level oneOf
// schema, a schema without "type") and over results (every content type, structuredContent only, JSON-RPC errors).
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from '@modelcontextprotocol/sdk/types.js';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const JPEG = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8U';
const LONG_NAME = 'a_really_long_tool_name_that_goes_on_and_on_well_past_the_sixty_four_char_limit';

const page1 = [
  {
    name: 'pick',
    description: 'Do one action.',
    inputSchema: {
      type: 'object',
      properties: { verbose: { type: 'boolean' } },
      oneOf: [
        {
          title: 'Click',
          properties: { action: { const: 'click' }, x: { type: 'number' }, y: { type: 'number' } },
          required: ['action', 'x', 'y'],
        },
        { properties: { action: { const: 'type' }, text: { type: 'string' } }, required: ['action', 'text'] },
      ],
    },
  },
  { name: 'my.tool name!', description: 'Odd name', inputSchema: { type: 'object', properties: {} } },
  { name: LONG_NAME, description: 'Long name', inputSchema: { type: 'object' } },
  { name: 'no_type', description: 'Schema without a type', inputSchema: { properties: { a: { type: 'string' } } } },
];

const page2 = [
  { name: 'mix', description: 'Every content type', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true, destructiveHint: true } },
  { name: 'structured', description: 'Structured content only', inputSchema: { type: 'object', properties: {} } },
  { name: 'rpc_error', description: 'Answers with a JSON-RPC error', inputSchema: { type: 'object', properties: {} } },
];

const server = new Server({ name: 'lowlevel-fixture', version: '0.0.1' }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async (req) => (req.params?.cursor === 'page2' ? { tools: page2 } : { tools: page1, nextCursor: 'page2' }));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  switch (req.params.name) {
    case 'mix':
      return {
        content: [
          { type: 'text', text: 'mixed' },
          { type: 'image', data: JPEG, mimeType: 'image/png' },
          { type: 'audio', data: 'UklGRiQAAABXQVZF', mimeType: 'audio/wav' },
          { type: 'resource', resource: { uri: 'file:///notes.txt', mimeType: 'text/plain', text: 'resource text' } },
          { type: 'resource', resource: { uri: 'file:///shot.png', mimeType: 'image/png', blob: PNG } },
          { type: 'resource', resource: { uri: 'file:///doc.pdf', mimeType: 'application/pdf', blob: 'JVBERi0xLjQK' } },
          { type: 'resource_link', uri: 'file:///big.log', name: 'big.log', description: 'A big log' },
        ],
      };
    case 'structured':
      return { content: [], structuredContent: { answer: 42, items: ['a', 'b'] } };
    case 'rpc_error':
      throw new McpError(ErrorCode.InvalidParams, 'x must be positive');
    case 'pick':
      return { content: [{ type: 'text', text: JSON.stringify(req.params.arguments) }] };
    default:
      throw new McpError(ErrorCode.MethodNotFound, `no tool ${req.params.name}`);
  }
});

await server.connect(new StdioServerTransport());
