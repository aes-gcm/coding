// A conversation on the screen: it stays at the end while new text comes, unless the reader has scrolled up.
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { glide, hideKeyboardOnDrag, keyboard, KEYS, KEYS_MS, onKeyboard, still } from './motion.js';
import type { Message } from './composer.js';
import { Icon, Spinner } from './ui.js';

/** `first`: the id of the oldest item; when it changes, older ones were added above. `pin`: changes when the reader has written something. `dock`: what lies over the end of the conversation. */
export function Thread({ children, dock, first, more, onTop, pin }: { children: ComponentChildren; dock: ComponentChildren; first?: string; more?: boolean; onTop?: () => Promise<void>; pin?: number }) {
  const box = useRef<HTMLElement>(null);
  const items = useRef<HTMLDivElement>(null);
  const foot = useRef<HTMLDivElement>(null);
  const end = useRef(true);
  const busy = useRef(false);
  const running = useRef(0);
  const last = useRef({ top: 0, first, height: 0 });
  const [away, setAway] = useState(false);

  /** Go after the end, a part of the way with every frame. */
  const follow = () => {
    if (running.current) return;
    const step = () => {
      const e = box.current;
      const gap = e ? e.scrollHeight - e.clientHeight - e.scrollTop : 0;
      if (!e || !end.current || gap < 1) return void (running.current = 0);
      // Far behind: only the last part of the way is worth seeing.
      if (still() || gap > e.clientHeight) e.scrollTop += gap - (still() ? 0 : 80);
      else e.scrollTop += Math.max(1, gap * 0.2);
      running.current = requestAnimationFrame(step);
    };
    running.current = requestAnimationFrame(step);
  };
  const toEnd = () => {
    const e = box.current!;
    e.scrollTop = e.scrollHeight;
  };

  useLayoutEffect(() => {
    toEnd();
    const e = box.current!;
    const seen = new ResizeObserver(() => end.current && follow());
    seen.observe(items.current!);
    // The dock grows with a longer message or a question, and shrinks again: what is above it glides along.
    let height = foot.current!.offsetHeight;
    e.style.setProperty('--dock', `${height}px`);
    toEnd();
    const docks = new ResizeObserver(() => {
      const now = foot.current!.offsetHeight;
      if (now === height) return;
      height = now;
      const set = () => {
        e.style.setProperty('--dock', `${now}px`);
        if (end.current) toEnd();
      };
      if (end.current) glide([items.current!], set, 340);
      else set();
    });
    docks.observe(foot.current!);
    // The keyboard: what is above it keeps its distance from it. Under a finger nothing is moved but by the finger; what
    // is left of the keyboard's room goes when it is lifted.
    let room = 0;
    let finger = false;
    const give = (now: number) => e.style.setProperty('--room', `${(room = now)}px`);
    const off = onKeyboard((set, now) => {
      if (finger && now < room) return set();
      const left = e.scrollHeight - e.clientHeight - e.scrollTop;
      glide([items.current!], () => {
        set();
        give(now);
        e.scrollTop = e.scrollHeight - e.clientHeight - left;
      }, KEYS_MS, KEYS);
    });
    const down = () => (finger = true);
    const up = () => {
      finger = false;
      if (room === keyboard()) return;
      // Beyond the end now, where iOS would leave it: it glides back.
      glide([items.current!], () => {
        give(keyboard());
        const most = e.scrollHeight - e.clientHeight;
        if (e.scrollTop > most) e.scrollTop = most;
      }, 340);
    };
    e.addEventListener('touchstart', down, { passive: true });
    e.addEventListener('touchend', up);
    e.addEventListener('touchcancel', up);
    const drag = hideKeyboardOnDrag(e);
    return () => {
      seen.disconnect();
      docks.disconnect();
      off();
      drag();
      e.removeEventListener('touchstart', down);
      e.removeEventListener('touchend', up);
      e.removeEventListener('touchcancel', up);
      cancelAnimationFrame(running.current);
    };
  }, []);

  useLayoutEffect(() => {
    const e = box.current!;
    const l = last.current;
    // Older items came in above: what was being read stays in its place.
    if (l.first !== undefined && first !== l.first && !end.current) e.scrollTop = l.top + (e.scrollHeight - l.height);
    // The conversation has only just come: its end is where one is, not where one goes.
    if (l.first === undefined && first !== undefined && end.current) toEnd();
    l.first = first;
    l.height = e.scrollHeight;
    if (end.current) follow();
  });
  useLayoutEffect(() => {
    end.current = true;
    follow();
  }, [pin]);

  const onScroll = async () => {
    const e = box.current;
    if (!e) return;
    const left = e.scrollHeight - e.clientHeight - e.scrollTop;
    // Only the reader goes up; going after the end always goes down.
    if (left < 40) end.current = true;
    else if (e.scrollTop < last.current.top - 1) end.current = false;
    last.current.top = e.scrollTop;
    setAway(left > 400 && !end.current);
    if (more && onTop && e.scrollTop < 1400 && !busy.current) {
      busy.current = true;
      await onTop();
      busy.current = false;
    }
  };
  return (
    <>
      <main class="thread" ref={box} onScroll={onScroll}><div class="items" ref={items}>{children}</div></main>
      <div class="dock" ref={foot} data-dock>
        <button class={`round to-end${away ? '' : ' hidden'}`} aria-label="To the end" tabIndex={away ? 0 : -1} onClick={() => {
          end.current = true;
          setAway(false);
          follow();
        }}><Icon name="down" size={22} /></button>
        {dock}
      </div>
    </>
  );
}

/** What the user has just sent, until the computer has it. */
export function Sent({ m }: { m: Message }) {
  return (
    <div class="user sent">
      {m.images.map((x, i) => <img key={i} class="shot" alt="" src={`data:${x.mediaType};base64,${x.data}`} />)}
      {m.text && <div class="pre">{m.text}</div>}
    </div>
  );
}

/** A window is being opened: what is going on, and after a while what may be in the way. */
export function Opening({ name }: { name: string }) {
  const [long, setLong] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setLong(true), 9000);
    return () => clearTimeout(t);
  }, []);
  return (
    <div class="opening" role="status">
      <Spinner size={18} />
      <span>Opening a window on {name}{long && <small>This takes longer than usual. {name} may be asking for a permission.</small>}</span>
    </div>
  );
}

/** Lines in place of a conversation that is on its way. They show only when it takes a moment. */
export const Loading = () => <div class="ghosts chat" aria-label="Loading"><div class="ghost mine"><i /></div><div class="ghost"><i /><i /><i /></div><div class="ghost"><i /><i /></div></div>;
