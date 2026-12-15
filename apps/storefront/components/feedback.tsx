import type { Questions, Reviews } from '@/lib/api';
import { dictionary, legacyHref, type Locale } from '@/lib/i18n';
import { shortDate } from '@/lib/site';
import { RatingLine, Stars } from './reputation';

export function ReviewsSection({ reviews, locale, moreHref }: { reviews: Reviews; locale: Locale; moreHref: string | null }) {
  const t = dictionary(locale);
  const { summary } = reviews;
  return (
    <section className="section" id="reviews" aria-labelledby="reviews-title">
      <h2 id="reviews-title">{t.reviewsTitle}</h2>
      <p><RatingLine summary={summary} locale={locale} /></p>
      {summary.count ? (
        <dl className="distribution">
          {(['5', '4', '3', '2', '1'] as const).map((star) => (
            <div key={star}>
              <dt>{star}★</dt>
              <dd><meter min={0} max={summary.count} value={summary.distribution[star]} aria-label={`${star}★`} /></dd>
              <dd>{summary.distribution[star]}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {reviews.items.length ? (
        <ul className="feed spaced">
          {reviews.items.map((review) => (
            <li key={review.id}>
              <Stars rating={review.rating} locale={locale} />{' '}
              <span className="meta"><time dateTime={review.createdAt}>{shortDate(locale, review.createdAt)}</time>{review.edited ? ` · ${t.edited}` : ''}</span>
              {review.text ? <p translate="no">{review.text}</p> : null}
              {review.reply ? (
                <div className="reply">
                  <span className="meta">{t.sellerReply} · <time dateTime={review.reply.at}>{shortDate(locale, review.reply.at)}</time></span>
                  <p translate="no">{review.reply.text}</p>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : <p className="muted">{t.noReviews}</p>}
      {moreHref ? <p className="pages"><a className="button secondary" href={moreHref}>{t.moreReviews}</a></p> : null}
      <p className="meta">{t.reviewNote}</p>
    </section>
  );
}

export function QuestionsSection({ questions, locale, productRef, moreHref }: {
  questions: Questions; locale: Locale; productRef: string; moreHref: string | null;
}) {
  const t = dictionary(locale);
  return (
    <section className="section" id="questions" aria-labelledby="questions-title">
      <div className="section-heading">
        <h2 id="questions-title">{t.questionsTitle}{questions.total ? ` · ${questions.total}` : ''}</h2>
        <a className="button secondary" href={legacyHref(`/products/${productRef}#questions`, locale)}>{t.askQuestion}</a>
      </div>
      {questions.items.length ? (
        <ul className="feed">
          {questions.items.map((question) => (
            <li key={question.id}>
              <p translate="no"><strong>{question.text}</strong></p>
              <span className="meta"><time dateTime={question.createdAt}>{shortDate(locale, question.createdAt)}</time></span>
              {question.answer ? (
                <div className="reply">
                  <span className="meta">{t.sellerReply} · <time dateTime={question.answer.at}>{shortDate(locale, question.answer.at)}</time>
                    {question.answer.edited ? ` · ${t.edited}` : ''}</span>
                  <p translate="no">{question.answer.text}</p>
                </div>
              ) : <p className="meta">{t.awaitingAnswer}</p>}
            </li>
          ))}
        </ul>
      ) : <p className="muted">{t.noQuestions}</p>}
      {moreHref ? <p className="pages"><a className="button secondary" href={moreHref}>{t.moreQuestions}</a></p> : null}
    </section>
  );
}
