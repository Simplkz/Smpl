'use client';

import { useEffect, useId, useState } from 'react';
import { usePathname } from 'next/navigation';
import type { Lang } from '@/lib/data.ts';
import { href } from '@/lib/i18n.ts';
import { Icon } from '@/components/Icons.tsx';

// The second header row (TAP-039): the catalogue under the logo and the request search beside it. The words open
// the request feed, which reads ?q=… from the address; forms post nowhere, so the page moves itself. Nothing is stored.
export function HeaderSearch({ lang, labels }: {
  lang: Lang; labels: { catalog: string; find: string; go: string; hint: string };
}) {
  const id = useId();
  const path = usePathname() ?? '';
  const section = path.split('/')[2] ?? '';
  const [words, setWords] = useState('');

  // The field shows the words of the feed that is open and is empty elsewhere.
  useEffect(() => {
    const onFeed = section === 'supplier' && (path.split('/')[3] ?? '') === '';
    setWords(onFeed ? (new URLSearchParams(window.location.search).get('q') ?? '').slice(0, 100) : '');
  }, [path, section]);

  // As on the site (TAP-188): the search stands on the pages of the open requests, not over every page.
  if (section !== 'catalog' && section !== 'categories') return null;
  return (
    <div className="wrap header-search">
      <a className="btn btn-primary header-catalog" href={href(lang, 'catalog')} aria-current={section === 'catalog' ? 'page' : undefined}>
        <Icon name="grid" /><span className="header-catalog-text">{labels.catalog}</span>
      </a>
      <form className="header-find" role="search" aria-labelledby={`${id}-label`} onSubmit={(event) => {
        event.preventDefault();
        const query = words.trim().slice(0, 100);
        window.location.assign(href(lang, 'supplier') + (query ? '?q=' + encodeURIComponent(query) : ''));
      }}>
        <label id={`${id}-label`} htmlFor={`${id}-q`} className="sr-only">{labels.find}</label>
        <input id={`${id}-q`} type="search" name="q" maxLength={100} autoComplete="off" placeholder={labels.hint}
          value={words} onChange={(event) => setWords(event.target.value)} />
        <button type="submit" className="btn btn-primary header-find-go">
          <Icon name="search" /><span className="header-find-text">{labels.go}</span>
        </button>
      </form>
    </div>
  );
}
