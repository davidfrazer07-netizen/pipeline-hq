// Pipeline HQ service worker: push notifications, plus a small speed cache (27 Dec 2026).
// Files with ?v= never change, so they come from the device. The page itself comes from the network; the saved copy is
// used only if the network takes over 1.5 s or is offline, and hq.js still checks for a newer build and reloads.
const C = 'hq-1';
self.addEventListener('fetch', (e) => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin || !u.href.startsWith(self.registration.scope) || u.searchParams.has('build')) return;
  const rel = u.href.slice(self.registration.scope.length).split('?')[0];
  if (r.mode === 'navigate' && (rel === '' || rel === 'index.html')) {
    const net = fetch(r).then(async (x) => { if (x.ok) await (await caches.open(C)).put('./', x.clone()); return x; });
    e.waitUntil(net.catch(() => {}));
    const slow = new Promise((ok) => setTimeout(ok, 1500)).then(() => caches.match('./'));
    e.respondWith(u.searchParams.has('v') ? net : Promise.race([net, slow.then((m) => m || net)]).catch(async () => (await caches.match('./')) || Response.error()));
    return;
  }
  if (!u.searchParams.has('v') || !rel.startsWith('assets/')) return;
  e.respondWith(caches.match(r).then((m) => m || fetch(r).then((x) => {
    if (x.ok) { const y = x.clone(); e.waitUntil(caches.open(C).then(async (c) => {
      for (const k of await c.keys()) if (new URL(k.url).pathname === u.pathname && k.url !== r.url) await c.delete(k);
      await c.put(r, y); })); }
    return x; })));
});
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
