import type { Lang } from '@/lib/data.ts';
import { catalog, catalogItemCount } from '@/lib/catalog.ts';
import { createHref, href, translator } from '@/lib/i18n.ts';
import { CatalogBrowser } from '@/components/CatalogBrowser.tsx';
import { Icon } from '@/components/Icons.tsx';

export default async function CatalogPage({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  const t = translator(lang);
  return (
    <>
      <div className="page-head">
        <div>
          <p className="eyebrow plain">{t('catalogStats', { sections: catalog.length, items: catalogItemCount })}</p>
          <h1>{t('catalogTitle')}</h1>
          <p className="lead">{t('catalogLead')}</p>
        </div>
        <a className="btn btn-primary" href={createHref(lang)}>{t('ctaBuyer')}</a>
      </div>
      <p className="note"><Icon name="info" />{t('catalogExcluded')}</p>
      <CatalogBrowser lang={lang} />
    </>
  );
}
