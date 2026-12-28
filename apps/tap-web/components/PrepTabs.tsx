'use client';

import { usePathname } from 'next/navigation';
import type { Lang } from '@/lib/data.ts';
import { waitingIn, useApprovals } from '@/lib/approval-state.ts';
import { href, translator } from '@/lib/i18n.ts';

// On a phone the bottom bar holds five sections, so the three of the preparation stand above the page (TAP-125).
// A wide screen has them all in the menu beside the page.
export function PrepTabs({ lang }: { lang: Lang }) {
  const t = translator(lang);
  const page = (usePathname() ?? '').split('/')[3];
  const waits = waitingIn(useApprovals());
  return (
    <nav className="prep-tabs" aria-label={t('prepSections')}>
      {([['research', 'tab_research'], ['approvals', 'navApprovals'], ['history', 'navHistory']] as const).map(([path, label]) => (
        <a key={path} href={href(lang, `buyer/${path}`)} aria-current={path === page ? 'page' : undefined}>{t(label)}
          {path === 'approvals' && waits > 0 && <span className="menu-n">{waits}</span>}</a>
      ))}
    </nav>
  );
}
