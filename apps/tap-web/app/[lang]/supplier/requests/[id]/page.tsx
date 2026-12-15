import type { Lang } from '@/lib/data.ts';
import { findRequest, langs, requests } from '@/lib/data.ts';
import { href, translator } from '@/lib/i18n.ts';
import { RequestFacts } from '@/components/RequestFacts.tsx';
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
      <p><a href={href(lang, 'supplier')}>← {t('supplierTitle')}</a></p>
      <p className="muted small" style={{ margin: 0 }}>{request.publicNo}</p>
      <h1>{request.title[lang]}</h1>
      <div className="grid-2">
        <div><RequestFacts lang={lang} request={request} forSupplier /></div>
        <div><OfferForm lang={lang} requestId={request.id} /></div>
      </div>
    </>
  );
}
