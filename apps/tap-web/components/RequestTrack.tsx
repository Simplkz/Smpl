import type { Lang, RequestStatus } from '@/lib/data.ts';
import { translator, type Key } from '@/lib/i18n.ts';
import { Icon } from '@/components/Icons.tsx';

const names: Key[] = ['trackDraft', 'trackCheck', 'trackOffers', 'trackChoice', 'trackDone'];
const place: Partial<Record<RequestStatus, number>> = { draft: 0, open: 2, expired: 3, closed: 4 };

// Where a request is now and what happens next. A closed one has every step behind it.
export function RequestTrack({ lang, status, offers }: { lang: Lang; status: RequestStatus; offers: number }) {
  const t = translator(lang);
  const at = place[status];
  if (at === undefined) return null;
  const closed = status === 'closed';
  const now: Key = closed ? 'nowClosed' : status === 'expired' ? 'nowExpired' : status === 'draft' ? 'nowDraft' : offers ? 'nowOffers' : 'nowOpen';
  return (
    <section className="card track-card" aria-label={t('trackTitle')}>
      <ol className="track">
        {names.map((name, i) => (
          <li key={name} className={i < at || closed ? 'is-done' : undefined} aria-current={i === at ? 'step' : undefined}>
            <span className="track-dot" aria-hidden="true">{i < at || closed ? <Icon name="check" /> : i + 1}</span>
            <span className="track-name">{t(name)}</span>
          </li>
        ))}
      </ol>
      <p>{t(now, { n: offers })}</p>
      {offers > 0 && <a className="btn btn-secondary" href="#offers">{t('toOffers')}</a>}
    </section>
  );
}
