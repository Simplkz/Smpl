import type { Lang } from '@/lib/data.ts';
import { offersFor, requests } from '@/lib/data.ts';
import { formatDate, href, translator } from '@/lib/i18n.ts';
import { categoryName, StatusBadge } from '@/components/Badges.tsx';
import { Icon } from '@/components/Icons.tsx';
import { DueBadge } from '@/components/DueBadge.tsx';

export default async function BuyerHome({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  const t = translator(lang);
  const mine = requests.filter((request) => request.mine);
  const counts = mine.map((request) => offersFor(request.id).length);
  return (
    <>
      <div className="page-head">
        <h1>{t('buyerTitle')}</h1>
        <a className="btn btn-primary" href={href(lang, 'buyer/new')}><Icon name="plus" />{t('newRequest')}</a>
      </div>
      {mine.length === 0 ? <p>{t('noRequests')}</p> : (
        <ul className="list" aria-label={t('buyerTitle')}>
          {mine.map((request, index) => (
            <li key={request.id}>
              <div className="row">
                <span className="muted small">{request.publicNo} · {categoryName(lang, request.category)}</span>
                <span className="badges">
                  {request.status === 'open' && <DueBadge lang={lang} due={request.offersDueAt} />}
                  <StatusBadge lang={lang} status={request.status} />
                </span>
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
