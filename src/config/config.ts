import { join } from 'node:path';
import { existsSync, chmodSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { paths, PROJECT_DIR } from './paths.js';
import { atomicWriteJson, readJson } from '../util/fsx.js';
import { migrateLegacyConfig } from './legacy.js';
export { takeMigrationNotice } from './legacy.js';
import type { Effort, ProviderFormat } from '../core/types.js';

export type PermissionMode = 'auto' | 'ask' | 'edits' | 'plan';
export const PERMISSION_MODES: PermissionMode[] = ['auto', 'ask', 'edits', 'plan'];

export type CompactMode = 'summarize' | 'truncate' | 'off';

/**
 * How effort is sent to a model.
 *  anthropic-adaptive  thinking:{type:adaptive} + output_config.effort   (Claude 4.6+)
 *  anthropic-budget    thinking:{type:enabled,budget_tokens}            (older Claude, Anthropic-compatible APIs)
 *  openai              reasoning.effort (responses) / reasoning_effort (chat)
 *  openrouter          reasoning:{effort} (chat)
 *  thinking-toggle     thinking:{type:enabled|disabled} (GLM, DeepSeek, Kimi on chat) + reasoning_effort when it has levels
 *  none                nothing is sent
 */
export type ReasoningStyle = 'auto' | 'anthropic-adaptive' | 'anthropic-budget' | 'openai' | 'openrouter' | 'thinking-toggle' | 'none';

export interface ProviderConfig {
  format: ProviderFormat;
  name?: string;
  baseUrl?: string;
  /** Literal key, "$ENV_NAME" / "env:ENV_NAME", or "file:~/path" (read on use, so a rotated key is picked up). */
  apiKey?: string;
  /** Anthropic format only: send the key as x-api-key (default) or Authorization: Bearer. */
  auth?: 'x-api-key' | 'bearer';
  headers?: Record<string, string>;
  /** undefined: use the global proxy. "" or "direct": no proxy. Otherwise http(s)://, socks5://, socks5h:// URL. */
  proxy?: string;
  /** Extra body parameters merged into every request. */
  params?: Record<string, unknown>;
  /** models.dev provider id, used for metadata and prices. */
  catalog?: string;
  timeoutMs?: number;
}

export interface PriceConfig {
  /** USD per million tokens. */
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  /** USD per API request (gateways that bill per call). */
  request?: number;
  /** Higher prices once the prompt exceeds `size` tokens. */
  tiers?: Array<{ size: number; input?: number; output?: number; cacheRead?: number; cacheWrite?: number }>;
}

export interface ModelConfig {
  /** API model id. Defaults to the key. */
  id?: string;
  name?: string;
  provider?: string;
  context?: number;
  maxOutput?: number;
  price?: PriceConfig;
  reasoning?: ReasoningStyle;
  /** Effort levels the model accepts (provider vocabulary, e.g. none/low/medium/high/xhigh/max). */
  efforts?: string[];
  /** Model returns reasoning in this chat field and wants it back with tool calls (e.g. reasoning_content). */
  interleaved?: string;
  vision?: boolean;
  params?: Record<string, unknown>;
  /** "provider/model" in the models.dev catalog. */
  catalog?: string;
}

export interface GroupConfig {
  provider?: string;
  /** Shown next to the group in /model, e.g. "Open models". */
  description?: string;
  models: Record<string, ModelConfig>;
}

export type McpServerConfig =
  | { type?: 'stdio'; command: string; args?: string[]; env?: Record<string, string>; cwd?: string; disabled?: boolean; timeoutMs?: number }
  | { type: 'http' | 'sse'; url: string; headers?: Record<string, string>; disabled?: boolean; timeoutMs?: number };

export interface HookCommand {
  type: 'command';
  command: string;
  timeout?: number;
}
export interface HookMatcher {
  matcher?: string;
  hooks: HookCommand[];
}
export type HookEvent = 'PreToolUse' | 'PostToolUse' | 'UserPromptSubmit' | 'Stop' | 'SubagentStop' | 'SessionStart' | 'Notification' | 'PreCompact';
export type HooksConfig = Partial<Record<HookEvent, HookMatcher[]>>;

/**
 * Whether the voice key is held to talk (else it is pressed to start and again to stop). On Windows Space is
 * always held: as a press-to-start key it could no longer type a space.
 */
export function holdToTalk(v: Pick<VoiceConfig, 'key' | 'mode'>, windows = process.platform === 'win32'): boolean {
  return v.key === 'space' && (windows || v.mode === 'hold');
}

export interface VoiceConfig {
  enabled: boolean;
  provider: 'elevenlabs' | 'openai';
  apiKey?: string;
  model?: string;
  language?: string;
  /** Words speech-to-text should know, such as names of projects, besides the usual ones of programmers. */
  terms?: string[];
  /** Hold-to-talk key. "space" uses key-repeat detection; others are a toggle shortcut. */
  key: string;
  /** "hold": talk while the key is held. "toggle": press once to start, again to stop. */
  mode: 'hold' | 'toggle';
  realtime: boolean;
  device?: string;
  /**
   * Proxy for speech-to-text only (ElevenLabs refuses some regions): a URL (http, https, socks5),
   * "direct", or a reference: "$ENV", "env:NAME", "file:~/path" (the file holds the URL) or
   * "file:~/path#NAME" (NAME=URL in a shell-style env file). Unset: the global proxy, then the env vars.
   */
  proxy?: string;
}

export interface Config {
  model?: string;
  smallModel?: string;
  subagentModel?: string;
  effort: Effort;
  mode: PermissionMode;
  modeCycle: PermissionMode[];
  providers: Record<string, ProviderConfig>;
  groups: Record<string, GroupConfig>;
  /** Default proxy for all network traffic. Empty: use HTTP(S)_PROXY / ALL_PROXY env vars if set. */
  proxy?: string;
  compact: {
    mode: CompactMode;
    /** Trigger at this percentage of the effective context limit. */
    threshold: number;
    /**
     * Effective context limit used for compaction and truncation:
     *  "auto"  min(model window, 400K): long-context models are not filled to 1M every turn
     *  "model" the full model window
     *  number  a custom cap in tokens
     */
    contextLimit: 'auto' | 'model' | number;
    /** Truncate mode: cut down to this percentage of the limit. */
    keep: number;
    model?: string;
  };
  titles: { enabled: boolean; model?: string };
  voice: VoiceConfig;
  /** Install new releases for the next start (not in a clone of the repository). */
  autoUpdate: boolean;
  notifications: 'auto' | 'on' | 'off';
  computerUse: { backend: string; [k: string]: unknown };
  mcpServers: Record<string, McpServerConfig>;
  hooks: HooksConfig;
  permissions: { allow: string[]; deny: string[] };
  webSearch: {
    provider: 'auto' | 'native' | 'duckduckgo' | SearchKeyProvider;
    /** API key per search provider: the key itself, $ENV_NAME, env:NAME or file:path. */
    keys?: Partial<Record<SearchKeyProvider, string>>;
    /** Older single key: used for the selected provider when keys has none for it. */
    apiKey?: string;
  };
  ui: {
    /** mono: black and white (default); dark/light: full color. */
    theme: 'mono' | 'dark' | 'light';
    showThinking: boolean;
    /** Lines of tool output shown before collapsing. */
    previewLines: number;
    /** Pasted text longer than this many characters (or 3+ lines) is collapsed into a placeholder. */
    pasteCollapseChars: number;
    statusLine?: { command: string };
    logo: boolean;
  };
  bash: { timeoutMs: number; maxOutputChars: number; shell?: string };
  watch: { terminal: 'auto' | 'tmux' | 'iterm' | 'terminal' | 'wezterm' | 'kitty' | 'ghostty' | 'none'; autoOpen: boolean };
  messaging: { enabled: boolean; autoRespond: boolean };
  env: Record<string, string>;
  /** Raw JSON as loaded, so unknown keys survive a save. */
  [extra: string]: unknown;
}

export function defaultConfig(): Config {
  return {
    effort: 'high',
    mode: 'auto',
    modeCycle: ['auto', 'ask', 'plan'],
    providers: {},
    groups: {},
    compact: { mode: 'summarize', threshold: 90, contextLimit: 'auto', keep: 50 },
    titles: { enabled: true },
    voice: { enabled: false, provider: 'elevenlabs', key: 'space', mode: 'hold', realtime: true },
    autoUpdate: true,
    notifications: 'auto',
    computerUse: { backend: 'off' },
    mcpServers: {},
    hooks: {},
    permissions: { allow: [], deny: [] },
    webSearch: { provider: 'auto' },
    ui: { theme: 'mono', showThinking: true, previewLines: 4, pasteCollapseChars: 800, logo: true },
    bash: { timeoutMs: 120_000, maxOutputChars: 30_000 },
    watch: { terminal: 'auto', autoOpen: false },
    messaging: { enabled: true, autoRespond: true },
    env: {},
  };
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Deep merge: objects merge recursively, everything else replaces. */
/** Web search providers that need an API key, in the order auto tries them. */
export const SEARCH_KEY_PROVIDERS = ['serper', 'tavily', 'brave', 'exa'] as const;
export type SearchKeyProvider = (typeof SEARCH_KEY_PROVIDERS)[number];

export function deepMerge<T>(base: T, over: unknown): T {
  if (!isObj(over)) return base;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(over)) {
    if (v === undefined) continue;
    const cur = out[k];
    out[k] = isObj(cur) && isObj(v) ? deepMerge(cur, v) : v;
  }
  return out as T;
}

export interface LoadedConfig {
  config: Config;
  /** Raw global file contents (what /config edits write back to). */
  global: Record<string, unknown>;
  projectFiles: string[];
  /** Problems found in the settings files (values of the wrong type were replaced by defaults). */
  warnings: string[];
}

export function projectConfigPaths(cwd: string): string[] {
  return [join(cwd, PROJECT_DIR, 'settings.json'), join(cwd, PROJECT_DIR, 'settings.local.json')];
}

export function loadConfig(cwd: string): LoadedConfig {
  migrateLegacyConfig();
  const global = readJson<Record<string, unknown>>(paths.config, {});
  let config = deepMerge(defaultConfig(), global);
  const projectFiles: string[] = [];
  for (const f of projectConfigPaths(cwd)) {
    if (existsSync(f)) {
      config = deepMerge(config, readJson(f, {}));
      projectFiles.push(f);
    }
  }
  // .mcp.json in the project root (Claude Code compatible).
  const mcpJson = join(cwd, '.mcp.json');
  if (existsSync(mcpJson)) {
    const m = readJson<{ mcpServers?: Record<string, McpServerConfig> }>(mcpJson, {});
    if (m.mcpServers) config.mcpServers = { ...config.mcpServers, ...m.mcpServers };
    projectFiles.push(mcpJson);
  }
  return { config, global, projectFiles, warnings: sanitize(config) };
}

/** Replace values of the wrong type (a hand-edited file, another program's format) with the defaults. */
function sanitize(config: Config): string[] {
  const warnings: string[] = [];
  const def = defaultConfig() as unknown as Record<string, unknown>;
  const cfg = config as unknown as Record<string, unknown>;
  const kind = (v: unknown) => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v);
  const fix = (obj: Record<string, unknown>, base: Record<string, unknown>, path: string) => {
    for (const [k, d] of Object.entries(base)) {
      const v = obj[k];
      if (v === undefined) {
        obj[k] = d;
      } else if (kind(v) !== kind(d)) {
        warnings.push(`Settings: "${path}${k}" should be ${kind(d) === 'object' ? 'an object' : `a ${kind(d)}`}; using the default.`);
        obj[k] = d;
      } else if (isObj(d) && isObj(v) && !['providers', 'groups', 'mcpServers', 'hooks', 'env'].includes(k)) {
        fix(v, d, `${path}${k}.`);
      }
    }
  };
  fix(cfg, def, '');
  if (!PERMISSION_MODES.includes(config.mode)) {
    warnings.push(`Settings: unknown mode "${String(config.mode)}"; using auto.`);
    config.mode = 'auto';
  }
  config.modeCycle = config.modeCycle.filter((m) => PERMISSION_MODES.includes(m));
  if (!config.modeCycle.length) config.modeCycle = ['auto', 'ask', 'plan'];
  const cl = config.compact.contextLimit as unknown;
  if (cl !== 'auto' && cl !== 'model' && !(typeof cl === 'number' && cl > 0)) config.compact.contextLimit = 'auto';
  if (!['mono', 'dark', 'light'].includes(config.ui.theme)) {
    warnings.push(`Settings: unknown theme "${String(config.ui.theme)}"; using mono.`);
    config.ui.theme = 'mono';
  }
  return warnings;
}

