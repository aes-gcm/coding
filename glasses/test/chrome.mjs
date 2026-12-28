// A browser without a window, driven over its own protocol: no test library. Finds Chrome's headless shell of Playwright, or takes
// the program named in CHROME.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

export function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const roots = [join(homedir(), 'Library/Caches/ms-playwright'), join(homedir(), '.cache/ms-playwright')];
  for (const r of roots) if (existsSync(r)) for (const d of readdirSync(r).filter((x) => x.startsWith('chromium_headless_shell')).sort().reverse()) for (const s of readdirSync(join(r, d))) for (const f of ['chrome-headless-shell', 'headless_shell']) if (existsSync(join(r, d, s, f))) return join(r, d, s, f);
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']) if (existsSync(p)) return p;
  return null;
}

export async function browser() {
  const program = findChrome();
  if (!program) throw new Error('No Chrome for the tests. Install one with "npx playwright install chromium-headless-shell", or name it in CHROME.');
  const home = mkdtempSync(join(tmpdir(), 'coding-glasses-'));
  const child = spawn(program, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${home}`, '--no-first-run', '--disable-gpu', '--hide-scrollbars', '--mute-audio', '--force-color-profile=srgb', '--disable-background-timer-throttling', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const address = await new Promise((ok, no) => {
    let said = '';
    child.stderr.on('data', (d) => { said += d; const m = /ws:\/\/\S+/.exec(said); if (m) ok(m[0]); });
    child.on('exit', () => no(new Error(`Chrome ended: ${said.slice(-400)}`)));
  });
  const ws = new WebSocket(address), waiting = new Map(), hears = new Set();
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  let n = 0;
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id) { const w = waiting.get(m.id); waiting.delete(m.id); m.error ? w?.no(new Error(`${w.method}: ${m.error.message}`)) : w?.ok(m.result); } else for (const h of hears) h(m); };
  const call = (method, params = {}, sessionId) => new Promise((ok, no) => { const id = ++n; waiting.set(id, { ok, no, method }); ws.send(JSON.stringify({ id, method, params, sessionId })); });

  async function page(url, { width = 393, height = 852, scale = 2, dark = false, touch = true, locale, before } = {}) {
    const { targetId } = await call('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
    const c = (m, p) => call(m, p, sessionId), log = [];
    hears.add((m) => {
      if (m.sessionId !== sessionId) return;
      if (m.method === 'Runtime.consoleAPICalled') log.push(`${m.params.type}: ${m.params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`);
      if (m.method === 'Runtime.exceptionThrown') log.push(`uncaught: ${m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text}`);
      if (m.method === 'Page.javascriptDialogOpening') c('Page.handleJavaScriptDialog', { accept: true });
    });
    await c('Runtime.enable'); await c('Page.enable'); await c('Network.enable');
    await c('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: true });
    if (touch) await c('Emulation.setTouchEmulationEnabled', { enabled: true });
    const colours = (d) => c('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: d ? 'dark' : 'light' }] });
    await colours(dark);
    if (locale) { await c('Emulation.setLocaleOverride', { locale }); await c('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15', acceptLanguage: locale }); }
    if (before) await c('Page.addScriptToEvaluateOnNewDocument', { source: before });
    const run = async (f, ...args) => {
      const expression = typeof f === 'string' ? f : `(${f})(...${JSON.stringify(args)})`;
      const r = await c('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    };
    const go = async (to) => { const loaded = new Promise((ok) => { const h = (m) => { if (m.sessionId === sessionId && m.method === 'Page.loadEventFired') { hears.delete(h); ok(); } }; hears.add(h); }); await c('Page.navigate', { url: to }); await loaded; };
    if (url) await go(url);
    return {
      run, go, log, call: c, colours,
      shot: async (clip) => Buffer.from((await c('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 } } : {}) })).data, 'base64'),
      until: async (f, ms = 8000, ...args) => { const end = Date.now() + ms; let last; for (;;) { try { last = await run(f, ...args); if (last) return last; } catch (e) { last = e; } if (Date.now() > end) throw new Error(`Waited ${ms} ms for ${String(f).slice(0, 160)}; last: ${last}\n${log.slice(-12).join('\n')}`); await new Promise((r) => setTimeout(r, 30)); } },
      close: () => call('Target.closeTarget', { targetId }),
    };
  }
  return { page, close: async () => { ws.close(); const gone = new Promise((r) => child.once('exit', r)); child.removeAllListeners('exit'); child.kill(); await Promise.race([gone, new Promise((r) => setTimeout(r, 3000))]); rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } };
}
