'use client';

import { useEffect, useId, useState } from 'react';
import { Icon, type IconName } from '@/components/Icons.tsx';

// Light is the default theme. The user picks another one in the profile settings (TAP-024): light, dark or
// "as on this device". The only thing the mock-ups keep in the browser is this choice: the key 'tap-theme'
// with the value 'light', 'dark' or 'system' (test/check.mjs allows nothing else).
export type ThemeChoice = 'light' | 'dark' | 'system';
const THEME_COLOR = { light: '#f5f6f8', dark: '#0f1520' } as const;
const DARK_QUERY = '(prefers-color-scheme: dark)';

// Runs in <head> before the page paints, so a dark choice does not flash light first.
export const themeInitScript =
  "try{var v=localStorage.getItem('tap-theme');if(v==='dark'||(v==='system'&&matchMedia('" + DARK_QUERY + "').matches)){document.documentElement.dataset.theme='dark';document.addEventListener('DOMContentLoaded',function(){var m=document.querySelector('meta[name=\"theme-color\"]');if(m)m.setAttribute('content','" + THEME_COLOR.dark + "')})}}catch(e){}";

const resolve = (choice: ThemeChoice) => (choice === 'system' ? (matchMedia(DARK_QUERY).matches ? 'dark' : 'light') : choice);

function apply(choice: ThemeChoice) {
  const theme = resolve(choice);
  if (theme === 'dark') document.documentElement.dataset.theme = 'dark';
  else delete document.documentElement.dataset.theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLOR[theme]);
}

const isChoice = (value: string | null): value is ThemeChoice => value === 'light' || value === 'dark' || value === 'system';

// The stored choice and a way to change it; used by the account menu in the header and by the profile settings.
// A change in one place reaches the other through a 'tap-theme' event on the window.
export function useThemeChoice() {
  const [choice, setChoice] = useState<ThemeChoice>('light');

  useEffect(() => {
    let stored: string | null = null;
    try { stored = localStorage.getItem('tap-theme'); } catch { /* storage unavailable: light */ }
    if (isChoice(stored)) setChoice(stored);
    const onChange = (event: Event) => {
      const value = (event as CustomEvent<string>).detail;
      if (isChoice(value)) setChoice(value);
    };
    window.addEventListener('tap-theme', onChange);
    return () => window.removeEventListener('tap-theme', onChange);
  }, []);

  // "As on this device" follows the device when it switches between day and night.
  useEffect(() => {
    if (choice !== 'system') return;
    const media = matchMedia(DARK_QUERY);
    const follow = () => apply('system');
    media.addEventListener('change', follow);
    return () => media.removeEventListener('change', follow);
  }, [choice]);

  const pick = (next: ThemeChoice) => {
    setChoice(next);
    apply(next);
    try { localStorage.setItem('tap-theme', next); } catch { /* private mode: the choice lasts for this page */ }
    window.dispatchEvent(new CustomEvent('tap-theme', { detail: next }));
  };
  return [choice, pick] as const;
}

// Profile settings: three cards with a small preview of the page in that theme.
export function ThemeSettings({ labels }: { labels: { title: string; hint: string; light: string; dark: string; system: string; saved: string } }) {
  const id = useId();
  const [choice, choose] = useThemeChoice();
  const [saved, setSaved] = useState(false);
  const pick = (next: ThemeChoice) => {
    choose(next);
    setSaved(true);
  };

  const options: ReadonlyArray<readonly [ThemeChoice, string, IconName]> = [
    ['light', labels.light, 'sun'], ['dark', labels.dark, 'moon'], ['system', labels.system, 'monitor'],
  ];
  return (
    <fieldset className="theme-choice">
      <legend>{labels.title}</legend>
      <p className="hint" id={`${id}-hint`}>{labels.hint}</p>
      <div className="theme-cards" role="radiogroup" aria-describedby={`${id}-hint`}>
        {options.map(([value, label, icon]) => (
          <label key={value} className={'theme-card' + (choice === value ? ' is-on' : '')}>
            <input type="radio" name={`${id}-theme`} value={value} aria-label={label} checked={choice === value} onChange={() => pick(value)} />
            <span className={`theme-preview preview-${value}`} aria-hidden="true">
              <i /><b /><b /><em />
            </span>
            <span className="theme-label"><Icon name={icon} />{label}</span>
          </label>
        ))}
      </div>
      <p className="theme-saved small" role="status">{saved ? labels.saved : ''}</p>
    </fieldset>
  );
}
