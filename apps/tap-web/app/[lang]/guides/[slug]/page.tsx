import type { Lang } from '@/lib/data.ts';
import { langs } from '@/lib/data.ts';
import { findGuide, guides } from '@/lib/content.ts';
import { createHref, href, translator } from '@/lib/i18n.ts';

export const dynamicParams = false;
export function generateStaticParams() {
  return langs.flatMap((lang) => guides.map((guide) => ({ lang, slug: guide.slug })));
}

export default async function GuidePage({ params }: { params: Promise<{ lang: Lang; slug: string }> }) {
  const { lang, slug } = await params;
  const t = translator(lang);
  const guide = findGuide(slug);
  if (!guide) return <p>{t('notFound')}</p>;
  const cta = guide.audience === 'buyer' ? [createHref(lang), t('ctaBuyer')] : [href(lang, 'supplier'), t('ctaSupplier')];
  return (
    <article className="article">
      <a className="crumb" href={href(lang, 'guides')}>{t('guidesBack')}</a>
      <p className="eyebrow plain">{guide.audience === 'buyer' ? t('guideForBuyer') : t('guideForSupplier')}</p>
      <h1>{guide.title[lang]}</h1>
      <p className="lead">{guide.summary[lang]}</p>
      {guide.sections.map((section) => (
        <section key={section.heading.ru} className="card" style={{ marginTop: 16 }}>
          <h2>{section.heading[lang]}</h2>
          <p>{section.body[lang]}</p>
        </section>
      ))}
      <p className="actions"><a className="btn btn-primary btn-lg" href={cta[0]}>{cta[1]}</a></p>
    </article>
  );
}
