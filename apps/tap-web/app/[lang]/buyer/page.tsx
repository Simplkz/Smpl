import type { Lang } from '@/lib/data.ts';
import { offersFor, requests } from '@/lib/data.ts';
import { formatDate, href, translator } from '@/lib/i18n.ts';
import { categoryName, StatusBadge } from '@/components/Badges.tsx';

export default async function BuyerHome({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  const t = translator(lang);
  const mine = requests.filter((request) => request.mine);
  const counts = mine.map((request) => offersFor(request.id).length);
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('buyerTitle')}</h1>
          <p className="muted small">{t('buyerCompany')}</p>
        </div>
        <a className="btn btn-primary" href={href(lang, 'buyer/new')}>{t('newRequest')}</a>
      </div>
      <div className="stats">
        <div className="stat"><b>{mine.filter((request) => request.status === 'open').length}</b>{t('statOpen')}</div>
        <div className="stat"><b>{counts.reduce((sum, count) => sum + count, 0)}</b>{t('statOffers')}</div>
        <div className="stat"><b>{counts.filter((count) => count >= 2).length}</b>{t('statTwoPlus')}</div>
      </div>
      {mine.length === 0 ? <p>{t('noRequests')}</p> : (
        <ul className="list" aria-label={t('buyerTitle')}>
          {mine.map((request, index) => (
            <li key={request.id}>
              <div className="row">
                <span className="muted small">{request.publicNo} · {categoryName(lang, request.category)}</span>
                <StatusBadge lang={lang} status={request.status} />
              </div>
              <h3><a href={href(lang, `buyer/requests/${request.id}`)}>{request.title[lang]}</a></h3>
              <div className="meta">
                <span>{t('colOffers')}: <b>{counts[index]}</b></span>
                <span>{t('colDue')}: {formatDate(lang, request.offersDueAt, true)}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
