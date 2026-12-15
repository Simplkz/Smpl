import type { Lang } from '@/lib/data.ts';
import { href, translator } from '@/lib/i18n.ts';

export default async function Home({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  const t = translator(lang);
  return (
    <>
      <section className="hero">
        <h1>{t('homeTitle')}</h1>
        <p className="lead">{t('homeLead')}</p>
        <div className="actions">
          <a className="btn btn-primary" href={href(lang, 'buyer/new')}>{t('ctaBuyer')}</a>
          <a className="btn btn-secondary" href={href(lang, 'supplier')}>{t('ctaSupplier')}</a>
        </div>
      </section>
      <section aria-labelledby="how">
        <h2 id="how">{t('howTitle')}</h2>
        <ol className="steps">
          <li>{t('step1')}</li>
          <li>{t('step2')}</li>
          <li>{t('step3')}</li>
        </ol>
        <p className="muted">{t('notPlatform')}</p>
      </section>
    </>
  );
}
