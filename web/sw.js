// Shows notifications and opens the session they are about. Nothing is cached: the page always comes from the server.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let n = {};
  try {
    n = e.data.json().notification ?? {};
  } catch { /* shown without text */ }
  e.waitUntil(self.registration.showNotification(n.title || 'coding', { body: n.body, tag: n.tag, icon: 'icon-192.png', data: { url: n.navigate } }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const scope = self.registration.scope;
  const url = String(e.notification.data?.url ?? '').startsWith(scope) ? e.notification.data.url : scope;
  e.waitUntil(
    (async () => {
      const open = (await self.clients.matchAll({ type: 'window' }))[0];
      if (!open) return self.clients.openWindow(url);
      open.postMessage({ open: new URL(url).hash });
      return open.focus();
    })(),
  );
});
