// Offerme starts as a website, without an installable app (TAP-026). Browsers that installed the earlier
// app (service worker 'tap-mockup-v1'...'v8') still check this file for updates; this version deletes the saved
// copies of the pages, unregisters itself and reloads open tabs, so they get the site from the network.
// It handles no requests and keeps nothing.
self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.map((key) => caches.delete(key)));
    await self.registration.unregister();
    const tabs = await self.clients.matchAll({ type: 'window' });
    for (const tab of tabs) tab.navigate(tab.url);
  })());
});
