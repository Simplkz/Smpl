import type { Lang } from '@/lib/data.ts';
import { categories, offers, requests } from '@/lib/data.ts';
import { categoryPages, faq, guides } from '@/lib/content.ts';
import { href, translator } from '@/lib/i18n.ts';
import { GuideCard } from '@/components/GuideCard.tsx';

export default async function Home({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  const t = translator(lang);
  // Only totals are public: no request titles, buyers or prices leave the cabinets.
  const activity = [
    [requests.filter((request) => request.status === 'open').length, t('actOpen')],
    [offers.length, t('actOffers')],
    [categories.length, t('actCategories')],
  ] as const;
  const values = [
    [t('valBuyerTitle'), t('valBuyerText')],
    [t('valSupplierTitle'), t('valSupplierText')],
    [t('valCompareTitle'), t('valCompareText')],
  ] as const;
  return (
    <>
      <div className="hero-grid">
        <section className="hero" aria-labelledby="home-title">
          <p className="eyebrow">{t('eyebrow')}</p>
          <h1 id="home-title">{t('homeTitle')}</h1>
          <p className="lead">{t('homeLead')}</p>
          <p className="note">{t('homeNote')}</p>
          <div className="actions">
            <a className="btn btn-primary" href={href(lang, 'buyer/new')}>{t('ctaBuyer')}</a>
            <a className="btn btn-secondary" href={href(lang, 'supplier')}>{t('ctaSupplier')}</a>
          </div>
        </section>
        <aside className="card free-box" aria-labelledby="free-title">
          <h2 id="free-title">{t('freeTitle')}</h2>
          <p>{t('freeText')}</p>
          <a className="btn btn-primary" href={href(lang, 'supplier')}>{t('freeCta')}</a>
        </aside>
      </div>

      <section className="section" aria-labelledby="activity-title">
        <h2 id="activity-title">{t('activityTitle')}</h2>
        <div className="stats">
          {activity.map(([value, label]) => <div className="stat" key={label}><b>{value}</b>{label}</div>)}
        </div>
        <p className="muted small">{t('activityNote')}</p>
      </section>

      <section className="section">
        <ul className="value-grid">
          {values.map(([title, text]) => <li key={title}><h3>{title}</h3><p>{text}</p></li>)}
        </ul>
      </section>

      <section className="section" aria-labelledby="how">
        <h2 id="how">{t('howTitle')}</h2>
        <ol className="steps">
          <li>{t('step1')}</li>
          <li>{t('step2')}</li>
          <li>{t('step3')}</li>
        </ol>
        <p className="muted">{t('notPlatform')}</p>
      </section>

      <section className="section" aria-labelledby="categories-title">
        <h2 id="categories-title">{t('categoriesTitle')}</h2>
        <ul className="value-grid">
          {categoryPages.map((page) => (
            <li key={page.code}>
              <h3><a href={href(lang, `categories/${page.code}`)}>{categories.find((c) => c.code === page.code)?.name[lang]}</a></h3>
              <p>{page.intro[lang]}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className="section" aria-labelledby="faq">
        <h2 id="faq">{t('faqTitle')}</h2>
        <div className="faq">
          {faq.map((item) => (
            <details key={item.id}>
              <summary>{item.q[lang]}</summary>
              <p>{item.a[lang]}</p>
            </details>
          ))}
        </div>
      </section>

      <section className="section" aria-labelledby="guides-title">
        <div className="page-head">
          <div>
            <h2 id="guides-title">{t('guidesTitle')}</h2>
            <p className="muted" style={{ margin: 0 }}>{t('guidesLead')}</p>
          </div>
          <a href={href(lang, 'guides')}>{t('guidesAll')} →</a>
        </div>
        <ul className="value-grid">
          {guides.map((guide) => <GuideCard key={guide.slug} lang={lang} guide={guide} />)}
        </ul>
      </section>
    </>
  );
}
