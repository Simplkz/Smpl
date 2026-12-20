'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { usePathname } from 'next/navigation';
import type { Lang } from '@/lib/data.ts';
import { requests } from '@/lib/data.ts';
import { catalog, catalogOf, findSection } from '@/lib/catalog.ts';
import type { CatalogKind } from '@/lib/catalog.ts';
import { href, translator } from '@/lib/i18n.ts';
import { Icon, type IconName } from '@/components/Icons.tsx';

// The catalogue as a drop-down under the header (TAP-035), on every page: a "Catalogue" button opens the sections
// of goods or services on the left and the categories of the chosen one on the right; on phones the list and the
// categories take turns. A category opens the supplier feed filtered by it, the same as a tile of the catalogue page.
// Disclosure pattern: Escape returns focus to the button; a click outside, a link or another page closes it.
export function CatalogMenu({ lang }: { lang: Lang }) {
  const t = translator(lang);
  const id = useId();
  const path = usePathname() ?? '';
  const box = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const timer = useRef<number>(0);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(catalog[0].code);
  const [showItems, setShowItems] = useState(false); // phones: the list or the categories
  const [query, setQuery] = useState('');
  const kind: CatalogKind = findSection(active)?.kind ?? 'goods';
  const visible = catalogOf(kind);
  const section = findSection(active) ?? catalog[0];

  const counts = new Map<string, number>();
  for (const request of requests) {
    if (request.status === 'open') counts.set(request.category, (counts.get(request.category) ?? 0) + 1);
  }
  const feed = (params: string) => href(lang, 'supplier') + '?' + params;

  const close = (focusButton = false) => {
    window.clearTimeout(timer.current);
    setOpen(false);
    if (focusButton) toggle.current?.focus();
  };

  // A new page closes the panel.
  useEffect(() => { setOpen(false); }, [path]);

  useEffect(() => {
    if (!open) return;
    search.current?.focus();
    const onKey = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') close(true); };
    const onPointer = (event: PointerEvent) => { if (!box.current?.contains(event.target as Node)) close(); };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [open]);

  const wide = () => matchMedia('(min-width: 760px)').matches;
  const pick = (code: string, enter: boolean) => {
    setActive(code);
    if (enter) {
      setShowItems(true);
      // After the render: the heading of the chosen section takes the focus, so Tab goes on to its categories.
      window.setTimeout(() => document.getElementById(`${id}-title`)?.focus(), 0);
    }
  };
  const onHover = (code: string) => {
    // A short pause, so that a pointer crossing the list on its way to a category does not switch the section.
    if (!wide()) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => pick(code, false), 150);
  };
  const onKey = (event: KeyboardEvent<HTMLButtonElement>, code: string) => {
    const index = visible.findIndex((s) => s.code === code);
    const last = visible.length - 1;
    const next = { ArrowDown: index === last ? 0 : index + 1, ArrowUp: index === 0 ? last : index - 1, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    document.getElementById(`${id}-s-${visible[next].code}`)?.focus();
    if (wide()) pick(visible[next].code, false);
  };
  const switchKind = (next: CatalogKind) => {
    if (next === kind) return;
    setActive(catalogOf(next)[0].code);
    setShowItems(false);
  };

  const word = query.trim().toLowerCase();
  const results = word
    ? catalog.flatMap((s) => s.items
      .filter((item) => item.name[lang].toLowerCase().includes(word) || s.name[lang].toLowerCase().includes(word))
      .map((item) => ({ section: s, item }))).slice(0, 60)
    : [];
  const count = (code: string) => {
    const n = counts.get(code) ?? 0;
    return n ? <span className="cm-count">{n}<span className="visually-hidden"> {t('actOpen')}</span></span> : null;
  };

  return (
    <div className="cm" ref={box}>
      <button type="button" ref={toggle} className="cm-toggle" aria-expanded={open} aria-controls={`${id}-panel`}
        onClick={() => (open ? close() : setOpen(true))}>
        <Icon name="grid" />
        <span>{t('navCatalog')}</span>
        <Icon name="chevron" className="icon cm-chevron" />
      </button>
      <div id={`${id}-panel`} className="cm-panel" role="region" aria-labelledby={`${id}-head`} hidden={!open}
        onClick={(event) => { if ((event.target as HTMLElement).closest('a')) close(); }}>
        <div className="wrap cm-inner">
          <div className="cm-head">
            <h2 id={`${id}-head`}>{t('catalogTitle')}</h2>
            <div className="cm-search search-box" role="search">
              <Icon name="search" />
              <label htmlFor={`${id}-q`} className="visually-hidden">{t('catalogSearch')}</label>
              <input id={`${id}-q`} ref={search} type="search" value={query} placeholder={t('catalogSearchHint')} autoComplete="off"
                onChange={(event) => setQuery(event.target.value)} />
            </div>
            <a className="btn btn-ghost btn-sm" href={href(lang, 'catalog')}>{t('catalogFull')}</a>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => close(true)}>{t('menuClose')}</button>
          </div>

          {word ? (
            <div className="cm-results">
              <p className="muted small" aria-live="polite">{t('catSearchTitle')} · {results.length}</p>
              {results.length === 0
                ? <p className="callout"><Icon name="info" />{t('catalogEmpty')} <a href={href(lang, 'buyer/new')}>{t('ctaBuyer')}</a></p>
                : (
                  <ul className="cm-found">
                    {results.map(({ section: s, item }) => (
                      <li key={item.code}>
                        <a href={feed('cat=' + item.code)}>{item.name[lang]}</a>
                        <span className="muted small"> - {s.name[lang]}</span> {count(item.code)}
                      </li>
                    ))}
                  </ul>
                )}
            </div>
          ) : (
            <div className={'cm-body' + (showItems ? ' show-items' : '')}>
              <div className="cm-nav">
                <div className="kind-switch" role="group" aria-label={t('kindLabel')}>
                  {(['goods', 'services'] as const).map((option) => (
                    <button key={option} type="button" aria-pressed={kind === option} onClick={() => switchKind(option)}>
                      <Icon name={option === 'goods' ? 'box' : 'wrench'} />
                      {option === 'goods' ? t('kindGoods') : t('kindServices')}
                    </button>
                  ))}
                </div>
                <ul className="cm-sections">
                  {visible.map((s) => (
                    <li key={s.code}>
                      <button type="button" id={`${id}-s-${s.code}`} className="cm-section" aria-controls={`${id}-items`}
                        aria-current={s.code === active ? 'true' : undefined}
                        onClick={() => pick(s.code, true)} onKeyDown={(event) => onKey(event, s.code)}
                        onMouseEnter={() => onHover(s.code)} onMouseLeave={() => window.clearTimeout(timer.current)}>
                        <span className="cat-ico"><Icon name={s.icon as IconName} /></span>
                        <span className="cm-section-name">{s.name[lang]}</span>
                        <Icon name="chevron" className="icon cm-go" />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
              <section id={`${id}-items`} className="cm-items" aria-labelledby={`${id}-title`}>
                <button type="button" className="btn btn-ghost btn-sm cm-back"
                  onClick={() => { setShowItems(false); window.setTimeout(() => document.getElementById(`${id}-s-${section.code}`)?.focus(), 0); }}>
                  {t('catBackSections')}
                </button>
                <h3 id={`${id}-title`} tabIndex={-1}>{section.name[lang]}</h3>
                <p><a className="cm-all" href={feed('section=' + section.code)}>{t('catRequests')} <Icon name="arrow" /></a></p>
                <ul className="cm-list">
                  {section.items.map((item) => (
                    <li key={item.code}><a href={feed('cat=' + item.code)}>{item.name[lang]}</a> {count(item.code)}</li>
                  ))}
                </ul>
              </section>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
