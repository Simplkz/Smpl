'use client';

import { usePathname } from 'next/navigation';
import type { Lang } from '@/lib/data.ts';
import { href } from '@/lib/i18n.ts';

export function Nav({ lang, labels }: {
  lang: Lang; labels: { home: string; buyer: string; supplier: string; guides: string };
}) {
  const path = usePathname() ?? '';
  const section = path.split('/')[2] ?? '';
  const items = [['', labels.home], ['buyer', labels.buyer], ['supplier', labels.supplier], ['guides', labels.guides]] as const;
  return (
    <nav className="nav" aria-label="TAP B2B">
      {items.map(([key, label]) => (
        <a key={key} href={href(lang, key)} aria-current={section === key ? 'page' : undefined}>{label}</a>
      ))}
    </nav>
  );
}

export function LangSwitch({ lang, label }: { lang: Lang; label: string }) {
  const path = usePathname() ?? `/${lang}/`;
  const target = (to: Lang) => path.replace(/^\/(ru|kk)(?=\/|$)/, '/' + to);
  return (
    <div className="lang" role="group" aria-label={label}>
      {(['ru', 'kk'] as const).map((code) => (
        <a key={code} href={target(code)} hrefLang={code} lang={code} aria-current={code === lang ? 'true' : undefined}>
          {code === 'ru' ? 'РУС' : 'ҚАЗ'}
        </a>
      ))}
    </div>
  );
}
