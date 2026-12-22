// An open session, live; and a saved chat, to read and open again.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import type { ViewItem } from '../../src/control/view.js';
import type { SessionState } from '../../src/control/protocol.js';
import type { HostRequests } from '../../src/remote/api.js';
import { prepend } from '../../src/control/mirror.js';
import { app, useApp } from './app.js';
import { ChatSheet } from './chat.js';
import type { Host } from './host.js';
import { AskCard, inWords } from './asks.js';
import { Composer, setDraft, type Message } from './composer.js';
import { Item } from './items.js';
import { nicePath, shortPath, statusOf } from './logic.js';
import { animate, stop } from './motion.js';
import { open } from './new.js';
import { Sheet } from './sheet.js';
import { Loading, Opening, Sent, Thread } from './thread.js';
import { Bar, Choice, Clock, Confirm, Icon, ModelList, Spinner } from './ui.js';

const MODES: Array<[SessionState['mode'], string, string]> = [['auto', 'Autonomous', 'Never asks'], ['ask', 'Ask', 'Asks before changes and commands'], ['edits', 'Edits', 'Edits files freely, asks for commands'], ['plan', 'Plan', 'Reads and plans, changes nothing']];

function Menu({ h, sid, st, onClose }: { h: Host; sid: string; st: SessionState; onClose: () => void }) {
  const [models, setModels] = useState<Array<{ ref: string; group: string; name: string }> | null>(null);
  const [title, setTitle] = useState(st.title);
  const [page, setPage] = useState<'main' | 'model'>('main');
  useEffect(() => void app.try(h.session(sid, 'models', {})).then((m) => m && setModels(m)), []);
  const rename = () => title.trim() && title.trim() !== st.title && void app.try(h.session(sid, 'rename', { title: title.trim() }));
  const used = Math.min(100, Math.round((st.context.used / Math.max(1, st.context.limit)) * 100));
  if (page === 'model') {
    return <Sheet title="Model" onClose={onClose}>{(close) => <ModelList models={models ?? []} value={st.model.ref} onPick={(ref) => close(() => void app.try(h.session(sid, 'model', { ref })))} />}</Sheet>;
  }
  return (
    <Sheet title="Session" onClose={() => (rename(), onClose())}>{(close) => <>
      <label class="input">Title<input type="text" value={title} enterkeyhint="done" onInput={(e) => setTitle(e.currentTarget.value)} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} /></label>
      <div class="card">
        <button class="line" disabled={!models} onClick={() => setPage('model')}><span>Model</span><span class="value">{st.model.title}</span><Icon name="chevron" size={18} /></button>
        <div class="line"><span>Folder</span><span class="value">{nicePath(st.cwd)}</span></div>
        <div class="line"><span>Context</span><span class="value num">{used}% of {Math.round(st.context.limit / 1000)}K</span></div>
      </div>
      {st.efforts.length > 0 && <section class="choices"><h3>Effort</h3>
        <div class="tabs">{st.efforts.map((x) => <button key={x} aria-pressed={x === st.effort} onClick={() => app.try(h.session(sid, 'effort', { effort: x }))}>{x}</button>)}</div>
      </section>}
      <section class="choices"><h3>Permissions</h3>
        <div class="card">{MODES.map(([m, name, what]) => <Choice key={m} title={name} sub={what} chosen={st.mode === m} onClick={() => app.try(h.session(sid, 'mode', { mode: m }))} />)}</div>
      </section>
      <div class="card">
        <button class="line" disabled={st.busy} onClick={() => close(() => void app.try(h.session(sid, 'compact', {})))}>Compact the conversation</button>
        <Confirm label={`Close it on ${h.name}`} sure="Close the window? The chat stays saved" onYes={() => close(async () => { if ((await app.try(h.request('close', { sid }))) !== undefined) app.back(); })} />
      </div>
    </>}</Sheet>
  );
}

