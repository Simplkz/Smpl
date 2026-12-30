import type { Lang } from '@/lib/data.ts';
import { faq, guides } from '@/lib/content.ts';
import { translator } from '@/lib/i18n.ts';
import { GuideCard } from '@/components/GuideCard.tsx';

export default async function Guides({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  const t = translator(lang);
  return (
    <>
      <div className="section-head">
        <h1>{t('guidesTitle')}</h1>
        <p className="lead">{t('guidesLead')}</p>
      </div>
      <ul className="value-grid">
        {guides.map((guide) => <GuideCard key={guide.slug} lang={lang} guide={guide} />)}
      </ul>
      <section className="section" id="faq" aria-labelledby="faq-title">
        <h2 id="faq-title">{t('faqTitle')}</h2>
        <div className="faq">
          {faq.map((item) => (
            <details key={item.id}>
              <summary>{item.q[lang]}</summary>
              <p>{item.a[lang]}</p>
            </details>
          ))}
        </div>
      </section>
    </>
  );
}
