// MCP servers that anybody may use, that let a web page call them, and that need no key. Tried on 28 December 2026.
export interface Ready { id: string; name: string; address: string; about: string; /** Tools that are not offered. */ not?: RegExp }
export const READY: readonly Ready[] = [
  { id: 'exa', name: 'Exa', address: 'https://mcp.exa.ai/mcp', about: 'Web search, reads pages' },
  { id: 'trivago', name: 'trivago', address: 'https://mcp.trivago.com/mcp', about: 'Hotels and prices' },
  { id: 'ferryhopper', name: 'Ferryhopper', address: 'https://mcp.ferryhopper.com/mcp', about: 'Ferries and timetables', not: /book/i },
  { id: 'deepwiki', name: 'DeepWiki', address: 'https://mcp.deepwiki.com/mcp', about: 'Open source projects' },
  { id: 'context7', name: 'Context7', address: 'https://mcp.context7.com/mcp', about: 'Manuals for programmers' },
  { id: 'mslearn', name: 'Microsoft Learn', address: 'https://learn.microsoft.com/api/mcp', about: 'Microsoft manuals' },
  { id: 'huggingface', name: 'Hugging Face', address: 'https://huggingface.co/mcp', about: 'Models and data for AI' },
];
export const EXA = READY[0];
