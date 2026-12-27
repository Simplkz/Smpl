import type { Lang } from '@/lib/data.ts';
import { demoSupplierOfferIds, offers, offersFor, requests } from '@/lib/data.ts';
import { findSection, catalog } from '@/lib/catalog.ts';
import { translator, type Key } from '@/lib/i18n.ts';

// Numbers counted from the invented data; each bar has its number beside it.
export function Analytics({ lang, role }: { lang: Lang; role: 'buyer' | 'supplier' }) {
  const t = translator(lang);
  const mine = requests.filter((request) => request.mine), open = requests.filter((request) => request.status === 'open');
  const sent = offers.filter((offer) => demoSupplierOfferIds.includes(offer.id));
  const answers = mine.map((request) => offersFor(request.id).length);
  const tiles: Array<[string | number, Key]> = role === 'buyer'
    ? [[mine.length, 'anRequests'], [answers.reduce((a, b) => a + b, 0), 'anOffers'], [answers.filter(Boolean).length, 'anAnswered']]
    : [[open.length, 'anOpen'], [sent.length, 'anSent'], [sent.filter((offer) => offer.inStock).length, 'anStock']];
  const sectionOf = (code: string) => catalog.find((section) => section.items.some((item) => item.code === code)) ?? findSection(code);
  const counts = new Map<string, number>();
  for (const request of open) { const name = sectionOf(request.category)?.name[lang] ?? request.category; counts.set(name, (counts.get(name) ?? 0) + 1); }
  const bars: Array<[string, number]> = role === 'buyer' ? mine.map((request, i) => [request.title[lang], answers[i] ?? 0]) : [...counts].sort((a, b) => b[1] - a[1]);
  const most = Math.max(1, ...bars.map(([, n]) => n));
  return (
    <>
      <ul className="stats tiles">{tiles.map(([n, label]) => <li key={label} className="stat"><b>{n}</b>{t(label)}</li>)}</ul>
      <section className="card" aria-labelledby="bars-h">
        <h2 id="bars-h">{t(role === 'buyer' ? 'anByRequest' : 'anByCategory')}</h2>
        <ul className="bars">
          {bars.map(([name, n]) => <li key={name}><span>{name}</span><b>{n}</b><i aria-hidden="true"><i style={{ width: `${(n / most) * 100}%` }} /></i></li>)}
        </ul>
        <p className="small muted">{t('anNote')}</p>
      </section>
    </>
  );
}
