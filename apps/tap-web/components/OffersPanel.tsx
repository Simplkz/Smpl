'use client';

import { PhotoStrip } from '@/components/PhotoPicker.tsx';
import { Icon } from '@/components/Icons.tsx';
import { useId, useRef, useState } from 'react';
import { compareOffers, lineNetMinor } from '@/lib/compare.ts';
import type { Assessment } from '@/lib/compare.ts';
import type { DemoOffer, Lang, RequestStatus } from '@/lib/data.ts';
import { PointTable } from '@/components/PointTable.tsx';
import { OfferLines } from '@/components/OfferLines.tsx';
import { findRequest, offersFor, units } from '@/lib/data.ts';
import type { Key } from '@/lib/i18n.ts';
import { formatDate, formatMoney, formatQty, translator } from '@/lib/i18n.ts';

type Ranked = DemoOffer & { assessment: Assessment };
const closeReasons = ['supplier_found', 'not_needed', 'no_fit', 'other'] as const;
const outcomes = ['contacted', 'full', 'partial', 'not_happened', 'unknown'] as const;

export function OffersPanel({ lang, requestId }: { lang: Lang; requestId: string }) {
  const t = translator(lang);
  const id = useId();
  const request = findRequest(requestId);
  const [status, setStatus] = useState<RequestStatus>(request?.status ?? 'open');
  const [selected, setSelected] = useState<string[]>([]);
  const [disclosed, setDisclosed] = useState<string[]>([]);
  const [revoked, setRevoked] = useState(false);
  const [consent, setConsent] = useState(false);
  const [reason, setReason] = useState<(typeof closeReasons)[number] | ''>('');
  const [outcome, setOutcome] = useState('');
  const [view, setView] = useState<'sellers' | 'lines' | 'prices'>('sellers');
  const [outcomeSaved, setOutcomeSaved] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  if (!request) return <p>{t('notFound')}</p>;

  const ranked = compareOffers(request.items, offersFor(request.id)) as Ranked[];
  const full = ranked.filter((offer) => offer.assessment.coverage === 'full');
  const partial = ranked.filter((offer) => offer.assessment.coverage === 'partial');
  const isOpen = status === 'open';
  const termRows: Array<[Key, (offer: DemoOffer) => string | undefined]> = [
    ['payment', (offer) => offer.paymentTerms[lang] || undefined],
    ['tmWarranty', ({ terms }) => (terms?.warrantyMonths ? t('tmMonths', { n: terms.warrantyMonths }) : undefined)],
    ['tmKit', ({ terms }) => terms?.kit?.[lang]],
    ['tmReturn', ({ terms }) => (terms?.returnDays ? `${terms.returnDays} ${t('days')}` : undefined)],
    ['tmDocuments', ({ terms }) => terms?.documents?.map((kind) => t(`tmDoc_${kind}`)).join(', ')],
  ];
  const compared = ranked.flatMap((offer) => request.items.flatMap((item) => {
    const analog = offer.analogs?.[item.id];
    return analog?.points ? [{ item, offer, analog }] : [];
  }));
  const toggle = (offerId: string) =>
    setSelected((list) => (list.includes(offerId) ? list.filter((item) => item !== offerId) : [...list, offerId]));

  function confirmDisclosure() {
    setDisclosed((list) => [...new Set([...list, ...selected])]);
    setRevoked(false);
    setConsent(false);
    dialog.current?.close();
  }

  const renderOffer = (offer: Ranked) => {
    const a = offer.assessment;
    const isSelected = selected.includes(offer.id);
    const unit = (code: string) => units.find((item) => item.code === code)?.name[lang] ?? code;
    return (
      <article key={offer.id} className={'offer' + (a.cheapest ? ' is-cheapest' : '') + (isSelected ? ' is-selected' : '')}
        aria-labelledby={`${id}-${offer.id}`}>
        <div className="offer-head">
          <h3 id={`${id}-${offer.id}`} style={{ margin: 0 }}>{offer.supplier[lang]}</h3>
          <span className="muted small">{t('version')} {offer.versionNo} · {formatDate(lang, offer.submittedAt, true)}</span>
        </div>
        <p style={{ margin: '6px 0' }}>
          {a.cheapest && <span className="badge badge-ok">★ {t('cheapest')}</span>}{' '}
          <span className={'badge ' + (a.verdict === 'comparable' ? 'badge-brand' : 'badge-warn')}>{t(`verdict_${a.verdict}`)}</span>{' '}
          {a.hasAnalogs && <span className="badge">{t('analog')}</span>}
        </p>
        {a.reasons.length > 0 && (
          <p className="small muted">{a.reasons.map((code) => t(`reason_${code}` as Key)).join(', ')}</p>
        )}
        <div className="row" style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 18px', alignItems: 'baseline' }}>
          <span>{t('colPayable')}: <span className="payable">{a.payableMinor === null ? '-' : formatMoney(lang, a.payableMinor)}</span></span>
          <span className="small">{t('colDelivery')}: {a.deliveryMinor === null ? t('deliveryUnknown')
            : a.deliveryMinor === 0 ? t('deliveryIncluded') : formatMoney(lang, a.deliveryMinor)}</span>
          <span className="small">{offer.leadTimeDays} {t('days')} · {offer.inStock ? t('inStock') : t('onOrder')}</span>
        </div>
        <details>
          <summary>{t('details')}</summary>
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>{t('fItemName')}</th><th className="num">{t('fQty')}</th><th className="num">{t('oPrice')}</th><th className="num">{t('colNet')}</th></tr>
              </thead>
              <tbody>
                {offer.version.lines.map((line) => {
                  const item = request.items.find((candidate) => candidate.id === line.itemId);
                  return (
                    <tr key={line.itemId}>
                      <td>
                        {item?.title[lang]}{line.isAnalog && <> <span className="badge">{t('oAnalog')}</span></>}
                        {line.isAnalog && offer.analogs?.[line.itemId] && (
                          <span className="analog-offered">
                            <span><Icon name="swap" /><b>{t('analogOffered')}:</b> {offer.analogs[line.itemId]?.name[lang]}</span>
                            <PhotoStrip photos={offer.analogs[line.itemId]?.photos ?? []}
                              alt={t('analogPhotoAlt', { name: offer.analogs[line.itemId]?.name[lang] ?? '' })} />
                          </span>
                        )}
                      </td>
                      <td className="num">{formatQty(lang, line.qty)} {unit(line.unit)}</td>
                      <td className="num">{formatMoney(lang, line.unitPriceMinor)}</td>
                      <td className="num">{formatMoney(lang, lineNetMinor(line))}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <dl className="facts small" style={{ marginTop: 10 }}>
            <dt>{t('colNet')}</dt><dd>{formatMoney(lang, a.netMinor)}</dd>
            <dt>{t('colVat')}</dt><dd>{offer.version.vatStatus === 'non_payer' ? t('nonPayer') : formatMoney(lang, a.vatMinor)}</dd>
            <dt>{t('payment')}</dt><dd>{offer.paymentTerms[lang]}</dd>
            <dt>{t('validUntil')}</dt><dd>{formatDate(lang, offer.validUntil)}</dd>
            {offer.comment[lang] && <><dt>{t('oComment')}</dt><dd>{offer.comment[lang]}</dd></>}
          </dl>
        </details>
        {isOpen && !disclosed.includes(offer.id) && (
          <div className="actions">
            <button type="button" className={'btn ' + (isSelected ? 'btn-primary' : 'btn-secondary')} aria-pressed={isSelected}
              onClick={() => toggle(offer.id)}>
              {isSelected ? '✓ ' + t('selected') : t('select')}
            </button>
          </div>
        )}
      </article>
    );
  };

  const shown = revoked ? [] : ranked.filter((offer) => disclosed.includes(offer.id));

  return (
    <>
      <section className="card" aria-labelledby={`${id}-offers`}>
        <h2 id={`${id}-offers`}>{t('offersTitle')}</h2>
        {ranked.length === 0 ? <p>{t('offersNone')}</p> : (
          <>
            <p className="small muted">{t('compareNote')}</p>
            {ranked.length > 1 && (
              <div className="views" role="group" aria-label={t('viewTitle')}>
                {([['sellers', 'viewSellers'], ['lines', 'viewLines'], ['prices', 'viewPrices']] as const).map(([x, label]) => <button key={x} type="button" aria-pressed={x === view} onClick={() => setView(x)}>{t(label)}</button>)}
              </div>
            )}
            <div hidden={view !== 'sellers'}>
              {full.map(renderOffer)}
              {partial.length > 0 && (
                <>
                  <h3 className="group-title">{t('verdict_partial')}</h3>
                  {partial.map(renderOffer)}
                </>
              )}
            </div>
            {ranked.length > 1 && <div hidden={view !== 'lines'}><OfferLines lang={lang} requestId={request.id} /></div>}
            {ranked.length > 1 && (
              <div className="table-wrap" role="region" aria-label={t('sideBySide')} tabIndex={0} hidden={view !== 'prices'}>
                <table className="side-by-side">
                  <thead><tr><th scope="col">{t('fItemName')}</th>{ranked.map((offer) => <th key={offer.id} scope="col" className="num">{offer.supplier[lang]}</th>)}</tr></thead>
                  <tbody>
                    {request.items.map((item) => {
                      const prices = ranked.map((offer) => offer.version.lines.find((line) => line.itemId === item.id)?.unitPriceMinor);
                      const low = prices.reduce((a, b) => (b === undefined || (a !== undefined && a <= b) ? a : b), undefined);
                      return (
                        <tr key={item.id}><th scope="row">{item.title[lang]}</th>
                          {prices.map((price, i) => <td key={ranked[i]?.id} className={'num' + (price !== undefined && price === low ? ' is-best' : '')}>{price === undefined ? '-' : formatMoney(lang, price)}</td>)}</tr>
                      );
                    })}
                    <tr><th scope="row">{t('colPayable')}</th>{ranked.map((offer) => <td key={offer.id} className={'num' + (offer.assessment.cheapest ? ' is-best' : '')}><b>{offer.assessment.payableMinor === null ? '-' : formatMoney(lang, offer.assessment.payableMinor)}</b></td>)}</tr>
                    <tr><th scope="row">{t('leadTime')}</th>{ranked.map((offer) => <td key={offer.id} className="num">{offer.leadTimeDays} {t('days')}</td>)}</tr>
                  </tbody>
                </table>
              </div>
            )}
            {ranked.length > 1 && (
              <>
                <h3 className="group-title">{t('tmTitle')}</h3>
                <p className="small muted">{t('tmNotice')}</p>
                <div className="table-wrap" role="region" aria-label={t('tmTitle')} tabIndex={0}>
                  <table className="side-by-side">
                    <thead><tr><th scope="col">{t('tmTerm')}</th>{ranked.map((offer) => <th key={offer.id} scope="col">{offer.supplier[lang]}</th>)}</tr></thead>
                    <tbody>{termRows.map(([label, cell]) => <tr key={label}><th scope="row">{t(label)}</th>{ranked.map((offer) => <td key={offer.id} className="term">{cell(offer) ?? <span className="muted">{t('eq_unknown')}</span>}</td>)}</tr>)}</tbody>
                  </table>
                </div>
              </>
            )}
            {compared.map(({ item, offer, analog }) => (
              <div key={offer.id + item.id}>
                <h3 className="group-title">{t('eqTitle')}: {item.title[lang]}</h3>
                <p className="small muted">{t('eqNotice')}</p>
                <PointTable lang={lang} models={[analog.name]} rows={(analog.points ?? []).map((point) => ({ ...point, must: true, answers: [{ state: point.state, value: point.value }] }))} />
              </div>
            ))}
            {isOpen && (
              <div className="actions" aria-live="polite">
                <span className="muted">{t('selectedCount')}: <b>{selected.filter((item) => !disclosed.includes(item)).length}</b></span>
                <button type="button" className="btn btn-primary"
                  disabled={!selected.some((item) => !disclosed.includes(item))}
                  onClick={() => dialog.current?.showModal()}>
                  {t('disclose')}
                </button>
              </div>
            )}
          </>
        )}
      </section>

      <dialog ref={dialog} aria-labelledby={`${id}-consent`} onClose={() => setConsent(false)}>
        <h2 id={`${id}-consent`}>{t('consentTitle')}</h2>
        <p>{t('consentText')}</p>
        <ul>
          {ranked.filter((offer) => selected.includes(offer.id) && !disclosed.includes(offer.id))
            .map((offer) => <li key={offer.id}>{offer.supplier[lang]}</li>)}
        </ul>
        <label className="check">
          <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} />
          {t('consentCheck')}
        </label>
        <div className="actions">
          <button type="button" className="btn btn-primary" disabled={!consent} onClick={confirmDisclosure}>{t('confirm')}</button>
          <button type="button" className="btn btn-ghost" onClick={() => dialog.current?.close()}>{t('cancel')}</button>
        </div>
      </dialog>

      {(shown.length > 0 || revoked) && (
        <section className="card" aria-labelledby={`${id}-contacts`} aria-live="polite">
          <h2 id={`${id}-contacts`}>{t('contactsTitle')}</h2>
          {revoked ? <p className="notice notice-info">{t('revoked')}</p> : (
            <>
              <p className="small muted">{t('contactsDemo')}</p>
              <ul className="list">
                {shown.map((offer) => (
                  <li key={offer.id}>
                    <b>{offer.supplier[lang]}</b>
                    <div className="meta">
                      <span>{offer.contact.person[lang]}</span>
                      <span className="nowrap">{offer.contact.phone}</span>
                      <span>{offer.contact.email}</span>
                    </div>
                  </li>
                ))}
              </ul>
              <div className="actions">
                <button type="button" className="btn btn-ghost" onClick={() => setRevoked(true)}>{t('revoke')}</button>
              </div>
            </>
          )}
        </section>
      )}

      {isOpen ? (
        <section className="card" aria-labelledby={`${id}-close`}>
          <h2 id={`${id}-close`}>{t('closeTitle')}</h2>
          <div className="field">
            <label htmlFor={`${id}-reason`}>{t('closeReason')}</label>
            <select id={`${id}-reason`} value={reason} onChange={(event) => setReason(event.target.value as typeof reason)}>
              <option value="">-</option>
              {closeReasons.map((code) => <option key={code} value={code}>{t(`reason_${code}`)}</option>)}
            </select>
          </div>
          <button type="button" className="btn btn-secondary" disabled={!reason} onClick={() => setStatus('closed')}>{t('closeBtn')}</button>
        </section>
      ) : (
        <section className="card" aria-labelledby={`${id}-outcome`}>
          {status !== request.status && <p className="notice notice-ok" role="status">{t('closed')}</p>}
          <fieldset>
            <legend id={`${id}-outcome`}>{t('outcomeTitle')}</legend>
            {outcomes.map((code) => (
              <label key={code} className="check" style={{ marginBottom: 6 }}>
                <input type="radio" name={`${id}-outcome`} value={code} checked={outcome === code}
                  onChange={() => { setOutcome(code); setOutcomeSaved(false); }} />
                {t(`outcome_${code}`)}
              </label>
            ))}
          </fieldset>
          <button type="button" className="btn btn-secondary" disabled={!outcome} onClick={() => setOutcomeSaved(true)}>{t('confirm')}</button>
          <div aria-live="polite">{outcomeSaved && <p className="notice notice-info">{t('outcomeSaved')}</p>}</div>
        </section>
      )}
    </>
  );
}
