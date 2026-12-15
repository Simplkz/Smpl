import type { Lang } from '@/lib/data.ts';
import { href, translator } from '@/lib/i18n.ts';
import { ResetForm } from '@/components/LoginForm.tsx';

export default async function Reset({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  const t = translator(lang);
  return (
    <div className="auth auth-single">
      <section className="auth-card" aria-labelledby="reset-title">
        <a className="crumb" href={href(lang, 'login')}>{t('resetBack')}</a>
        <h1 id="reset-title">{t('resetTitle')}</h1>
        <p className="muted">{t('resetLead')}</p>
        <ResetForm lang={lang} />
      </section>
    </div>
  );
}