/** Patch the global config file (deep-merged) and return the new raw contents. */
export function saveGlobal(patch: Record<string, unknown>): Record<string, unknown> {
  const cur = readJson<Record<string, unknown>>(paths.config, {});
  const next = deepMerge(cur, patch);
  atomicWriteJson(paths.config, next, 0o600);
  try { chmodSync(paths.config, 0o600); } catch { /* ignore */ }
  return next;
}

/** What the user chose last is what the next session starts with, wherever it was chosen: here, or on a phone. */
export function rememberChoice(c: { model?: string; effort?: Effort }): void {
  try {
    saveGlobal(c);
  } catch { /* it holds for this session all the same */ }
}

/** Replace a whole top-level key in the global config (used where merge semantics are wrong, e.g. deletions). */
export function setGlobalKey(key: string, value: unknown): Record<string, unknown> {
  const cur = readJson<Record<string, unknown>>(paths.config, {});
  if (value === undefined) delete cur[key];
  else cur[key] = value;
  atomicWriteJson(paths.config, cur, 0o600);
  return cur;
}

/** A key given by reference ($ENV, env:ENV or file:path) rather than pasted in: safe to show. */
export function isSecretRef(v: string | undefined): boolean {
  return !!v && (v.startsWith('$') || v.startsWith('env:') || v.startsWith('file:'));
}

