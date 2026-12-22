import { render } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { app, isIos, useApp } from './app.js';
import { LinkScreen } from './settings.js';
import { animate, followKeyboard, stop } from './motion.js';
import { Stack } from './stack.js';
import { Mark, Spinner, Toast } from './ui.js';

/** Nothing but the way in. The mark and the button have their places from the start; only the words change. */
function Locked() {
  const hosts = app.hosts;
  if (!hosts.length) return <div class="start locked"><Mark size={9} /><div class="start-text" /></div>;
  const locked = hosts.some((h) => h.phase === 'locked');
  const h = hosts.find((x) => x.phase !== 'connecting') ?? hosts[0]!;
  const refused = !locked && h.phase === 'refused';
  const why = app.error || (locked ? hosts.find((x) => x.phase === 'locked')!.error : '');
  const [title, text] = locked || app.unlocking || h.phase === 'ready' ? ['Locked', why]
    : h.phase === 'off' ? [`${h.name} is off or asleep`, 'It connects by itself as soon as it is awake.']
    : h.phase === 'blocked' ? ['This network is not allowed', 'Turn on your VPN. It connects by itself then.']
    : h.phase === 'offline' ? ['No internet connection', 'It connects by itself when the network is back.']
    : refused ? [`${h.name} is not linked`, h.error]
    : ['Connecting', ''];
  return (
    <div class="start locked">
      <Mark size={9} />
      <div class="start-text"><h1>{title}</h1>{text && <p {...(why ? { class: 'error', role: 'alert' } : {})}>{text}</p>}</div>
      <div class="start-end">
        {refused ? <button class="btn main" onClick={() => app.forget(h)}>Link again</button>
          : locked || app.unlocking ? <button class="btn main" disabled={app.unlocking} onClick={() => app.unlock()}>{app.unlocking ? <Spinner /> : 'Unlock'}</button>
          : h.phase === 'connecting' ? <div class="btn quiet"><Spinner size={22} /></div> : null}
      </div>
    </div>
  );
}

function Root() {
  useApp();
  const ref = useRef<HTMLDivElement>(null);
  const kind = !app.loaded ? 'none' : app.fresh ? 'link' : app.open ? 'open' : 'locked';
  useLayoutEffect(() => {
    if (kind === 'open') {
      const a = animate(ref.current!, [{ opacity: 0 }, { opacity: 1 }], 260, 'ease-out');
      a.onfinish = () => stop(a);
    }
  }, [kind]);
  // Nothing of a chat stays in the page once every computer is locked.
  return <><div class="all" ref={ref}>{kind === 'link' ? <LinkScreen /> : kind === 'open' ? <Stack /> : <Locked />}</div><Toast /></>;
}

// iOS keeps a picture of every earlier screen and shows it to a finger that swipes in from the edge, locked or not.
document.addEventListener('touchstart', (e) => {
  const x = e.touches[0]!.clientX;
  if (!app.open && (x < 48 || x > innerWidth - 48) && e.cancelable) e.preventDefault();
}, { passive: false });

followKeyboard(isIos);
render(<Root />, document.getElementById('app')!);
void app.start();
