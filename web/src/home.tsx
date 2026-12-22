// The first screen: one computer at a time, its open sessions, and its saved chats by day.
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ChatSummary, SessionSummary } from '../../src/remote/api.js';
import { app, isIos, Live, useApp } from './app.js';
import { ChatSheet } from './chat.js';
import type { Host } from './host.js';
import { byDay, inOrder, shortPath, statusOf, when } from './logic.js';
import { animate, hideKeyboardOnDrag, keyboard, KEYS_MS, onKeyboard, still, stop } from './motion.js';
import { Away, Clock, Icon, Mark, Spinner } from './ui.js';

const ASKS = { permission: 'Approve', question: 'Answer', plan: 'Review' };

/** The choice of the computer, always in sight. With one computer there is nothing to choose, only its name. */
function Computers({ hosts, at, onPick }: { hosts: Host[]; at: { current: HTMLDivElement | null }; onPick: (i: number) => void }) {
  if (hosts.length === 1) {
    const h = hosts[0]!;
    return <div class="one"><h1>{h.name}</h1><span class="seg-status">{statusOf(h).text}</span></div>;
  }
  return (
    <div class="segs" role="tablist" aria-label="Computer" ref={at}>
      <div class={`segs-in n${Math.min(hosts.length, 6)}`}>
        <span class="knob" aria-hidden="true" />
        {hosts.map((h, i) => {
          const s = statusOf(h);
          return (
            <button key={h.saved.id} role="tab" aria-selected={h.saved.id === app.chosen} class={`seg${s.on ? '' : ' off'}`} onClick={() => onPick(i)}>
              <span class="seg-name">{h.name}</span>
              <span class={`seg-status${s.needs ? ' needs' : ''}`}>{s.text}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function SessionRow({ h, s }: { h: Host; s: SessionSummary }) {
  return (
    <button class="row" data-id={s.sid} onClick={() => app.go({ v: 'session', host: h.saved.id, sid: s.sid, ...(s.chatId ? { chat: s.chatId } : {}) })}>
      <span class="row-main"><span class="row-title">{s.title}</span><span class="row-sub">{shortPath(s.cwd)}</span></span>
      {s.asks[0] ? <span class="pill">{ASKS[s.asks[0]]}</span>
        : s.busy ? <span class="working" role="img" aria-label="Working">{s.since && <Clock since={s.since} />}<Spinner /></span>
        : null}
    </button>
  );
}

/** A finger that stays on a row, or the right button of a mouse. `held` says that it was no tap. */
function useHold(then: () => void) {
  const now = useRef({ timer: 0, held: false, x: 0, y: 0 }).current;
  const off = () => clearTimeout(now.timer);
  useEffect(() => off, []);
  const hold = (e: Element) => {
    off();
    if (now.held) return;
    now.held = true;
    // Otherwise iOS makes a tap of it when the finger goes, on whatever is under it by then.
    e.addEventListener('touchend', (t) => t.cancelable && t.preventDefault(), { once: true, passive: false });
    then();
  };
  return {
    held: () => now.held,
    on: {
      onPointerDown: (e: PointerEvent & { currentTarget: Element }) => {
        const row = e.currentTarget;
        off();
        Object.assign(now, { held: false, x: e.clientX, y: e.clientY });
        if (!e.button) now.timer = window.setTimeout(() => hold(row), 450);
      },
      onPointerMove: (e: PointerEvent) => void (Math.hypot(e.clientX - now.x, e.clientY - now.y) > 10 && off()),
      onPointerUp: off,
      // The list began to scroll.
      onPointerCancel: off,
      onContextMenu: (e: MouseEvent & { currentTarget: Element }) => {
        e.preventDefault();
        hold(e.currentTarget);
      },
    },
  };
}

function ChatRow({ h, c, now, onHold }: { h: Host; c: ChatSummary; now: number; onHold: (c: ChatSummary) => void }) {
  const hold = useHold(() => onHold(c));
  return (
    <button class="row" data-id={c.id} {...hold.on} onClick={() => {
      if (hold.held()) return;
      // Asked now, not when the list was made: it may have been opened since.
      const sid = h.sessions.find((s) => s.chatId === c.id)?.sid;
      app.go(sid ? { v: 'session', host: h.saved.id, sid } : { v: 'chat', host: h.saved.id, id: c.id });
    }}>
      <span class="row-main"><span class="row-title">{c.title}</span><span class="row-sub">{shortPath(c.cwd)}</span></span>
      <span class="row-time num">{when(c.updated, now)}</span>
    </button>
  );
}

const Waiting = () => <div class="ghosts" aria-label="Loading">{[62, 44, 71, 38, 55].map((w) => <div key={w} class={`ghost w${w}`}><i /><i /></div>)}</div>;

/** Rows that change places glide there, and new ones fade in. */
function useGlide(list: { current: HTMLElement | null }, order: string): void {
  const before = useRef<Map<string, number> | null>(null);
  useLayoutEffect(() => {
    const rows = [...list.current!.querySelectorAll<HTMLElement>('[data-id]')];
    const now = new Map(rows.map((r) => [r.dataset.id!, r.offsetTop + (r.offsetParent === list.current ? 0 : (r.offsetParent as HTMLElement).offsetTop)]));
    const old = before.current;
    before.current = now;
    if (!old?.size || still()) return;
    const [from, to] = [list.current!.scrollTop - 200, list.current!.scrollTop + list.current!.clientHeight + 200];
    for (const r of rows) {
      const [a, b] = [old.get(r.dataset.id!), now.get(r.dataset.id!)!];
      if (b < from || b > to) continue;
      if (a === b) continue;
      const move = a === undefined ? animate(r, [{ opacity: 0 }, { opacity: 1 }], 260, 'ease-out') : animate(r, [{ transform: `translate3d(0,${a - b}px,0)` }, { transform: 'translate3d(0,0,0)' }], 340);
      move.addEventListener('finish', () => stop(move));
    }
  }, [order]);
}

function Computer({ h, query, onHold }: { h: Host; query: string; onHold: (h: Host, c: ChatSummary) => void }) {
  const list = useRef<HTMLDivElement>(null);
  const live = useContext(Live);
  const ready = h.phase === 'ready';
  const [found, setFound] = useState<{ q: string; chats: ChatSummary[] } | null>(null);
  // What is asked again when a session opens, closes, or finishes.
  const key = h.sessions.map((s) => s.sid + s.busy + s.title).join();
  useEffect(() => { if (ready && live) void h.refreshChats(); }, [ready, live, key]);
  useEffect(() => { if (ready && live && !h.folders) void h.prepare().catch(() => {}); }, [ready, live]);
  useEffect(() => hideKeyboardOnDrag(list.current!), []);
  useEffect(() => {
    if (!query || !ready) return setFound(null);
    let stop = false;
    const t = setTimeout(async () => {
      const r = await h.request('chats', { q: query, limit: 60 }).catch(() => null);
      if (r && !stop) setFound({ q: query, chats: r.chats });
    }, 120);
    return () => {
      stop = true;
      clearTimeout(t);
    };
  }, [query, ready]);

  const now = Date.now();
  const open = inOrder(h.sessions);
  const chats = h.chats?.filter((c) => !h.removed.has(c.id) && !h.sessions.some((s) => s.chatId === c.id));
  // Results replace the list when they are here; until then it stays as it is.
  const results = query && found ? found.chats.filter((c) => !h.removed.has(c.id)) : null;
  useGlide(list, results ? '' : [...open.map((s) => s.sid), '|', ...(chats ?? []).slice(0, 60).map((c) => c.id)].join());
  const more = () => {
    const e = list.current;
    if (e && !results && e.scrollHeight - e.scrollTop - e.clientHeight < 900) void h.moreChats();
  };
  const hold = (c: ChatSummary) => {
    // One opened since is a session now, which is closed from its own screen.
    if (ready && !h.sessions.some((s) => s.chatId === c.id)) onHold(h, c);
  };
  const away = !h.known || h.phase === 'off' || h.phase === 'locked' || h.phase === 'refused';
  return (
    <div class="list" ref={list} onScroll={more} role="tabpanel" aria-label={h.name}>
      {away ? (h.phase === 'connecting' && !h.slow ? <Waiting /> : <Away h={h} />)
        : results ? (results.length ? <div class="rows">{results.map((c) => <ChatRow key={c.id} h={h} c={c} now={now} onHold={hold} />)}</div> : <p class="none">Nothing found for "{found!.q}"</p>)
        : <>
          {open.length > 0 && <section><h2>Open</h2><div class="rows card">{open.map((s) => <SessionRow key={s.sid} h={h} s={s} />)}</div></section>}
          {!chats ? <Waiting />
            : byDay(chats, now).map((g) => <section key={g.name}><h2>{g.name}</h2><div class="rows">{g.items.map((c) => <ChatRow key={c.id} h={h} c={c} now={now} onHold={hold} />)}</div></section>)}
          {chats && !chats.length && !open.length && <div class="away"><Mark size={5} /><h2>Nothing here yet</h2><p>Start a session, and a terminal window opens on {h.name}.</p></div>}
        </>}
    </div>
  );
}

export function Home() {
  useApp();
  const hosts = app.hosts;
  const index = Math.max(0, hosts.findIndex((h) => h.saved.id === app.chosen));
  const chosen = hosts[index];
  const pager = useRef<HTMLDivElement>(null);
  const segs = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  /** Where a tap has sent the pager; until it is there, what it passes does not count. */
  const goal = useRef<number | null>(null);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  /** The chat whose panel is open. Nothing of it outlives a lock, nor comes back after one. */
  const [held, setHeld] = useState<{ h: Host; c: ChatSummary; clears: number } | null>(null);
  const about = held && held.h.known && held.h.clears === held.clears ? held : null;
  useEffect(() => { if (held && !about) setHeld(null); }, [held, about]);

  const place = (at: number) => segs.current?.style.setProperty('--at', String(at));
  const show = (i: number, smooth: boolean) => {
    const p = pager.current!;
    const s = segs.current?.querySelectorAll('.seg')[i] as HTMLElement | undefined;
    if (s) segs.current!.scrollTo({ left: s.offsetLeft - (segs.current!.clientWidth - s.offsetWidth) / 2, behavior: smooth ? 'smooth' : 'instant' });
    if (Math.round(p.scrollLeft) === i * p.clientWidth) return void (goal.current = null);
    goal.current = i;
    p.scrollTo({ left: i * p.clientWidth, behavior: smooth ? 'smooth' : 'instant' });
  };
  useLayoutEffect(() => {
    show(index, false);
    place(index);
    // Turned, or another number of computers.
    const o = new ResizeObserver(() => show(Math.max(0, app.hosts.findIndex((h) => h.saved.id === app.chosen)), false));
    o.observe(pager.current!);
    return () => o.disconnect();
  }, [hosts.length]);
  // Chosen from elsewhere: a notification, or a computer just linked.
  useLayoutEffect(() => { if (goal.current === null) show(index, false); }, [index]);

  const onScroll = () => {
    const p = pager.current;
    if (!p) return;
    const at = p.scrollLeft / Math.max(1, p.clientWidth);
    place(at);
    const near = Math.round(at);
    if (Math.abs(at - near) > 0.02) return;
    if (goal.current !== null && goal.current !== near) return;
    goal.current = null;
    const h = hosts[near];
    if (h && h.saved.id !== app.chosen) {
      const s = segs.current?.querySelectorAll('.seg')[near] as HTMLElement | undefined;
      if (s) segs.current!.scrollTo({ left: s.offsetLeft - (segs.current!.clientWidth - s.offsetWidth) / 2, behavior: 'smooth' });
      app.choose(h.saved.id);
    }
  };
  const pick = (i: number) => {
    // Next door it slides; further away it would only race past the others.
    show(i, Math.abs(i - index) === 1 && !still());
    app.choose(hosts[i]!.saved.id);
  };
  // On iOS only when the keyboard has come to rest: if anything changes around a field that has just got the focus, iOS
  // pushes the whole page up for it.
  const soon = useRef(0);
  const begin = () => {
    if (!isIos) return setSearching(true);
    if (keyboard()) soon.current = window.setTimeout(() => setSearching(true), KEYS_MS + 40);
  };
  const end = () => {
    clearTimeout(soon.current);
    setSearching(false);
  };
  useEffect(() => onKeyboard((set, now) => {
    set();
    clearTimeout(soon.current);
    if (now && document.activeElement === field.current) begin();
  }), []);
  const leave = () => {
    setQuery('');
    end();
    field.current!.blur();
  };
  const active = searching || !!query;
  return (
    <>
      <header class="top">
        <Computers hosts={hosts} at={segs} onPick={pick} />
        <button class="round" aria-label="Settings" onClick={() => app.go({ v: 'settings' })}><Icon name="settings" /></button>
      </header>
      <main class="pager" ref={pager} onScroll={onScroll} onTouchStart={() => (goal.current = null)}>
        {hosts.map((h) => <Computer key={h.saved.id} h={h} query={h === chosen ? query.trim() : ''} onHold={(h, c) => setHeld({ h, c, clears: h.clears })} />)}
      </main>
      <div class={`dock home-dock${active ? ' searching' : ''}`} data-dock>
        <label class="search"><Icon name="search" size={20} />
          <input ref={field} type="search" value={query} placeholder="Search" aria-label="Search chats" enterkeyhint="search" autocomplete="off" autocorrect="off"
            onFocus={begin} onBlur={end} onInput={(e) => setQuery(e.currentTarget.value)} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
        </label>
        <button class="btn main new" disabled={chosen?.phase !== 'ready'} tabIndex={active ? -1 : 0} onClick={() => app.go({ v: 'new' })}><Icon name="write" size={21} />New session</button>
        <button class="round cancel" aria-label="End the search" tabIndex={active ? 0 : -1} onPointerDown={(e) => e.preventDefault()} onClick={leave}><Icon name="close" /></button>
      </div>
      {about && <ChatSheet h={about.h} id={about.c.id} title={about.c.title} cwd={about.c.cwd} onClose={() => setHeld(null)} />}
    </>
  );
}
