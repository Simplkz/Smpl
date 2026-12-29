import { units, type Lang } from '@/lib/data.ts';
import { priceRange, researchModels, researchPrices, researchSpec } from '@/lib/research.ts';
import { listItems } from '@/lib/preparation.ts';
import { formatDate, formatMoney, formatQty, href, translator } from '@/lib/i18n.ts';
import { PointTable } from '@/components/PointTable.tsx';
import { MARKET, StageTrack } from '@/components/RequestTrack.tsx';

export function Research({ lang }: { lang: Lang }) {
  const t = translator(lang);
  const range = priceRange(researchPrices.map((x) => x.priceMinor));
  return (
    <>
      <section className="card track-card" aria-label={t('trackTitle')}><StageTrack lang={lang} at={MARKET} /></section>
      <section className="card" aria-labelledby="rq-how">
        <h2 id="rq-how">{t('rqHow')}</h2>
        <blockquote className="phrase">{t('rqPhrase')}</blockquote>
        <p className="small muted">{t('rqRead')}</p>
        <dl className="read">
          <div><dt>{t('rqGoods')}</dt><dd>{listItems[0]!.name[lang]}</dd></div>
          <div><dt>{t('fQty')}</dt><dd>{formatQty(lang, listItems[0]!.qty)} {units.find((x) => x.code === listItems[0]!.unit)?.name[lang]}</dd></div>
          <div><dt>{t('rqWhere')}</dt><dd>{t('rqCity')}</dd></div>
          <div><dt>{t('rqMissing')}</dt><dd>{t('rqMissingWhat')}</dd></div>
        </dl>
      </section>
      <section className="card todo" aria-labelledby="rg-card">
        <div><h2 id="rg-card">{t('rgCard')}</h2><p>{t('rgCardText', { n: listItems.length })}</p></div>
        <a className="btn btn-secondary" href={href(lang, 'buyer/research/list')}>{t('rgOpen')}</a>
      </section>
      <section className="card" aria-labelledby="rs-range">
        <h2 id="rs-range">{t('rqExampleH')}</h2>
        <p>{t('prepItem')}</p>
        <p className="small muted">{t('rsExample')}</p>
        <ul className="stats tiles">
          <li className="stat"><b>{range.count}</b>{t('rsCount')}</li>
          <li className="stat"><b>{formatMoney(lang, range.minMinor)} - {formatMoney(lang, range.maxMinor)}</b>{t('rsRange')}</li>
          {range.medianMinor !== null && <li className="stat"><b>{formatMoney(lang, range.medianMinor)}</b>{t('rsMedian')}</li>}
        </ul>
        <div className="table-wrap" role="region" aria-label={t('rsPrices')} tabIndex={0}>
          <table className="fit">
            <thead><tr><th scope="col">{t('rsSource')}</th><th scope="col">{t('rsDate')}</th><th scope="col" className="num">{t('rsPrice')}</th></tr></thead>
            <tbody>{researchPrices.map((x) => <tr key={x.source.en}><td>{x.source[lang]}</td><td>{formatDate(lang, x.date)}</td><td className="num">{formatMoney(lang, x.priceMinor)}</td></tr>)}</tbody>
          </table>
        </div>
        <p className="small muted">{t('rsLimits')}</p>
      </section>
      <section className="card" aria-labelledby="rs-eq">
        <h2 id="rs-eq">{t('eqTitle')}</h2>
        <p className="small muted">{t('rsEqNotice')}</p>
        <PointTable lang={lang} models={researchModels} rows={researchSpec} />
      </section>
      <section className="card" aria-labelledby="rs-next">
        <h2 id="rs-next">{t('rsNext')}</h2>
        <p>{t('prepNote')}</p>
        <div className="actions"><a className="btn btn-primary" href={href(lang, 'buyer/new')}>{t('rsCarry')}</a></div>
      </section>
    </>
  );
}
