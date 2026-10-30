/* EBUTECH service worker.
 *
 * Deliberately network-FIRST: online visitors always get fresh HTML/CSS/JS
 * (so a deploy shows immediately, never a stale cached page), and the cache is
 * only used as an offline fallback. API, admin, and uploaded files are never
 * touched by the worker.
 */
const CACHE = 'ebutech-v2'; // v2: the new favicon set (old caches are dropped on activate)
const PRECACHE = ['/offline.html', '/manifest.webmanifest', '/images/logo55.png', '/favicon.ico', '/icons/favicon-32.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // leave cross-origin (Cloudinary, etc.) alone
  if (
    url.pathname.startsWith('/api') ||
    url.pathname.startsWith('/admin') ||
    url.pathname.startsWith('/uploads')
  ) return;

  event.respondWith(
    fetch(req)
      .then((res) => {
        // Cache a copy of successful same-origin responses for offline fallback.
        if (res && res.status === 200 && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() =>
        caches.match(req).then((cached) => {
          if (cached) return cached;
          if (req.mode === 'navigate') return caches.match('/offline.html');
          return Response.error();
        })
      )
  );
});
