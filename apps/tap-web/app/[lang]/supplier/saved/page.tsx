import type { Lang } from '@/lib/data.ts';
import { translator } from '@/lib/i18n.ts';
import { FeedTabs } from '@/components/FeedTabs.tsx';
import { SavedList } from '@/components/SavedList.tsx';

export default async function Saved({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  const t = translator(lang);
  return (
    <>
      <div className="page-head"><div><h1>{t('savedTitle')}</h1><p className="muted">{t('savedLead')}</p></div></div>
      <FeedTabs lang={lang} now="saved" />
      <SavedList lang={lang} />
    </>
  );
}
