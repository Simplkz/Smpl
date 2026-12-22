import type { DemoRequest, Lang } from '@/lib/data.ts';
import { findCatalogItem } from '@/lib/catalog.ts';
import { formatDate, formatMoney, href, translator } from '@/lib/i18n.ts';
import { DueBadge } from '@/components/DueBadge.tsx';
import { SaveButton } from '@/components/SaveButton.tsx';

// One open request in a supplier's list, without the buyer's name and contacts.
export function FeedCard({ lang, request, answered }: { lang: Lang; request: DemoRequest; answered: boolean }) {
  const t = translator(lang);
  const place = findCatalogItem(request.category);
  return (
    <li>
      <div className="row">
        <span className="muted small">{place?.section.kind === 'services' && <span className="kind-tag">{t('tagService')}</span>}{request.publicNo} · {place?.section.name[lang]} · {place?.item.name[lang]}</span>
        <span className="badges">
          <DueBadge lang={lang} due={request.offersDueAt} />
          {answered && <span className="badge badge-ok">{t('answeredShort')}</span>}
        </span>
      </div>
      <h3>{request.title[lang]}</h3>
      <div className="meta">
        <span>{request.city[lang]}</span>
        <span>{t('fItems')}: {request.items.length}</span>
        <span>{t('colDue')}: {formatDate(lang, request.offersDueAt, true)}</span>
        {request.budgetVisible && request.budgetMinor !== null && <span>{t('budget')}: {formatMoney(lang, request.budgetMinor)}</span>}
        <span>{t('buyer')}: {t('buyerHidden').toLowerCase()}</span>
      </div>
      <div className="actions">
        <a className={'btn ' + (answered ? 'btn-secondary' : 'btn-primary')} href={href(lang, `supplier/requests/${request.id}`)}>
          {answered ? t('viewMyOffer') : t('answer')}<span className="sr-only">: {request.publicNo}</span>
        </a>
        <SaveButton lang={lang} id={request.id} publicNo={request.publicNo} />
      </div>
    </li>
  );
}
