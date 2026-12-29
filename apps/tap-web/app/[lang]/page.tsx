import type { Lang } from '@/lib/data.ts';
import { requests } from '@/lib/data.ts';
import { priceRange, researchPrices } from '@/lib/research.ts';
import { faq, guides } from '@/lib/content.ts';
import { catalog, catalogItemCount } from '@/lib/catalog.ts';
import { formatMoney, createHref, href, translator } from '@/lib/i18n.ts';
import { FlowBanner } from '@/components/FlowBanner.tsx';
import { GuideCard } from '@/components/GuideCard.tsx';
import { Icon, type IconName } from '@/components/Icons.tsx';

export default async function Home({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  const t = translator(lang);
  const [first, marked] = t('homeTitle').split('\n');
  const range = priceRange(researchPrices.map((x) => x.priceMinor));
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
  // Home catalogue block: the sections with the most open requests first, catalogue order otherwise; counts only.
  const openIn = new Map<string, number>();
  for (const request of requests) if (request.status === 'open') openIn.set(request.category, (openIn.get(request.category) ?? 0) + 1);
  const popular = catalog
    .map((section, index) => ({ section, index, open: section.items.reduce((sum, item) => sum + (openIn.get(item.code) ?? 0), 0) }))
    .sort((a, b) => b.open - a.open || a.index - b.index)
    .slice(0, 7);
  return (
    <>
      <div className="band band-hero">
        <section className="hero-copy" aria-labelledby="home-title">
          <h1 id="home-title">{first}{marked && <> <span className="hero-mark">{marked}</span></>}</h1>
          <p className="lead">{t('homeLead')}</p>
        </section>
        {/* Two ways in, as on the site (TAP-107): ask suppliers, or prepare a purchase first. */}
        <div className="entries">
          <article className="entry entry-find">
            <h2>{t('entryFind')}</h2>
            <p>{t('entryFindText')}</p>
            <a className="btn btn-primary btn-lg" href={createHref(lang)}>{t('ctaBuyer')}</a>
          </article>
          <article className="entry">
            <h2>{t('entryPrep')}</h2>
            <p>{t('entryPrepText')}</p>
            <a className="btn btn-secondary btn-lg" href={href(lang, 'login') + '?role=buyer'}>{t('entryPrepGo')}</a>
          </article>
        </div>
        <p className="entry-sell">{t('entrySellAsk')} <a href={href(lang, 'supplier')}>{t('entrySell')}</a></p>
        <FlowBanner lang={lang} />
      </div>

      <section className="section reveal" aria-labelledby="values-title">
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
        <section className="reveal" aria-labelledby="how">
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

      <section className="section reveal" id="prepare" aria-labelledby="prep-title">
        <div className="section-head">
          <h2 id="prep-title">{t('prepTitle')}</h2>
          <p>{t('prepLead')}</p>
        </div>
        <div className="prep">
          <ol className="prep-steps">
            {([['prep1', 'prep1t'], ['prep2', 'prep2t'], ['prep3', 'prep3t']] as const).map(([title, text]) => <li key={title}><h3>{t(title)}</h3><p>{t(text)}</p></li>)}
          </ol>
          <div className="sample">
            <p className="small muted">{t('rsExample')}</p>
            <h3>{t('prepItem')}</h3>
            <p className="sample-prices">{researchPrices.map((x) => formatMoney(lang, x.priceMinor)).join(' · ')}</p>
            <dl>
              <div><dt>{t('rsCount')}</dt><dd>{range.count}</dd></div>
              <div><dt>{t('rsRange')}</dt><dd>{formatMoney(lang, range.minMinor)} - {formatMoney(lang, range.maxMinor)}</dd></div>
              {range.medianMinor !== null && <div><dt>{t('rsMedian')}</dt><dd>{formatMoney(lang, range.medianMinor)}</dd></div>}
            </dl>
          </div>
        </div>
        <p className="note">{t('prepNote')}</p>
      </section>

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
