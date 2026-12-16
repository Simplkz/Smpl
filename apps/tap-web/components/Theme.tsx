'use client';

import { useEffect, useState } from 'react';
import { Icon } from '@/components/Icons.tsx';

// Dark is the default theme (the page is rendered with data-theme="dark"). The only thing the mock-ups keep
// in the browser is this choice:
// the key 'tap-theme' with the value 'light' or 'dark' (test/check.mjs allows nothing else).
const THEME_COLOR = { light: '#f4f7fb', dark: '#060a14' } as const;

// Runs in <head> before the page paints, so a light choice does not flash dark first.
export const themeInitScript =
  "try{if(localStorage.getItem('tap-theme')==='light')delete document.documentElement.dataset.theme}catch(e){}";

function apply(theme: 'light' | 'dark') {
  if (theme === 'dark') document.documentElement.dataset.theme = 'dark';
  else delete document.documentElement.dataset.theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLOR[theme]);
}

export function ThemeToggle({ label }: { label: string }) {
  const [dark, setDark] = useState(true);

  useEffect(() => {
    const isDark = document.documentElement.dataset.theme === 'dark';
    setDark(isDark);
    apply(isDark ? 'dark' : 'light');
  }, []);

  return (
    <button type="button" className="theme-toggle" aria-pressed={dark} aria-label={label} title={label}
      onClick={() => {
        const next = dark ? 'light' : 'dark';
        setDark(!dark);
        apply(next);
        try { localStorage.setItem('tap-theme', next); } catch { /* private mode: the choice lasts for this page */ }
      }}>
      <Icon name="moon" className="icon i-moon" />
      <Icon name="sun" className="icon i-sun" />
    </button>
  );
}
