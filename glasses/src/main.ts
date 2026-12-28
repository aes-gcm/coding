// The page inside the Even app: finds the glasses, reads what was kept, and shows the first screen on both sides.
import { waitForEvenAppBridge } from '@evenrealities/even_hub_sdk';
import { App } from './core/app.ts';
import { Store } from './core/store.ts';
import { Eyes } from './glass/eyes.ts';
import { Glasses } from './glass/ui.ts';
import { Phone } from './phone/ui.ts';
import './words/all.ts';
import { t } from './words/index.ts';

async function begin(): Promise<void> {
  const bridge = await waitForEvenAppBridge();
  const store = new Store({ get: (n) => bridge.getLocalStorage(n), set: (n, v) => bridge.setLocalStorage(n, v) });
  const app = new App(bridge, store), eyes = new Eyes(bridge);
  // What was left on by a page that was closed without a word.
  void bridge.audioControl(false).catch(() => {});
  await app.start(navigator.languages ?? [navigator.language]);

  const glasses = new Glasses(app, eyes), phone = new Phone(app, document.getElementById('app')!);
  eyes.onChange = () => { app.screen.page = eyes.page; phone.draw(); };
  eyes.onPictures = (trouble) => { app.screen.trouble = trouble; app.tell(); };
  store.onLost = () => phone.say(t('notKept'));
  bridge.onEvenHubEvent((e) => glasses.event(e));
  // Opened again while the old page is still there: from the start.
  bridge.onLaunchSource(() => { if (glasses.left) location.reload(); });
  glasses.draw();

  const see = (connected: boolean) => { const was = app.screen.connected; app.screen.connected = connected; if (connected && !was) eyes.forget(); if (!connected && was) glasses.lost(); app.tell(); };
  void bridge.getDeviceInfo().then((d) => see(!!d && (d.status?.isConnected() ?? true)), () => {});
  bridge.onDeviceStatusChanged((s) => { if (!s.isNone() && !s.isConnecting()) see(s.isConnected()); });
  // Back from another program, or the phone was locked: what is on the glasses is brought up to date.
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') glasses.draw(); });
  console.info('[coding] ready');
}
void begin();
