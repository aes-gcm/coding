// One entry of a conversation.
import { memo } from 'preact/compat';
import { useState } from 'preact/hooks';
import type { Detail, ViewItem } from '../../src/control/view.js';
import { Markdown } from './markdown.js';
import { Clock, Code, Diff, Icon, Spinner, duration, type IconName } from './ui.js';
import { app } from './app.js';

type Get = (id: string) => Promise<Detail>;
type Tool = Extract<ViewItem, { k: 'tool' }>;

function Images({ images }: { images: NonNullable<Detail['images']> }) {
  return <>{images.map((x, i) => <img key={i} class="shot" alt="" src={`data:${x.mediaType};base64,${x.data}`} />)}</>;
}

/** Tools whose names say little to a person. */
const NAMES: Record<string, string> = { AskUserQuestion: 'Question', ExitPlanMode: 'Plan', TodoWrite: 'Tasks' };
const ICONS: Array<[RegExp, IconName]> = [[/^(Bash|KillShell|BashOutput)/, 'terminal'], [/^(Write|Edit|MultiEdit|NotebookEdit)/, 'pencil'], [/^Web/, 'globe'], [/^(Grep|Glob|Search)/, 'search'], [/^(Read|LS)/, 'file'], [/^(Agent|Task$|Sessions|Send)/, 'agent'], [/^(TodoWrite|ExitPlanMode)/, 'list'], [/^AskUser/, 'question']];

/** One line, whatever the tool does and however it goes: the conversation does not jump while the agent works. */
function ToolItem({ it, get }: { it: Tool; get: Get }) {
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<Detail | null>(null);
  const live = it.status === 'running' || it.status === 'preparing';
  const toggle = async () => {
    if (!open && !live && !detail) setDetail((await app.try(get(it.id))) ?? null);
    setOpen(!open);
  };
  const m = /^(\w+)\(([\s\S]*)\)$/.exec(it.title);
  const p = it.preview;
  const command = typeof detail?.input?.command === 'string' ? detail.input.command : null;
  const doing = it.agent && live ? it.agent.activity.at(-1) : undefined;
  return (
    <div class={`tool ${it.status}`}>
      <button class="tool-head" aria-expanded={open} onClick={toggle}>
        <span class="tool-icon" role="img" aria-label={it.status}>{live ? <Spinner size={16} /> : <Icon name={ICONS.find(([r]) => r.test(it.name))?.[1] ?? 'tool'} size={18} />}</span>
        <span class="tool-title"><b>{NAMES[it.name] ?? m?.[1] ?? it.title}</b>{m && <span class="arg">{m[2]}</span>}</span>
        {it.status === 'error' ? <span class="tool-end bad">Failed</span> : p?.kind === 'diff' ? <span class="tool-end num">{p.added > 0 && <span class="add">+{p.added}</span>} {p.removed > 0 && <span class="del">−{p.removed}</span>}</span> : null}
      </button>
      {doing && !open && <div class="tool-doing">{doing}</div>}
      {open && (
        <div class="tool-body">
          {command && <Code text={command} />}
          {it.agent && live && <Code text={it.agent.activity.join('\n')} />}
          {detail?.diff ? <Diff diff={detail.diff.diff} /> : detail?.text ? <Code text={detail.text} /> : live && it.progress ? <Code text={it.progress} /> : p ? p.kind === 'diff' ? <Diff diff={p.diff} /> : <Code text={p.text} /> : <p class="dim small">{it.summary ?? (live ? 'Still running' : 'No output')}</p>}
          {detail?.images && <Images images={detail.images} />}
        </div>
      )}
    </div>
  );
}

function Thinking({ it, get }: { it: Extract<ViewItem, { k: 'thinking' }>; get: Get }) {
  const [full, setFull] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const toggle = async () => {
    if (!open && !it.live && full === null) setFull(it.more ? ((await app.try(get(it.id)))?.text ?? it.text) : it.text);
    setOpen(!open);
  };
  return (
    <div class="thinking">
      <button onClick={toggle} aria-expanded={open}>{it.live ? <span class="shimmer">Thinking <Clock since={it.ts} /></span> : it.ms ? `Thought for ${duration(it.ms)}` : 'Thought'}</button>
      {open && <div class="pre">{it.live ? it.text : (full ?? it.text)}</div>}
    </div>
  );
}

function UserItem({ it, get }: { it: Extract<ViewItem, { k: 'user' }>; get: Get }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const mine = it.source === 'prompt' || it.source === 'queue';
  return (
    <div class={mine ? 'user' : 'user other'}>
      {detail?.images && <Images images={detail.images} />}
      <div class="pre">{detail?.text ?? it.text}</div>
      {(it.images || it.more) && !detail && (
        <button class="link" onClick={async () => setDetail((await app.try(get(it.id))) ?? null)}>{it.images ? `Show ${it.images === 1 ? 'the image' : `${it.images} images`}` : 'Show all'}</button>
      )}
    </div>
  );
}

export const Item = memo(({ it, get }: { it: ViewItem; get: Get }) => {
  switch (it.k) {
    case 'user':
      return <UserItem it={it} get={get} />;
    case 'assistant':
      return <Markdown text={it.text} />;
    case 'thinking':
      return <Thinking it={it} get={get} />;
    case 'tool':
      return <ToolItem it={it} get={get} />;
    case 'notice':
      return <div class={`notice ${it.level}`}>{it.text}</div>;
    case 'compact':
      return <div class="rule"><span>{it.text}</span></div>;
    case 'server':
      return <div class="notice">{it.text}</div>;
    case 'turn':
      return it.interrupted || it.error || it.ms > 5000 ? <div class="turn">{it.interrupted ? 'Stopped after' : it.error ? 'Failed after' : 'Worked for'} {duration(it.ms)}</div> : null;
  }
});
