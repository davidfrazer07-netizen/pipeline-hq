// Pipeline HQ service worker: shows push notifications only (no caching, so the app never goes stale).
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => {
  let p = {};
  try { p = e.data ? e.data.json() : {}; } catch { p = { title: 'Pipeline HQ', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(p.title || 'Pipeline HQ', {
    body: p.body || '', icon: 'assets/icon.png', badge: 'assets/badge.png',
    tag: p.tag || undefined, data: { url: p.url || './' },
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || './', self.registration.scope).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) { if ('focus' in w) { await w.navigate?.(url).catch(() => {}); return w.focus(); } }
    return self.clients.openWindow(url);
  })());
});
