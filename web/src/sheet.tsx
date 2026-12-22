// A panel from the bottom: it rises, follows the finger down, and goes.
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { animate, stop } from './motion.js';
import { Icon } from './ui.js';

/** `children` gets a function that closes the panel, and then does what it is given. */
export function Sheet({ title, onClose, foot, children }: { title: string; onClose: () => void; foot?: (close: (then?: () => void) => void) => ComponentChildren; children: (close: (then?: () => void) => void) => ComponentChildren }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const dim = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const going = useRef(false);

  const close = (then?: () => void, from = 0) => {
    if (going.current) return;
    going.current = true;
    const p = panel.current!;
    const end = () => {
      clearTimeout(late);
      onClose();
      then?.();
    };
    const late = setTimeout(end, 500);
    animate(dim.current!, [{ opacity: getComputedStyle(dim.current!).opacity }, { opacity: 0 }], 260);
    animate(p, [{ transform: `translate3d(0,${from}px,0)` }, { transform: 'translate3d(0,100%,0)' }], from ? 220 : 280).onfinish = end;
  };

  useLayoutEffect(() => {
    const d = dialog.current!;
    d.showModal();
    // Not a field in it: that would bring the keyboard up.
    panel.current!.focus({ preventScroll: true });
    const dark = animate(dim.current!, [{ opacity: 0 }, { opacity: 1 }], 380);
    dark.onfinish = () => stop(dark);
    const up = animate(panel.current!, [{ transform: 'translate3d(0,100%,0)' }, { transform: 'translate3d(0,0,0)' }], 440);
    // Left on, it would win over the finger.
    up.onfinish = () => stop(up);
    return () => d.close();
  }, []);

  useEffect(() => {
    const p = panel.current!;
    let [y0, dy, last, t, speed] = [0, 0, 0, 0, 0];
    let state: 'none' | 'ready' | 'drag' = 'none';
    const start = (e: TouchEvent) => {
      const y = e.touches[0]!.clientY;
      const inBody = body.current!.contains(e.target as Node);
      [y0, last, t, dy, speed] = [y, y, e.timeStamp, 0, 0];
      state = e.touches.length === 1 && (!inBody || body.current!.scrollTop <= 0) ? 'ready' : 'none';
    };
    const move = (e: TouchEvent) => {
      if (state === 'none') return;
      const y = e.touches[0]!.clientY;
      if (state === 'ready') {
        if (y < y0 - 2 || !e.cancelable) return void (state = 'none');
        if (y < y0 + 2) return;
        state = 'drag';
        for (const a of [...p.getAnimations(), ...dim.current!.getAnimations()]) stop(a);
      }
      e.preventDefault();
      dy = Math.max(0, y - y0);
      if (e.timeStamp > t) speed = (y - last) / (e.timeStamp - t);
      [last, t] = [y, e.timeStamp];
      p.style.transform = `translate3d(0,${dy}px,0)`;
      dim.current!.style.opacity = String(1 - (dy / p.offsetHeight) * 0.9);
    };
    const end = () => {
      if (state !== 'drag') return void (state = 'none');
      state = 'none';
      if (speed > 0.5 || (dy > p.offsetHeight * 0.4 && speed > -0.2)) return close(undefined, dy);
      dim.current!.style.opacity = '';
      const back = animate(p, [{ transform: `translate3d(0,${dy}px,0)` }, { transform: 'translate3d(0,0,0)' }], 300);
      back.onfinish = () => stop(back);
    };
    p.addEventListener('touchstart', start, { passive: true });
    p.addEventListener('touchmove', move, { passive: false });
    p.addEventListener('touchend', end);
    p.addEventListener('touchcancel', end);
    return () => {
      p.removeEventListener('touchstart', start);
      p.removeEventListener('touchmove', move);
      p.removeEventListener('touchend', end);
      p.removeEventListener('touchcancel', end);
    };
  }, []);

  return (
    <dialog ref={dialog} class="sheet" aria-label={title} onCancel={(e) => (e.preventDefault(), close())} onClick={(e) => (e.target === dialog.current || e.target === dim.current) && close()}>
      <div class="dim" ref={dim} />
      <div class="lift" data-dock>
        <div class="panel" ref={panel} tabIndex={-1}>
          <div class="sheet-head"><h2>{title}</h2><button class="round" aria-label="Close" onClick={() => close()}><Icon name="close" /></button></div>
          <div class="sheet-body" ref={body}>{children(close)}</div>
          {foot && <div class="sheet-foot">{foot(close)}</div>}
        </div>
      </div>
    </dialog>
  );
}
