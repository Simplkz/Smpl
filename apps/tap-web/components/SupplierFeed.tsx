'use client';

import { useId, useState } from 'react';
import type { CategoryCode, Lang } from '@/lib/data.ts';
import { categories, demoSupplierOfferIds, offers, requests } from '@/lib/data.ts';
import { formatDate, formatMoney, href, translator } from '@/lib/i18n.ts';

// Open requests only, without the buyer's name and contacts (supplier projection).
export function SupplierFeed({ lang }: { lang: Lang }) {
  const t = translator(lang);
  const id = useId();
  const [category, setCategory] = useState<CategoryCode | ''>('');
  const open = requests.filter((request) => request.status === 'open' && (!category || request.category === category));
  const answered = new Set(offers.filter((offer) => demoSupplierOfferIds.includes(offer.id)).map((offer) => offer.requestId));
  return (
    <>
      <div className="field" style={{ maxWidth: 320 }}>
        <label htmlFor={`${id}-category`}>{t('filterCategory')}</label>
        <select id={`${id}-category`} value={category} onChange={(event) => setCategory(event.target.value as CategoryCode)}>
          <option value="">{t('filterAll')}</option>
          {categories.map((option) => <option key={option.code} value={option.code}>{option.name[lang]}</option>)}
        </select>
      </div>
      {open.length === 0 ? <p>{t('noFeed')}</p> : (
        <ul className="list">
          {open.map((request) => (
            <li key={request.id}>
              <div className="row">
                <span className="muted small">{request.publicNo} · {categories.find((c) => c.code === request.category)?.name[lang]}</span>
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
          ))}
        </ul>
      )}
    </>
  );
}
