/* PROGOTI service worker: makes the app shell available offline.
 * API responses (/api/*) are never cached here: they contain member data and must be fresh.
 * Offline collection-sheet submissions are queued by the app itself (localStorage + Idempotency-Key). */
const CACHE = 'progoti-shell-v2';
const SHELL = ['/', '/manifest.webmanifest', '/icon.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('progoti-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  // Pages: network first so deploys show up at once; the cached copy when offline. Standalone pages
  // (e.g. /guide-bn.html) are kept under their own path; everything else is the app shell at '/'.
  if (req.mode === 'navigate') {
    const key = url.pathname.endsWith('.html') && url.pathname !== '/index.html' ? url.pathname : '/';
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(key, copy));
          }
          return res;
        })
        .catch(() => caches.match(key).then((r) => r || caches.match('/')).then((r) => r || Response.error())),
    );
    return;
  }

  // Hashed build assets never change: cache first, filling the cache as they are used.
  if (url.pathname.startsWith('/assets/') || SHELL.includes(url.pathname)) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(CACHE).then((c) => c.put(req, copy));
            }
            return res;
          }),
      ),
    );
  }
});
