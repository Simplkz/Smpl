'use client';

import type { Lang } from '@/lib/data.ts';
import { demoSupplierOfferIds, offers, offersFor, requests, type DemoRequest } from '@/lib/data.ts';
import { demoNow, isSoon } from '@/lib/due.ts';
import { formatDate, href, translator, type Key } from '@/lib/i18n.ts';
import { useSaved } from '@/lib/saved-state.ts';
import { useApprovals, waitingIn } from '@/lib/approval-state.ts';
import { DueBadge } from '@/components/DueBadge.tsx';
import { FeedCard } from '@/components/FeedCard.tsx';
import { categoryName, StatusBadge } from '@/components/Badges.tsx';
import { Icon } from '@/components/Icons.tsx';

// The first page after sign-in (TAP-056, as in /app): what needs a decision, one action each, then the numbers.
export function CabinetHome({ lang, role }: { lang: Lang; role: 'buyer' | 'supplier' }) {
  const t = translator(lang);
  const saved = useSaved();
  const waiting = waitingIn(useApprovals()), asked = role === 'buyer' ? waiting : 0;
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
    ? [[mine.filter((request) => request.status === 'open').length, 'statOpen', 'buyer'], [mine.reduce((sum, request) => sum + offersFor(request.id).length, 0), 'statOffers', 'buyer'], [asked, 'kpApprove', 'buyer/approvals'], [mine.filter((request) => request.status === 'closed').length, 'kpClosed', 'buyer/history']]
    : [[open.filter((request) => !sent.some((offer) => offer.requestId === request.id)).length, 'tlMatching', 'supplier'], [sent.length, 'tlSent', 'supplier/offers'], [saved.length, 'tlSaved', 'supplier/saved']];
  // Work without a step for today is shown too (TAP-075): new requests to answer, my other requests in progress.
  const named = new Set(todo.map(({ request }) => request.id));
  const fresh = role === 'supplier' ? open.filter((request) => !named.has(request.id) && !sent.some((offer) => offer.requestId === request.id)).slice(0, 3) : [];
  const going = role === 'buyer' ? mine.filter((request) => !named.has(request.id) && request.status !== 'closed').slice(0, 4) : [];
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('ovTitle')}</h1>
          <p className="muted">{t('homeToday', { date: formatDate(lang, demoNow) })}</p>
        </div>
        {role === 'buyer'
          ? <a className="btn btn-primary only-phone" href={href(lang, 'buyer/new')}><Icon name="plus" />{t('newRequest')}</a>
          : <a className="btn btn-primary only-phone" href={href(lang, 'supplier')}><Icon name="search" />{t('homeFeed')}</a>}
      </div>
      <ul className="kpis" aria-label={t('homeNumbers')}>
        {tiles.map(([n, label, path]) => <li key={label}><a href={href(lang, path)}><b>{n}</b>{t(label)}</a></li>)}
      </ul>
      <section aria-labelledby="todo-h" className="home-block">
        <h2 id="todo-h">{t('todoTitle')}</h2>
        {todo.length + asked === 0 ? <p className="card">{t('todoEmpty')}</p> : (
          <ul className="list rows">
            {asked > 0 && (
              <li className="todo">
                <div><h3>{t('tdApprove', { n: asked })}</h3><p>{t('tdApproveWhy')}</p></div>
                <a className="btn btn-secondary" href={href(lang, 'buyer/approvals')}>{t('tdApproveGo')}</a>
              </li>
            )}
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
      {fresh.length > 0 && (
        <section aria-labelledby="fresh-h" className="home-block">
          <h2 id="fresh-h">{t('freshTitle')}</h2>
          <ul className="list rows">{fresh.map((request) => <FeedCard key={request.id} lang={lang} request={request} answered={false} />)}</ul>
          <p><a href={href(lang, 'supplier')}>{t('freshAll')}</a></p>
        </section>
      )}
      {going.length > 0 && (
        <section aria-labelledby="going-h" className="home-block">
          <h2 id="going-h">{t('goingTitle')}</h2>
          <ul className="list rows">
            {going.map((request) => (
              <li key={request.id}>
                <div className="row"><span className="muted small">{request.publicNo} · {categoryName(lang, request.category)}</span><StatusBadge lang={lang} status={request.status} /></div>
                <h3><a href={href(lang, `buyer/requests/${request.id}`)}>{request.title[lang]}</a></h3>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
