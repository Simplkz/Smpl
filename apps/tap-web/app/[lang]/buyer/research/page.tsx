import type { Lang } from '@/lib/data.ts';
import { href, translator } from '@/lib/i18n.ts';
import { Research } from '@/components/Research.tsx';

export default async function ResearchPage({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  const t = translator(lang);
  return (
    <>
      <a className="crumb" href={href(lang, 'buyer')}>{t('requestBack')}</a>
      <div className="page-head"><div><h1>{t('rsTitle')}</h1><p className="muted">{t('rsLead')}</p></div></div>
      <Research lang={lang} />
    </>
  );
}
