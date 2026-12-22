// Small pieces used on several screens.
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { app } from './app.js';
import type { Host } from './host.js';
import { animate, stop } from './motion.js';

declare const MARK: string[];

/** The coding mark, from the terminal. */
export function Mark({ size }: { size: number }) {
  return (
    <svg class="mark" width={size * 12} height={size * 8} viewBox="0 0 12 8" aria-hidden="true" shape-rendering="crispEdges">
      {MARK.flatMap((row, y) => [...row].map((c, x) => (c === '#' ? <rect key={`${x}.${y}`} x={x} y={y} width="1" height="1" /> : null)))}
    </svg>
  );
}

const PATHS = {
  back: 'M14.5 5l-7 7 7 7',
  more: 'M5.5 12h.01M12 12h.01M18.5 12h.01',
  settings: 'M4 8h8M18 8h2M4 16h2M12 16h8M15 5.6a2.4 2.4 0 100 4.8 2.4 2.4 0 000-4.8zM9 13.6a2.4 2.4 0 100 4.8 2.4 2.4 0 000-4.8z',
  up: 'M12 19V5.5M6 11l6-6 6 6',
  down: 'M12 5v13.5M6 13l6 6 6-6',
  plus: 'M12 5v14M5 12h14',
  close: 'M7 7l10 10M17 7L7 17',
  open: 'M7 10l5 5 5-5',
  chevron: 'M9.5 6l6 6-6 6',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  folder: 'M3.5 7.5a2 2 0 012-2h3.6l2 2.2h7.4a2 2 0 012 2v7.3a2 2 0 01-2 2h-13a2 2 0 01-2-2z',
  search: 'M10.8 4.5a6.3 6.3 0 100 12.6 6.3 6.3 0 000-12.6zM15.5 15.5L20 20',
  write: 'M12 5H7.5A2.5 2.5 0 005 7.5v9A2.5 2.5 0 007.5 19h9a2.5 2.5 0 002.5-2.5V12M18.2 4.2a1.4 1.4 0 012 2L13 13.4l-2.8.8.8-2.8z',
  model: 'M12 4l1.7 5.3a1.6 1.6 0 001 1L20 12l-5.3 1.7a1.6 1.6 0 00-1 1L12 20l-1.7-5.3a1.6 1.6 0 00-1-1L4 12l5.3-1.7a1.6 1.6 0 001-1z',
  copy: 'M9 9.5a1.5 1.5 0 011.5-1.5h7A1.5 1.5 0 0119 9.5v8a1.5 1.5 0 01-1.5 1.5h-7A1.5 1.5 0 019 17.5zM15 8V6.5A1.5 1.5 0 0013.5 5h-7A1.5 1.5 0 005 6.5v8A1.5 1.5 0 006.5 16H9',
  mic: 'M12 4a2.7 2.7 0 00-2.7 2.7v4.6a2.7 2.7 0 005.4 0V6.7A2.7 2.7 0 0012 4zM6.4 11.2a5.6 5.6 0 0011.2 0M12 16.8V20',
  terminal: 'M5.5 7l4.5 5-4.5 5M12.5 17.5H19',
  file: 'M13.5 4H8a2 2 0 00-2 2v12a2 2 0 002 2h8a2 2 0 002-2V8.5zM13.5 4v4.5H18M9.5 13h5M9.5 16h3.5',
  pencil: 'M15.6 5.2a1.9 1.9 0 012.7 0l.5.5a1.9 1.9 0 010 2.7L9 18.2l-4.2 1 1-4.2zM13.8 7l3.2 3.2',
  globe: 'M12 4a8 8 0 100 16 8 8 0 000-16zM4 12h16M12 4c2.4 2.4 3.4 5 3.4 8s-1 5.6-3.4 8c-2.4-2.4-3.4-5-3.4-8s1-5.6 3.4-8z',
  agent: 'M12 4.5l7.5 4-7.5 4-7.5-4zM4.5 12.2l7.5 4 7.5-4M4.5 15.8l7.5 4 7.5-4',
  list: 'M4.5 7l1.3 1.3L8.3 5.8M4.5 13.5l1.3 1.3 2.5-2.5M11.5 7.5h8M11.5 14h8M11.5 19.5h8',
  question: 'M9 9.2a3 3 0 115.2 2c-.9.9-2.2 1.3-2.2 2.8M12 17.5h.01',
  tool: 'M14.5 6.5a4 4 0 00-5.2 5.2L4.6 16.4a1.6 1.6 0 000 2.3l.7.7a1.6 1.6 0 002.3 0l4.7-4.7a4 4 0 005.2-5.2L15 12l-3-3z',
  moon: 'M19 14.2A7.6 7.6 0 019.8 5a7.6 7.6 0 109.2 9.2z',
  lock: 'M7.5 10.5V8.3a4.5 4.5 0 019 0v2.2M6.8 10.5h10.4a1.3 1.3 0 011.3 1.3v6a1.7 1.7 0 01-1.7 1.7H7.2a1.7 1.7 0 01-1.7-1.7v-6a1.3 1.3 0 011.3-1.3z',
};
export type IconName = keyof typeof PATHS;
export function Icon({ name, size = 24 }: { name: IconName; size?: number }) {
  return (
    <svg class={`i i-${name}`} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={name === 'more' ? 2.8 : size < 22 ? 1.9 : 1.7} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

/** Something is going on. */
export const Spinner = ({ size = 18 }: { size?: number }) => (
  <svg class="spin" width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true">
    <circle cx="10" cy="10" r="7.6" opacity=".22" /><path d="M10 2.4a7.6 7.6 0 017.6 7.6" />
  </svg>
);

export function Bar({ title, sub, onTitle, children }: { title: ComponentChildren; sub?: ComponentChildren; onTitle?: () => void; children?: ComponentChildren }) {
  const text = <><h1>{title}</h1><span class="sub">{sub || ' '}</span></>;
  return (
    <header class="bar">
      <button class="round" aria-label="Back" onClick={() => app.back()}><Icon name="back" /></button>
      {onTitle ? <button class="bar-title" onClick={onTitle}>{text}</button> : <div class="bar-title">{text}</div>}
      <div class="bar-end">{children}</div>
    </header>
  );
}

/** What stands in place of a computer's sessions and chats when they cannot be shown. */
export function Away({ h }: { h: Host | undefined }) {
  if (!h) return null;
  const say = (icon: IconName | null, title: string, text?: string, button?: ComponentChildren) => (
    <div class="away">{icon ? <Icon name={icon} size={34} /> : <Spinner size={26} />}<h2>{title}</h2>{text && <p>{text}</p>}{button}</div>
  );
  switch (h.phase) {
    case 'off':
      return say('moon', `${h.name} is off or asleep`, 'It connects by itself as soon as it is awake.');
    case 'locked':
      return say('lock', `${h.name} is locked`, h.error, <button class="btn main" disabled={app.unlocking} onClick={() => app.unlock()}>Unlock</button>);
    case 'refused':
      return say('lock', `${h.name} is not linked`, h.error, <button class="btn main" onClick={() => app.forget(h)}>Remove it here</button>);
    case 'blocked':
      return say('globe', 'This network is not allowed', 'Turn on your VPN. It connects by itself then.');
    case 'offline':
      return say('globe', 'No internet connection', 'It connects by itself when the network is back.');
    default:
      return say(null, `Connecting to ${h.name}`);
  }
}

export async function copy(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    app.say('Copied');
  } catch {
    app.say('Copying is not allowed here');
  }
}

export function Code({ text }: { text: string }) {
  return (
    <div class="code">
      <button class="copy" aria-label="Copy" onClick={() => copy(text)}><Icon name="copy" size={18} /></button>
      <pre>{text}</pre>
    </div>
  );
}

export function Diff({ diff }: { diff: string }) {
  return (
    <pre class="diff">
      {diff.replace(/\n$/, '').split('\n').map((l, i) => (
        <div key={i} class={l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : l.startsWith('@@') ? 'hunk' : ''}>{l || ' '}</div>
      ))}
    </pre>
  );
}

/** A row of a list in a panel, with a check mark at the one chosen. */
export function Choice({ title, sub, icon, chosen, disabled, onClick }: { title: string; sub?: string; icon?: IconName; chosen?: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button class="choice" aria-pressed={chosen} disabled={disabled} onClick={onClick}>
      {icon && <Icon name={icon} size={22} />}
      <span class="row-main"><span class="choice-title">{title}</span>{sub && <span class="row-sub">{sub}</span>}</span>
      {chosen && <Icon name="check" size={20} />}
    </button>
  );
}

/** Models by group, with the one in use marked. */
export function ModelList({ models, value, onPick }: { models: Array<{ ref: string; group: string; name: string }>; value: string; onPick: (ref: string) => void }) {
  return (
    <>
      {[...new Set(models.map((m) => m.group))].map((g) => (
        <section key={g} class="choices"><h3>{g}</h3><div class="card">{models.filter((m) => m.group === g).map((m) => <Choice key={m.ref} title={m.name} chosen={m.ref === value} onClick={() => onPick(m.ref)} />)}</div></section>
      ))}
    </>
  );
}

/** A button that asks once more before it does something that cannot be undone. */
export function Confirm({ label, sure, onYes, class: c = 'line' }: { label: string; sure: string; onYes: () => void; class?: string }) {
  const [asked, ask] = useState(0);
  useEffect(() => {
    if (!asked) return;
    const t = setTimeout(() => ask(0), 4000);
    return () => clearTimeout(t);
  }, [asked]);
  return <button class={`${c}${asked ? ' danger' : ''}`} onClick={() => (!asked ? ask(Date.now()) : Date.now() - asked > 350 && onYes())}>{asked ? sure : label}</button>;
}

export function Toast() {
  const ref = useRef<HTMLDivElement>(null);
  // The words stay while it goes.
  const [text, setText] = useState('');
  useLayoutEffect(() => {
    if (app.toast) return setText(app.toast);
    if (!text) return;
    const a = animate(ref.current!, [{ opacity: 1 }, { opacity: 0, transform: 'translate3d(0,-12px,0)' }], 220);
    a.onfinish = () => setText('');
    return () => stop(a);
  }, [app.toast]);
  useLayoutEffect(() => {
    if (text && app.toast) animate(ref.current!, [{ opacity: 0, transform: 'translate3d(0,-16px,0)' }, { opacity: 1, transform: 'none' }], 320);
  }, [text]);
  return text ? <div class="toast"><div ref={ref} role="status">{text}</div></div> : null;
}

export function ago(ts: number): string {
  const s = (Date.now() - ts) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return `on ${new Date(ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`;
}

export function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

export function Clock({ since }: { since: number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  return <span class="num">{duration(Math.max(0, Date.now() - since))}</span>;
}
