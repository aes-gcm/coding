// Provider-neutral conversation model. Every adapter converts to and from these shapes.

export type Role = 'user' | 'assistant';

/** A provider's original item, replayed verbatim when the next request goes to the same format and model. */
export interface Replay {
  format: ProviderFormat;
  model: string;
  item: unknown;
}

export interface TextPart {
  type: 'text';
  text: string;
  /** Text added by the harness (attachments, reminders): kept for the model, hidden or dimmed in the UI. */
  synthetic?: boolean;
  replay?: Replay;
}

export interface ImagePart {
  type: 'image';
  mediaType: string; // image/png, image/jpeg, ...
  data: string; // base64
  name?: string;
}

/**
 * Model reasoning. `replay` holds the provider-specific payload that must be sent back verbatim
 * (Anthropic thinking signature / redacted data, OpenAI encrypted reasoning item). It is only replayed
 * to the same provider format and model.
 */
export interface ThinkingPart {
  type: 'thinking';
  text: string;
  format: ProviderFormat;
  model: string;
  replay?: unknown;
}

export interface ToolCallPart {
  type: 'tool_call';
  id: string;
  name: string;
  input: Record<string, unknown>;
  /** Raw argument JSON when it could not be parsed. */
  rawInput?: string;
  replay?: Replay;
}

export interface ToolResultPart {
  type: 'tool_result';
  callId: string;
  name: string;
  content: Array<TextPart | ImagePart>;
  isError?: boolean;
  /** UI-only: one-line summary and rich display (diff, todos…). Never sent to a provider. */
  summary?: string;
  display?: unknown;
}

/** Opaque provider item (server tool blocks, web search results...). Replayed only to the same format. */
export interface ProviderPart {
  type: 'provider';
  format: ProviderFormat;
  model: string;
  item: unknown;
  /** Short human summary for the UI. */
  summary?: string;
}

export type Part = TextPart | ImagePart | ThinkingPart | ToolCallPart | ToolResultPart | ProviderPart;

export interface Message {
  id: string;
  role: Role;
  parts: Part[];
  ts: number;
  /** For assistant messages: which model produced it and what it cost. */
  model?: string;
  usage?: Usage;
  /** Marks the synthetic first message of a compacted conversation. */
  compactSummary?: boolean;
  /** Original user text before attachments were expanded (for rewind / history). */
  display?: string;
}

export type ProviderFormat = 'anthropic' | 'responses' | 'chat';

export interface Usage {
  /** Uncached input tokens billed at the full input price. */
  input: number;
  /** Input tokens served from cache. */
  cacheRead: number;
  /** Input tokens written to cache (Anthropic). */
  cacheWrite: number;
  output: number;
  /** Reasoning tokens (subset of output, informational). */
  reasoning: number;
  cost: number;
}

export function emptyUsage(): Usage {
  return { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0, cost: 0 };
}

export function addUsage(a: Usage, b: Usage): Usage {
  return {
    input: a.input + b.input,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    output: a.output + b.output,
    reasoning: a.reasoning + b.reasoning,
    cost: a.cost + b.cost,
  };
}

/** Total prompt size of a request: everything the model read. */
export function promptTokens(u: Usage): number {
  return u.input + u.cacheRead + u.cacheWrite;
}

// ---- Tools ----------------------------------------------------------------

export interface ToolSchema {
  name: string;
  description: string;
  parameters: Record<string, unknown>; // JSON Schema (object)
}

// ---- Streaming ------------------------------------------------------------

export type StreamEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'thinking_delta'; text: string }
  | { type: 'thinking_start' }
  | { type: 'tool_call_start'; id: string; name: string }
  | { type: 'tool_call_delta'; id: string; partialJson: string }
  | { type: 'tool_call_end'; id: string }
  | { type: 'server_tool'; summary: string }
  | { type: 'usage'; usage: Usage }
  | { type: 'retry'; attempt: number; delayMs: number; error: string };

export interface ModelResponse {
  parts: Part[];
  usage: Usage;
  stopReason: 'end' | 'tool_use' | 'max_tokens' | 'refusal' | 'pause' | 'other';
  stopDetail?: string;
}

export type Effort = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export const EFFORTS: Effort[] = ['off', 'low', 'medium', 'high', 'xhigh', 'max'];

export interface ModelRequest {
  system: string;
  messages: Message[];
  tools: ToolSchema[];
  effort: Effort;
  maxOutputTokens?: number;
  signal?: AbortSignal;
  /** Stable key for provider-side prompt caching (OpenAI prompt_cache_key). */
  cacheKey?: string;
  /** Provider-native server tools to enable (web search). */
  nativeWebSearch?: boolean;
  onEvent?: (e: StreamEvent) => void;
}
