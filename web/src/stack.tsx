// The screens on top of each other. One that lies under another stays as it was left, scrolled to where it was.
import { memo } from 'preact/compat';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { app, Live, useApp, type Entry } from './app.js';
import { ComputerScreen, LinkScreen, Settings } from './settings.js';
import { ChatScreen, SessionScreen } from './session.js';
import { NewSession } from './new.js';
import { Home } from './home.js';
import { animate, still, stop } from './motion.js';
import { Away, Bar } from './ui.js';

const Screen = memo(({ view }: { view: Entry['view'] }) => {
  useApp();
  if ('host' in view && view.v !== 'computer') {
    const h = app.host(view.host);
    // Locked: nothing of it stays, not even in a screen that was open.
    if (!h?.known) return <><Bar title={h?.name ?? ''} /><Away h={h} /></>;
  }
  switch (view.v) {
    case 'session':
      return <SessionScreen host={view.host} sid={view.sid} chat={view.chat} />;
    case 'chat':
      return <ChatScreen host={view.host} id={view.id} />;
    case 'new':
      return <NewSession />;
    case 'settings':
      return <Settings />;
    case 'computer':
      return <ComputerScreen host={view.host} />;
    case 'link':
      return <LinkScreen />;
    case 'home':
      return <Home />;
  }
});

export function Stack() {
  useApp();
  const at = useRef(new Map<number, HTMLElement>());
  const { move, leaving, stack } = app;
  const shown = leaving ? [...stack, leaving] : stack;
  const top = stack.length - 1;
  useLayoutEffect(() => {
    if (!move) return;
    const upper = at.current.get((move.kind === 'push' ? stack[top] : leaving)!.key);
    const lower = at.current.get(stack[move.kind === 'push' ? top - 1 : top]!.key);
    if (!upper || !lower) return app.arrived();
    const [off, under] = still() ? [{ opacity: 0 }, { opacity: 1 }] : [{ transform: 'translate3d(100%,0,0)' }, { transform: 'translate3d(-28%,0,0)', opacity: 0.55 }];
    const on = still() ? { opacity: 1 } : { transform: 'translate3d(0,0,0)' };
    const flat = still() ? { opacity: 1 } : { transform: 'translate3d(0,0,0)', opacity: 1 };
    const push = move.kind === 'push';
    const moving = [animate(upper, push ? [off, on] : [on, off], push ? 440 : 380), animate(lower, push ? [flat, under] : [under, flat], push ? 440 : 380)];
    const end = () => {
      if (app.move?.id === move.id) app.arrived();
    };
    moving[0]!.onfinish = end;
    // A page that is not on the screen finishes no animations.
    const late = setTimeout(end, 700);
    return () => {
      clearTimeout(late);
      for (const a of moving) stop(a);
    };
  }, [move]);
  return (
    <>
      {shown.map((e, i) => (
        <Live.Provider key={e.key} value={i === top}>
          <div ref={(d) => void (d ? at.current.set(e.key, d) : at.current.delete(e.key))} class={`screen${i < top && !(move && i === top - 1) ? ' under' : ''}${i > 0 ? ' over' : ''}`} inert={i !== top}>
            <Screen view={e.view} />
          </div>
        </Live.Provider>
      ))}
    </>
  );
}
