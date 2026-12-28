'use client';

import { useState, type FormEvent } from 'react';
import type { Lang } from '@/lib/data.ts';
import { units } from '@/lib/data.ts';
import { formatMoney, formatQty, href, translator } from '@/lib/i18n.ts';
import { guidePrice, listBudget, listItems, offerFrom, offerLines } from '@/lib/preparation.ts';

// A purchase of several items: the total budget, the items, and one offer matched to them by the buyer (TAP-119 on the site).
export function ResearchList({ lang }: { lang: Lang }) {
  const t = translator(lang);
  const [items, setItems] = useState(listItems);
  const [choice, setChoice] = useState<Record<string, string>>(Object.fromEntries(offerLines.map((x) => [x.id, x.guess])));
  const [added, setAdded] = useState<number | null>(null);
  const sum = listBudget(items);
  const unit = (code: string) => units.find((x) => x.code === code)?.name[lang] ?? code;

  function accept(event: FormEvent) {
    event.preventDefault();
    const taken = offerLines.filter((x) => choice[x.id]);
    setItems((list) => list.map((item) => ({ ...item, prices: [...item.prices, ...taken.filter((x) => choice[x.id] === item.id).map((x) => x.priceMinor)] })));
    setAdded(taken.length);
  }

  return (
    <>
      <section className="card" aria-labelledby="rg-sum">
        <h2 id="rg-sum">{t('rgSum')}</h2>
        <ul className="stats tiles pairs">
          <li className="stat"><b>{formatMoney(lang, sum.totalMinor)}</b>{t('rgBudget')}</li>
          <li className="stat"><b>{t('rgOf', { n: sum.priced, all: items.length })}</b>{t('rgWith')}</li>
        </ul>
        {sum.without.length > 0 && <p className="notice notice-info">{t('rgWithout', { x: sum.without.map((x) => x.name[lang]).join(', ') })}</p>}
        <p className="small muted">{t('rgSumNote')}</p>
      </section>
      <section aria-labelledby="rg-items" className="home-block">
        <h2 id="rg-items">{t('rgPositions')}</h2>
        <ul className="list">
          {items.map((item) => {
            const guide = guidePrice(item.prices);
            return (
              <li key={item.id} className="todo">
                <div>
                  <h3>{item.name[lang]}</h3>
                  <div className="meta"><span>{formatQty(lang, item.qty)} {unit(item.unit)}</span><span>{item.prices.length ? t('rgPrices', { n: item.prices.length }) : <span className="badge badge-warn">{t('rgNone')}</span>}</span></div>
                </div>
                {guide !== null && <p className="item-sum"><b>{formatMoney(lang, guide * item.qty)}</b><span className="small muted">{t('rgGuide')}: {formatMoney(lang, guide)}</span></p>}
              </li>
            );
          })}
        </ul>
      </section>
      <section className="card" aria-labelledby="rg-offer">
        <h2 id="rg-offer">{t('rgOffer')}</h2>
        <p>{offerFrom[lang]}</p>
        <div role="status">{added !== null && <p className="notice notice-ok">{added ? t('rgAccepted', { n: added }) : t('rgAcceptedNone')}</p>}</div>
        {added === null && (
          <form onSubmit={accept}>
            <p className="small muted">{t('rgOfferHint')}</p>
            {offerLines.map((x) => (
              <div key={x.id} className="match">
                <p id={`l-${x.id}`}><b>{x.line[lang]}</b><span className="small muted">{formatMoney(lang, x.priceMinor)} / {unit(x.unit)}</span></p>
                <div className="field">
                  <label htmlFor={`m-${x.id}`}>{t('rgForPosition')}</label>
                  <select id={`m-${x.id}`} aria-describedby={`l-${x.id}`} value={choice[x.id]} onChange={(event) => setChoice((all) => ({ ...all, [x.id]: event.target.value }))}>
                    <option value="">{t('rgSkip')}</option>
                    {items.filter((item) => item.unit === x.unit).map((item) => <option key={item.id} value={item.id}>{item.name[lang]}</option>)}
                  </select>
                </div>
              </div>
            ))}
            <button type="submit" className="btn btn-primary">{t('rgAccept')}</button>
          </form>
        )}
      </section>
      <section className="card" aria-labelledby="rg-next">
        <h2 id="rg-next">{t('rsNext')}</h2>
        <p>{t('rgNextText')}</p>
        <div className="actions"><a className="btn btn-primary" href={href(lang, 'buyer/approvals')}>{t('navApprovals')}</a><a className="btn btn-secondary" href={href(lang, 'buyer/new')}>{t('rsCarry')}</a></div>
      </section>
    </>
  );
}
