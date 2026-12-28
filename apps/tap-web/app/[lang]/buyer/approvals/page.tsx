import type { Lang } from '@/lib/data.ts';
import { translator } from '@/lib/i18n.ts';
import { PrepTabs } from '@/components/PrepTabs.tsx';
import { Approvals } from '@/components/Approvals.tsx';

export default async function ApprovalsPage({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  const t = translator(lang);
  return (
    <>
      <PrepTabs lang={lang} />
      <div className="page-head"><div><h1>{t('navApprovals')}</h1><p className="muted">{t('apLead')}</p></div></div>
      <Approvals lang={lang} />
    </>
  );
}
