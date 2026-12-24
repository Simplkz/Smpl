'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { langs, type Lang } from '@/lib/data.ts';
import { href } from '@/lib/i18n.ts';
import { Icon } from '@/components/Icons.tsx';

// On narrow screens the links fold into a panel behind a menu button; from 1180 px they sit in the header.
// Sign-in lives in the account menu (components/AccountMenu.tsx), the language beside it (LangSwitch, TAP-040).
export function Nav({ lang, labels }: {
  lang: Lang; labels: { buyer: string; supplier: string; prices: string; guides: string; open: string; close: string };
}) {
  const path = usePathname() ?? '';
  const section = path.split('/')[2] ?? '';
  const id = useId();
  const [open, setOpen] = useState(false);
  // No Home link: the logo leads home (TAP-026). The catalogue sits under the logo (components/HeaderSearch.tsx, TAP-039).
  const items = [['buyer', labels.buyer], ['supplier', labels.supplier], ['prices', labels.prices], ['guides', labels.guides]] as const;

  // The plans are a part of the home page, not a page of their own.
  const target = (key: string) => (key === 'prices' ? href(lang) + '#prices' : href(lang, key === 'guides' ? key : `${key}/home`));

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        document.getElementById(`${id}-toggle`)?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, id]);

  return (
    <>
      <button type="button" id={`${id}-toggle`} className="menu-toggle" aria-expanded={open} aria-controls={`${id}-nav`}
        onClick={() => setOpen((value) => !value)}>
        <span className="menu-bars" aria-hidden="true"><span /><span /><span /></span>
        <span className="menu-label">{open ? labels.close : labels.open}</span>
      </button>
      <nav id={`${id}-nav`} className={'nav' + (open ? ' is-open' : '')} aria-label="Klick">
        {items.map(([key, label]) => (
          <a key={key} href={target(key)} aria-current={section === key ? 'page' : undefined} onClick={() => setOpen(false)}>{label}</a>
        ))}
      </nav>
    </>
  );
}

// The bottom bar of a phone for a guest (TAP-078); in a cabinet its place is taken by the sections (CabinetMenu.tsx).
export function GuestTabs({ lang, labels }: { lang: Lang; labels: { name: string; home: string; catalog: string; prices: string; login: string } }) {
  const section = (usePathname() ?? '').split('/')[2] ?? '';
  if (section === 'buyer' || section === 'supplier') return null;
  const items = [['', href(lang), 'home', labels.home], ['catalog', href(lang, 'catalog'), 'grid', labels.catalog], ['prices', href(lang) + '#prices', 'percent', labels.prices], ['login', href(lang, 'login'), 'user', labels.login]] as const;
  return (
    <nav className="tabbar" aria-label={labels.name}>
      {items.map(([key, to, icon, label]) => <a key={key} href={to} aria-current={section === key ? 'page' : undefined}><Icon name={icon} /><span>{label}</span></a>)}
    </nav>
  );
}

// Language choice as a pop-up list (back in the header, TAP-040): a button with the current language opens links
// to the same page in each language. Escape, a click outside or moving focus out of it closes the list.
export function LangSwitch({ lang, label }: { lang: Lang; label: string }) {
  const path = usePathname() ?? `/${lang}/`;
  const target = (to: Lang) => path.replace(/^\/(ru|kk|en)(?=\/|$)/, '/' + to);
  // Short codes on the button (RU / KZ / EN), the language's own name in the list.
  const names: Record<Lang, [string, string]> = { ru: ['RU', 'Русский'], kk: ['KZ', 'Қазақша'], en: ['EN', 'English'] };
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        document.getElementById(`${id}-button`)?.focus();
      }
    };
    const onPointer = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [open, id]);

  return (
    <div className="lang-picker" ref={box}
      onBlur={(event) => { if (!box.current?.contains(event.relatedTarget as Node | null)) setOpen(false); }}>
      <button type="button" id={`${id}-button`} className="lang-toggle" aria-expanded={open} aria-controls={`${id}-list`}
        aria-label={`${names[lang][0]}, ${label}: ${names[lang][1]}`} onClick={() => setOpen((value) => !value)}>
        <Icon name="globe" />
        <span className="lang-code-now">{names[lang][0]}</span>
        <Icon name="chevron" className="icon lang-chevron" />
      </button>
      <ul id={`${id}-list`} className="lang-list" hidden={!open} aria-label={label}>
        {langs.map((code) => (
          <li key={code}>
            <a href={target(code)} hrefLang={code} lang={code} aria-current={code === lang ? 'true' : undefined}>
              <span className="lang-code" aria-hidden="true">{names[code][0]}</span>
              <span className="lang-name">{names[code][1]}</span>
              {code === lang && <Icon name="check" className="icon lang-check" />}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
