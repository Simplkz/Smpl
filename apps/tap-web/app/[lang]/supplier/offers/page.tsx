import { offerTotals } from '@/lib/compare.ts';
import type { Lang } from '@/lib/data.ts';
import { demoSupplierOfferIds, findRequest, offers } from '@/lib/data.ts';
import { formatDate, formatMoney, href, translator } from '@/lib/i18n.ts';
import { FeedTabs } from '@/components/FeedTabs.tsx';

export default async function MyOffers({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  const t = translator(lang);
  const mine = offers.filter((offer) => demoSupplierOfferIds.includes(offer.id));
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('myOffersTitle')}</h1>
          <p className="muted">{t('myOffersNote')}</p>
        </div>
      </div>
      <FeedTabs lang={lang} now="offers" />
      <ul className="list">
        {mine.map((offer) => {
          const request = findRequest(offer.requestId);
          const totals = offerTotals(offer.version);
          return (
            <li key={offer.id}>
              <div className="row">
                <span className="muted small">{request?.publicNo} · {t('version')} {offer.versionNo}</span>
                <span className="badge badge-ok">{t('myOfferSent')}</span>
              </div>
              <h3><a href={href(lang, `supplier/requests/${offer.requestId}`)}>{request?.title[lang]}</a></h3>
              <div className="meta">
                <span>{t('colSent')}: {formatDate(lang, offer.submittedAt, true)}</span>
                <span>{t('colPayable')}: {totals.payableMinor === null ? '-' : formatMoney(lang, totals.payableMinor)}</span>
                <span>{t('validUntil')} {formatDate(lang, offer.validUntil)}</span>
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}
