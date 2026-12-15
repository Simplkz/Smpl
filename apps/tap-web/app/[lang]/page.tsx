import type { Lang } from '@/lib/data.ts';
import { categories, offers, requests } from '@/lib/data.ts';
import { categoryPages, faq, guides } from '@/lib/content.ts';
import { href, translator } from '@/lib/i18n.ts';
import { GuideCard } from '@/components/GuideCard.tsx';
import { categoryIcon, Icon, type IconName } from '@/components/Icons.tsx';

export default async function Home({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  const t = translator(lang);
  // Only totals are public: no request titles, buyers or prices leave the cabinets.
  const activity: ReadonlyArray<readonly [number, string, IconName]> = [
    [requests.filter((request) => request.status === 'open').length, t('actOpen'), 'file'],
    [offers.length, t('actOffers'), 'inbox'],
    [categories.length, t('actCategories'), 'grid'],
  ];
  const values: ReadonlyArray<readonly [string, string, IconName]> = [
    [t('valBuyerTitle'), t('valBuyerText'), 'search'],
    [t('valSupplierTitle'), t('valSupplierText'), 'inbox'],
    [t('valCompareTitle'), t('valCompareText'), 'scale'],
  ];
  return (
    <>
      <div className="band band-hero">
        <div className="hero-grid">
          <section aria-labelledby="home-title">
            <p className="eyebrow">{t('eyebrow')}</p>
            <h1 id="home-title">{t('homeTitle')}</h1>
            <p className="lead">{t('homeLead')}</p>
            <div className="actions">
              <a className="btn btn-primary btn-lg" href={href(lang, 'buyer/new')}>{t('ctaBuyer')} <Icon name="arrow" /></a>
              <a className="btn btn-secondary btn-lg" href={href(lang, 'supplier')}>{t('ctaSupplier')}</a>
            </div>
            <p className="note" style={{ marginTop: 20 }}><Icon name="info" />{t('homeNote')}</p>
          </section>
          <aside className="free-box" aria-labelledby="free-title">
            <div className="price" aria-hidden="true">0 ₸</div>
            <h2 id="free-title">{t('freeTitle')}</h2>
            <ul className="checks">
              {[t('freeCheck1'), t('freeCheck2'), t('freeCheck3')].map((text) => (
                <li key={text}><Icon name="check" />{text}</li>
              ))}
            </ul>
            <p className="muted small">{t('freeText')}</p>
            <a className="btn btn-primary" href={href(lang, 'supplier')} style={{ width: '100%' }}>{t('freeCta')}</a>
          </aside>
        </div>
      </div>

      <section className="section" aria-labelledby="activity-title">
        <div className="section-row">
          <h2 id="activity-title">{t('activityTitle')}</h2>
          <p className="small">{t('activityNote')}</p>
        </div>
        <div className="activity">
          {activity.map(([value, label, icon]) => (
            <div className="stat" key={label}>
              <span className="stat-icon"><Icon name={icon} /></span>
              <span><b>{value}</b>{label}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="section" aria-labelledby="values-title">
        <div className="section-head">
          <h2 id="values-title">{t('valuesTitle')}</h2>
          <p>{t('valuesLead')}</p>
        </div>
        <ul className="value-grid">
          {values.map(([title, text, icon]) => (
            <li key={title}>
              <span className="stat-icon"><Icon name={icon} /></span>
              <h3>{title}</h3>
              <p>{text}</p>
            </li>
          ))}
        </ul>
      </section>

      <div className="band band-white section">
        <section aria-labelledby="how">
          <div className="section-head">
            <h2 id="how">{t('howTitle')}</h2>
            <p>{t('howLead')}</p>
          </div>
          <ol className="steps">
            <li>{t('step1')}</li>
            <li>{t('step2')}</li>
            <li>{t('step3')}</li>
          </ol>
          <p className="callout"><Icon name="shield" />{t('notPlatform')}</p>
        </section>
      </div>

      <section className="section" aria-labelledby="categories-title">
        <div className="section-head">
          <h2 id="categories-title">{t('categoriesTitle')}</h2>
        </div>
        <ul className="value-grid">
          {categoryPages.map((page) => (
            <li key={page.code} className="card-link">
              <span className="stat-icon"><Icon name={categoryIcon[page.code] ?? 'tag'} /></span>
              <h3><a href={href(lang, `categories/${page.code}`)}>{categories.find((c) => c.code === page.code)?.name[lang]}</a></h3>
              <p>{page.intro[lang]}</p>
              <span className="more" aria-hidden="true">{t('guideRead')} <Icon name="arrow" /></span>
            </li>
          ))}
        </ul>
      </section>

      <section className="section" aria-labelledby="faq">
        <div className="section-head">
          <h2 id="faq">{t('faqTitle')}</h2>
          <p>{t('faqLead')}</p>
        </div>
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
        <div className="section-row">
          <div>
            <h2 id="guides-title">{t('guidesTitle')}</h2>
            <p>{t('guidesLead')}</p>
          </div>
          <a className="link-arrow" href={href(lang, 'guides')}>{t('guidesAll')} <Icon name="arrow" /></a>
        </div>
        <ul className="value-grid">
          {guides.map((guide) => <GuideCard key={guide.slug} lang={lang} guide={guide} />)}
        </ul>
      </section>

      <section className="section cta-band" aria-labelledby="cta-title">
        <div>
          <h2 id="cta-title">{t('ctaTitle')}</h2>
          <p>{t('ctaText')}</p>
        </div>
        <div className="actions">
          <a className="btn btn-primary btn-lg" href={href(lang, 'buyer/new')}>{t('ctaBuyer')}</a>
          <a className="btn btn-secondary btn-lg" href={href(lang, 'supplier')}>{t('ctaSupplier')}</a>
        </div>
      </section>
    </>
  );
}
