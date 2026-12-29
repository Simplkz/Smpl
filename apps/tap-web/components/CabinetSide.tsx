'use client';

import { useEffect, useId, useState } from 'react';
import { usePathname } from 'next/navigation';
import type { Lang } from '@/lib/data.ts';
import { demoSupplierOfferIds, findRequest, offers, requests } from '@/lib/data.ts';
import { href, translator, type Key } from '@/lib/i18n.ts';
import { useApprovals, waitingIn } from '@/lib/approval-state.ts';
import { Bell, useUnread } from '@/components/Bell.tsx';
import { Icon, type IconName } from '@/components/Icons.tsx';
import { Logo } from '@/components/Logo.tsx';

type Role = 'buyer' | 'supplier';

// Avatar letter: "buyer" in each language for the demo buyer, "Alfa" for the demo supplier.
export const initials = { buyer: { ru: 'П', kk: 'С', en: 'B' }, supplier: { ru: 'А', kk: 'А', en: 'A' } } as const;

const links: Record<Role, ReadonlyArray<readonly [string, Key, IconName]>> = {
  buyer: [['home', 'ovTitle', 'home'], ['', 'buyerTitle', 'list'], ['suppliers', 'navOwn', 'truck'], ['history', 'navHistory', 'layers'], ['analytics', 'anTitle', 'gauge'], ['settings', 'navCompany', 'briefcase']],
  supplier: [['home', 'ovTitle', 'home'], ['', 'supplierTitle', 'search'], ['offers', 'myOffersTitle', 'inbox'], ['saved', 'savedTitle', 'bookmark'], ['analytics', 'anTitle', 'gauge'], ['settings', 'navCompany', 'briefcase']],
};

/** The section a page belongs to: a request, a preparation and an approval are purchases. */
function usePlace(role: Role) {
  const [, , , page = '', id = ''] = (usePathname() ?? '').split('/');
  const current = page === 'notifications' || links[role].some(([path]) => path === page) ? page : '';
  return { page, id, current };
}

// The menu of a cabinet as on the site (TAP-182): on a wide screen a dark green column at the left with the company, the sections,
// the other cabinet, notifications and sign-out; on a narrow one it opens from a button, on a phone from the bar at the bottom.
// In the mock-up "sign out" only returns to the sign-in page: there is no session to end.
export function CabinetSide({ lang, role }: { lang: Lang; role: Role }) {
  const t = translator(lang), id = useId();
  const [open, setOpen] = useState(false);
  const { page, current } = usePlace(role);
  const asked = waitingIn(useApprovals()), unread = useUnread(role);
  const other = role === 'buyer' ? 'supplier' : 'buyer', name = t(role === 'buyer' ? 'cabBuyer' : 'cabSupplier');
  // What waits for the member (TAP-075): open requests of the buyer, requests the supplier has not answered.
  const answered = offers.filter((offer) => demoSupplierOfferIds.includes(offer.id)).map((offer) => offer.requestId);
  const live = requests.filter((request) => request.status === 'open');
  const waits = role === 'buyer' ? live.filter((request) => request.mine).length + asked : live.filter((request) => !answered.includes(request.id)).length;
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);
  const here = page === 'notifications' ? 'ntfTitle' : links[role].find(([path]) => path === current)![1];
  const count = waits > 0 && <><span className="menu-n" aria-hidden="true">{waits}</span><span className="sr-only"> ({t(role === 'buyer' ? 'cntRequests' : 'cntFeed', { n: waits })})</span></>;
  const main = role === 'buyer' ? ['buyer/new', 'plus', 'newRequest'] as const : ['supplier/offers', 'inbox', 'myOffersTitle'] as const;
  return (
    <>
      <div className={'cabinet-side' + (open ? ' is-open' : '')} role="region" aria-label={name}>
        <button type="button" className="side-toggle" aria-expanded={open} aria-controls={`${id}-panel`} onClick={() => setOpen((value) => !value)}>
          <Icon name="list" /><span>{t(here)}</span><Icon name="chevron" />
        </button>
        <div className="side-panel" id={`${id}-panel`}>
          <Logo href={href(lang)} />
          <div className="cabinet-who">
            <span className="who-mark" aria-hidden="true">{initials[role][lang]}</span>
            <span><b>{name}</b><span className="hint">{role === 'buyer' ? t('buyerCompany') : t('supplierCompany')}</span></span>
          </div>
          <p className="side-label" aria-hidden="true">{t('navSpace')}</p>
          <nav className="cabinet-menu" aria-label={t('cabMenu')}>
            <ul>
              {links[role].map(([path, label, icon]) => (
                <li key={path}>
                  <a href={href(lang, path ? `${role}/${path}` : role)} aria-current={path === current ? 'page' : undefined}><Icon name={icon} /><span>{t(label)}</span>{path === '' && count}</a>
                </li>
              ))}
            </ul>
          </nav>
          <a className="side-switch" href={href(lang, `${other}/home`)}><Icon name="swap" /><span>{t(other === 'buyer' ? 'cabBuyer' : 'cabSupplier')}</span></a>
          <ul className="side-foot">
            <li><a href={href(lang, `${role}/notifications`)} aria-current={page === 'notifications' ? 'page' : undefined}><Icon name="bell" /><span>{t('ntfTitle')}</span>{unread > 0 && <span className="menu-n" aria-hidden="true">{unread}</span>}</a></li>
            <li><a href={href(lang, 'login') + '?role=' + role}><Icon name="exit" /><span>{t('logout')}</span></a></li>
          </ul>
        </div>
      </div>
      <nav className="tabbar" aria-label={t('menuOpen')}>
        <a href={href(lang, `${role}/home`)} aria-current={current === 'home' ? 'page' : undefined}><Icon name="home" /><span>{t('ovTitle')}</span></a>
        <a href={href(lang, role)} aria-current={current === '' && page !== 'new' ? 'page' : undefined}><Icon name={role === 'buyer' ? 'list' : 'search'} /><span>{t(role === 'buyer' ? 'buyerTitle' : 'supplierTitle')}</span>{count}</a>
        <a href={href(lang, main[0])} aria-current={main[0].endsWith('/' + page) ? 'page' : undefined}><Icon name={main[1]} /><span>{t(main[2])}</span></a>
        <button type="button" aria-expanded={open} aria-controls={`${id}-panel`} onClick={() => setOpen((value) => !value)}><Icon name="grid" /><span>{open ? t('menuClose') : t('menuOpen')}</span></button>
      </nav>
    </>
  );
}

// The header inside a cabinet: where the page is, and the bell. Outside a cabinet there is nothing.
export function CabinetHead({ lang }: { lang: Lang }) {
  const section = (usePathname() ?? '').split('/')[2] ?? '';
  return section === 'buyer' || section === 'supplier' ? <Inside lang={lang} role={section} /> : null;
}

function Inside({ lang, role }: { lang: Lang; role: Role }) {
  const t = translator(lang);
  const { page, id, current } = usePlace(role);
  const parent = links[role].find(([path]) => path === current);
  const inner: Partial<Record<string, string>> = { new: t('newRequest'), research: t('prepAhead'), approvals: t('navApprovals'), requests: findRequest(id)?.publicNo };
  const own = page === current ? undefined : inner[page];
  return (
    <>
      <p className="crumbs">{page === 'notifications' ? t('ntfTitle') : own ? <><a href={href(lang, role)}>{t(parent![1])}</a> / {own}</> : t(parent![1])}</p>
      <Bell lang={lang} role={role} />
    </>
  );
}
