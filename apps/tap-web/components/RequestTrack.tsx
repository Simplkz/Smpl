import type { Lang, RequestStatus } from '@/lib/data.ts';
import { translator, type Key } from '@/lib/i18n.ts';
import { Icon } from '@/components/Icons.tsx';

const names: Key[] = ['trackDraft', 'trackOffers', 'trackChoice', 'trackApprove', 'trackDone'];
const place: Partial<Record<RequestStatus, number>> = { draft: 0, open: 1, expired: 2, closed: 4 };

/** "Step 2 of 5: Prices" for the list of purchases. */
export function stepOf(lang: Lang, status: RequestStatus) {
  const t = translator(lang), at = place[status];
  return at === undefined ? t(`status_${status}`) : status === 'closed' ? t('stepsDone') : t('stepN', { n: at + 1, name: t(names[at]) });
}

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
