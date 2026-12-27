'use client';

import { usePathname } from 'next/navigation';
import type { Lang } from '@/lib/data.ts';
import { demoSupplierOfferIds, offers, requests } from '@/lib/data.ts';
import { href, translator, type Key } from '@/lib/i18n.ts';
import { Icon, type IconName } from '@/components/Icons.tsx';

const links: Record<'buyer' | 'supplier', ReadonlyArray<readonly [string, Key, IconName]>> = {
  buyer: [['home', 'ovTitle', 'home'], ['', 'buyerTitle', 'file'], ['new', 'newRequest', 'plus'], ['research', 'rsTitle', 'ruler'], ['suppliers', 'mySuppliers', 'user']],
  supplier: [['home', 'ovTitle', 'home'], ['', 'supplierTitle', 'search'], ['saved', 'savedTitle', 'bookmark'], ['offers', 'myOffersTitle', 'inbox']],
};

// The sections of a cabinet (TAP-056): beside the page on a wide screen, a row of links above it on a narrow one.
// Notifications, settings, the other cabinet and sign-out stay in the bar under the header (TAP-048).
export function CabinetMenu({ lang, role }: { lang: Lang; role: 'buyer' | 'supplier' }) {
  const t = translator(lang);
  const page = (usePathname() ?? '').split('/')[3] ?? '';
  // A request belongs to the list it is opened from.
  const current = page === 'requests' ? '' : page;
  // What waits for the member (TAP-075): open requests of the buyer, requests the supplier has not answered.
  const answered = offers.filter((offer) => demoSupplierOfferIds.includes(offer.id)).map((offer) => offer.requestId);
  const open = requests.filter((request) => request.status === 'open');
  const waits = role === 'buyer' ? open.filter((request) => request.mine).length : open.filter((request) => !answered.includes(request.id)).length;
  return (
    <nav className="cabinet-menu" aria-label={t('cabMenu')}>
      <ul>
        {links[role].map(([path, label, icon]) => (
          <li key={path}>
            <a href={href(lang, path ? `${role}/${path}` : role)} aria-current={path === current ? 'page' : undefined}><Icon name={icon} />
              {path === 'research' || path === 'suppliers' ? <><span className="wide-name">{t(label)}</span><span className="short-name">{t(`tab_${path}`)}</span></> : t(label)}
              {path === '' && waits > 0 && <><span className="menu-n" aria-hidden="true">{waits}</span><span className="sr-only"> ({t(role === 'buyer' ? 'cntRequests' : 'cntFeed', { n: waits })})</span></>}</a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
