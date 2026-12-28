// The Even app and the glasses, imitated in the page, at the place where the SDK talks to them. It keeps the rules of the real
// ones and notes every breach, is as slow as they are, and has their bad habits: see "traps" below and docs/GLASSES.md.
(() => {
  const at = new URLSearchParams(location.search), name = at.get('t') ?? 'x', slow = Number(at.get('slow') ?? 0.15), whitelist = JSON.parse(at.get('allow') ?? '[]'), port = at.get('port');
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const H = (window.host = { page: null, focus: 0, menu: false, exit: false, mic: null, imu: null, broken: [], calls: [], keep: true, fail: 0, dead: false, flicker: 0, photo: null, place: { latitude: 41.9, longitude: 12.5 }, requests: [], offline: false });
  const bad = (s) => H.broken.push(s), bytes = (s) => new TextEncoder().encode(s).length;
  const tell = (method, data) => window._listenEvenAppMessage?.({ type: 'listen_even_app_data', method, data }), event = (type, jsonData) => tell('evenHubEvent', { type, jsonData });

  function check(d) {
    const t = d.textObject ?? [], l = d.listObject ?? [], i = d.imageObject ?? [], all = [...t, ...l, ...i];
    if (d.containerTotalNum !== all.length) bad(`containerTotalNum ${d.containerTotalNum} for ${all.length}`);
    if (i.length > 4) bad(`${i.length} pictures`);
    if (t.length + l.length > 8) bad(`${t.length + l.length} texts and lists`);
    if ([...t, ...l].filter((x) => x.isEventCapture === 1).length !== 1) bad('not exactly one container takes the gestures');
    if (new Set(all.map((x) => x.containerID)).size !== all.length || new Set(all.map((x) => x.containerName)).size !== all.length) bad('an id or a name twice');
    const z = all.filter((x) => x.zOrderIndex !== undefined);
    if (z.length && (z.length !== all.length || new Set(z.map((x) => x.zOrderIndex)).size !== z.length)) bad('zOrderIndex not on all, or twice');
    for (const x of all) { if ((x.xPosition ?? 0) + x.width > 576 || (x.yPosition ?? 0) + x.height > 288 || (x.xPosition ?? 0) < 0) bad(`${x.containerName} reaches out of the screen`); if ((x.containerName ?? '').length > 16) bad(`the name ${x.containerName} is too long`); }
    for (const x of i) if (x.width < 20 || x.width > 288 || x.height < 20 || x.height > 144) bad(`a picture of ${x.width} by ${x.height}`);
    for (const x of t) if (bytes(x.content ?? '') > 999 || (x.content ?? '').length > 1000) bad(`a text of ${bytes(x.content)} bytes`);
    for (const x of l) { const n = x.itemContainer?.itemName ?? []; if (!n.length || n.length > 20 || x.itemContainer.itemCount !== n.length) bad(`a list of ${n.length}`); for (const s of n) if (bytes(s) > 63 || !s) bad(`a row of ${bytes(s)} bytes: ${s}`); }
    const m = d.menuObject?.menuItems ?? [];
    if (m.length > 10) bad('more than 10 in the menu');
    for (const x of m) if (bytes(x.itemName) > 32 || !x.itemID) bad(`in the menu: ${x.itemName}`);
  }
  const lay = (d) => { check(d); H.page = { text: (d.textObject ?? []).map((x) => ({ ...x })), list: (d.listObject ?? []).map((x) => ({ ...x })), image: (d.imageObject ?? []).map((x) => ({ ...x, data: null })), menu: d.menuObject?.menuItems ?? [] }; H.focus = 0; H.laid = performance.now(); };

  const DO = {
    async createStartUpPageContainer(d) { await wait(120 * slow); if (H.page) return 1; lay(d); return 0; },
    async rebuildPageContainer(d) { await wait(165 * slow); if (!H.page) return false; lay(d); H.flicker++; return true; },
    async textContainerUpgrade(d) { await wait(83 * slow); const x = H.page?.text.find((y) => y.containerID === d.containerID && y.containerName === d.containerName); if (!x) { bad(`no text ${d.containerName}`); return false; } if (d.content.length > 2000 || bytes(d.content) > 999) bad(`a text of ${bytes(d.content)} bytes`); x.content = d.content; if (d.textColor !== undefined) x.textColor = d.textColor; return true; },
    async updateImageRawData(d) { if (H.sending) bad('two pictures at once'); H.sending = true; const x = H.page?.image.find((y) => y.containerID === d.containerID && y.containerName === d.containerName); await wait((104 + ((x?.width ?? 0) * (x?.height ?? 0)) / 2 * 0.0039) * slow); H.sending = false; if (!x) { bad(`no picture ${d.containerName}`); return 'imageException'; } if (H.wedged) return 'sendFailed'; if (!Array.isArray(d.imageData)) { bad('a picture that is not bytes'); return 'sendFailed'; } if (H.forgets && performance.now() - H.laid < H.forgets) return 'success'; x.data = d.imageData; return 'success'; },
    async audioControl(d) { await wait(60 * slow); if (d.isOpen && d.source !== 'phone' && !H.page) return false; H.mic = d.isOpen ? d.source : null; return true; },
    async imuControl(d) { H.imuSaid = d; H.imu = (d.isOpen ?? d.iMUReportEn) ? d.reportFrq ?? 100 : null; return true; },
    async shutDownPageContainer(d) { if (d.exitMode !== 1) bad(`leaves with ${d.exitMode}`); H.exit = true; event('sysEvent', { eventType: 4 }); return true; },
    async setLocalStorage(d) { await wait(4); if (!H.keep) return false; if (d.value) localStorage.setItem(`${name}/${d.key}`, d.value); else localStorage.removeItem(`${name}/${d.key}`); return true; },
    async getLocalStorage(d) { await wait(2); return localStorage.getItem(`${name}/${d.key}`) ?? ''; },
    async getGlassesInfo() { return { model: 'g2', sn: 'S1', status: { sn: 'S1', connectType: 'connected', isWearing: true, batteryLevel: 80 } }; },
    async getUserInfo() { return { uid: 1, name: '', avatar: '', country: '' }; },
    async getAppLocation() { await wait(20); return H.place; },
    async captureImageFromCamera() { return H.photo && { path: '/x', name: 'x.png', mimeType: 'image/png', size: 1, base64: H.photo }; },
    async pickImageFromAlbum() { return DO.captureImageFromCamera(); },
  };
  window.flutter_inappwebview = { callHandler: async (_, s) => {
    const m = JSON.parse(s);
    H.calls.push([Math.round(performance.now()), m.method, m.data?.containerName ?? m.data?.key ?? m.data?.isOpen]);
    if (H.dead) return new Promise(() => {});
    if (H.fail > 0 && /Container|Image|text/.test(m.method)) { H.fail--; return false; }
    if (!DO[m.method]) { bad(`unknown: ${m.method}`); return null; }
    return DO[m.method](m.data ?? {});
  } };

  const list = () => H.page?.list[0], text = () => H.page?.text.find((x) => x.isEventCapture === 1);
  /** What a finger does. `traps`: as real glasses report it. */
  H.act = async (what, { traps = false, source = 2 } = {}) => {
    if (H.exit) { if (what === 'yes') { event('sysEvent', { eventType: 7 }); H.exit = false; H.page = null; } else if (what === 'no' || what === 'double') { H.exit = false; event('sysEvent', { eventType: 5 }); } return; }
    switch (what) {
      case 'tap':
        if (list()) { const young = 480 - (performance.now() - H.laid); if (young > 0) await wait(young); const n = list().itemContainer.itemName; event('listEvent', { containerID: list().containerID, containerName: list().containerName, currentSelectItemName: n[H.focus], ...(H.focus ? { currentSelectItemIndex: H.focus } : {}) }); if (traps) { await wait(350); event('sysEvent', { eventSource: source }); } }
        else if (traps) { event('textEvent', { containerID: text().containerID, containerName: text().containerName }); await wait(350); event('sysEvent', { eventSource: source }); }
        else event('sysEvent', { eventSource: source });
        return;
      case 'double': if (traps && !list()) { event('textEvent', { containerID: text().containerID, containerName: text().containerName }); await wait(180); } event('sysEvent', { eventType: 3, eventSource: source }); return;
      case 'down': case 'up': {
        if (list()) { const n = list().itemContainer.itemName.length; H.focus = Math.min(n - 1, Math.max(0, H.focus + (what === 'down' ? 1 : -1))); return; }
        const e = { containerID: text().containerID, containerName: text().containerName, eventType: what === 'down' ? 2 : 1 };
        event('textEvent', e);
        // One long swipe comes as several, and with a touch in it.
        if (traps) { await wait(60); event('textEvent', e); await wait(90); event('textEvent', e); await wait(70); event('sysEvent', { eventSource: source }); }
        return;
      }
      case 'hold': event('sysEvent', { eventType: 9, ...(traps ? {} : { eventSource: source }) }); return;
      case 'release': event('sysEvent', { eventType: 10 }); return;
    }
  };
  H.pick = async (row) => { const young = 480 - (performance.now() - H.laid); if (young > 0) await wait(young); const i = typeof row === 'number' ? row : list()?.itemContainer.itemName.findIndex((n) => n.includes(row)); if (!(i >= 0)) throw new Error(`no row "${row}" in ${JSON.stringify(list()?.itemContainer.itemName ?? null)}`); H.focus = i; await H.act('tap'); };
  H.system = async (item) => { event('sysEvent', { eventType: 4 }); await wait(20); const m = H.page.menu.find((x) => x.itemName.includes(item)); if (!m) throw new Error(`not in the menu: ${item}`); event('menuItemClickEvent', { itemID: m.itemID }); await wait(10); event('sysEvent', { eventType: 5 }); };
  H.status = (connectType) => tell('deviceStatusChanged', { sn: 'S1', connectType, isWearing: true });
  /** Sound into the microphone that is open, in pieces of 100 ms; `fast` times as quick as it was spoken. */
  H.speak = async (b64, fast = 8, speakerRole) => { const s = atob(b64); for (let i = 0; i < s.length; i += 3200) { const p = s.slice(i, i + 3200); if (H.mic) event('audioEvent', { audioPcm: Array.from(p, (c) => c.charCodeAt(0)), source: H.mic, ...(speakerRole ? { speakerRole } : {}) }); await wait(100 / fast); } };
  H.lean = (x) => event('sysEvent', { eventType: 8, imuData: { x, y: 0, z: 1 } });
  H.words = () => ({ main: [H.page?.text.find((x) => x.isEventCapture === 1 || x.containerName === 'main' || x.containerName === 'title')?.content ?? '', H.page?.text.find((x) => x.containerName === 'more')?.content.trimEnd() ?? ''].filter(Boolean).join('\n'), edge: (H.page?.text.find((x) => x.containerName === 'edge')?.content ?? '').replace(/\s+/g, ''), status: H.page?.text.find((x) => x.containerName === 'status')?.content.trim() ?? '', rows: list()?.itemContainer.itemName ?? null, focus: H.focus, menu: H.page?.menu.map((m) => m.itemName) ?? [] });

  // ---- the network: only what the package may reach, and all of it leads to the stand -------------------
  const real = window.fetch.bind(window), Real = window.WebSocket;
  const lead = (u) => { const x = new URL(u, location.href); if (x.host === location.host || x.protocol === 'data:' || x.protocol === 'blob:') return u; const o = `${x.protocol}//${x.host}`; if (!whitelist.includes(o) && !whitelist.includes('*')) { bad(`not on the whitelist: ${o}`); throw new TypeError('Failed to fetch'); } return `${x.protocol === 'wss:' ? 'ws' : 'http'}://127.0.0.1:${port}/to/${x.host}${x.pathname}${x.search}`; };
  window.fetch = async (u, o) => { const to = lead(typeof u === 'string' ? u : u.url); if (to !== u) { H.requests.push(`${o?.method ?? 'GET'} ${String(u).slice(0, 160)}`); if (H.offline) throw new TypeError('Failed to fetch'); } return real(to, { ...o, ...(to !== u ? { redirect: o?.redirect } : {}) }); };
  window.WebSocket = class extends Real { constructor(u, p) { const to = lead(u); H.requests.push(`WS ${String(u).slice(0, 90)} ${JSON.stringify(p ?? '')}`); super(H.offline ? 'ws://127.0.0.1:1/' : to, p); } };
})();
