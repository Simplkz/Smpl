'use client';

import { useEffect, useId, useState } from 'react';
import { usePathname } from 'next/navigation';
import type { Lang } from '@/lib/data.ts';
import { href } from '@/lib/i18n.ts';

// On narrow screens the links fold into a panel behind a menu button; from 1180 px they sit in the header.
// Sign-in, the language and the theme live in the account menu (components/AccountMenu.tsx).
export function Nav({ lang, labels }: {
  lang: Lang; labels: { buyer: string; supplier: string; guides: string; open: string; close: string };
}) {
  const path = usePathname() ?? '';
  const section = path.split('/')[2] ?? '';
  const id = useId();
  const [open, setOpen] = useState(false);
  // No Home link: the logo leads home (TAP-026). The catalogue sits under the logo (components/HeaderSearch.tsx, TAP-039).
  const items = [['buyer', labels.buyer], ['supplier', labels.supplier], ['guides', labels.guides]] as const;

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
      <nav id={`${id}-nav`} className={'nav' + (open ? ' is-open' : '')} aria-label="Offerme">
        {items.map(([key, label]) => (
          <a key={key} href={href(lang, key)} aria-current={section === key ? 'page' : undefined} onClick={() => setOpen(false)}>{label}</a>
        ))}
      </nav>
    </>
  );
}
