import type { Lang } from '@/lib/data.ts';
import { href, translator } from '@/lib/i18n.ts';
import { Icon } from '@/components/Icons.tsx';

// Shown on every cabinet page: which cabinet is open, a switch to the other one and sign-out.
// In the mock-up "sign out" only returns to the sign-in page: there is no session to end.
export function CabinetBar({ lang, role }: { lang: Lang; role: 'buyer' | 'supplier' }) {
  const t = translator(lang);
  const other = role === 'buyer' ? 'supplier' : 'buyer';
  return (
    <div className="cabinet-bar" role="region" aria-label={role === 'buyer' ? t('cabBuyer') : t('cabSupplier')}>
      <span className="cabinet-who">
        <span className="avatar" aria-hidden="true">{role === 'buyer' ? 'П' : 'А'}</span>
        <span>
          <b>{role === 'buyer' ? t('cabBuyer') : t('cabSupplier')}</b>
          <span className="hint">{role === 'buyer' ? t('buyerCompany') : t('supplierCompany')}</span>
        </span>
      </span>
      <span className="cabinet-actions">
        <a className="btn btn-ghost btn-sm" href={href(lang, other)}>{t('switchCabinet')}</a>
        <a className="btn btn-ghost btn-sm" href={href(lang, 'login') + '?role=' + role}><Icon name="back" />{t('logout')}</a>
      </span>
    </div>
  );
}
