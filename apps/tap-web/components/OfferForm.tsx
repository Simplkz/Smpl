'use client';

import { useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { assessOffer, parseTenge } from '@/lib/compare.ts';
import type { DeliveryMode, OfferLine, VatStatus } from '@/lib/compare.ts';
import { isService } from '@/lib/catalog.ts';
import type { Lang } from '@/lib/data.ts';
import { demoSupplierOfferIds, documentKinds, findRequest, offers, units } from '@/lib/data.ts';
import type { Key } from '@/lib/i18n.ts';
import { formatMoney, formatQty, translator } from '@/lib/i18n.ts';
import { containsContacts } from '@/lib/validate.ts';
import { PhotoPicker } from '@/components/PhotoPicker.tsx';

interface LineDraft { itemId: string; price: string; qty: string; skip: boolean; analog: boolean; analogName: string }

const tenge = (minor: number) => (minor / 100).toString().replace('.', ',');

export function OfferForm({ lang, requestId }: { lang: Lang; requestId: string }) {
  const t = translator(lang);
  const id = useId();
  const request = findRequest(requestId);
  const existing = offers.find((offer) => offer.requestId === requestId && demoSupplierOfferIds.includes(offer.id));
  const [versions, setVersions] = useState<number[]>(existing ? Array.from({ length: existing.versionNo }, (_, i) => i + 1) : []);
  const [lines, setLines] = useState<LineDraft[]>(() => (request?.items ?? []).map((item) => {
    const line = existing?.version.lines.find((candidate) => candidate.itemId === item.id);
    return { itemId: item.id, price: line ? tenge(line.unitPriceMinor) : '', qty: String(line?.qty ?? item.qty),
      skip: Boolean(existing && !line), analog: line?.isAnalog ?? false, analogName: existing?.analogs?.[item.id]?.name[lang] ?? '' };
  }));
  const [vatStatus, setVatStatus] = useState<VatStatus>(existing?.version.vatStatus ?? 'payer');
  const [deliveryMode, setDeliveryMode] = useState<DeliveryMode>(existing?.version.deliveryMode ?? request?.deliveryWanted ?? 'to_buyer');
  const [deliveryCost, setDeliveryCost] = useState(existing?.version.deliveryMinor != null ? tenge(existing.version.deliveryMinor) : '');
  const [deliveryUnknown, setDeliveryUnknown] = useState(existing ? existing.version.deliveryMinor === null : false);
  const [lead, setLead] = useState(String(existing?.leadTimeDays ?? ''));
  const [inStock, setInStock] = useState(existing?.inStock ?? true);
  const [validUntil, setValidUntil] = useState(existing?.validUntil ?? '');
  const [payment, setPayment] = useState(existing?.paymentTerms[lang] ?? '');
  const [comment, setComment] = useState(existing?.comment[lang] ?? '');
  const [warranty, setWarranty] = useState(String(existing?.terms?.warrantyMonths ?? ''));
  const [kit, setKit] = useState(existing?.terms?.kit?.[lang] ?? '');
  const [returns, setReturns] = useState(String(existing?.terms?.returnDays ?? ''));
  const [papers, setPapers] = useState<string[]>([...(existing?.terms?.documents ?? [])]);
  const [errors, setErrors] = useState<Record<string, Key>>({});
  const [sent, setSent] = useState(0);
  const status = useRef<HTMLDivElement>(null);
  if (!request) return <p>{t('notFound')}</p>;
  const service = isService(request.category); // services: where the work is done and a call-out cost

  const unit = (code: string) => units.find((item) => item.code === code)?.name[lang] ?? code;
  const parsed: OfferLine[] = lines.flatMap((line) => {
    const item = request.items.find((candidate) => candidate.id === line.itemId);
    const price = parseTenge(line.price);
    const qty = Number(line.qty.replace(',', '.'));
    if (line.skip || !item || price === null || !(qty > 0)) return [];
    return [{ itemId: item.id, qty, unit: item.unit, unitPriceMinor: price, isAnalog: line.analog }];
  });
  const deliveryMinor = deliveryMode === 'pickup' ? 0 : deliveryUnknown ? null : parseTenge(deliveryCost);
  const assessment = parsed.length ? assessOffer(request.items, { lines: parsed, vatStatus, deliveryMode, deliveryMinor }) : null;
  const update = (itemId: string, patch: Partial<LineDraft>) =>
    setLines((list) => list.map((line) => (line.itemId === itemId ? { ...line, ...patch } : line)));
  const field = (name: string) => `${id}-${name}`;
  const err = (name: string) => errors[name] && <span id={field(name) + '-error'} className="error">{t(errors[name])}</span>;
  const aria = (name: string) => ({
    'aria-invalid': errors[name] ? true : undefined,
    'aria-describedby': errors[name] ? field(name) + '-error' : undefined,
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    const found: Record<string, Key> = {};
    for (const line of lines) {
      if (line.skip) continue;
      if (parseTenge(line.price) === null) found[`price-${line.itemId}`] = 'errPrice';
      if (!(Number(line.qty.replace(',', '.')) > 0)) found[`qty-${line.itemId}`] = 'errQty';
      if (line.analog && !line.analogName.trim()) found[`analog-${line.itemId}`] = 'errRequired';
      else if (line.analog && containsContacts(line.analogName)) found[`analog-${line.itemId}`] = 'errContacts';
    }
    if (lines.every((line) => line.skip)) found.lines = 'errNoLines';
    if (deliveryMode === 'to_buyer' && !deliveryUnknown && parseTenge(deliveryCost) === null) found.delivery = 'errPrice';
    if (!(Number(lead) >= 0) || lead.trim() === '') found.lead = 'errRequired';
    if (!validUntil) found.valid = 'errRequired';
    if (containsContacts(payment)) found.payment = 'errContacts';
    if (containsContacts(comment)) found.comment = 'errContacts';
    if (containsContacts(kit)) found.kit = 'errContacts';
    setErrors(found);
    if (Object.keys(found).length === 0) {
      const next = (versions.at(-1) ?? 0) + 1;
      setVersions((list) => [...list, next]);
      setSent(next);
    } else setSent(0);
    requestAnimationFrame(() => status.current?.focus());
  }

  return (
    <form className="card" noValidate onSubmit={submit} aria-labelledby={field('title')}>
      <h2 id={field('title')}>{t('offerTitle')}</h2>
      <p className="small muted">{t('offerVersionNote')}</p>
      {versions.length > 0 && <p className="small">{t('versions')}: {versions.map((n) => `v${n}`).join(', ')}</p>}
      <div ref={status} tabIndex={-1} aria-live="polite">
        {Object.keys(errors).length > 0 && <p className="notice notice-err">{t('errSummary')}</p>}
        {sent > 0 && <p className="notice notice-ok">{t('demoSent', { n: sent })}</p>}
      </div>

      <fieldset>
        <legend>{service ? t('fWorks') : t('fItems')}</legend>
        {err('lines')}
        {request.items.map((item, index) => {
          const line = lines.find((candidate) => candidate.itemId === item.id) as LineDraft;
          return (
            <div className="item-row" key={item.id}>
              <p style={{ marginBottom: 8 }}>
                <b>{index + 1}. {item.title[lang]}</b> - {formatQty(lang, item.qty)} {unit(item.unit)}
                <span className="muted small"> · {item.specs[lang]}</span>
              </p>
              <label className="check" style={{ marginBottom: 8 }}>
                <input type="checkbox" checked={line.skip} onChange={(event) => update(item.id, { skip: event.target.checked })} />
                {t('oSkip')}
              </label>
              {!line.skip && (
                <div className="cols">
                  <div className="field">
                    <label htmlFor={field(`price-${item.id}`)}>{t('oPrice')}</label>
                    <input id={field(`price-${item.id}`)} inputMode="decimal" value={line.price} maxLength={16}
                      onChange={(event) => update(item.id, { price: event.target.value })} {...aria(`price-${item.id}`)} />
                    {err(`price-${item.id}`)}
                  </div>
                  <div className="field">
                    <label htmlFor={field(`qty-${item.id}`)}>{t('oQty')}, {unit(item.unit)}</label>
                    <input id={field(`qty-${item.id}`)} inputMode="decimal" value={line.qty} maxLength={12}
                      onChange={(event) => update(item.id, { qty: event.target.value })} {...aria(`qty-${item.id}`)} />
                    {err(`qty-${item.id}`)}
                  </div>
                  {item.analogsAllowed && (
                    <label className="check">
                      <input type="checkbox" checked={line.analog} onChange={(event) => update(item.id, { analog: event.target.checked })} />
                      {t('oAnalog')}
                    </label>
                  )}
                </div>
              )}
              {!line.skip && line.analog && (
                <div className="analog-box">
                  <div className="field">
                    <label htmlFor={field(`analog-${item.id}`)}>{t('oAnalogName')}</label>
                    <span id={field(`analog-${item.id}-hint`)} className="hint">{t('oAnalogNameHint')}</span>
                    <input id={field(`analog-${item.id}`)} value={line.analogName} maxLength={200}
                      onChange={(event) => update(item.id, { analogName: event.target.value })}
                      aria-invalid={errors[`analog-${item.id}`] ? true : undefined}
                      aria-describedby={[field(`analog-${item.id}-hint`), errors[`analog-${item.id}`] ? field(`analog-${item.id}`) + '-error' : ''].filter(Boolean).join(' ')} />
                    {err(`analog-${item.id}`)}
                  </div>
                  <PhotoPicker lang={lang} label={t('oAnalogPhoto')} max={3} />
                </div>
              )}
            </div>
          );
        })}
        {lines.some((line) => line.skip) && !lines.every((line) => line.skip) && <p className="small muted">{t('partialHint')}</p>}
      </fieldset>

      <div className="cols">
        <div className="field">
          <label htmlFor={field('vat')}>{t('oVat')}</label>
          <select id={field('vat')} value={vatStatus} onChange={(event) => setVatStatus(event.target.value as VatStatus)}>
            <option value="payer">{t('vat_payer')}</option>
            <option value="non_payer">{t('vat_non_payer')}</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor={field('mode')}>{service ? t('fPlace') : t('oDelivery')}</label>
          <select id={field('mode')} value={deliveryMode} onChange={(event) => setDeliveryMode(event.target.value as DeliveryMode)}>
            <option value="to_buyer">{service ? t('place_to_buyer') : t('delivery_to_buyer')}</option>
            <option value="pickup">{service ? t('place_pickup') : t('delivery_pickup')}</option>
          </select>
        </div>
        {deliveryMode === 'to_buyer' && (
          <div className="field">
            <label htmlFor={field('delivery')}>{service ? t('oTravelCost') : t('oDeliveryCost')}</label>
            <input id={field('delivery')} inputMode="decimal" value={deliveryCost} disabled={deliveryUnknown} maxLength={16}
              onChange={(event) => setDeliveryCost(event.target.value)} {...aria('delivery')} />
            {err('delivery')}
            <label className="check">
              <input type="checkbox" checked={deliveryUnknown} onChange={(event) => setDeliveryUnknown(event.target.checked)} />
              {t('oDeliveryUnknown')}
            </label>
          </div>
        )}
      </div>

      <div className="cols">
        <div className="field">
          <label htmlFor={field('lead')}>{service ? t('oLeadWork') : t('oLead')}</label>
          <input id={field('lead')} inputMode="numeric" value={lead} maxLength={3} onChange={(event) => setLead(event.target.value)} {...aria('lead')} />
          {err('lead')}
        </div>
        <div className="field">
          <label htmlFor={field('valid')}>{t('oValid')}</label>
          <input id={field('valid')} type="date" value={validUntil} onChange={(event) => setValidUntil(event.target.value)} {...aria('valid')} />
          {err('valid')}
        </div>
        <label className="check">
          <input type="checkbox" checked={inStock} onChange={(event) => setInStock(event.target.checked)} />
          {service ? t('oCanStart') : t('oStock')}
        </label>
      </div>

      <div className="field">
        <label htmlFor={field('payment')}>{t('oPayment')}</label>
        <input id={field('payment')} value={payment} maxLength={200} onChange={(event) => setPayment(event.target.value)} {...aria('payment')} />
        {err('payment')}
      </div>
      {!service && (
        <fieldset>
          <legend>{t('tmTitle')}</legend>
          <p className="hint">{t('tmHint')}</p>
          <div className="cols">
            <div className="field">
              <label htmlFor={field('warranty')}>{t('tmWarranty')}, {t('tmMonthsUnit')}</label>
              <input id={field('warranty')} inputMode="numeric" value={warranty} maxLength={3} onChange={(event) => setWarranty(event.target.value)} />
            </div>
            <div className="field">
              <label htmlFor={field('returns')}>{t('tmReturn')}, {t('days')}</label>
              <input id={field('returns')} inputMode="numeric" value={returns} maxLength={3} onChange={(event) => setReturns(event.target.value)} />
            </div>
          </div>
          <div className="field">
            <label htmlFor={field('kit')}>{t('tmKit')}</label>
            <input id={field('kit')} value={kit} maxLength={300} onChange={(event) => setKit(event.target.value)} {...aria('kit')} />
            {err('kit')}
          </div>
          <p className="small" id={field('papers')}>{t('tmDocuments')}</p>
          <div role="group" aria-labelledby={field('papers')}>
            {documentKinds.map((kind) => (
              <label key={kind} className="check">
                <input type="checkbox" checked={papers.includes(kind)} onChange={(event) => setPapers((list) => (event.target.checked ? [...list, kind] : list.filter((x) => x !== kind)))} />
                {t(`tmDoc_${kind}`)}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <div className="field">
        <label htmlFor={field('comment')}>{t('oComment')}</label>
        <textarea id={field('comment')} value={comment} maxLength={1000} onChange={(event) => setComment(event.target.value)} {...aria('comment')} />
        {err('comment')}
      </div>

      <section className="card" style={{ background: 'var(--bg-alt)' }} aria-labelledby={field('totals')}>
        <h3 id={field('totals')}>{t('oTotals')}</h3>
        {assessment ? (
          <dl className="facts">
            <dt>{t('colNet')}</dt><dd>{formatMoney(lang, assessment.netMinor)}</dd>
            <dt>{t('colVat')}</dt><dd>{vatStatus === 'non_payer' ? t('nonPayer') : formatMoney(lang, assessment.vatMinor)}</dd>
            <dt>{service ? t('colTravel') : t('colDelivery')}</dt>
            <dd>{assessment.deliveryMinor === null ? t('deliveryUnknown') : formatMoney(lang, assessment.deliveryMinor)}</dd>
            <dt>{t('colPayable')}</dt>
            <dd><b>{assessment.payableMinor === null ? '-' : formatMoney(lang, assessment.payableMinor)}</b></dd>
            <dt>{t('colVerdict')}</dt>
            <dd>{t(`verdict_${assessment.verdict}`)}{assessment.reasons.length > 0 &&
              <span className="muted small"> ({assessment.reasons.map((code) => t(`reason_${code}` as Key)).join(', ')})</span>}</dd>
          </dl>
        ) : <p className="muted">-</p>}
      </section>

      <div className="actions">
        <button type="submit" className="btn btn-primary">{versions.length ? t('resubmit') : t('submitOffer')}</button>
      </div>
    </form>
  );
}
