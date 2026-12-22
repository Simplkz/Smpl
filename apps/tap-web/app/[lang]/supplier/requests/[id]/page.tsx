import type { Lang } from '@/lib/data.ts';
import { findRequest, langs, requests } from '@/lib/data.ts';
import { href, translator } from '@/lib/i18n.ts';
import { RequestFacts } from '@/components/RequestFacts.tsx';
import { DueBadge } from '@/components/DueBadge.tsx';
import { SaveButton } from '@/components/SaveButton.tsx';
import { OfferForm } from '@/components/OfferForm.tsx';

export const dynamicParams = false;
export function generateStaticParams() {
  return langs.flatMap((lang) => requests.filter((request) => request.status === 'open').map((request) => ({ lang, id: request.id })));
}

export default async function SupplierRequest({ params }: { params: Promise<{ lang: Lang; id: string }> }) {
  const { lang, id } = await params;
  const t = translator(lang);
  const request = findRequest(id);
  if (!request) return <p>{t('notFound')}</p>;
  return (
    <>
      <a className="crumb" href={href(lang, 'supplier')}>← {t('supplierTitle')}</a>
      <div className="page-head">
        <div>
          <p className="kicker">{request.publicNo}</p>
          <h1>{request.title[lang]}</h1>
          <DueBadge lang={lang} due={request.offersDueAt} />
        </div>
        <SaveButton lang={lang} id={request.id} publicNo={request.publicNo} />
      </div>
      <div className="grid-2">
        <div><RequestFacts lang={lang} request={request} forSupplier /></div>
        <div><OfferForm lang={lang} requestId={request.id} /></div>
      </div>
    </>
  );
}
