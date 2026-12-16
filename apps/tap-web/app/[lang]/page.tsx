import type { CSSProperties } from 'react';
import type { Lang } from '@/lib/data.ts';
import { categories, offers, requests } from '@/lib/data.ts';
import { categoryPages, faq, guides } from '@/lib/content.ts';
import { href, translator } from '@/lib/i18n.ts';
import { GuideCard } from '@/components/GuideCard.tsx';
import { categoryIcon, Icon, type IconName } from '@/components/Icons.tsx';
import { AppInstall } from '@/components/Pwa.tsx';
import { LogoGlyph } from '@/components/Logo.tsx';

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
            <p className="eyebrow"><Icon name="phone" />{t('appKicker')}</p>
            <h2 id="promo-title">{t('appTitle')}</h2>
            <p>{t('appText')}</p>
            <ul className="promo-points">
              <li><Icon name="phone" />{t('appPoint1')}</li>
              <li><Icon name="download" />{t('appPoint2')}</li>
              <li className="is-beta"><Icon name="percent" />{t('appPoint3')}</li>
            </ul>
            <div className="store-row" id="app-steps">
              <div className="store" data-os="ios"><Icon name="share" /><span><b>{t('appIosTitle')}</b><small>{t('appIosStep')}</small></span></div>
              <div className="store" data-os="android"><Icon name="menu" /><span><b>{t('appAndroidTitle')}</b><small>{t('appAndroidStep')}</small></span></div>
            </div>
            <div className="actions">
              <AppInstall label={t('appCta')} howLabel={t('appHow')} installedLabel={t('appInstalled')} />
              <a className="btn btn-secondary btn-lg" href={href(lang, 'buyer/new')}>{t('ctaBuyer')}</a>
            </div>
          </div>
          {/* Illustration only: two phones with an abstract app screen, no real data. */}
          <div className="promo-art" aria-hidden="true">
            <div className="phone phone-back">
              <div className="phone-screen">
                <span className="punch" />
                <div className="ps-head"><i><LogoGlyph /></i>Offerme</div>
                <div className="ps-card"><b>{t('appScreenNew')}</b><span className="ps-line" /><span className="ps-line short" /></div>
                <div className="ps-card"><span className="ps-line" /><span className="ps-line short" /></div>
                <div className="ps-btn" />
              </div>
            </div>
            <div className="phone phone-front">
              <div className="phone-screen">
                <span className="island" />
                <div className="ps-head"><i>T</i>{t('appScreenTitle')}</div>
                <div className="ps-card">
                  <b>{t('heroCardTitle')}</b>
                  <div className="ps-offer"><span className="ps-av" /><span className="ps-bar" /><span className="ps-tag">{t('heroBest')}</span></div>
                  <div className="ps-offer"><span className="ps-av" /><span className="ps-bar b2" /></div>
                  <div className="ps-offer"><span className="ps-av" /><span className="ps-bar b3" /></div>
                </div>
                <div className="ps-card"><span className="ps-line" /><span className="ps-line short" /></div>
                <div className="ps-btn" />
              </div>
            </div>
            <span className="app-toast"><Icon name="bell" />{t('appScreenNew')}</span>
            <span className="os-chips"><span><Icon name="phone" />iOS</span><span><Icon name="phone" />Android</span></span>
          </div>
        </div>
      </section>

      <section className="section reveal" aria-labelledby="values-title">
        <div className="section-head">
          <p className="kicker">01 · Offerme</p>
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