/**
 * "path": the whole file, trimmed. "path#NAME": the value of NAME=… in a shell-style env file (a file
 * whose own name contains the "#" is still read whole).
 */
function readKeyFile(ref: string): string | undefined {
  const expand = (p: string) => p.trim().replace(/^~(?=$|[\\/])/, homedir());
  const hash = ref.lastIndexOf('#');
  const named = hash > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(ref.slice(hash + 1)) && !existsSync(expand(ref));
  const name = named ? ref.slice(hash + 1) : undefined;
  const path = expand(name ? ref.slice(0, hash) : ref);
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
  if (!name) return text.trim() || undefined;
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m?.[1] === name) return m[2]!.replace(/^(["'])(.*)\1$/, '$2').trim() || undefined;
  }
  return undefined;
}

export function resolveSecret(v: string | undefined): string | undefined {
  if (!v) return undefined;
  if (v.startsWith('file:')) return readKeyFile(v.slice(5));
  if (v.startsWith('env:')) return process.env[v.slice(4)] || undefined;
  if (/^\$[A-Za-z_][A-Za-z0-9_]*$/.test(v)) return process.env[v.slice(1)] || undefined;
  if (/^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(v)) return process.env[v.slice(2, -1)] || undefined;
  return v;
}

export function maskSecret(v: string | undefined): string {
  if (!v) return '—';
  if (isSecretRef(v)) return v;
  if (v.length <= 8) return '••••';
  return v.slice(0, 4) + '…' + v.slice(-4);
}
