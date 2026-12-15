import type { Lang } from '@/lib/data.ts';
import { href, translator } from '@/lib/i18n.ts';
import { SupplierFeed } from '@/components/SupplierFeed.tsx';

export default async function SupplierHome({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  const t = translator(lang);
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('supplierTitle')}</h1>
          <p className="muted">{t('supplierCompany')} · {t('supplierCats')}</p>
        </div>
        <a className="btn btn-secondary" href={href(lang, 'supplier/offers')}>{t('myOffersTitle')}</a>
      </div>
      <SupplierFeed lang={lang} />
    </>
  );
}
