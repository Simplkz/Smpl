'use client';

import { useRef, useState } from 'react';
import type { Lang } from '@/lib/data.ts';
import { findRequest, offersFor } from '@/lib/data.ts';
import { decide, kinds, type Kind } from '@/lib/decision.ts';
import { formatMoney, href, translator } from '@/lib/i18n.ts';
import { APPROVAL, CHOICE, NEED, OFFERS, REPORT, StageTrack } from '@/components/RequestTrack.tsx';

type Stage = 'choose' | 'review' | 'approved' | 'returned';

// The decision of a purchase and its report (TAP-130 - TAP-132 on the site). Mock-up: kept in memory only.
export function Decision({ lang, requestId }: { lang: Lang; requestId: string }) {
  const t = translator(lang);
  const request = findRequest(requestId)!;
  const [analogs, setAnalogs] = useState(false);
  const [maxDays, setMaxDays] = useState<number | null>(null);
  const [kind, setKind] = useState<Kind>('cheapest');
  const [stage, setStage] = useState<Stage>('choose');
  const [remark, setRemark] = useState('');
  const [wrong, setWrong] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const { ways, left } = decide(request.items, offersFor(requestId), { maxDays, analogs });
  const now = ways[kind] ? kind : 'cheapest', way = ways[now], best = ways.cheapest;
  const name = (id: string) => request.items.find((x) => x.id === id)!.title[lang];

  function answer(next: Stage) {
    if (next === 'returned' && !remark.trim()) { setWrong(true); field.current?.focus(); return; }
    setStage(next);
  }
  const back = { href: href(lang, `buyer/requests/${requestId}`) };
  return (
    <>
      <section className="card track-card" aria-label={t('trackTitle')}>
        <StageTrack lang={lang} at={stage === 'review' ? APPROVAL : stage === 'approved' ? REPORT : CHOICE} ways={{ [NEED]: back, [OFFERS]: back }} />
      </section>
      {stage === 'choose' && (
        <section className="card" aria-labelledby="dc-rules">
          <h2 id="dc-rules">{t('dcRules')}</h2>
          <div className="field">
            <label htmlFor="dc-days">{t('dcDays')}</label>
            <select id="dc-days" value={maxDays ?? ''} onChange={(event) => setMaxDays(event.target.value ? Number(event.target.value) : null)}>
              <option value="">{t('dcAny')}</option>
              {[2, 3, 5].map((n) => <option key={n} value={n}>{t('dcUpTo', { n })}</option>)}
            </select>
          </div>
          <label className="check"><input type="checkbox" checked={analogs} onChange={(event) => setAnalogs(event.target.checked)} /> {t('dcAnalogs')}</label>
        </section>
      )}
      <div role="status">{stage !== 'choose' && <p className="notice notice-ok">{t(`dcStage_${stage}`)}</p>}</div>
      {!way || !best ? <p className="card">{t('dcNone')}</p> : (
        <>
          {stage === 'choose' ? (
            <div className="dc-ways" role="group" aria-label={t('dcWays')}>
              {kinds.map((x) => ways[x] && (
                <button key={x} type="button" className="dc-way" aria-pressed={x === now} onClick={() => setKind(x)}>
                  <span>{t(`dc_${x}`)}</span><b>{formatMoney(lang, ways[x].totalMinor)}</b>
                  <span className="small">{t('dcDaysN', { n: ways[x].days })}, {t('dcSuppliers', { n: ways[x].shares.length })}</span>
                  <span className="small">{ways[x].totalMinor === best.totalMinor ? t('dcWithDelivery') : t('dcMore', { x: formatMoney(lang, ways[x].totalMinor - best.totalMinor) })}</span>
                </button>
              ))}
            </div>
          ) : <section className="card"><p>{t(`dc_${now}`)}</p><p className="dc-total">{formatMoney(lang, way.totalMinor)}</p></section>}
          <div className="grid-2">
            <section className="card" aria-labelledby="dc-why">
              <h2 id="dc-why">{t('dcWhy')}</h2>
              <ul><li>{t(`dcWhy_${now}`)}</li>{left.map((x) => <li key={x.id}>{x.supplier[lang]}: {t(x.version.deliveryMinor === null && x.version.deliveryMode !== 'pickup' ? 'dcLeftDelivery' : 'dcLeftLate')}</li>)}</ul>
            </section>
            <section className="card" aria-labelledby="dc-risks">
              <h2 id="dc-risks">{t('dcRisks')}</h2>
              <ul>
                {way.shares.length > 1 && <li>{t('dcRiskMany')}</li>}
                {way.shares.some((x) => x.items.some((y) => y.analog)) && <li>{t('dcRiskAnalog')}</li>}
                {way.shares.some((x) => x.offer.version.vatStatus === 'non_payer') && <li>{t('dcRiskVat')}</li>}
                <li>{t('dcRiskTerms')}</li>
              </ul>
            </section>
          </div>
          <h2>{t('dcWho')}</h2>
          <ul className="list">
            {way.shares.map((x) => (
              <li key={x.offer.id}>
                <h3>{x.offer.supplier[lang]}</h3>
                <dl className="facts">
                  {x.items.map((y) => <div key={y.id} className="dc-line"><dt>{name(y.id)}{y.analog && ` (${t('dcAnalog')})`}</dt><dd>{formatMoney(lang, y.sumMinor)}</dd></div>)}
                  <div className="dc-line"><dt>{t('fDelivery')}</dt><dd>{formatMoney(lang, x.deliveryMinor)}</dd></div>
                </dl>
                <div className="meta"><span>{t('dcDaysN', { n: x.offer.leadTimeDays })}</span><span>{x.offer.paymentTerms[lang]}</span></div>
              </li>
            ))}
          </ul>
          {stage === 'choose' && <section className="card"><p>{t('dcSaveHint')}</p><button type="button" className="btn btn-primary" onClick={() => setStage('review')}>{t('dcSave')}</button></section>}
          {stage === 'review' && (
            <section className="card" aria-labelledby="dc-answer">
              <h2 id="dc-answer">{t('dcAnswer')}</h2>
              <div className="field">
                <label htmlFor="dc-remark">{t('apRemark')}</label>
                <textarea id="dc-remark" ref={field} rows={3} maxLength={2000} value={remark} aria-invalid={wrong || undefined} aria-describedby={wrong ? 'dc-hint dc-error' : 'dc-hint'} onChange={(event) => { setRemark(event.target.value); setWrong(false); }} />
                <span id="dc-hint" className="hint">{t('apRemarkHint')}</span>
                {wrong && <span id="dc-error" className="error">{t('apRemarkNeeded')}</span>}
              </div>
              <div className="actions">
                <button type="button" className="btn btn-primary" onClick={() => answer('approved')}>{t('apApprove')}</button>
                <button type="button" className="btn btn-secondary" onClick={() => answer('returned')}>{t('apReturn')}</button>
              </div>
              <p className="small muted">{t('dcInside')}</p>
            </section>
          )}
          {(stage === 'approved' || stage === 'returned') && <p><button type="button" className="btn btn-secondary" onClick={() => { setStage('choose'); setRemark(''); }}>{t('dcAgain')}</button></p>}
        </>
      )}
    </>
  );
}
