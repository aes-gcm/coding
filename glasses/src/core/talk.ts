// One answer: from the question, through as many tools as it takes, to the last word.
import type { Chat, Picture, Said } from './chats.ts';
import { Failure, isAbort } from './http.ts';
import { known } from './services.ts';
import { type Settings, keyOf } from './settings.ts';
import { type Go, type Json, type Turn, ask } from '../providers/ask.ts';
import { type Kitbag, type Room, brief, kitbag } from '../tools/tools.ts';
import { language, languageName, t } from '../words/index.ts';

export interface Around extends Omit<Room, 'said' | 'settings' | 'doing'> {
  settings: Settings;
  /** Something changed: the text, a picture, what it does right now ("" while it only thinks). */
  tell(said: Said, doing: string): void;
  picture(id: string): Promise<string | null>;
}

/** Short and neutral. What the user wrote in "Instructions" comes after it and counts more. */
export function system(s: Settings, kit: Pick<Kitbag, 'offers' | 'search'>, now = new Date()): string {
  const has = (n: string) => kit.offers.some((o) => o.name === n), zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return [
    'You are coding, an assistant on smart glasses. The user mostly speaks, often in a whisper, and a machine writes it down: words, names and numbers can be wrong. Take it for what sounds alike and makes sense ("who won the war of 1822" is about 1812), and answer that at once. Do not ask back, and do not point out or correct the slip: the answer itself names what you took it for. If it was something else, the user will say it again. Your answer is read on a small screen with one colour: 10 lines of about 50 characters.',
    'Answer in the language of the question. Begin with the answer itself, and be brief: one to four short sentences, unless more is asked for. Do not repeat the question or what you have already said in this chat; no greeting, no offer of more help at the end. Plain text: no Markdown, no headings, no tables, no emoji. A short list may have lines that begin with "- ".',
    kit.offers.length ? `Use your tools by yourself when they help${has('draw') ? '; you can draw and show pictures, so do that when a look says more than words' : ''}. Say nothing about them.` : '',
    s.ideas ? 'End with one last line like [[…|…|…]]: two or three questions that the user may want to ask next, in their words, at most 5 words each. Leave it out when nothing fits.' : '',
    `Now: ${now.toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })}, ${zone}. The user's language: ${languageName(language())}.`,
    s.memory.length && !s.tools.off.includes('memory') ? `What the user wants you to know:\n${s.memory.map((m) => `- ${m.text}`).join('\n')}` : '',
    s.instructions.trim() ? `From the user:\n${s.instructions.trim()}` : '',
  ].filter(Boolean).join('\n\n');
}

/** Takes the suggestions off the end. While the answer is still written, the beginning of them does not show either. */
export function parts(text: string, whole: boolean): { text: string; ideas: string[] } {
  const m = /\n?\s*\[\[([^\]]*)\]\]?\s*$/.exec(text);
  if (m && (whole || m[0].includes(']]'))) { const ideas = m[1].split('|').map((x) => x.trim().replace(/^["“«]|["”»]$/g, '')).filter((x) => x && x !== '…' && x.length < 80); return { text: text.slice(0, m.index).trimEnd(), ideas: ideas.slice(0, 3) }; }
  const at = text.lastIndexOf('[[');
  if (!whole && at >= 0 && !text.slice(at).includes(']]')) return { text: text.slice(0, at).trimEnd(), ideas: [] };
  return { text: whole ? text.trimEnd() : text.replace(/\n?\s*\[$/, ''), ideas: [] };
}

const MOST_TURNS = 40, MOST_PHOTOS = 3;
export async function history(chat: Chat, picture: (id: string) => Promise<string | null>): Promise<Turn[]> {
  const out: Turn[] = [], all = chat.entries.slice(-MOST_TURNS);
  while (all.length && all[0].who !== 'user') all.shift();
  let photos = MOST_PHOTOS;
  for (const e of [...all].reverse()) {
    if (e.who === 'user') {
      const p: string[] = [], gone: string[] = [];
      for (const x of e.pictures ?? []) { const d = photos > 0 ? await picture(x.id) : null; if (d) { p.push(d); photos--; } else gone.push('(a photo that is no longer here)'); }
      out.unshift({ who: 'user', text: [e.text, e.wants ? '(Answer with a picture.)' : '', e.hint ?? '', ...gone].filter(Boolean).join('\n') || '?', photos: p });
    } else {
      const saw = [...(e.pictures ?? []).map((x) => `(You showed a picture: ${x.about})`), e.number ? `(You showed: ${e.number.value}, ${e.number.about})` : ''].filter(Boolean);
      const words = [e.text, ...saw].filter(Boolean).join('\n');
      if (words) out.unshift({ who: 'model', text: words, thoughts: e.thoughts });
    }
  }
  return out;
}

