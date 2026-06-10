// Minimal service worker (backlog #8): exists to make the app installable and
// to show Ring notifications on platforms that require a worker for them
// (Android Chrome). Deliberately caches NOTHING — a Call needs the network
// anyway, and a stale client is worse than a slow one (ADR-0001 spirit:
// nothing sits between the Peers, not even an old copy of the app).

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// Pure network passthrough — present so every installability heuristic sees a
// fetch handler, adding no caching and no offline behavior.
self.addEventListener('fetch', (event) => {
  event.respondWith(fetch(event.request));
});

// A tapped Ring notification should bring the open Call tab back to front.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
      const win = wins[0];
      return win ? win.focus() : self.clients.openWindow('/');
    }),
  );
});
