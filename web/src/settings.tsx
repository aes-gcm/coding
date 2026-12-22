// Notifications, linked devices, computers; and linking.
import { useEffect, useRef, useState } from 'preact/hooks';
import decodeQR from 'qr/decode.js';
import { toB64u, fromB64u } from '../../src/remote/bytes.js';
import { parseLink, type Link } from '../../src/remote/link.js';
import type { DeviceInfo } from '../../src/remote/api.js';
import { app, isInstalled, isIos, useApp } from './app.js';
import type { Host } from './host.js';
import { statusOf } from './logic.js';
import { Sheet } from './sheet.js';
import { Bar, Confirm, Icon, Mark, Spinner, ago, copy } from './ui.js';

/** Trusted Types: the only script address this page ever makes. */
const policy = (window as { trustedTypes?: { createPolicy(n: string, r: { createScriptURL(s: string): string }): { createScriptURL(s: string): string } } }).trustedTypes?.createPolicy('app', {
  createScriptURL: (s) => {
    if (s !== 'sw.js') throw new Error('Not allowed.');
    return s;
  },
});

async function subscribe(h: Host, on: boolean): Promise<void> {
  if (!on) {
    await h.request('push', { subscription: null });
    return;
  }
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) throw new Error(isIos && !isInstalled ? 'Add the page to the Home Screen first.' : 'This browser cannot show notifications.');
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications are turned off for coding in the settings of this device.');
  await navigator.serviceWorker.register(policy ? policy.createScriptURL('sw.js') : 'sw.js');
  const reg = await navigator.serviceWorker.ready;
  // A subscription is tied to one computer's key; a second computer gets one of its own only by replacing it.
  let sub = await reg.pushManager.getSubscription();
  if (sub && toB64u(new Uint8Array(sub.options.applicationServerKey ?? new ArrayBuffer(0))) !== h.pushKey) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromB64u(h.pushKey) });
  const k = (n: PushEncryptionKeyName) => toB64u(new Uint8Array(sub.getKey(n)!));
  await h.request('push', { subscription: { endpoint: sub.endpoint, p256dh: k('p256dh'), auth: k('auth') } });
  await h.request('testPush', {});
}

/** Everything about one computer: its name here, notifications, the devices that may use it. */
export function ComputerScreen({ host }: { host: string }) {
  useApp();
  const h = app.host(host);
  const [devices, setDevices] = useState<DeviceInfo[] | null>(null);
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState(h?.name ?? '');
  const ready = h?.phase === 'ready';
  const refresh = () => void app.try(h!.request('devices', {})).then((d) => d && setDevices(d));
  useEffect(() => { if (ready) refresh(); }, [ready]);
  if (!h) return null;
  const me = devices?.find((d) => d.me);
  const others = devices?.filter((d) => !d.me) ?? [];
  const rename = () => {
    const n = name.trim();
    void app.rename(h, n === (h.info?.name ?? h.saved.name) ? '' : n);
    if (!n) setName(h.info?.name ?? h.saved.name);
  };
  return (
    <>
      <Bar title={h.name} sub={statusOf(h).text} />
      <main class="page">
        <label class="input">Name on this phone<input type="text" value={name} enterkeyhint="done" onInput={(e) => setName(e.currentTarget.value)} onBlur={rename} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} /></label>
        <div class="card">
          <label class="line switch"><span>Notifications<small>When it needs you, or has finished</small></span>
            <input type="checkbox" role="switch" aria-label="Notifications" checked={!!me?.notify} disabled={busy || !me} onChange={async (e) => {
              const on = e.currentTarget.checked;
              setBusy(true);
              await app.try(subscribe(h, on));
              setBusy(false);
              refresh();
            }} />
          </label>
        </div>
        <section class="choices"><h3>Devices that can use it</h3>
          <div class="card">
            <div class="line"><span class="row-main"><span>{h.device?.name ?? 'This device'}</span><small>This device</small></span></div>
            {others.map((d) => (
              <div key={d.id} class="line"><span class="row-main"><span>{d.name}</span><small>Linked {ago(d.added)}, used {ago(d.seen)}</small></span>
                <Confirm class="link" label="Remove" sure="Remove it?" onYes={async () => { await app.try(h.request('revoke', { id: d.id })); refresh(); }} /></div>
            ))}
            <button class="line" disabled={!ready} onClick={async () => { const l = await app.try(h.request('link', {})); if (l) setLink(l.url); }}>Link another device</button>
          </div>
        </section>
        <div class="card">
          <Confirm label="Unlink this device" sure="Unlink? You will need a new code to come back" onYes={async () => {
            if (ready && me) await h.request('revoke', { id: me.id }).catch(() => {});
            await app.forget(h);
          }} />
        </div>
      </main>
      {link && (
        <Sheet title="Link another device" onClose={() => { setLink(''); refresh(); }}>{() => <>
          <p>Send this address to your other device and open it there. It works once, for 10 minutes. Whoever opens it first can control {h.name}, so send it only to yourself.</p>
          <p class="path">{link}</p>
          <button class="btn main" onClick={() => copy(link)}>Copy the address</button>
        </>}</Sheet>
      )}
    </>
  );
}

