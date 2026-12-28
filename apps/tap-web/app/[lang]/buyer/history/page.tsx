import type { Lang } from '@/lib/data.ts';
import { translator } from '@/lib/i18n.ts';
import { PrepTabs } from '@/components/PrepTabs.tsx';
import { PurchaseHistory } from '@/components/PurchaseHistory.tsx';

export default async function HistoryPage({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  const t = translator(lang);
  return (
    <>
      <PrepTabs lang={lang} />
      <div className="page-head"><div><h1>{t('navHistory')}</h1><p className="muted">{t('rhLead')}</p></div></div>
      <PurchaseHistory lang={lang} />
    </>
  );
}
