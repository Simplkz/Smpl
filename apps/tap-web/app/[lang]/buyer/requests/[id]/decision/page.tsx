import type { Lang } from '@/lib/data.ts';
import { findRequest, langs, offersFor, requests } from '@/lib/data.ts';
import { href, translator } from '@/lib/i18n.ts';
import { Decision } from '@/components/Decision.tsx';

export const dynamicParams = false;
export function generateStaticParams() {
  return langs.flatMap((lang) => requests.filter((request) => request.mine && request.status === 'open' && offersFor(request.id).length).map((request) => ({ lang, id: request.id })));
}

export default async function DecisionPage({ params }: { params: Promise<{ lang: Lang; id: string }> }) {
  const { lang, id } = await params;
  const t = translator(lang);
  const request = findRequest(id);
  if (!request) return <p>{t('notFound')}</p>;
  return (
    <>
      <a className="crumb" href={href(lang, `buyer/requests/${id}`)}>← {request.publicNo}</a>
      <div className="page-head"><div><h1>{t('trackChoice')}</h1><p className="muted">{request.title[lang]}</p></div></div>
      <Decision lang={lang} requestId={id} />
    </>
  );
}