export function Settings() {
  useApp();
  return (
    <>
      <Bar title="Settings" />
      <main class="page">
        <section class="choices"><h3>Computers</h3>
          <div class="card">
            {app.hosts.map((h) => (
              <button key={h.saved.id} class="line" onClick={() => app.go({ v: 'computer', host: h.saved.id })}><span class="row-main"><span>{h.name}</span><small>{statusOf(h).text}</small></span><Icon name="chevron" size={18} /></button>
            ))}
            <button class="line" onClick={() => app.go({ v: 'link' })}>Add a computer</button>
          </div>
        </section>
        <div class="card"><button class="line" onClick={() => { app.hosts.forEach((h) => h.lock()); app.home(); }}>Lock now</button></div>
        <p class="hint">It locks by itself after 15 minutes without use. Face ID opens it.</p>
      </main>
    </>
  );
}

/** What is written in a QR code in the middle of the picture: `part` of its shorter side, which is what the page shows. */
function readCode(v: HTMLVideoElement, c: HTMLCanvasElement, part: number): string {
  const side = Math.min(v.videoWidth, v.videoHeight) * part;
  c.width = c.height = Math.min(1080, Math.round(side));
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(v, (v.videoWidth - side) / 2, (v.videoHeight - side) / 2, side, side, 0, 0, c.width, c.height);
  try {
    return decodeQR(g.getImageData(0, 0, c.width, c.height));
  } catch {
    return ''; // no code in this picture
  }
}

function Scanner({ onFound, onClose }: { onFound: (l: Link) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState('');
  const [other, setOther] = useState(false);
  useEffect(() => {
    let stream: MediaStream | undefined;
    let stop = false;
    void (async () => {
      try {
        // Without a size iOS gives 640x480, too little for a code as dense as this one.
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } } });
        if (stop) return stream.getTracks().forEach((t) => t.stop());
        const v = video.current!;
        v.srcObject = stream;
        await v.play();
        const c = document.createElement('canvas');
        for (let n = 0; !stop; n++) {
          if (v.videoWidth) {
            // Every third time closer, for a code that is far away.
            const text = readCode(v, c, n % 3 === 2 ? 0.6 : 1);
            const l = parseLink(text);
            if (l) return onFound(l);
            if (text) setOther(true);
          }
          await new Promise((r) => setTimeout(r, 100));
        }
      } catch {
        setError('The camera cannot be used here.');
      }
    })();
    return () => {
      stop = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);
  return (
    <Sheet title="Scan the code" onClose={onClose}>{() => <>
      {error ? <p>{error}</p> : <video ref={video} playsInline muted />}
      <p class="hint">{other && 'That is not a code from: coding remote link. '}You can also scan it with the Camera app of the phone, open the page, copy the code there and paste it here.</p>
    </>}</Sheet>
  );
}

/** The first screen of a device that is not linked, and "Add a computer". */
export function LinkScreen() {
  useApp();
  const [link, setLink] = useState<Link | null>(app.offered);
  const [scan, setScan] = useState(false);
  const [busy, setBusy] = useState(false);
  // On iOS, Safari and the app on the Home Screen keep separate data: linking belongs in the app.
  if (app.fresh && isIos && !isInstalled) {
    return (
      <div class="start">
        <Mark size={9} />
        <div class="start-text"><h1>Put it on your Home Screen</h1>
          <ol class="steps">
            {app.offered && <li><span>Copy the code</span></li>}
            <li><span>Tap Share (on newer iPhones it is under •••), then Add to Home Screen</span></li>
            <li><span>Open coding from there{app.offered ? ' and paste the code' : ''}</span></li>
          </ol>
        </div>
        <div class="start-end">{app.offered && <button class="btn main" onClick={() => copy(app.offeredCode)}><Icon name="copy" size={20} />Copy the code</button>}</div>
      </div>
    );
  }
  const go = async (l: Link) => {
    setBusy(true);
    const ok = await app.link(l);
    setBusy(false);
    if (!ok) setLink(null);
  };
  return (
    <>
      {!app.fresh && <Bar title="Add a computer" />}
      <div class={`start${app.fresh ? '' : ' in'}`}>
        <Mark size={9} />
        <div class="start-text">
          {link ? <><h1>Link this phone</h1><p>It can use your computer from now on. Face ID protects it.</p></>
            : <><h1>{app.fresh ? 'Link your computer' : 'Link another computer'}</h1><p>Run this on it, then scan the code it shows.</p><p class="command">coding remote link</p></>}
          {app.error && <p class="error" role="alert">{app.error}</p>}
        </div>
        <div class="start-end">
          {link ? <button class="btn main" disabled={busy} onClick={() => go(link)}>{busy ? <><Spinner />Linking</> : 'Link with Face ID'}</button> : <>
            <button class="btn main" onClick={() => setScan(true)}>Scan the code</button>
            <button class="btn" onClick={async () => {
              const l = parseLink(await navigator.clipboard.readText().catch(() => ''));
              if (l) setLink(l);
              else app.say('There is no code in the clipboard');
            }}>Paste the code</button>
          </>}
        </div>
      </div>
      {scan && <Scanner onClose={() => setScan(false)} onFound={(l) => { setScan(false); setLink(l); }} />}
    </>
  );
}
