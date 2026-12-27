import type { Lang } from '@/lib/data.ts';
import { priceRange, researchModels, researchPrices, researchSpec } from '@/lib/research.ts';
import { formatDate, formatMoney, href, translator } from '@/lib/i18n.ts';
import { PointTable } from '@/components/PointTable.tsx';

export function Research({ lang }: { lang: Lang }) {
  const t = translator(lang);
  const range = priceRange(researchPrices.map((x) => x.priceMinor));
  return (
    <>
      <section className="card" aria-labelledby="rs-range">
        <h2 id="rs-range">{t('prepItem')}</h2>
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
