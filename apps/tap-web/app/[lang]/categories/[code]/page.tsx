import type { Lang } from '@/lib/data.ts';
import { categories, langs } from '@/lib/data.ts';
import { categoryPages, findCategoryPage } from '@/lib/content.ts';
import { createHref, href, translator } from '@/lib/i18n.ts';

export const dynamicParams = false;
export function generateStaticParams() {
  return langs.flatMap((lang) => categoryPages.map((page) => ({ lang, code: page.code })));
}

export default async function CategoryPage({ params }: { params: Promise<{ lang: Lang; code: string }> }) {
  const { lang, code } = await params;
  const t = translator(lang);
  const page = findCategoryPage(code);
  if (!page) return <p>{t('notFound')}</p>;
  return (
    <article className="article article-wide">
      <a className="crumb" href={href(lang, 'catalog') + '#' + page.code}>{t('backCatalog')}</a>
      <p className="eyebrow plain">{t('categoriesTitle')}</p>
      <h1>{categories.find((category) => category.code === page.code)?.name[lang]}</h1>
      <p className="lead">{page.intro[lang]}</p>
      <div className="grid-2">
        <section className="card">
          <h2>{t('catTypical')}</h2>
          <ul>{page.typical.map((item) => <li key={item.ru}>{item[lang]}</li>)}</ul>
        </section>
        <section className="card">
          <h2>{t('catSpecify')}</h2>
          <ul>{page.specify.map((item) => <li key={item.ru}>{item[lang]}</li>)}</ul>
        </section>
      </div>
      <p className="actions">
        <a className="btn btn-primary" href={createHref(lang)}>{t('catCta')}</a>
        <a className="btn btn-secondary" href={href(lang, 'supplier') + '?section=' + page.code}>{t('catRequests')}</a>
      </p>
    </article>
  );
}
