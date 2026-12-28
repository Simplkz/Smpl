import type { Lang } from '@/lib/data.ts';
import { units } from '@/lib/data.ts';
import { formatDate, formatMoney, translator } from '@/lib/i18n.ts';
import { pastFigures, pastGoods } from '@/lib/preparation.ts';

// What the company paid before (TAP-121 on the site). Past prices, never shown as offers of today.
export function PurchaseHistory({ lang }: { lang: Lang }) {
  const t = translator(lang);
  const percent = (x: number) => `${x > 0 ? '+' : ''}${lang === 'en' ? x : String(x).replace('.', ',')}%`;
  const unit = (code: string) => units.find((x) => x.code === code)?.name[lang] ?? code;
  return (
    <>
      <p className="notice notice-info">{t('rhPastOnly')}</p>
      {pastGoods.map((goods) => {
        const figures = pastFigures(goods.purchases);
        return (
          <section key={goods.id} className="card" aria-labelledby={goods.id}>
            <h2 id={goods.id}>{goods.name[lang]}</h2>
            {figures && (
              <ul className="stats tiles pairs">
                <li className="stat"><b>{formatMoney(lang, figures.lastMinor)}</b>{t('rhLast')}</li>
                {figures.changePct !== null && <li className="stat"><b>{percent(figures.changePct)}</b>{t('rhChange')}</li>}
                <li className="stat"><b>{formatMoney(lang, figures.lowestMinor)}</b>{t('rhLowest')}</li>
                <li className="stat"><b>{formatMoney(lang, figures.meanMinor)}</b>{t('rhMean')}</li>
              </ul>
            )}
            <h3>{t('rhAll', { n: goods.purchases.length })}</h3>
            <ul className="past">
              {goods.purchases.map((x) => (
                <li key={x.at}><span className="muted">{formatDate(lang, x.at)}</span><span>{x.supplier[lang]}</span><b>{formatMoney(lang, x.priceMinor)} / {unit(goods.unit)}</b>
                  <span className={x.same ? 'small muted' : 'small'}>{t(x.same ? 'rhSame' : 'rhUnknown')}</span></li>
              ))}
            </ul>
          </section>
        );
      })}
      <section className="card" aria-labelledby="rh-from">
        <h2 id="rh-from">{t('rhLoad')}</h2>
        <p>{t('rhLoadText')}</p>
      </section>
    </>
  );
}
