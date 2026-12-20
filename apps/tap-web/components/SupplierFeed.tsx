'use client';

import { useEffect, useId, useState } from 'react';
import type { Lang } from '@/lib/data.ts';
import { demoSupplierOfferIds, offers, requests } from '@/lib/data.ts';
import { catalogOf, findCatalogItem, findSection } from '@/lib/catalog.ts';
import { formatDate, formatMoney, href, translator } from '@/lib/i18n.ts';

// Open requests only, without the buyer's name and contacts (supplier projection).
// Filters: words from the title or items, a catalogue section and a category in it.
// The catalogue links here with ?section=…&cat=…, the account menu with ?q=…; the filters are read from the address once, nothing is stored.
export function SupplierFeed({ lang }: { lang: Lang }) {
  const t = translator(lang);
  const id = useId();
  const [query, setQuery] = useState('');
  const [section, setSection] = useState('');
  const [cat, setCat] = useState('');

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    // "Find a purchase" in the account menu passes ?q=… (TAP-037).
    setQuery((params.get('q') ?? '').slice(0, 100));
    const fromCat = findCatalogItem(params.get('cat') ?? '');
    const fromSection = findSection(params.get('section') ?? '');
    if (fromCat) { setSection(fromCat.section.code); setCat(fromCat.item.code); }
    else if (fromSection) setSection(fromSection.code);
  }, []);

  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const open = requests.filter((request) => {
    if (request.status !== 'open') return false;
    const place = findCatalogItem(request.category);
    if (section && place?.section.code !== section) return false;
    if (cat && request.category !== cat) return false;
    const haystack = [request.publicNo, request.title[lang], ...request.items.map((item) => item.title[lang]), place?.item.name[lang] ?? '']
      .join(' ').toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
  const answered = new Set(offers.filter((offer) => demoSupplierOfferIds.includes(offer.id)).map((offer) => offer.requestId));
  const sectionItems = findSection(section)?.items ?? [];
  const filtered = Boolean(query || section);

  return (
    <>
      <div className="feed-filters" role="search">
        <div className="field">
          <label htmlFor={`${id}-q`}>{t('filterSearch')}</label>
          <input id={`${id}-q`} type="search" value={query} placeholder={t('filterSearchHint')} autoComplete="off"
            onChange={(event) => setQuery(event.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={`${id}-section`}>{t('filterSection')}</label>
          <select id={`${id}-section`} value={section} onChange={(event) => { setSection(event.target.value); setCat(''); }}>
            <option value="">{t('filterAllSections')}</option>
            {(['goods', 'services'] as const).map((kind) => (
              <optgroup key={kind} label={kind === 'goods' ? t('kindGoods') : t('kindServices')}>
                {catalogOf(kind).map((option) => <option key={option.code} value={option.code}>{option.name[lang]}</option>)}
              </optgroup>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${id}-category`}>{t('filterCategory')}</label>
          <select id={`${id}-category`} value={cat} disabled={!section} onChange={(event) => setCat(event.target.value)}>
            <option value="">{t('filterAll')}</option>
            {sectionItems.map((option) => <option key={option.code} value={option.code}>{option.name[lang]}</option>)}
          </select>
        </div>
        {filtered && (
          <button type="button" className="btn btn-ghost btn-sm feed-reset" onClick={() => { setQuery(''); setSection(''); setCat(''); }}>
            {t('filterReset')}
          </button>
        )}
      </div>
      <p className="muted small" aria-live="polite">{t('feedCount')}{open.length}</p>
      {open.length === 0 ? <p>{t('noFeed')}</p> : (
        <ul className="list">
          {open.map((request) => {
            const place = findCatalogItem(request.category);
            return (
              <li key={request.id}>
                <div className="row">
                  <span className="muted small">{place?.section.kind === 'services' && <span className="kind-tag">{t('tagService')}</span>}{request.publicNo} · {place?.section.name[lang]} · {place?.item.name[lang]}</span>
                  {answered.has(request.id) && <span className="badge badge-ok">✓ {t('myOfferSent')}</span>}
                </div>
                <h3>{request.title[lang]}</h3>
                <div className="meta">
                  <span>{request.city[lang]}</span>
                  <span>{t('fItems')}: {request.items.length}</span>
                  <span>{t('colDue')}: {formatDate(lang, request.offersDueAt, true)}</span>
                  {request.budgetVisible && request.budgetMinor !== null && <span>{t('budget')}: {formatMoney(lang, request.budgetMinor)}</span>}
                  <span>{t('buyer')}: {t('buyerHidden').toLowerCase()}</span>
                </div>
                <div className="actions">
                  <a className={'btn ' + (answered.has(request.id) ? 'btn-secondary' : 'btn-primary')}
                    href={href(lang, `supplier/requests/${request.id}`)}>
                    {answered.has(request.id) ? t('viewMyOffer') : t('answer')}
                  </a>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
