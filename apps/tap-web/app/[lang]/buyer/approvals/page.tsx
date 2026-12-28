import type { Lang } from '@/lib/data.ts';
import { href, translator } from '@/lib/i18n.ts';
import { Approvals } from '@/components/Approvals.tsx';

export default async function ApprovalsPage({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  const t = translator(lang);
  return (
    <>
      <a className="crumb" href={href(lang, 'buyer')}>{t('requestBack')}</a>
      <div className="page-head"><div><h1>{t('navApprovals')}</h1><p className="muted">{t('apLead')}</p></div></div>
      <Approvals lang={lang} />
    </>
  );
}
