// Words that speech-to-text is told to expect. Without them it writes what it knows better: "Cloud Code", "SSA" for SSH.
import type { Config } from '../config/config.js';

/** What people who write programs say all the time. The iPhone app has the same list (ios/App/Core/Scribes.swift). */
export const COMMON = [
  'Claude Code', 'Codex', 'Cursor', 'GitHub', 'GitHub Actions', 'GitLab', 'git', 'commit', 'push', 'pull request', 'merge', 'rebase', 'branch', 'main', 'diff',
  'SSH', 'API', 'API key', 'SDK', 'CLI', 'MCP', 'URL', 'JSON', 'YAML', 'SQL', 'HTTP', 'HTTPS', 'WebSocket', 'OAuth', 'localhost', 'endpoint', 'webhook', 'frontend', 'backend', 'middleware',
  'TypeScript', 'JavaScript', 'Python', 'Rust', 'Swift', 'Node.js', 'npm', 'React', 'Next.js', 'useEffect', 'Tailwind', 'CSS', 'HTML',
  'Docker', 'Kubernetes', 'Linux', 'Ubuntu', 'macOS', 'iOS', 'Xcode', 'VS Code', 'tmux', 'Cloudflare', 'Vercel', 'Supabase', 'Postgres', 'Redis', 'AWS',
  'LLM', 'Claude', 'Opus', 'Sonnet', 'GPT', 'OpenAI', 'Anthropic', 'Gemini', 'DeepSeek', 'Kimi', 'Qwen', 'GLM', 'Llama', 'refactor', 'deploy', 'README',
];

// What ElevenLabs takes; one term outside of this and it refuses all.
const MOST = 100, LETTERS = 1000, LONGEST = 50, WORDS = 5;

/** The terms that fit, first come, first served. */
export function fitTerms(terms: readonly string[]): string[] {
  const out: string[] = [], had = new Set<string>();
  let letters = 0;
  for (const raw of terms) {
    const t = String(raw).replace(/[<>{}[\]\\\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();
    const same = t.toLowerCase();
    if (!t || t.length > LONGEST || t.split(' ').length > WORDS || had.has(same) || letters + t.length > LETTERS) continue;
    had.add(same);
    letters += t.length;
    if (out.push(t) === MOST) break;
  }
  return out;
}

/** The user's own words (voice.terms), the names of their model groups, and the common ones. */
export function voiceTerms(c: Pick<Config, 'voice' | 'groups'>): string[] {
  return fitTerms([...(Array.isArray(c.voice.terms) ? c.voice.terms : []), ...Object.keys(c.groups ?? {}), ...COMMON]);
}
