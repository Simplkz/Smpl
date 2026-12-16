import type { Lang } from '@/lib/data.ts';
import { href, translator } from '@/lib/i18n.ts';
import { Icon } from '@/components/Icons.tsx';
import { unreadCount } from '@/lib/notifications.ts';

// Avatar letter: "buyer" in each language for the demo buyer, "Alfa" for the demo supplier.
const initials = { buyer: { ru: 'П', kk: 'С', en: 'B' }, supplier: { ru: 'А', kk: 'А', en: 'A' } } as const;

// Shown on every cabinet page: which cabinet is open, a switch to the other one and sign-out.
// In the mock-up "sign out" only returns to the sign-in page: there is no session to end.
export function CabinetBar({ lang, role }: { lang: Lang; role: 'buyer' | 'supplier' }) {
  const t = translator(lang);
  const other = role === 'buyer' ? 'supplier' : 'buyer';
  const unread = unreadCount(role);
  return (
    <div className="cabinet-bar" role="region" aria-label={role === 'buyer' ? t('cabBuyer') : t('cabSupplier')}>
      <span className="cabinet-who">
        <span className="avatar" aria-hidden="true">{initials[role][lang]}</span>
        <span>
          <b>{role === 'buyer' ? t('cabBuyer') : t('cabSupplier')}</b>
          <span className="hint">{role === 'buyer' ? t('buyerCompany') : t('supplierCompany')}</span>
        </span>
      </span>
      <span className="cabinet-actions">
        <a className="btn btn-ghost btn-sm bell" href={href(lang, role + '/notifications')} aria-label={t('ntfBell', { n: unread })}>
          <Icon name="bell" />{t('ntfTitle')}{unread > 0 && <span className="bell-count" aria-hidden="true">{unread}</span>}
        </a>
        <a className="btn btn-ghost btn-sm" href={href(lang, other)}>{t('switchCabinet')}</a>
        <a className="btn btn-ghost btn-sm" href={href(lang, 'login') + '?role=' + role}><Icon name="back" />{t('logout')}</a>
      </span>
    </div>
  );
}
