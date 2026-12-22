import type { Tool } from './types.js';
import { ReadTool, WriteTool, EditTool } from './fs.js';
import { BashTool, BashOutputTool, KillShellTool } from './bash.js';
import { GlobTool, GrepTool } from './search.js';
import { WebFetchTool, WebSearchTool } from './web.js';
import { TodoWriteTool, AskUserQuestionTool, ExitPlanModeTool, SkillTool, ListSessionsTool, SendMessageTool, ReadSessionTool, RenameSessionTool, AgentTool, StopAgentTool } from './misc.js';
import type { ImagePart, TextPart } from '../core/types.js';

/** Structural view of an MCP tool (see src/mcp/manager.ts). */
export interface McpToolLike {
  server: string;
  name: string;
  qualifiedName: string;
  title?: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  readOnly?: boolean;
  destructive?: boolean;
}
export interface McpCallLike {
  content: Array<TextPart | ImagePart>;
  isError?: boolean;
}

export function builtinTools(): Tool[] {
  return [
    BashTool,
    BashOutputTool,
    KillShellTool,
    GlobTool,
    GrepTool,
    ReadTool,
    EditTool,
    WriteTool,
    WebFetchTool,
    WebSearchTool,
    TodoWriteTool,
    AgentTool,
    StopAgentTool,
    AskUserQuestionTool,
    ExitPlanModeTool,
    SkillTool,
    ListSessionsTool,
    SendMessageTool,
    ReadSessionTool,
    RenameSessionTool,
  ];
}

function briefArgs(input: Record<string, unknown>): string {
  const vals = Object.values(input ?? {})
    .filter((v) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
    .map((v) => String(v).replace(/\s+/g, ' '));
  const s = vals.join(', ');
  return s.length > 80 ? s.slice(0, 77) + '…' : s;
}

/** Wrap an MCP tool as a regular tool. */
export function mcpTool(info: McpToolLike, call: (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<McpCallLike>): Tool {
  return {
    name: info.qualifiedName,
    description: info.description || `${info.name} (MCP server ${info.server})`,
    parameters: info.inputSchema && typeof info.inputSchema === 'object' ? info.inputSchema : { type: 'object', properties: {} },
    kind: 'mcp',
    readOnly: !!info.readOnly,
    title: (input) => `${info.server} · ${info.title ?? info.name}${briefArgs(input) ? ` (${briefArgs(input)})` : ''}`,
    async run(input, { signal }) {
      try {
        const r = await call(info.qualifiedName, input, signal);
        const text = r.content.filter((c) => c.type === 'text').map((c) => (c as { text: string }).text).join('\n');
        const lines = text ? text.split('\n').length : 0;
        const images = r.content.filter((c) => c.type === 'image').length;
        return {
          content: r.content.length ? r.content : [{ type: 'text', text: '(no output)' }],
          isError: r.isError,
          summary: r.isError ? text.split('\n')[0]?.slice(0, 120) : [lines ? `${lines} line${lines === 1 ? '' : 's'}` : '', images ? `${images} image${images === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ') || 'done',
          display: { kind: 'output', text },
        };
      } catch (e) {
        return { content: [{ type: 'text', text: `MCP tool failed: ${(e as Error).message}` }], isError: true, summary: (e as Error).message.slice(0, 120) };
      }
    },
  };
}
