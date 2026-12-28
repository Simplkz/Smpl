import type { Lang } from '@/lib/data.ts';
import { translator } from '@/lib/i18n.ts';
import { FeedTabs } from '@/components/FeedTabs.tsx';
import { SupplierFeed } from '@/components/SupplierFeed.tsx';

export default async function SupplierHome({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  const t = translator(lang);
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('supplierTitle')}</h1>
          <p className="muted">{t('supplierCats')}</p>
        </div>
      </div>
      <FeedTabs lang={lang} now="" />
      <SupplierFeed lang={lang} />
    </>
  );
}
