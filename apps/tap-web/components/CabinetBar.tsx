import type { Lang } from '@/lib/data.ts';
import { href, translator } from '@/lib/i18n.ts';
import { Icon } from '@/components/Icons.tsx';
import { Bell } from '@/components/Bell.tsx';

// Avatar letter: "buyer" in each language for the demo buyer, "Alfa" for the demo supplier.
export const initials = { buyer: { ru: 'П', kk: 'С', en: 'B' }, supplier: { ru: 'А', kk: 'А', en: 'A' } } as const;

// Shown on every cabinet page: which cabinet is open, a switch between the two (TAP-115), notifications,
// analytics, settings and sign-out.
// In the mock-up "sign out" only returns to the sign-in page: there is no session to end.
export function CabinetBar({ lang, role }: { lang: Lang; role: 'buyer' | 'supplier' }) {
  const t = translator(lang);
  const other = role === 'buyer' ? 'supplier' : 'buyer';
  const toOther = `${t('sideSwitch')}: ${t(other === 'buyer' ? 'cabBuyer' : 'cabSupplier')}`;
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
        {/* A switch in the box of the bar's buttons (TAP-122), right before the notifications (TAP-124): left is the buyer, right is the supplier. */}
        <a className="side-switch" data-side={role} href={href(lang, `${other}/home`)} aria-label={toOther} title={toOther}>{role === 'buyer' ? <><span><Icon name="list" /></span><Icon name="truck" /></> : <><Icon name="list" /><span><Icon name="truck" /></span></>}</a>
        <Bell lang={lang} role={role} />
        <a className="btn btn-ghost btn-sm" href={href(lang, `${role}/analytics`)}><Icon name="gauge" /><span>{t('anTitle')}</span></a>
        <a className="btn btn-ghost btn-sm" href={href(lang, `${role}/settings`)}><Icon name="briefcase" /><span>{t('settingsNav')}</span></a>
        <a className="btn btn-ghost btn-sm" href={href(lang, 'login') + '?role=' + role}><Icon name="exit" /><span>{t('logout')}</span></a>
      </span>
    </div>
  );
}
