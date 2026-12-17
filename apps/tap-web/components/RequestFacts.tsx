import type { DemoRequest, Lang } from '@/lib/data.ts';
import { units } from '@/lib/data.ts';
import { formatDate, formatMoney, formatQty, translator } from '@/lib/i18n.ts';
import { isService } from '@/lib/catalog.ts';
import { categoryName } from '@/components/Badges.tsx';
import { PhotoStrip } from '@/components/PhotoPicker.tsx';

// The same card for both sides; `forSupplier` applies the visibility rules of the supplier projection.
export function RequestFacts({ lang, request, forSupplier }: { lang: Lang; request: DemoRequest; forSupplier: boolean }) {
  const t = translator(lang);
  const unit = (code: string) => units.find((item) => item.code === code)?.name[lang] ?? code;
  const service = isService(request.category);
  const showBudget = request.budgetMinor !== null && (!forSupplier || request.budgetVisible);
  return (
    <section className="card" aria-labelledby={`facts-${request.id}`}>
      <h2 id={`facts-${request.id}`}>{t('requestInfo')}</h2>
      <dl className="facts">
        <dt>{t('fCategory')}</dt><dd>{categoryName(lang, request.category)}</dd>
        <dt>{t('fCity')}</dt><dd>{request.city[lang]}</dd>
        {forSupplier && <><dt>{t('buyer')}</dt><dd>{t('buyerHidden')}</dd></>}
        <dt>{t('published')}</dt><dd>{formatDate(lang, request.publishedAt, true)}</dd>
        <dt>{t('dueAt')}</dt><dd>{formatDate(lang, request.offersDueAt, true)}</dd>
        <dt>{t('neededBy')}</dt><dd>{formatDate(lang, request.neededBy)}</dd>
        <dt>{service ? t('fPlace') : t('fDelivery')}</dt><dd>{t(`${service ? 'place' : 'delivery'}_${request.deliveryWanted}`)}</dd>
        <dt>{t('vatNeeded')}</dt><dd>{request.vatInvoiceNeeded ? t('yes') : t('no')}</dd>
        {showBudget && (
          <>
            <dt>{t('budget')}</dt>
            <dd>{formatMoney(lang, request.budgetMinor as number)}{!forSupplier &&
              <span className="muted small"> · {request.budgetVisible ? t('budgetShown') : t('budgetHidden')}</span>}</dd>
          </>
        )}
      </dl>
      <h3 style={{ marginTop: 16 }}>{service ? t('fWorks') : t('fItems')}</h3>
      <ol>
        {request.items.map((item) => (
          <li key={item.id}>
            <b>{item.title[lang]}</b> - {formatQty(lang, item.qty)} {unit(item.unit)}
            <span className="muted small"> · {item.specs[lang]}{item.analogsAllowed ? ' · ' + t('analogsOk') : ''}</span>
            {item.photos && <PhotoStrip photos={item.photos} alt={t('buyerPhotoAlt', { name: item.title[lang] })} />}
          </li>
        ))}
      </ol>
      {request.note[lang] && <p className="muted">{request.note[lang]}</p>}
    </section>
  );
}
