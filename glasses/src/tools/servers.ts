// MCP servers that anybody may use, that let a web page call them, and that need no key. Tried on 28 December 2026.
import type { Word } from '../words/index.ts';

export interface Ready { id: string; name: string; address: string; about: Word; /** Tools that are not offered. */ not?: RegExp }
export const READY: readonly Ready[] = [
  { id: 'exa', name: 'Exa', address: 'https://mcp.exa.ai/mcp', about: 'aboutExa' },
  { id: 'trivago', name: 'trivago', address: 'https://mcp.trivago.com/mcp', about: 'aboutTrivago' },
  { id: 'ferryhopper', name: 'Ferryhopper', address: 'https://mcp.ferryhopper.com/mcp', about: 'aboutFerryhopper', not: /book|quote/i },
  { id: 'deepwiki', name: 'DeepWiki', address: 'https://mcp.deepwiki.com/mcp', about: 'aboutDeepwiki' },
  { id: 'context7', name: 'Context7', address: 'https://mcp.context7.com/mcp', about: 'aboutContext7' },
  { id: 'mslearn', name: 'Microsoft Learn', address: 'https://learn.microsoft.com/api/mcp', about: 'aboutMslearn' },
  { id: 'huggingface', name: 'Hugging Face', address: 'https://huggingface.co/mcp', about: 'aboutHuggingface' },
];
export const EXA = READY[0];
