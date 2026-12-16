// Service worker of the TAP B2B mock-up app (PWA).
// It keeps copies of this site's own pages and static files (GET, same origin) in the Cache API so the
// mock-ups open without a network. It never handles other requests: nothing typed into the forms
// is stored or sent (the mock-ups post nowhere), no cookies, no other storage, no other hosts.
// v3: light and dark themes and the app banner (v2 was design v3 with new icons), so the old copies must go.
const VERSION = 'tap-mockup-v3';
const SHELL = ['/', '/start.js', '/ru/', '/kk/', '/en/', '/offline.html', '/manifest.webmanifest',
  '/icons/icon-192.png', '/icons/favicon-32.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((key) => key !== VERSION).map((key) => caches.delete(key))))
    .then(() => self.clients.claim()));
});

const sameOriginGet = (request) => request.method === 'GET' && new URL(request.url).origin === self.location.origin;
// Next.js puts a content hash into every file under /_next/static/, so a cached copy never goes stale.
const immutable = (url) => url.pathname.startsWith('/_next/static/') || url.pathname.startsWith('/icons/');

async function fromNetwork(request) {
  const response = await fetch(request);
  if (response.ok && response.type === 'basic') {
    const cache = await caches.open(VERSION);
    await cache.put(request, response.clone());
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (!sameOriginGet(request)) return;
  const url = new URL(request.url);
  if (immutable(url)) {
    event.respondWith(caches.match(request).then((hit) => hit || fromNetwork(request)));
    return;
  }
  // Pages and other files: the network first, so the mock-ups stay current; the saved copy without a network.
  event.respondWith(fromNetwork(request).catch(async () => {
    const hit = await caches.match(request, { ignoreSearch: request.mode === 'navigate' });
    if (hit) return hit;
    if (request.mode === 'navigate') return caches.match('/offline.html');
    return Response.error();
  }));
});
