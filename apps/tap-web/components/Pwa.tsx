'use client';

import { useEffect, useState } from 'react';
import { Icon } from '@/components/Icons.tsx';

// The mock-ups as an installable app (PWA). The service worker (public/sw.js) keeps copies of this
// site's own pages so they open without a network; it stores nothing the user types.
export function PwaRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => undefined);
  }, []);
  return null;
}

// Chrome-only event, not in the TypeScript DOM types.
interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

// Shown only where the browser offers installation and the app is not already open as an app.
// On iPhone there is no such offer: Safari installs from Share → "To Home Screen" (hint below the button).
export function InstallButton({ label, iosHint, className = 'btn btn-ghost btn-sm' }: { label: string; iosHint: string; className?: string }) {
  const [prompt, setPrompt] = useState<InstallPromptEvent | null>(null);
  const [ios, setIos] = useState(false);

  useEffect(() => {
    const standalone = window.matchMedia('(display-mode: standalone)').matches
      || (navigator as Navigator & { standalone?: boolean }).standalone === true;
    if (standalone) return;
    setIos(/iPhone|iPad|iPod/.test(navigator.userAgent));
    const onPrompt = (event: Event) => { event.preventDefault(); setPrompt(event as InstallPromptEvent); };
    const onInstalled = () => setPrompt(null);
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  if (prompt) {
    return (
      <button type="button" className={className} onClick={async () => {
        await prompt.prompt();
        await prompt.userChoice.catch(() => undefined);
        setPrompt(null);
      }}><Icon name="download" />{label}</button>
    );
  }
  if (ios) return <span className="small install-hint"><Icon name="download" />{iosHint}</span>;
  return null;
}

// The main button of the app banner. Where the browser can install (Chrome on Android, desktop Chrome and Edge)
// it opens the system dialog; elsewhere (Safari on iPhone and iPad) it leads to the steps next to it.
// The visitor's own system is ringed in the steps.
export function AppInstall({ label, howLabel, installedLabel }: { label: string; howLabel: string; installedLabel: string }) {
  const [prompt, setPrompt] = useState<InstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(false);

  useEffect(() => {
    const ua = navigator.userAgent;
    const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
    const os = ios ? 'ios' : /Android/i.test(ua) ? 'android' : null;
    if (os) document.querySelector(`[data-os="${os}"]`)?.classList.add('is-yours');
    if (window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true) {
      setInstalled(true);
      return;
    }
    const onPrompt = (event: Event) => { event.preventDefault(); setPrompt(event as InstallPromptEvent); };
    const onInstalled = () => { setPrompt(null); setInstalled(true); };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  if (installed) return <span className="badge badge-ok"><Icon name="check" />{installedLabel}</span>;
  if (prompt) {
    return (
      <button type="button" className="btn btn-primary btn-lg" onClick={async () => {
        await prompt.prompt();
        await prompt.userChoice.catch(() => undefined);
        setPrompt(null);
      }}><Icon name="download" />{label}</button>
    );
  }
  return <a className="btn btn-primary btn-lg" href="#app-steps"><Icon name="phone" />{howLabel}<Icon name="arrow" /></a>;
}
