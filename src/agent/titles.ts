// Smart chat titles: a short topic name in the user's language, refined as the conversation
// becomes clearer ("Greeting" → "Telegram bot development"), never touching a renamed chat.

export const TITLE_SYSTEM = 'You name conversations. Reply with a single JSON object and nothing else.';

export function titlePrompt(prompts: string[], current?: string): string {
  const list = prompts
    .slice(-6)
    .map((p, i) => `${i + 1}. ${p.replace(/\s+/g, ' ').trim().slice(0, 600)}`)
    .join('\n');
  return `Write a short title for a conversation between a user and a coding assistant.

Rules:
- 2 to 6 words naming the main task or topic, like a good commit subject. No quotes, no trailing period, no emoji.
- Use the language the user writes in: Russian messages get a Russian title, English messages an English title, and so on.
- Describe what the conversation is about ("Разработка Telegram-бота", "Fix login redirect bug"), not the literal wording of a message.
- If there is no concrete task yet (a greeting or small talk), give a fitting generic title ("Приветствие", "Greeting") and set "confident" to false.
- Set "confident" to true once the main task is clear.

Current title: ${current && current !== 'New chat' ? current : '(none)'}

User messages so far (oldest first):
${list}

Reply with JSON only: {"title": "...", "confident": true}`;
}

export function parseTitle(raw: string): { title: string; confident: boolean } | null {
  const s = raw.trim();
  const m = /\{[\s\S]*\}/.exec(s);
  if (m) {
    try {
      const j = JSON.parse(m[0]) as { title?: unknown; confident?: unknown };
      const t = cleanTitle(String(j.title ?? ''));
      if (t) return { title: t, confident: j.confident !== false };
    } catch { /* fall through */ }
  }
  // Not JSON: accept a short first line as a provisional title (re-titled on the next prompt).
  const line = cleanTitle(s.split('\n').find((l) => l.trim()) ?? '');
  return line && line.length <= 60 && line.split(' ').length <= 10 ? { title: line, confident: false } : null;
}

export function cleanTitle(t: string): string {
  return t
    .replace(/^#+\s*/, '')
    .replace(/^\*\*|\*\*$/g, '')
    .replace(/^["'«“`\s]+|["'»”`\s]+$/g, '')
    .replace(/^title:\s*/i, '')
    .replace(/[.。]+$/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

/** Fallback when no model call is possible: first words of the first prompt. */
export function fallbackTitle(prompt: string): string {
  const words = prompt.replace(/\s+/g, ' ').trim().split(' ').slice(0, 7).join(' ');
  return words.length > 60 ? words.slice(0, 57) + '…' : words || 'New chat';
}
