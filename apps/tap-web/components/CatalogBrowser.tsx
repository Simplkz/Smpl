'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { Lang } from '@/lib/data.ts';
import { requests } from '@/lib/data.ts';
import { catalog, catalogOf, findSection } from '@/lib/catalog.ts';
import type { CatalogKind } from '@/lib/catalog.ts';
import { href, translator } from '@/lib/i18n.ts';
import { Icon, type IconName } from '@/components/Icons.tsx';

// The public catalogue (TAP-024): sections on the left as vertical tabs, the categories of the chosen section
// on the right. On phones the list and the categories take turns, with a way back to the list.
// Only counts of open requests are public; a category opens the supplier feed filtered by it.
// Every panel is in the page (the inactive ones hidden), so the catalogue also works without scripts.
// Goods and services (TAP-025) are two lists of sections behind a "Goods / Services" switch above the list.
export function CatalogBrowser({ lang }: { lang: Lang }) {
  const t = translator(lang);
  const id = useId();
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);
  const [active, setActive] = useState(catalog[0].code);
  const [showPanel, setShowPanel] = useState(false); // phones: list or categories
  const [query, setQuery] = useState('');
  const kind: CatalogKind = findSection(active)?.kind ?? 'goods';
  const visible = catalogOf(kind); // the sections of the chosen kind, in catalogue order
  const switchKind = (next: CatalogKind) => {
    if (next === kind) return;
    setActive(catalogOf(next)[0].code);
    setShowPanel(false);
  };

  const open = new Map<string, number>();
  for (const request of requests) {
    if (request.status === 'open') open.set(request.category, (open.get(request.category) ?? 0) + 1);
  }
  const sectionOpen = (code: string) => (findSection(code)?.items ?? []).reduce((sum, item) => sum + (open.get(item.code) ?? 0), 0);
  const feed = (params: string) => href(lang, 'supplier') + '?' + params;

  // A link like /catalog/#tools (from the home page or a category guide) opens that section.
  useEffect(() => {
    const fromHash = () => {
      const code = decodeURIComponent(window.location.hash.slice(1));
      if (findSection(code)) { setActive(code); setShowPanel(true); }
    };
    fromHash();
    window.addEventListener('hashchange', fromHash);
    return () => window.removeEventListener('hashchange', fromHash);
  }, []);

  // Keep the chosen section visible in the list (the list scrolls on its own on wide screens).
  useEffect(() => {
    const tab = tabs.current[catalog.findIndex((section) => section.code === active)];
    const list = tab?.closest('.catalog-nav');
    if (!tab || !list || list.scrollHeight <= list.clientHeight) return;
    const top = tab.offsetTop - list.clientHeight / 2 + tab.clientHeight / 2;
    list.scrollTo({ top: Math.max(0, top) });
  }, [active]);

  // Phones: after "back to all sections" the list is shown again; focus returns to the section left.
  const backTo = useRef<string | null>(null);
  useEffect(() => {
    if (showPanel || !backTo.current) return;
    const tab = tabs.current[catalog.findIndex((section) => section.code === backTo.current)];
    backTo.current = null;
    tab?.focus();
    tab?.scrollIntoView({ block: 'center' });
  }, [showPanel]);

  // Phones: once the chosen section's categories are shown, bring their top into view.
  const scrollToPanel = useRef(false);
  useEffect(() => {
    if (!showPanel || !scrollToPanel.current) return;
    scrollToPanel.current = false;
    document.getElementById(`${id}-panel-${active}`)?.scrollIntoView({ block: 'start' });
  }, [showPanel, active, id]);

  const choose = (code: string, focus = false) => {
    setActive(code);
    setShowPanel(true);
    // Phones: the categories replace the list, so bring their top into view.
    if (!focus && matchMedia('(max-width: 899px)').matches) {
      scrollToPanel.current = true;
    }
    if (focus) tabs.current[catalog.findIndex((section) => section.code === code)]?.focus();
  };

  // Vertical tabs: arrows move between the sections of the chosen kind, Home and End jump to the ends.
  const onKey = (event: KeyboardEvent<HTMLButtonElement>, code: string) => {
    const index = visible.findIndex((section) => section.code === code);
    const last = visible.length - 1;
    const next = { ArrowDown: index === last ? 0 : index + 1, ArrowUp: index === 0 ? last : index - 1, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    choose(visible[next].code, true);
  };

  const word = query.trim().toLowerCase();
  const results = word
    ? catalog.flatMap((section) => section.items
      .filter((item) => item.name[lang].toLowerCase().includes(word) || section.name[lang].toLowerCase().includes(word))
      .map((item) => ({ section, item })))
    : [];

  const tile = (code: string, name: string, extra?: string, service = false) => {
    const n = open.get(code) ?? 0;
    return (
      <a className={'cat-tile' + (n ? ' has-open' : '')} href={feed('cat=' + code)}>
        <span className="cat-tile-name">{name}</span>
        {extra && <span className="cat-tile-extra">{service && <span className="kind-tag">{t('tagService')}</span>}{extra}</span>}
        <span className="cat-tile-foot">
          {n ? <span className="cat-count">{n}<span className="visually-hidden"> {t('actOpen')}</span></span> : <span className="cat-none">{t('catNoRequests')}</span>}
          <Icon name="arrow" />
        </span>
      </a>
    );
  };

  return (
    <div className="catalog">
      <div className="catalog-search" role="search">
        <label htmlFor={`${id}-q`} className="visually-hidden">{t('catalogSearch')}</label>
        <div className="search-box">
          <Icon name="search" />
          <input id={`${id}-q`} type="search" value={query} placeholder={t('catalogSearchHint')} autoComplete="off"
            onChange={(event) => setQuery(event.target.value)} />
        </div>
      </div>

      {word ? (
        <section className="catalog-results" aria-labelledby={`${id}-results`}>
          <h2 id={`${id}-results`}>{t('catSearchTitle')} <span className="muted" aria-live="polite">· {results.length}</span></h2>
          {results.length === 0 ? (
            <p className="callout"><Icon name="info" />{t('catalogEmpty')} <a href={href(lang, 'buyer/new')}>{t('ctaBuyer')}</a></p>
          ) : (
            <ul className="cat-tiles">
              {results.map(({ section, item }) => <li key={item.code}>{tile(item.code, item.name[lang], section.name[lang], section.kind === 'services')}</li>)}
            </ul>
          )}
        </section>
      ) : (
        <div className={'catalog-shell' + (showPanel ? ' show-panel' : '')}>
          <div className="catalog-nav">
            <div className="kind-switch" role="group" aria-label={t('kindLabel')}>
              {(['goods', 'services'] as const).map((option) => (
                <button key={option} type="button" aria-pressed={kind === option} onClick={() => switchKind(option)}>
                  <Icon name={option === 'goods' ? 'box' : 'wrench'} />
                  {option === 'goods' ? t('kindGoods') : t('kindServices')}
                  <span className="kind-n">{catalogOf(option).length}</span>
                </button>
              ))}
            </div>
            <p className="catalog-nav-title" id={`${id}-sections`}>{t('catAllSections')} · {visible.length}</p>
            <div role="tablist" aria-orientation="vertical" aria-labelledby={`${id}-sections`}>
              {catalog.map((section, index) => {
                const n = sectionOpen(section.code);
                const selected = section.code === active;
                return (
                  <button key={section.code} type="button" role="tab" id={`${id}-tab-${section.code}`} aria-selected={selected}
                    aria-controls={`${id}-panel-${section.code}`} tabIndex={selected ? 0 : -1} hidden={section.kind !== kind}
                    ref={(el) => { tabs.current[index] = el; }}
                    onClick={() => choose(section.code)} onKeyDown={(event) => onKey(event, section.code)}>
                    <span className="cat-ico"><Icon name={section.icon as IconName} /></span>
                    <span className="cat-tab-name">{section.name[lang]}</span>
                    {n > 0 && <span className="cat-count">{n}</span>}
                    <Icon name="chevron" className="icon cat-tab-go" />
                  </button>
                );
              })}
            </div>
          </div>

          {catalog.map((section) => {
            const n = sectionOpen(section.code);
            return (
              <section key={section.code} role="tabpanel" id={`${id}-panel-${section.code}`} aria-labelledby={`${id}-tab-${section.code}`}
                className="catalog-panel" hidden={section.code !== active} data-section={section.code}>
                <button type="button" className="catalog-back btn btn-ghost btn-sm"
                  onClick={() => { backTo.current = section.code; setShowPanel(false); }}>
                  {t('catBackSections')}
                </button>
                <header className="panel-head">
                  <span className="panel-ico"><Icon name={section.icon as IconName} /></span>
                  <div>
                    <h2>{section.name[lang]}</h2>
                    <p className="muted small">{t('catSectionStats', { items: section.items.length, open: n })}</p>
                  </div>
                  <a className="btn btn-secondary btn-sm panel-all" href={feed('section=' + section.code)}>{t('catRequests')} <Icon name="arrow" /></a>
                </header>
                <ul className="cat-tiles">
                  {section.items.map((item) => <li key={item.code}>{tile(item.code, item.name[lang])}</li>)}
                </ul>
                <p className="panel-missing"><Icon name="sparkle" />{t('catMissing')} <a href={href(lang, 'buyer/new')}>{t('ctaBuyer')}</a></p>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
