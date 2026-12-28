import type { Lang } from '@/lib/data.ts';
import { href, translator } from '@/lib/i18n.ts';
import { listTitle } from '@/lib/preparation.ts';
import { PrepTabs } from '@/components/PrepTabs.tsx';
import { ResearchList } from '@/components/ResearchList.tsx';

export default async function ResearchListPage({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  const t = translator(lang);
  return (
    <>
      <PrepTabs lang={lang} />
      <a className="crumb" href={href(lang, 'buyer/research')}>{t('rgBack')}</a>
      <div className="page-head"><div><h1>{listTitle[lang]}</h1><p className="muted">{t('rgLead')}</p></div></div>
      <ResearchList lang={lang} />
    </>
  );
}
