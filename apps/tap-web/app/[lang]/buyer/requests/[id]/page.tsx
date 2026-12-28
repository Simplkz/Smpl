import type { Lang } from '@/lib/data.ts';
import { findRequest, langs, offersFor, requests } from '@/lib/data.ts';
import { href, translator } from '@/lib/i18n.ts';
import { StatusBadge } from '@/components/Badges.tsx';
import { RequestTrack } from '@/components/RequestTrack.tsx';
import { RequestFacts } from '@/components/RequestFacts.tsx';
import { OffersPanel } from '@/components/OffersPanel.tsx';

export const dynamicParams = false;
export function generateStaticParams() {
  return langs.flatMap((lang) => requests.filter((request) => request.mine).map((request) => ({ lang, id: request.id })));
}

export default async function BuyerRequest({ params }: { params: Promise<{ lang: Lang; id: string }> }) {
  const { lang, id } = await params;
  const t = translator(lang);
  const request = findRequest(id);
  if (!request) return <p>{t('notFound')}</p>;
  return (
    <>
      <a className="crumb" href={href(lang, 'buyer')}>{t('requestBack')}</a>
      <div className="page-head">
        <div>
          <p className="kicker">{request.publicNo}</p>
          <h1>{request.title[lang]}</h1>
        </div>
        <StatusBadge lang={lang} status={request.status} />
      </div>
      <RequestTrack lang={lang} status={request.status} offers={offersFor(request.id).length} />
      {request.status === 'open' && offersFor(request.id).length > 0 && (
        <section className="card todo"><div><p>{t('dcEntry')}</p></div><a className="btn btn-primary" href={href(lang, `buyer/requests/${request.id}/decision`)}>{t('dcGo')}</a></section>
      )}
      <div className="grid-2">
        <div id="offers"><OffersPanel lang={lang} requestId={request.id} /></div>
        <div><RequestFacts lang={lang} request={request} forSupplier={false} /></div>
      </div>
    </>
  );
}
