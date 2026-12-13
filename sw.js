// Money HQ service worker: lets the app open and work offline.
// When you change any file, raise CACHE (e.g. mhq-v2) so phones pick up the new version.
const CACHE = 'mhq-v1';
const FILES = ['./', 'index.html', 'app.js', 'config.js', 'manifest.webmanifest',
  'lib/firebase-app.js', 'lib/firebase-auth.js', 'lib/firebase-firestore.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png', 'icons/favicon-32.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // Firebase traffic goes straight to the network
  // Network first, so updates arrive as soon as you are online; the cache covers offline use.
  e.respondWith(
    fetch(e.request).then(r => {
      if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return r;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html')))
  );
});
