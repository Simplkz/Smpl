'use client';

import { useState } from 'react';
import type { Lang } from '@/lib/data.ts';
import { findRequest, offersFor, units } from '@/lib/data.ts';
import { lineRows, type LineFit, type LineRow } from '@/lib/offer-lines.ts';
import { formatMoney, formatQty, translator } from '@/lib/i18n.ts';

const look: Record<LineFit, string> = { fits: 'badge badge-ok', ask: 'badge badge-warn', differs: 'badge badge-warn', asked: 'badge' };
type Kind = 'all' | LineFit | 'counted' | 'out';
type Order = 'request' | 'cheap' | 'fast';

// Offers line by line (TAP-176): search, order and what is shown. A mark is green only for an equivalent with every answer confirmed.
export function OfferLines({ lang, requestId }: { lang: Lang; requestId: string }) {
  const t = translator(lang);
  const request = findRequest(requestId)!, all = lineRows(request.items, offersFor(requestId));
  const [kind, setKind] = useState<Kind>('all');
  const [words, setWords] = useState('');
  const [order, setOrder] = useState<Order>('request');
  const item = (x: LineRow) => request.items.find((y) => y.id === x.line.itemId)!, offer = (x: LineRow) => offersFor(requestId).find((y) => y.id === x.offerId)!;
  const tests: Record<Kind, (x: LineRow) => boolean> = { all: () => true, fits: (x) => x.fit === 'fits', ask: (x) => x.fit === 'ask', differs: (x) => x.fit === 'differs', asked: (x) => x.fit === 'asked', counted: (x) => !x.out, out: (x) => Boolean(x.out) };
  const text = (x: LineRow) => `${offer(x).supplier[lang]} ${item(x).title[lang]} ${offer(x).analogs?.[x.line.itemId]?.name[lang] ?? ''}`.toLowerCase();
  const rows = all.filter((x) => tests[kind](x) && text(x).includes(words.trim().toLowerCase()));
  if (order !== 'request') rows.sort((a, b) => (order === 'cheap' ? a.sumMinor - b.sumMinor : offer(a).leadTimeDays - offer(b).leadTimeDays));
  return (
    <>
      <div className="lines-tools">
        <div className="field"><label htmlFor="ln-find">{t('lnFind')}</label><input id="ln-find" type="search" value={words} onChange={(event) => setWords(event.target.value)} /></div>
        <div className="field"><label htmlFor="ln-order">{t('lnOrder')}</label>
          <select id="ln-order" value={order} onChange={(event) => setOrder(event.target.value as Order)}>
            {(['request', 'cheap', 'fast'] as const).map((x) => <option key={x} value={x}>{t(`lnOrder_${x}`)}</option>)}
          </select></div>
      </div>
      <div className="feed-tabs kinds" role="group" aria-label={t('lnShow')}>
        {(Object.keys(tests) as Kind[]).filter((x) => x === 'all' || all.some(tests[x])).map((x) => (
          <button key={x} type="button" className="btn btn-secondary" aria-pressed={x === kind} onClick={() => setKind(x)}>{t(`ln_${x}`)} <span>{all.filter(tests[x]).length}</span></button>
        ))}
      </div>
      <p className="small muted" role="status">{t('lnShown', { n: rows.length, all: all.length })}</p>
      <div className="table-wrap" role="region" aria-label={t('viewLines')} tabIndex={0}>
        <table className="side-by-side lines">
          <thead><tr><th scope="col">{t('colSupplier')}</th><th scope="col">{t('fItemName')}</th><th scope="col" className="num">{t('oPrice')}</th><th scope="col" className="num">{t('fQty')}</th><th scope="col" className="num">{t('lnSum')}</th><th scope="col" className="num">{t('leadTime')}</th><th scope="col">{t('lnFit')}</th><th scope="col">{t('lnUse')}</th></tr></thead>
          <tbody>
            {rows.map((x) => (
              <tr key={x.offerId + x.line.itemId}>
                <th scope="row">{offer(x).supplier[lang]}</th>
                <td className="term">{item(x).title[lang]}{x.line.isAnalog && <span className="hint">{t('oAnalog')}: {offer(x).analogs?.[x.line.itemId]?.name[lang]}</span>}</td>
                <td className="num">{formatMoney(lang, x.line.unitPriceMinor)}</td>
                <td className="num">{formatQty(lang, x.line.qty)} {units.find((y) => y.code === x.line.unit)?.name[lang]}</td>
                <td className="num">{formatMoney(lang, x.sumMinor)}{offer(x).version.vatStatus === 'non_payer' && <span className="hint">{t('nonPayer')}</span>}</td>
                <td className="num">{t('dcDaysN', { n: offer(x).leadTimeDays })}</td>
                <td><span className={look[x.fit]}>{t(`ln_${x.fit}`)}</span></td>
                <td className="term">{t(x.out ? `lnOut_${x.out}` : 'ln_counted')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
