import type { Lang } from '@/lib/data.ts';
import { href, translator } from '@/lib/i18n.ts';
import { offersFor } from '@/lib/data.ts';

// Only companies that accepted an invitation stand here (TAP-105 on the site).
const known = offersFor('r101').slice(0, 2);

export default async function SuppliersPage({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  const t = translator(lang);
  return (
    <>
      <a className="crumb" href={href(lang, 'buyer/settings')}>← {t('navCompany')}</a>
      <div className="page-head"><div><h1>{t('mySuppliers')}</h1><p className="muted">{t('mySuppliersLead')}</p></div></div>
      <ul className="list">
        {known.map((offer) => (
          <li key={offer.id} className="todo">
            <div><h2 className="h3">{offer.supplier[lang]}</h2><div className="meta"><span>{offer.supplierCity[lang]}</span><span>{t('supAccepted')}</span></div></div>
            <a className="btn btn-secondary" href={href(lang, 'buyer/new')}>{t('supInvite')}<span className="sr-only">: {offer.supplier[lang]}</span></a>
          </li>
        ))}
        <li className="todo"><div><h2 className="h3">{t('supWaiting')}</h2><p className="muted">{t('supWaitingText')}</p></div></li>
      </ul>
    </>
  );
}
