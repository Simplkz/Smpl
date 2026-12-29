import type { Lang, RequestStatus } from '@/lib/data.ts';
import { translator, type Key } from '@/lib/i18n.ts';
import { Icon } from '@/components/Icons.tsx';

// The six stages of a purchase (TAP-176), the same on every page of the way.
const names: Key[] = ['trackDraft', 'trackMarket', 'trackOffers', 'trackChoice', 'trackApprove', 'trackDone'];
export const NEED = 0, MARKET = 1, OFFERS = 2, CHOICE = 3, APPROVAL = 4, REPORT = 5;
export const stageAt: Partial<Record<RequestStatus, number>> = { draft: NEED, open: OFFERS, expired: CHOICE, closed: REPORT };

/** "Step 3 of 6: Quotes" for the list of purchases. */
export function stepOf(lang: Lang, status: RequestStatus) {
  const t = translator(lang), at = stageAt[status];
  return at === undefined ? t(`status_${status}`) : status === 'closed' ? t('stepsDone') : t('stepN', { n: at + 1, name: t(names[at]!) });
}

/** Where to go from a stage: another page, or another part of this one. */
export type StageWay = { href: string } | { open: boolean; pick: () => void };

// Where a purchase is now. The market is a separate preparation: a request made without it shows the stage as skipped.
// A request closed without offers had no choice and no approval either.
export function StageTrack({ lang, at, closed = false, empty = false, ways = {} }: { lang: Lang; at: number; closed?: boolean; empty?: boolean; ways?: Record<number, StageWay> }) {
  const t = translator(lang);
  return (
    <ol className="track">
      {names.map((name, i) => {
        const skipped = (i === MARKET && at > MARKET) || (closed && empty && i > MARKET && i < REPORT), done = !skipped && (i < at || closed), way = ways[i];
        const body = (
          <>
            <span className="track-dot" aria-hidden="true">{skipped ? '-' : done ? <Icon name="check" /> : i + 1}</span>
            <span className="track-name">{t(name)}</span>
            {(skipped || done) && <span className="sr-only"> ({t(skipped ? 'stageSkipped' : 'stageDone')})</span>}
          </>
        );
        return (
          <li key={name} className={skipped ? 'is-skipped' : done ? 'is-done' : undefined} aria-current={i === at ? 'step' : undefined}>
            {!way ? <span className="track-go">{body}</span>
              : 'href' in way ? <a className="track-go" href={way.href}>{body}</a>
                : <button type="button" className="track-go" aria-pressed={way.open} onClick={way.pick}>{body}</button>}
          </li>
        );
      })}
    </ol>
  );
}
