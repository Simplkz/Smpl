'use client';

import { useEffect } from 'react';

// Proffer starts as a website, without an installable app (TAP-026). A browser that installed the earlier app
// still has its service worker: remove it and the page copies it kept, so every page comes from the site.
export function RemoveOldApp() {
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.getRegistrations()
      .then((registrations) => Promise.all(registrations.map((registration) => registration.unregister())))
      .then(() => ('caches' in window ? caches.keys() : []))
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith('tap-mockup-')).map((key) => caches.delete(key))))
      .catch(() => undefined);
  }, []);
  return null;
}
