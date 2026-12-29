import type { Lang } from '@/lib/data.ts';
import { translator } from '@/lib/i18n.ts';
import { SavedList } from '@/components/SavedList.tsx';

export default async function Saved({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  const t = translator(lang);
  return (
    <>
      <div className="page-head"><div><h1>{t('savedTitle')}</h1><p className="muted">{t('savedLead')}</p></div></div>
      <SavedList lang={lang} />
    </>
  );
}
