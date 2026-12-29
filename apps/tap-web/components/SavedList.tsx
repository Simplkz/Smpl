'use client';

import type { Lang } from '@/lib/data.ts';
import { demoSupplierOfferIds, offers, requests } from '@/lib/data.ts';
import { href, translator } from '@/lib/i18n.ts';
import { useSaved } from '@/lib/saved-state.ts';
import { FeedCard } from '@/components/FeedCard.tsx';

export function SavedList({ lang }: { lang: Lang }) {
  const t = translator(lang);
  const saved = useSaved();
  const mine = offers.filter((offer) => demoSupplierOfferIds.includes(offer.id)).map((offer) => offer.requestId);
  const list = requests.filter((request) => saved.includes(request.id));
  if (!list.length) return <div className="card"><p>{t('savedEmpty')}</p><a className="btn btn-secondary" href={href(lang, 'supplier')}>{t('homeFeed')}</a></div>;
  return <ul className="list rows" aria-label={t('savedTitle')}>{list.map((request) => <FeedCard key={request.id} lang={lang} request={request} answered={mine.includes(request.id)} />)}</ul>;
}
