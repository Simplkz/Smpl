import type { Lang } from '@/lib/data.ts';
import { findRequest, langs, requests } from '@/lib/data.ts';
import { href, translator } from '@/lib/i18n.ts';
import { StatusBadge } from '@/components/Badges.tsx';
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
      <p><a href={href(lang, 'buyer')}>{t('requestBack')}</a></p>
      <div className="page-head">
        <div>
          <p className="muted small" style={{ margin: 0 }}>{request.publicNo}</p>
          <h1>{request.title[lang]}</h1>
        </div>
        <StatusBadge lang={lang} status={request.status} />
      </div>
      <div className="grid-2">
        <div><RequestFacts lang={lang} request={request} forSupplier={false} /></div>
        <div><OffersPanel lang={lang} requestId={request.id} /></div>
      </div>
    </>
  );
}
