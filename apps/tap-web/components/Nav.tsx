'use client';

import { useEffect, useId, useState } from 'react';
import { usePathname } from 'next/navigation';
import { langs, type Lang } from '@/lib/data.ts';
import { href } from '@/lib/i18n.ts';

// On narrow screens the links fold into a panel behind a menu button; from 820 px they sit in the header.
export function Nav({ lang, labels }: {
  lang: Lang; labels: { home: string; buyer: string; supplier: string; guides: string; open: string; close: string; login: string };
}) {
  const path = usePathname() ?? '';
  const section = path.split('/')[2] ?? '';
  const id = useId();
  const [open, setOpen] = useState(false);
  const items = [['', labels.home], ['buyer', labels.buyer], ['supplier', labels.supplier], ['guides', labels.guides]] as const;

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
      <nav id={`${id}-nav`} className={'nav' + (open ? ' is-open' : '')} aria-label="TAP B2B">
        {items.map(([key, label]) => (
          <a key={key} href={href(lang, key)} aria-current={section === key ? 'page' : undefined} onClick={() => setOpen(false)}>{label}</a>
        ))}
        {/* In the header from 820 px; inside the menu panel below that. */}
        {section !== 'buyer' && section !== 'supplier' &&
          <a className="nav-login" href={href(lang, 'login')} aria-current={section === 'login' ? 'page' : undefined}>{labels.login}</a>}
      </nav>
    </>
  );
}

// Inside a cabinet the cabinet bar offers sign-out, so the header does not offer sign-in.
export function HeaderLogin({ lang, label }: { lang: Lang; label: string }) {
  const section = (usePathname() ?? '').split('/')[2] ?? '';
  if (section === 'buyer' || section === 'supplier') return null;
  return <a className="btn btn-ghost btn-sm header-login" href={href(lang, 'login')}>{label}</a>;
}

export function LangSwitch({ lang, label }: { lang: Lang; label: string }) {
  const path = usePathname() ?? `/${lang}/`;
  const target = (to: Lang) => path.replace(/^\/(ru|kk|en)(?=\/|$)/, '/' + to);
  const names: Record<Lang, [string, string]> = { ru: ['РУС', 'Русский'], kk: ['ҚАЗ', 'Қазақша'], en: ['ENG', 'English'] };
  return (
    <div className="lang" role="group" aria-label={label}>
      {langs.map((code) => (
        <a key={code} href={target(code)} hrefLang={code} lang={code} title={names[code][1]}
          aria-current={code === lang ? 'true' : undefined}>
          <abbr title={names[code][1]}>{names[code][0]}</abbr>
        </a>
      ))}
    </div>
  );
}
