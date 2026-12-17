'use client';

import { useId, useState } from 'react';
import type { Lang } from '@/lib/data.ts';
import { requests } from '@/lib/data.ts';
import { catalog } from '@/lib/catalog.ts';
import { href, translator } from '@/lib/i18n.ts';
import { Icon, type IconName } from '@/components/Icons.tsx';

// The public catalogue: sections and categories with the number of open requests in each.
// Only counts are public; the requests themselves open in the supplier feed, filtered by the chosen category.
export function CatalogBrowser({ lang }: { lang: Lang }) {
  const t = translator(lang);
  const id = useId();
  const [query, setQuery] = useState('');
  const open = new Map<string, number>();
  for (const request of requests) {
    if (request.status === 'open') open.set(request.category, (open.get(request.category) ?? 0) + 1);
  }
  const word = query.trim().toLowerCase();
  const sections = catalog
    .map((section) => {
      const sectionHit = !word || section.name[lang].toLowerCase().includes(word);
      const items = sectionHit ? section.items : section.items.filter((item) => item.name[lang].toLowerCase().includes(word));
      return { section, items, total: section.items.reduce((sum, item) => sum + (open.get(item.code) ?? 0), 0) };
    })
    .filter(({ items }) => items.length > 0);
  const found = sections.reduce((sum, { items }) => sum + items.length, 0);
  const feed = (params: string) => href(lang, 'supplier') + '?' + params;
  const count = (n: number) => n > 0 && <span className="cat-count" title={t('actOpen')}>{n}<span className="visually-hidden"> {t('actOpen')}</span></span>;

  return (
    <>
      <div className="catalog-search" role="search">
        <label htmlFor={`${id}-q`}>{t('catalogSearch')}</label>
        <div className="search-box">
          <Icon name="search" />
          <input id={`${id}-q`} type="search" value={query} placeholder={t('catalogSearchHint')} autoComplete="off"
            onChange={(event) => setQuery(event.target.value)} />
        </div>
        <p className="muted small" aria-live="polite">{word ? t('catalogResults') + found : ''}</p>
      </div>
      {sections.length === 0 ? (
        <p className="callout"><Icon name="info" />{t('catalogEmpty')} <a href={href(lang, 'buyer/new')}>{t('ctaBuyer')}</a></p>
      ) : (
        <div className="catalog-grid">
          {sections.map(({ section, items, total }) => (
            <section key={section.code} id={section.code} className="catalog-card" aria-labelledby={`${id}-${section.code}`}>
              <h2 id={`${id}-${section.code}`}>
                <span className="stat-icon"><Icon name={section.icon as IconName} /></span>
                <a href={feed('section=' + section.code)}>{section.name[lang]}</a>
                {count(total)}
              </h2>
              <ul>
                {items.map((item) => (
                  <li key={item.code}><a href={feed('cat=' + item.code)}>{item.name[lang]}</a>{count(open.get(item.code) ?? 0)}</li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </>
  );
}
