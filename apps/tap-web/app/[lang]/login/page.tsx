import type { Lang } from '@/lib/data.ts';
import { href, translator } from '@/lib/i18n.ts';
import { LoginForm } from '@/components/LoginForm.tsx';
import { Icon } from '@/components/Icons.tsx';

export default async function Login({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  const t = translator(lang);
  return (
    <div className="auth">
      <section className="auth-card" aria-labelledby="login-title">
        <h1 id="login-title">{t('loginTitle')}</h1>
        <p className="muted">{t('loginLead')}</p>
        <LoginForm lang={lang} />
      </section>
      <aside className="auth-aside" aria-labelledby="no-account">
        <h2 id="no-account">{t('noAccount')}</h2>
        <p>{t('noAccountText')}</p>
        <ul className="checks">
          <li><Icon name="check" />{t('freeCheck1')}</li>
          <li><Icon name="check" />{t('freeCheck3')}</li>
        </ul>
        <a className="link-arrow" href={href(lang, 'guides')}>{t('guidesAll')} <Icon name="arrow" /></a>
      </aside>
    </div>
  );
}
