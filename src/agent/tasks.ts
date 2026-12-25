// What some commands say to the agent, and a chat as a text to keep. For the terminal and for the macOS app.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Message } from '../core/types.js';

/** /init */
export function initPrompt(cwd: string): string {
  const existing = ['AGENTS.md', 'CLAUDE.md'].find((f) => existsSync(join(cwd, f)));
  return `Analyze this codebase and ${existing ? `improve the existing ${existing}` : 'create an AGENTS.md file in the project root'} with the instructions a coding agent needs to work here effectively:
- how to build, run, lint and test (including running a single test);
- the high-level architecture and the important modules, beyond what a directory listing shows;
- conventions and gotchas that are not obvious from the code.
Keep it concise and specific to this project; skip generic advice. Include important points from existing docs (README, .cursor/rules, .github/copilot-instructions.md, CLAUDE.md) if present.`;
}

/** /review [base branch | PR #] */
export function reviewPrompt(args: string): string {
  const target = args.trim();
  const what = !target ? 'the uncommitted changes in this repository (git diff HEAD, including untracked files)' : /^#?\d+$/.test(target) ? `pull request ${target.replace('#', '')} (use the gh CLI to read it)` : `the changes on this branch compared to ${target} (git diff ${target}...HEAD)`;
  return `Review ${what}. Find real problems — bugs, broken edge cases, security issues, race conditions, missing error handling, regressions — and verify each one against the code before reporting it. For each finding give the file:line, what goes wrong and when, and a concrete fix. Order by severity. Skip style nits. If you find nothing significant, say so.`;
}

/** The name of a file for a chat, without an ending. */
export const fileNameFor = (title: string): string => title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 60) || 'chat';

/** /export: a chat as Markdown. */
export function chatAsMarkdown(title: string, messages: Message[]): string {
  const out: string[] = [`# ${title}`, ''];
  for (const m of messages) {
    if (m.role === 'user') {
      const t = m.display ?? m.parts.filter((p) => p.type === 'text' && !p.synthetic).map((p) => (p as { text: string }).text).join('\n');
      const results = m.parts.filter((p) => p.type === 'tool_result');
      if (t.trim()) out.push(`## User`, '', t, '');
      for (const r of results) if (r.type === 'tool_result') out.push('```', r.content.filter((c) => c.type === 'text').map((c) => (c as { text: string }).text).join('\n').slice(0, 4000), '```', '');
    } else {
      for (const p of m.parts) {
        if (p.type === 'text' && p.text.trim()) out.push('## Assistant', '', p.text, '');
        if (p.type === 'tool_call') out.push(`**${p.name}** \`${JSON.stringify(p.input).slice(0, 400)}\``, '');
      }
    }
  }
  return out.join('\n');
}
