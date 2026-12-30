import type { Lang } from '@/lib/data.ts';
import { translator } from '@/lib/i18n.ts';
import { LoginForm } from '@/components/LoginForm.tsx';

// The sign-in as on the site (TAP-188): the words of the brand on dark green, the form beside them.
export default async function Login({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  const t = translator(lang);
  return (
    <div className="auth">
      <aside className="auth-aside">
        <p className="auth-big">{t('loginPromo1')} <span>{t('loginPromo2')}</span></p>
        <p>{t('loginPromoText')}</p>
      </aside>
      <section className="auth-card" aria-labelledby="login-title">
        <h1 id="login-title">{t('loginTitle')}</h1>
        <LoginForm lang={lang} />
        <p className="auth-none" id="no-account"><b>{t('noAccount')}</b> {t('noAccountText')}</p>
      </section>
    </div>
  );
}