/** Keeps what it showed for the moment it takes to go. */
function Presence({ children }: { children: ComponentChildren }) {
  const kept = useRef<ComponentChildren>(null);
  const ref = useRef<HTMLDivElement>(null);
  const [, draw] = useState(0);
  const here = !!children;
  const was = useRef(false);
  if (here) kept.current = children;
  useLayoutEffect(() => {
    if (here === was.current) return;
    was.current = here;
    const e = ref.current;
    if (!e) return;
    const a = here ? animate(e, [{ opacity: 0, transform: 'translate3d(0,60px,0)' }, { opacity: 1, transform: 'none' }], 380) : animate(e, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translate3d(0,40px,0)' }], 200);
    a.onfinish = () => {
      stop(a);
      if (here) return;
      kept.current = null;
      draw((n) => n + 1);
    };
  }, [here]);
  return kept.current ? <div ref={ref} class={`presence${here ? '' : ' going'}`} inert={!here}>{kept.current}</div> : null;
}

function Todos({ todos }: { todos: SessionState['todos'] }) {
  const [open, setOpen] = useState(false);
  const done = todos.filter((t) => t.status === 'completed').length;
  const now = todos.find((t) => t.status === 'in_progress') ?? todos.find((t) => t.status === 'pending');
  return (
    <div class="todos">
      <button aria-expanded={open} onClick={() => setOpen(!open)}><b class="num">{done} of {todos.length}</b><span>{now?.content ?? 'All done'}</span><Icon name="open" size={18} /></button>
      {open && <ul>{todos.map((t, i) => <li key={i} class={t.status}><span>{t.status === 'completed' ? <Icon name="check" size={14} /> : null}</span>{t.content}</li>)}</ul>}
    </div>
  );
}

function Status({ h, st, fallback }: { h: Host; st: Pick<SessionState, 'busy' | 'since'> & { asks: unknown[] } | undefined; fallback: string }) {
  const s = statusOf(h);
  if (!s.on) return <>{s.text}</>;
  if (st?.asks.length) return <b>Waiting for you</b>;
  if (st?.busy) return <>Working {st.since && <Clock since={st.since} />}</>;
  return <>{fallback}</>;
}

export function SessionScreen({ host, sid, chat }: { host: string; sid: string; chat?: string }) {
  useApp();
  const h = app.host(host)!;
  const [menu, setMenu] = useState(false);
  const [starting, setStarting] = useState(false);
  const [sent, setSent] = useState(0);
  /** Sent from here and not in the conversation yet, with the ids of the messages that were there before. */
  const [echo, setEcho] = useState<{ m: Message; before: Set<string> } | null>(null);
  const m = h.mirrors.get(sid);
  const summary = h.sessions.find((s) => s.sid === sid);
  const ready = h.phase === 'ready';
  useEffect(() => {
    if (!ready || summary?.control === false) return;
    let stop = false;
    void (async () => {
      // A session that has only just started cannot be shown for a moment.
      for (let i = 0; i < 20 && !stop; i++) {
        try {
          return await h.watch(sid);
        } catch {
          await new Promise((r) => setTimeout(r, 400));
        }
      }
    })();
    return () => {
      stop = true;
    };
  }, [h, sid, ready, summary?.control]);
  useEffect(() => () => h.unwatch(sid), [h, sid]);
  const get = useCallback((id: string) => h.session(sid, 'detail', { id }), [h, sid]);
  const st = m?.state;
  const gone = ready && !summary;
  const older = async () => {
    if (!m || m.start === 0) return;
    const r = await app.try(h.session(sid, 'history', { epoch: m.epoch, before: m.start }));
    const cur = h.mirrors.get(sid);
    if (r && cur?.epoch === m.epoch) h.mirrors.set(sid, prepend(cur, r));
    app.changed();
  };
  const mine = (it: ViewItem) => it.k === 'user' && (it.source === 'prompt' || it.source === 'queue');
  const arrived = echo && (m?.items.some((it) => mine(it) && !echo.before.has(it.id)) || st?.queued.length);
  useEffect(() => { if (arrived) setEcho(null); }, [arrived]);
  const send = async (x: Message) => {
    setEcho({ m: x, before: new Set(m?.items.filter(mine).map((it) => it.id)) });
    setSent((n) => n + 1);
    const ok = (await app.try(h.session(sid, 'submit', { ...x, key: crypto.randomUUID() }))) !== undefined;
    // It shows in the conversation from now on; or it does not at all (a command, for one).
    if (ok) setTimeout(() => setEcho(null), 1500);
    else setEcho(null);
    return ok;
  };
  const title = st?.title ?? summary?.title ?? 'Session';
  const ask = ready && !gone ? st?.asks[0] : undefined;
  const words = ask ? inWords(ask) : null;
  const answer = async (id: string, value: unknown) => (await app.try(h.session(sid, 'answer', { id, value }))) !== undefined;
  const quiet = st?.busy && !st.asks.length && !m?.items.some((it) => (it.k === 'tool' && (it.status === 'running' || it.status === 'preparing')) || ((it.k === 'assistant' || it.k === 'thinking') && it.live));
  if (summary?.control === false) {
    return (
      <>
        <Bar title={title} sub={shortPath(summary.cwd)} />
        <div class="away">
          <Icon name="terminal" size={34} /><h2>It runs an older version</h2>
          <p>Restart the session to use it from here. Its chat and its window stay.</p>
          <button class="btn main" disabled={!ready || starting || summary.busy} onClick={async () => {
            setStarting(true);
            const r = await app.try(h.request('restart', { sid }, 90_000));
            setStarting(false);
            if (r) app.go({ v: 'session', host, sid: r.sid }, true);
          }}>{starting ? <><Spinner />Restarting</> : summary.busy ? 'It is working right now' : 'Restart it'}</button>
        </div>
      </>
    );
  }
  return (
    <>
      <Bar title={title} sub={<Status h={h} st={gone ? undefined : (st ?? summary)} fallback={gone ? 'Closed' : shortPath(st?.cwd ?? summary?.cwd ?? '')} />}>
        {st && ready && !gone && <button class="round" aria-label="Session settings" onClick={() => setMenu(true)}><Icon name="more" /></button>}
      </Bar>
      <Thread first={m?.items[0]?.id} more={!!m && m.start > 0} onTop={older} pin={sent} dock={<>
        <Presence>{ask && <AskCard key={ask.id} ask={ask} more={st!.asks.length - 1} onAnswer={async (id, value) => void (await answer(id, value))} />}</Presence>
        {gone ? (
          <div class="ended"><p>This session was closed on the computer.</p>{(st?.chatId ?? chat) && <button class="btn main" onClick={() => app.go({ v: 'chat', host, id: (st?.chatId ?? chat)! }, true)}>Show the saved chat</button>}</div>
        ) : ask ? words && (
          <Composer h={h} key={ask.id} id={`ask-${ask.id}`} placeholder={words.placeholder} photos={false} onSend={(x) => answer(ask.id, words.value(x.text))} />
        ) : (
          <Composer h={h} key={sid} id={sid} placeholder={st?.busy ? 'Add to what it is doing' : 'Message'} busy={!!st?.busy} disabled={!ready || !m} onSend={send}
            onStop={async () => {
              const r = await app.try(h.session(sid, 'interrupt', {}));
              if (r?.queued.length) setDraft(sid, r.queued.join('\n'));
            }} />
        )}
      </>}>
        {!m && <Loading />}
        {m?.items.map((it) => <Item key={it.id} it={it} get={get} />)}
        {m && !m.items.length && !echo && <div class="blank"><p>A new chat in {shortPath(st!.cwd)}</p></div>}
        {echo && !arrived && <Sent m={echo.m} />}
        {st?.queued.map((t, i) => <div key={i} class="user queued"><div class="pre">{t}</div><small>Waiting for its turn</small></div>)}
        {st?.agents.map((a) => <div key={a.id} class="agent"><Spinner size={16} /><span>{a.description}</span><button class="link" onClick={() => app.try(h.session(sid, 'stopAgent', { id: a.id }))}>Stop</button></div>)}
        {st?.todos.length ? <Todos todos={st.todos} /> : null}
        {/* Always there, so that nothing moves when it lights up. */}
        {m && <div class={`pulse${quiet ? ' on' : ''}`} aria-hidden="true"><i /></div>}
      </Thread>
      {menu && st && <Menu h={h} sid={sid} st={st} onClose={() => setMenu(false)} />}
    </>
  );
}

export function ChatScreen({ host, id }: { host: string; id: string }) {
  useApp();
  const h = app.host(host)!;
  const [c, setC] = useState<HostRequests['chat']['r'] | null>(null);
  const [opening, setOpening] = useState<Message | null>(null);
  const [sent, setSent] = useState(0);
  const ready = h.phase === 'ready';
  const listed = h.chats?.find((x) => x.id === id);
  useEffect(() => {
    if (ready && !c) void app.try(h.request('chat', { id })).then((r) => r && setC(r));
  }, [ready, id]);
  const get = useCallback((item: string) => h.request('chatDetail', { id, item }), [h, id]);
  const start = async (m: Message) => {
    setOpening(m);
    setSent((n) => n + 1);
    const ok = await open(h, { chat: id, text: m.text, images: m.images });
    if (!ok) setOpening(null);
    return ok;
  };
  const cwd = c?.cwd ?? listed?.cwd;
  const title = c?.title ?? listed?.title ?? 'Chat';
  const [menu, setMenu] = useState(false);
  const here = useRef(app.stack.at(-1)!.key).current;
  return (
    <>
      <Bar title={title} sub={statusOf(h).on ? cwd && shortPath(cwd) : statusOf(h).text}>
        <button class="btn small" disabled={!ready || !!opening} onClick={() => start({ text: '', images: [] })}>Open</button>
        <button class="round" aria-label="More" disabled={!ready || !!opening} onClick={() => setMenu(true)}><Icon name="more" /></button>
      </Bar>
      <Thread first={c?.items[0]?.id} more={!!c && c.start > 0} pin={sent} onTop={async () => {
        const r = await app.try(h.request('chat', { id, before: c!.start }));
        if (r) setC((x) => x && { ...x, start: r.start, items: [...r.items, ...x.items] });
      }} dock={<Composer h={h} id={id} placeholder={`Continue on ${h.name}`} disabled={!ready || !!opening} onSend={start} />}>
        {!c && <Loading />}
        {c?.items.map((it: ViewItem) => <Item key={it.id} it={it} get={get} />)}
        {opening && <>{(opening.text || opening.images.length > 0) && <Sent m={opening} />}<Opening name={h.name} /></>}
      </Thread>
      {menu && <ChatSheet h={h} id={id} title={title} cwd={cwd ?? ''} onClose={() => setMenu(false)} onGone={() => app.stack.at(-1)!.key === here && app.back()} />}
    </>
  );
}
