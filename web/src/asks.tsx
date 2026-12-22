// What the agent waits on the user for: the same prompts the terminal shows. Answers are buttons on the card; anything
// else is written into the message field below it.
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Ask } from '../../src/agent/asks.js';
import { Markdown } from './markdown.js';
import { Code, Diff, Icon } from './ui.js';

type Answer = (value: unknown) => Promise<void>;

/** What the message field means while the agent waits, if it means anything. */
export function inWords(a: Ask): { placeholder: string; value: (text: string) => unknown } | null {
  if (a.kind === 'permission') return { placeholder: 'Or say what to do instead', value: (feedback) => ({ action: 'deny', feedback }) };
  if (a.kind === 'plan') return { placeholder: 'Or say what to change', value: (feedback) => ({ approved: false, feedback }) };
  const q = a.questions[0]!;
  return a.questions.length === 1 && !q.multiSelect ? { placeholder: 'Or answer in your own words', value: (text) => ({ answers: { [q.question]: text } }) } : null;
}

/** The part of a card that may be longer than its place. All of it can be scrolled to, and it says when there is more. */
function Whole({ children }: { children: ComponentChildren }) {
  const ref = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const look = () => {
    const e = ref.current;
    if (e) setMore(e.scrollHeight - e.clientHeight - e.scrollTop > 8);
  };
  useLayoutEffect(look);
  useEffect(() => {
    const o = new ResizeObserver(look);
    o.observe(ref.current!);
    return () => o.disconnect();
  }, []);
  return (
    <div class={`whole${more ? ' more' : ''}`}>
      <div class="ask-body" ref={ref} onScroll={look}>{children}</div>
      {more && <button class="rest" onClick={() => ref.current!.scrollBy({ top: ref.current!.clientHeight * 0.85, behavior: 'smooth' })}><Icon name="down" size={16} />There is more</button>}
    </div>
  );
}

function Permission({ a, answer, busy }: { a: Extract<Ask, { kind: 'permission' }>; answer: Answer; busy: boolean }) {
  return (
    <>
      <h2>{a.tool === 'Bash' ? 'Run this command?' : a.diff ? (a.diff.created ? 'Create this file?' : 'Make this edit?') : `Allow ${a.tool}?`}</h2>
      {(a.agent || a.description) && <p class="dim">{[a.description, a.agent && `Asked by the agent "${a.agent}"`].filter(Boolean).join('. ')}</p>}
      <Whole>
        {a.command !== undefined && <Code text={a.command} />}
        {a.diff && <><p class="path">{a.diff.path} <span class="nowrap">{a.diff.added > 0 && `+${a.diff.added}`} {a.diff.removed > 0 && `−${a.diff.removed}`}</span></p><Diff diff={a.diff.diff} /></>}
        {a.text !== undefined && <><p class="path">{a.title}</p><Code text={a.text} /></>}
      </Whole>
      <div class="pair">
        <button class="btn" disabled={busy} onClick={() => answer({ action: 'deny' })}>Deny</button>
        <button class="btn main" disabled={busy} onClick={() => answer({ action: 'allow' })}>Allow</button>
      </div>
      <button class="btn quiet" disabled={busy} onClick={() => answer({ action: 'allow_always' })}>Always allow {a.always.replace(/`/g, '')} in this session</button>
    </>
  );
}

function Questions({ a, answer, busy }: { a: Extract<Ask, { kind: 'question' }>; answer: Answer; busy: boolean }) {
  const [picked, setPicked] = useState<string[][]>(() => a.questions.map(() => []));
  const [other, setOther] = useState<string[]>(() => a.questions.map(() => ''));
  // One question with one answer needs no second tap.
  const single = a.questions.length === 1 && !a.questions[0]!.multiSelect;
  const value = (i: number, p = picked) => [...p[i]!, ...(other[i]!.trim() ? [other[i]!.trim()] : [])].join(', ');
  const send = (p = picked) => answer({ answers: Object.fromEntries(a.questions.map((q, i) => [q.question, value(i, p)])) });
  const pick = (i: number, label: string) => {
    const multi = a.questions[i]!.multiSelect;
    const cur = picked[i]!;
    const next = picked.map((p, j) => (j !== i ? p : multi ? (cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label]) : [label]));
    setPicked(next);
    if (!multi) setOther(other.map((o, j) => (j === i ? '' : o)));
    if (single) void send(next);
  };
  return (
    <>
      <Whole>
        {a.questions.map((q, i) => (
          <fieldset key={i}>
            <legend>{q.question}</legend>
            {q.options.map((o) => (
              <button key={o.label} class="option" aria-pressed={picked[i]!.includes(o.label)} disabled={busy} onClick={() => pick(i, o.label)}>
                <span class="row-main"><b>{o.label}</b>{o.description && <span>{o.description}</span>}</span>
                {q.multiSelect && <span class="box">{picked[i]!.includes(o.label) && <Icon name="check" size={16} />}</span>}
              </button>
            ))}
            {!single && <input type="text" value={other[i]} placeholder="Something else" onInput={(e) => {
              const v = e.currentTarget.value;
              setOther(other.map((x, j) => (j === i ? v : x)));
              if (v && !q.multiSelect) setPicked(picked.map((x, j) => (j === i ? [] : x)));
            }} />}
          </fieldset>
        ))}
      </Whole>
      {!single && <button class="btn main" disabled={busy || a.questions.some((_, i) => !value(i))} onClick={() => send()}>Answer</button>}
      <button class="btn quiet" disabled={busy} onClick={() => answer({ answers: null })}>Dismiss</button>
    </>
  );
}

function Plan({ a, answer, busy }: { a: Extract<Ask, { kind: 'plan' }>; answer: Answer; busy: boolean }) {
  return (
    <>
      <h2>Go ahead with this plan?</h2>
      <Whole><Markdown text={a.plan} /></Whole>
      <button class="btn main" disabled={busy} onClick={() => answer({ approved: true, mode: 'auto' })}>Yes, and work autonomously</button>
      <div class="pair">
        <button class="btn" disabled={busy} onClick={() => answer({ approved: false })}>No</button>
        <button class="btn" disabled={busy} onClick={() => answer({ approved: true, mode: 'ask' })}>Yes, asking first</button>
      </div>
    </>
  );
}

export function AskCard({ ask, more, onAnswer }: { ask: Ask; more: number; onAnswer: (id: string, value: unknown) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const answer: Answer = async (value) => {
    setBusy(true);
    await onAnswer(ask.id, value);
    setBusy(false);
  };
  return (
    <section class="ask" aria-live="polite">
      {more > 0 && <p class="count">1 of {more + 1}</p>}
      {ask.kind === 'permission' ? <Permission a={ask} answer={answer} busy={busy} /> : ask.kind === 'question' ? <Questions a={ask} answer={answer} busy={busy} /> : <Plan a={ask} answer={answer} busy={busy} />}
    </section>
  );
}
