// TAP-111: the service worker of the installed Klick. It keeps the "no connection" page and nothing else: no request, price,
// message or answer of the API is ever stored by it, and it does not touch any request but the opening of a page.
// A change in the three files below needs a new number here (test/install-browser.mjs watches it).
// To take this feature back, publish a sw.js that deletes the caches and unregisters itself; do not just remove the file.
const CACHE = 'klick-offline-1';
const FILES = ['/app/offline.html', '/app/offline.css', '/app/offline.js'];

self.addEventListener('install', (event) => event.waitUntil((async () => {
  await (await caches.open(CACHE)).addAll(FILES.map((path) => new Request(path, { cache: 'reload' })));
  await self.skipWaiting();
})()));

self.addEventListener('activate', (event) => event.waitUntil((async () => {
  for (const name of await caches.keys()) if (name.startsWith('klick-offline-') && name !== CACHE) await caches.delete(name);
  // The page is asked for at once, without waiting for this worker to start.
  await self.registration.navigationPreload?.enable();
  await self.clients.claim();
})()));

const kept = async (path) => (await (await caches.open(CACHE)).match(path)) ?? Response.error();
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const { origin, pathname } = new URL(request.url);
  if (request.method !== 'GET' || origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try { return (await event.preloadResponse) ?? await fetch(request); } catch { return kept(FILES[0]); }
    })());
  } else if (FILES.includes(pathname)) {
    event.respondWith(fetch(request).catch(() => kept(pathname)));
  }
});
