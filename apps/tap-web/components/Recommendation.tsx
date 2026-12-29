'use client';

import { useEffect, useState } from 'react';
import type { Lang } from '@/lib/data.ts';
import { findRequest, offersFor } from '@/lib/data.ts';
import { decide, kinds, type Kind } from '@/lib/decision.ts';
import { formatMoney, href, translator } from '@/lib/i18n.ts';

// The recommendation beside the offers (TAP-176): a calculation on the offers received. It saves nothing; an equivalent waits for the buyer.
export function Recommendation({ lang, requestId }: { lang: Lang; requestId: string }) {
  const t = translator(lang);
  const request = findRequest(requestId)!, offers = offersFor(requestId);
  const [open, setOpen] = useState(true);
  const [maxDays, setMaxDays] = useState<number | null>(null);
  const [kind, setKind] = useState<Kind>('cheapest');
  useEffect(() => { if (!matchMedia('(min-width: 1280px)').matches) setOpen(false); }, []);
  const { ways, left } = decide(request.items, offers, { maxDays, analogs: false });
  const way = ways[kind], who = (x: typeof way) => x!.shares.map((share) => share.offer.supplier[lang]).join(', ');
  const next = way && kinds.map((x) => ways[x]).filter((x) => x && who(x) !== who(way)).sort((a, b) => a!.totalMinor - b!.totalMinor)[0];
  const analogs = offers.some((x) => x.version.lines.some((line) => line.isAnalog));
  return (
    <details className="card aside" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary><span>{t('asHead')}</span>{way && !open && <span className="aside-total">{formatMoney(lang, way.totalMinor)}</span>}</summary>
      <div className="field">
        <label htmlFor="as-days">{t('dcDays')}</label>
        <select id="as-days" value={maxDays ?? ''} onChange={(event) => setMaxDays(event.target.value ? Number(event.target.value) : null)}>
          <option value="">{t('dcAny')}</option>
          {[2, 3, 5].map((n) => <option key={n} value={n}>{t('dcUpTo', { n })}</option>)}
        </select>
      </div>
      <div className="field">
        <label htmlFor="as-kind">{t('asScene')}</label>
        <select id="as-kind" value={kind} onChange={(event) => setKind(event.target.value as Kind)}>
          {kinds.map((x) => <option key={x} value={x}>{t(`asScene_${x}`)}</option>)}
        </select>
      </div>
      <div aria-live="polite">
        {!way ? <p className="notice notice-info">{t('dcNone')}</p> : (
          <>
            <p className="dc-total">{formatMoney(lang, way.totalMinor)}</p>
            <dl className="facts aside-facts">
              <dt>{t('colSupplier')}</dt><dd>{who(way)}</dd>
              <dt>{t('fDelivery')}</dt><dd>{formatMoney(lang, way.shares.reduce((sum, x) => sum + x.deliveryMinor, 0))}</dd>
              <dt>{t('leadTime')}</dt><dd>{t('dcDaysN', { n: way.days })}</dd>
              <dt>{t('asNext')}</dt><dd>{next ? `${who(next)}: ${formatMoney(lang, next.totalMinor)}, ${t('dcDaysN', { n: next.days })}` : t('asNoOther')}</dd>
            </dl>
            <h3>{t('dcWhy')}</h3>
            <p>{t(`dcWhy_${kind}`)}</p>
            <h3>{t('dcRisks')}</h3>
            <ul>
              {way.shares.length > 1 && <li>{t('dcRiskMany')}</li>}
              {way.shares.some((x) => x.offer.version.vatStatus === 'non_payer') && <li>{t('dcRiskVat')}</li>}
              <li>{t('dcRiskTerms')}</li>
            </ul>
          </>
        )}
        {left.map((x) => <p key={x.id} className="small muted">{x.supplier[lang]}: {t(x.version.deliveryMinor === null && x.version.deliveryMode !== 'pickup' ? 'dcLeftDelivery' : 'dcLeftLate')}</p>)}
        {analogs && <p className="small muted">{t('asAnalogsOut')}</p>}
      </div>
      <p className="small muted">{t('asPerson')}</p>
      <a className="btn btn-primary" href={href(lang, `buyer/requests/${requestId}/decision`)}>{t('dcGo')}</a>
    </details>
  );
}
