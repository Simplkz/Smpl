import type { RatingSummary, Reputation } from '@/lib/api';
import { dictionary, type Locale } from '@/lib/i18n';
import { percent } from '@/lib/site';

export function Stars({ rating, locale }: { rating: number; locale: Locale }) {
  const rounded = Math.round(rating);
  return (
    <span className="stars" role="img" aria-label={dictionary(locale).starsLabel(rating.toLocaleString(dictionary(locale).intlLocale))}>
      {'★'.repeat(rounded)}{'☆'.repeat(5 - rounded)}
    </span>
  );
}

export function RatingLine({ summary, locale }: { summary: Pick<RatingSummary, 'count' | 'average'>; locale: Locale }) {
  const t = dictionary(locale);
  if (!summary.count || !summary.average) return <span className="muted">{t.noRatings}</span>;
  const average = Number(summary.average);
  return (
    <span><Stars rating={average} locale={locale} /> <strong>{average.toLocaleString(t.intlLocale, { maximumFractionDigits: 1 })}</strong>{' '}
      <span className="muted">· {t.ratingsCount(summary.count)}</span></span>
  );
}

export function ReputationCard({ reputation, locale, sellerName, storeHref, headingLevel = 'h2' }: {
  reputation: Reputation; locale: Locale; sellerName?: string; storeHref?: string; headingLevel?: 'h2' | 'h3';
}) {
  const t = dictionary(locale);
  const Heading = headingLevel;
  const metric = (label: string, part: number, total: number, measured = true) => (
    <div key={label}>
      <dt>{label}</dt>
      <dd>{measured && total ? `${percent(locale, part, total)} · ${part}/${total}` : t.notMeasured}</dd>
    </div>
  );
  const { metrics } = reputation;
  return (
    <section className="card reputation" aria-labelledby="reputation-title">
      <Heading id="reputation-title">{t.reputationTitle}</Heading>
      {sellerName ? <p><strong translate="no">{sellerName}</strong>{storeHref ? <> · <a href={storeHref}>{t.storePage}</a></> : null}</p> : null}
      <div className="reputation-head">
        {reputation.status === 'rated' && reputation.level
          ? <span className="level-badge">{t.level(reputation.level)}
            <span className="level-scale" aria-hidden="true">{[1, 2, 3, 4, 5].map((step) => <span key={step} className={step <= reputation.level! ? 'on' : ''} />)}</span>
          </span>
          : <span className="level-badge">{t.insufficient}</span>}
        <span className="muted">{t.salesWindow(reputation.sales, reputation.windowDays)}</span>
      </div>
      {reputation.status !== 'rated' ? <p className="muted">{t.insufficientHint}</p> : null}
      <p><span className="muted">{t.buyerRating}:</span> <RatingLine summary={reputation.ratings} locale={locale} /></p>
      <dl className="metrics">
        {metric(t.metricCompletion, metrics.completion.count, metrics.completion.total)}
        {metric(t.metricLate, metrics.lateShipments.count, metrics.lateShipments.total)}
        {metric(t.metricCancellations, metrics.cancellations.count, metrics.cancellations.total)}
        {metric(t.metricClaims, metrics.claims.count, metrics.claims.total, metrics.claims.measured)}
      </dl>
      <p className="meta">{t.handling(reputation.handlingDays)}</p>
    </section>
  );
}
