import type { Lang } from '@/lib/data.ts';
import { offers, requests } from '@/lib/data.ts';
import { faq, guides } from '@/lib/content.ts';
import { catalog, catalogItemCount } from '@/lib/catalog.ts';
import { formatMoney, createHref, href, translator } from '@/lib/i18n.ts';
import { GuideCard } from '@/components/GuideCard.tsx';
import { Icon, type IconName } from '@/components/Icons.tsx';

export default async function Home({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  const t = translator(lang);
  // Only totals are public: no request titles, buyers or prices leave the cabinets.
  const activity: ReadonlyArray<readonly [number, string, IconName]> = [
    [requests.filter((request) => request.status === 'open').length, t('actOpen'), 'file'],
    [offers.length, t('actOffers'), 'inbox'],
    [catalog.length, t('actCategories'), 'grid'],
  ];
  const values: ReadonlyArray<readonly [string, string, IconName]> = [
    [t('valBuyerTitle'), t('valBuyerText'), 'search'],
    [t('valSupplierTitle'), t('valSupplierText'), 'inbox'],
    [t('valCompareTitle'), t('valCompareText'), 'scale'],
  ];
  // Name, price, points; then whom it suits and the terms under "Details" (TAP-080).
  const prices: ReadonlyArray<readonly [string, string, readonly string[], string, readonly string[]]> = [
    [t('priceFree'), '0 ₸', [t('priceFreeText'), t('priceFreeText2')], t('priceFreeFor'), [t('priceFreeC'), t('priceFreeD')]],
    [t('priceMonth'), t('priceMonthSum'), [t('priceMonthText'), t('priceAny')], t('priceMonthFor'), [t('priceMonthPay'), t('priceOnce'), t('priceKeep')]],
    [t('priceYear'), t('priceYearSum'), [t('priceYearText'), t('priceAny')], t('priceYearFor'), [t('priceYearPay'), t('priceYearLess'), t('priceOnce'), t('priceKeep')]],
  ];
  // The title has two parts around the dash; the second one is in the action colour.
  const [titleLead, ...titleRest] = t('homeTitle').split(' - ');
  // Home catalogue block: the sections with the most open requests first, catalogue order otherwise; counts only.
  const openIn = new Map<string, number>();
  for (const request of requests) if (request.status === 'open') openIn.set(request.category, (openIn.get(request.category) ?? 0) + 1);
  const popular = catalog
    .map((section, index) => ({ section, index, open: section.items.reduce((sum, item) => sum + (openIn.get(item.code) ?? 0), 0) }))
    .sort((a, b) => b.open - a.open || a.index - b.index)
    .slice(0, 7);
  // Illustration only (TAP-036): one request fans out to three suppliers whose quotes line up for comparison.
  // Invented round figures, no company names; not demo data.
  const sample: ReadonlyArray<readonly [string, number, number, string, boolean]> = [
    ['A', 41_200_000, 3, t('heroStock'), false],
    ['B', 39_850_000, 5, t('heroBest'), true],
    ['C', 45_500_000, 1, t('heroFast'), false],
  ];
  return (
    <>
      <div className="band band-hero">
        <div className="hero-grid">
          <section className="hero-copy" aria-labelledby="home-title">
            <p className="eyebrow">{t('eyebrow')}</p>
            <h1 id="home-title">{titleLead}{titleRest.length > 0 && <>{'\u00a0- '}<span className="grad-text">{titleRest.join(' - ')}</span></>}</h1>
            <p className="lead">{t('homeLead')}</p>
            <div className="actions">
              <a className="btn btn-primary btn-lg" href={createHref(lang)}>{t('ctaBuyer')} <Icon name="arrow" /></a>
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
          {/* Decorative: the same story is told by the heading and the lead, so screen readers skip it. */}
          <div className="hero-visual hv" aria-hidden="true">
            <div className="hv-request">
              <span className="hv-label"><Icon name="file" />{t('heroReq')} · OM-0142</span>
              <b className="hv-item">{t('heroReqItem')}</b>
              <span className="hv-meta"><Icon name="inbox" />{t('heroReqMeta')}</span>
            </div>
            <svg className="hv-fan" viewBox="0 0 300 44" preserveAspectRatio="none" focusable="false">
              <path d="M150 0V18M50 44V26Q50 18 58 18H242Q250 18 250 26V44M150 18V44" fill="none" stroke="currentColor" strokeWidth="2"
                vectorEffect="non-scaling-stroke" strokeLinecap="round" />
            </svg>
            <ol className="hv-offers">
              {sample.map(([letter, price, days, tag, best]) => (
                <li key={letter} className={best ? 'hv-offer is-best' : 'hv-offer'}>
                  {best && <span className="hv-check"><Icon name="check" /></span>}
                  <span className="hv-who"><span className="hv-avatar">{letter}</span>{t('heroSupplier', { x: letter })}</span>
                  <b className="hv-price">{formatMoney(lang, price)}</b>
                  <span className="hv-days"><Icon name="truck" />{t('heroDays', { n: days })}</span>
                  <span className="hv-tag">{tag}</span>
                  {best && <span className="hv-pick">{t('heroPick')}</span>}
                </li>
              ))}
            </ol>
            <ul className="hv-foot">
              <li><Icon name="phone" />{t('heroCalls')}</li>
              <li><Icon name="percent" />{t('heroChipFree')}</li>
              <li><Icon name="lock" />{t('heroChipConsent')}</li>
            </ul>
          </div>
        </div>
      </div>


      <section className="section reveal" aria-labelledby="values-title">
        <div className="section-head">
          <p className="kicker">01 · Klick</p>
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

      <section className="section reveal" id="prices" aria-labelledby="price-title">
        <div className="section-head">
          <h2 id="price-title">{t('priceTitle')}</h2>
          <p>{t('priceLead')}</p>
        </div>
        <ul className="value-grid price-grid">
          {prices.map(([title, sum, lines, fit, facts], i) => (
            <li key={title}>
              <h3>{title}</h3>
              <p className="sum">{sum}</p>
              <div>{lines.map((line) => <p key={line}>{line}</p>)}</div>
              <a className={i === 2 ? 'btn btn-primary' : 'btn btn-secondary'} href={href(lang, 'login')}>{t('priceChoose')}<span className="sr-only"> {title}</span></a>
              <details>
                <summary>{t('priceMore')}<span className="sr-only"> {title}</span></summary>
                <p>{fit}</p>
                <ul>{facts.map((fact) => <li key={fact}>{fact}</li>)}</ul>
              </details>
            </li>
          ))}
        </ul>
        <p className="note">{t('priceCard')}</p>
      </section>

      <section className="section reveal" aria-labelledby="categories-title">
        <div className="section-head">
          <p className="kicker">03 · Catalog</p>
          <h2 id="categories-title">{t('catalogTitle')}</h2>
          <p>{t('catalogHomeLead')}</p>
        </div>
        {/* Compact (TAP-036): the seven sections with the most open requests, then a tile to all sections. */}
        <h3 className="chip-group-title"><Icon name="sparkle" />{t('catPopular')}</h3>
        <ul className="home-sections">
          {popular.map(({ section, open }) => (
            <li key={section.code}>
              <a href={href(lang, 'catalog') + '#' + section.code}>
                <span className="cat-ico"><Icon name={section.icon as IconName} /></span>
                <span className="hs-name">{section.name[lang]}{section.kind === 'services' && <span className="kind-tag">{t('tagService')}</span>}</span>
                <span className="hs-meta">{t('catSectionStats', { items: section.items.length, open })}</span>
              </a>
            </li>
          ))}
          <li>
            <a className="hs-all" href={href(lang, 'catalog')}>
              <span className="cat-ico"><Icon name="grid" /></span>
              <span className="hs-name">{t('catAllTile')}</span>
              <span className="hs-meta">{t('catalogStats', { sections: catalog.length, items: catalogItemCount })}</span>
              <Icon name="arrow" className="icon hs-go" />
            </a>
          </li>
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
          <a className="btn btn-primary btn-lg" href={createHref(lang)}>{t('ctaBuyer')} <Icon name="arrow" /></a>
          <a className="btn btn-secondary btn-lg" href={href(lang, 'supplier')}>{t('ctaSupplier')}</a>
        </div>
      </section>
    </>
  );
}
