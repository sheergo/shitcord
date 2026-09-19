// Push-only service worker. Deliberately registers no 'fetch' handler: this
// app intercepts no network traffic, and a passthrough fetch handler only
// creates caching pitfalls.

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = {};
  }
  const title = payload.title || 'New message';
  event.waitUntil(
    self.registration.showNotification(title, {
      body: payload.body || '',
      tag: payload.tag,
      data: payload.data || {},
      icon: '/icon-192.png',
      badge: '/icon-192.png',
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const peerUid = event.notification.data && event.notification.data.peerUid;
  const target = peerUid != null ? `/?dm=${encodeURIComponent(peerUid)}` : '/';

  event.waitUntil((async () => {
    const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (clientList.length > 0) {
      const client = clientList[0];
      // Deliver BEFORE focusing. focus() is best-effort: the spec lets it
      // reject (non-top-level client; Chromium refuses to surface a
      // backgrounded/frozen window). With postMessage after the await, a
      // rejection swallowed the tap entirely — no window surfaced, no DM
      // opened, no fallback.
      try {
        client.postMessage({ type: 'open-dm', peerUid });
      } catch { /* client went away */ }
      await client.focus().catch(() => { /* window refused to surface */ });
      return;
    }
    await self.clients.openWindow(target);
  })());
});
