'use client';

import type { Lang } from '@/lib/data.ts';
import { demoSupplierOfferIds, offers, offersFor, requests, type DemoRequest } from '@/lib/data.ts';
import { demoNow, isSoon } from '@/lib/due.ts';
import { formatDate, href, translator, type Key } from '@/lib/i18n.ts';
import { useSaved } from '@/lib/saved-state.ts';
import { DueBadge } from '@/components/DueBadge.tsx';
import { Icon } from '@/components/Icons.tsx';

// The first page after sign-in (TAP-056, as in /app): what needs a decision, one action each, then the numbers.
export function CabinetHome({ lang, role }: { lang: Lang; role: 'buyer' | 'supplier' }) {
  const t = translator(lang);
  const saved = useSaved();
  const sent = offers.filter((offer) => demoSupplierOfferIds.includes(offer.id));
  const mine = requests.filter((request) => request.mine);
  const open = requests.filter((request) => request.status === 'open');
  const todo: Array<{ request: DemoRequest; text: string; action: Key; path: string }> = role === 'buyer'
    ? mine.filter((request) => request.status === 'open').map((request) => {
      const n = offersFor(request.id).length;
      return { request, text: n ? t('tdCompare', { n }) : t('tdNoOffers'), action: n ? 'tdCompareGo' as Key : 'tdOpen' as Key, path: `buyer/requests/${request.id}` };
    })
    : open.filter((request) => saved.includes(request.id) && isSoon(request.offersDueAt) && !sent.some((offer) => offer.requestId === request.id))
      .map((request) => ({ request, text: t('tdSaved'), action: 'answer' as Key, path: `supplier/requests/${request.id}` }));
  const tiles: Array<[number, Key, string]> = role === 'buyer'
    ? [[mine.filter((request) => request.status === 'open').length, 'statOpen', 'buyer'], [mine.reduce((sum, request) => sum + offersFor(request.id).length, 0), 'statOffers', 'buyer']]
    : [[open.filter((request) => !sent.some((offer) => offer.requestId === request.id)).length, 'tlMatching', 'supplier'], [sent.length, 'tlSent', 'supplier/offers'], [saved.length, 'tlSaved', 'supplier/saved']];
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('ovTitle')}</h1>
          <p className="muted">{t('homeToday', { date: formatDate(lang, demoNow) })}</p>
        </div>
        {role === 'buyer'
          ? <a className="btn btn-primary" href={href(lang, 'buyer/new')}><Icon name="plus" />{t('newRequest')}</a>
          : <a className="btn btn-primary" href={href(lang, 'supplier')}><Icon name="search" />{t('homeFeed')}</a>}
      </div>
      <section aria-labelledby="todo-h" className="home-block">
        <h2 id="todo-h">{t('todoTitle')}</h2>
        {todo.length === 0 ? <p className="card">{t('todoEmpty')}</p> : (
          <ul className="list">
            {todo.map(({ request, text, action, path }) => (
              <li key={request.id} className="todo">
                <div>
                  <h3>{text}</h3>
                  <p>{request.title[lang]}</p>
                  <div className="meta"><span>{request.publicNo}</span><DueBadge lang={lang} due={request.offersDueAt} /></div>
                </div>
                <a className="btn btn-secondary" href={href(lang, path)}>{t(action)}<span className="sr-only">: {request.publicNo}</span></a>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="nums-h" className="home-block">
        <h2 id="nums-h">{t('homeNumbers')}</h2>
        <ul className="stats tiles">
          {tiles.map(([n, label, path]) => <li key={label}><a className="stat" href={href(lang, path)}><b>{n}</b>{t(label)}</a></li>)}
        </ul>
      </section>
    </>
  );
}