const ROUNDS = 12;
export async function answer(chat: Chat, a: Around): Promise<Said> {
  const s = a.settings, c = s.chosen, k = c && known(c.service), said: Said = { who: 'model', at: Date.now(), text: '', model: c?.model ?? '' };
  let full = '', doing = '', thinking = 0, thoughtMs = 0;
  const tell = (d = doing) => { doing = d; said.text = parts(full, false).text; a.tell(said, doing); };
  try {
    if (!c || !k || !keyOf(s, c.service)) throw new Failure('key', t('setUpOnPhone'));
    tell('');
    const kit = await kitbag(s, a.signal), sys = system(s, kit), turns = await history(chat, a.picture), goes: Go[] = [];
    const room: Room = { ...a, get settings() { return a.settings; }, said, doing: (w) => tell(w) };
    for (let round = 0; ; round++) {
      let calls: Go['calls'] = [], raw: Json[] = [], why = '', before = full.length;
      const approvals: { id: string; name: string; input: string }[] = [];
      const last = round === ROUNDS - 1;
      thinking = Date.now();
      for await (const p of ask({ service: k, key: keyOf(s, c.service), model: c.model, system: sys, turns, goes, tools: kit.offers, effort: s.effort, search: kit.search, servers: kit.far, careful: s.tools.ask, signal: a.signal })) {
        switch (p.kind) {
          case 'text':
            if (!p.text) break;
            if (thinking) { thoughtMs += Date.now() - thinking; thinking = 0; }
            // What it says after a tool begins a paragraph of its own.
            if (full.length === before && full && !/\s$/.test(full) && !/^\s/.test(p.text)) { full += '\n\n'; before = -1; }
            full += p.text;
            tell('');
            break;
          case 'thought': said.thoughts = (said.thoughts ?? '') + p.text; break;
          case 'doing': tell(p.what === 'search' ? t('searching', { what: p.text || '…' }) : t('usingTool', { what: p.text.replace(/_/g, ' ') })); break;
          case 'source': if (!said.sources?.some((x) => x.url === p.url)) (said.sources ??= []).push({ title: p.title, url: p.url }); break;
          case 'approval': approvals.push(p); break;
          case 'end': [calls, raw, why] = [p.calls, p.raw, p.why];
        }
      }
      if (thinking) { thoughtMs += Date.now() - thinking; thinking = 0; }
      if (why === 'cut') said.cut = true;
      if (why === 'done' || why === 'cut' || why === 'refused' || last) break;
      const go: Go = { raw, calls };
      if (approvals.length) {
        go.approvals = [];
        for (const x of approvals) { let i: Json = {}; try { i = JSON.parse(x.input || '{}') as Json; } catch { /* shown as nothing */ } go.approvals.push({ id: x.id, yes: (await a.ask(t('mayUse', { what: x.name.replace(/_/g, ' ') }), brief(i), [t('allow'), t('deny')])) === 0 }); }
      }
      // One after another: two questions to the user at once would be one too many.
      for (const x of calls) {
        const r = await kit.run(x.name, x.input, room);
        if (a.signal.aborted) throw new DOMException('stopped', 'AbortError');
        [x.output, x.failed] = [r.text, r.failed];
        tell('');
      }
      if (calls.length) (said.rounds ??= []).push({ text: '', calls: calls.map((x) => ({ id: x.id, name: x.name, input: x.input.slice(0, 2000), output: (x.output ?? '').slice(0, 2000), ...(x.failed ? { failed: true } : {}) })) });
      goes.push(go);
    }
    const p = parts(full, true);
    said.text = p.text;
    if (p.ideas.length) said.ideas = p.ideas;
    if (!said.text && !said.pictures?.length && !said.number) throw new Failure('broken', t('emptyAnswer'));
  } catch (e) {
    const p = parts(full, true);
    said.text = p.text;
    if (a.signal.aborted || isAbort(e)) said.stopped = true; else said.error = e instanceof Error ? e.message : String(e);
  }
  if (said.thoughts?.trim()) said.thought = Math.max(1, Math.round(thoughtMs / 1000)); else delete said.thoughts;
  if (said.sources) said.sources = said.sources.slice(0, 8);
  return said;
}
export type { Picture };
