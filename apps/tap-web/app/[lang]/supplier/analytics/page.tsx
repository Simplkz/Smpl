import type { Lang } from '@/lib/data.ts';
import { translator } from '@/lib/i18n.ts';
import { Analytics } from '@/components/Analytics.tsx';

export default async function AnalyticsPage({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  const t = translator(lang);
  return (
    <>
      <div className="page-head"><div><h1>{t('anTitle')}</h1><p className="muted">{t('anLead')}</p></div></div>
      <Analytics lang={lang} role="supplier" />
    </>
  );
}
