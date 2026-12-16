import type { CSSProperties } from 'react';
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
  // The title has two parts around the dash; the second one gets the neon gradient.
  const [titleLead, ...titleRest] = t('homeTitle').split(' — ');
  // Illustration only: three abstract quotes with bars, no amounts or company names.
  const sample: ReadonlyArray<readonly [string, string, string, boolean]> = [
    ['A', '58%', t('heroBest'), true],
    ['B', '76%', t('heroFast'), false],
    ['C', '88%', t('heroStock'), false],
  ];
  return (
    <>
      <div className="band band-hero">
        <div className="hero-grid">
          <section className="hero-copy" aria-labelledby="home-title">
            <p className="eyebrow">{t('eyebrow')}</p>
            <h1 id="home-title">{titleLead}{titleRest.length > 0 && <> — <span className="grad-text">{titleRest.join(' — ')}</span></>}</h1>
            <p className="lead">{t('homeLead')}</p>
            <div className="actions">
              <a className="btn btn-primary btn-lg" href={href(lang, 'buyer/new')}>{t('ctaBuyer')} <Icon name="arrow" /></a>
              <a className="btn btn-secondary btn-lg" href={href(lang, 'supplier')}><Icon name="search" />{t('ctaSupplier')}</a>
            </div>
            <h2 className="visually-hidden">{t('activityTitle')}</h2>
            <ul className="hero-stats" aria-label={t('activityNote')}>
              {activity.map(([value, label, icon]) => (
                <li key={label}><Icon name={icon} /><b>{value}</b>{label}</li>
              ))}
            </ul>
            <p className="note"><Icon name="info" />{t('homeNote')}</p>
          </section>
          <div className="hero-visual" aria-hidden="true">
            <span className="orbit orbit-1" />
            <span className="orbit orbit-2" />
            <div className="compare-card">
              <div className="cc-head"><i /><i /><i /><b>{t('heroCardTitle')}</b></div>
              {sample.map(([letter, width, tag, best]) => (
                <div className={best ? 'cc-row is-best' : 'cc-row'} key={letter}>
                  <span className="cc-avatar">{letter}</span>
                  <span className="cc-bar"><i style={{ '--w': width } as CSSProperties} /></span>
                  <span className="cc-tag">{tag}</span>
                </div>
              ))}
              <div className="cc-foot"><span /><span /></div>
            </div>
            <span className="float-chip chip-1"><Icon name="percent" />{t('heroChipFree')}</span>
            <span className="float-chip chip-2"><Icon name="lock" />{t('heroChipConsent')}</span>
          </div>
        </div>
      </div>

      <section className="section promo reveal" aria-labelledby="promo-title">
        <div className="promo-inner">
          <div className="promo-copy">
            <p className="eyebrow"><Icon name="sparkle" />{t('promoKicker')}</p>
            <h2 id="promo-title">{t('promoTitle')}</h2>
            <p>{t('promoText')}</p>
            <ul className="promo-points">
              <li><Icon name="percent" />{t('freeCheck1')}</li>
              <li><Icon name="layers" />{t('freeCheck2')}</li>
              <li><Icon name="lock" />{t('freeCheck3')}</li>
            </ul>
            <div className="actions">
              <a className="btn btn-primary btn-lg" href={href(lang, 'supplier')}>{t('promoCta')} <Icon name="arrow" /></a>
              <a className="btn btn-secondary btn-lg" href={href(lang, 'guides/answer-requests')}>{t('guideRead')}</a>
            </div>
          </div>
          <div className="promo-art" aria-hidden="true">
            <svg viewBox="0 0 340 260">
              <circle className="net-ring" cx="170" cy="130" r="118" />
              <circle className="net-ring" cx="170" cy="130" r="84" />
              <path className="net-line" d="M40 60 170 130 300 40M30 200 170 130 310 210M170 12 170 130 170 250" />
              <circle className="net-node" cx="40" cy="60" r="5" />
              <circle className="net-node v" cx="300" cy="40" r="5" />
              <circle className="net-node" cx="310" cy="210" r="5" />
              <circle className="net-node v" cx="30" cy="200" r="5" />
              <circle className="net-node" cx="170" cy="12" r="4" />
              <circle className="net-node v" cx="170" cy="250" r="4" />
            </svg>
            <span className="promo-zero">0 ₸<small>{t('promoFree')}</small></span>
          </div>
        </div>
      </section>

      <section className="section reveal" aria-labelledby="values-title">
        <div className="section-head">
          <p className="kicker">01 · TAP B2B</p>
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
        <section className="reveal" aria-labelledby="how">
          <div className="section-head">
            <p className="kicker">02 · RFQ</p>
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

      <section className="section reveal" aria-labelledby="categories-title">
        <div className="section-head">
          <p className="kicker">03 · Aktobe</p>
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

      <section className="section reveal" aria-labelledby="faq">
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

      <section className="section reveal" aria-labelledby="guides-title">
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

      <section className="section cta-band reveal" aria-labelledby="cta-title">
        <div>
          <h2 id="cta-title">{t('ctaTitle')}</h2>
          <p>{t('ctaText')}</p>
        </div>
        <div className="actions">
          <a className="btn btn-primary btn-lg" href={href(lang, 'buyer/new')}>{t('ctaBuyer')} <Icon name="arrow" /></a>
          <a className="btn btn-secondary btn-lg" href={href(lang, 'supplier')}>{t('ctaSupplier')}</a>
        </div>
      </section>
    </>
  );
}
