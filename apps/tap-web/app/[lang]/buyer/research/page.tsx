import type { Lang } from '@/lib/data.ts';
import { translator } from '@/lib/i18n.ts';
import { PrepTabs } from '@/components/PrepTabs.tsx';
import { Research } from '@/components/Research.tsx';

export default async function ResearchPage({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  const t = translator(lang);
  return (
    <>
      <PrepTabs lang={lang} />
      <div className="page-head"><div><h1>{t('rsTitle')}</h1><p className="muted">{t('rsLead')}</p></div></div>
      <Research lang={lang} />
    </>
  );
}
