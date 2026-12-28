import type { Lang } from '@/lib/data.ts';
import { langs } from '@/lib/data.ts';
import { defaultCity } from '@/lib/cities.ts';
import { href, translator } from '@/lib/i18n.ts';
import { Icon } from '@/components/Icons.tsx';

const langNames: Record<Lang, string> = { ru: 'Русский', kk: 'Қазақша', en: 'English' };

// Profile settings of a cabinet (TAP-024): the interface language and the city. One light theme, no choice (TAP-040).
// Nothing is kept or sent anywhere.
export function ProfileSettings({ lang, role }: { lang: Lang; role: 'buyer' | 'supplier' }) {
  const t = translator(lang);
  return (
    <div className="settings">
      <div className="page-head">
        <div>
          <h1>{t('settingsTitle')}</h1>
          <p className="muted">{t('settingsLead')}</p>
        </div>
      </div>
      <div className="grid-2">
        <section className="card settings-card" aria-labelledby="settings-lang">
          <h2 id="settings-lang">{t('settingsLang')}</h2>
          <ul className="settings-langs">
            {langs.map((code) => (
              <li key={code}>
                <a href={href(code, `${role}/settings`)} hrefLang={code} lang={code} aria-current={code === lang ? 'true' : undefined}>
                  {langNames[code]}{code === lang && <Icon name="check" />}
                </a>
              </li>
            ))}
          </ul>
        </section>
        <section className="card settings-card" aria-labelledby="settings-city">
          <h2 id="settings-city">{t('cityLabel')}</h2>
          <p className="settings-city"><Icon name="pin" /><b>{defaultCity.name[lang]}</b></p>
          <p className="hint">{t('regionOnly')}</p>
        </section>
        {role === 'buyer' && (
          <section className="card settings-card" aria-labelledby="settings-suppliers">
            <h2 id="settings-suppliers">{t('mySuppliers')}</h2>
            <p>{t('mySuppliersLead')}</p>
            <a className="btn btn-secondary" href={href(lang, 'buyer/suppliers')}>{t('open')}<span className="sr-only">: {t('mySuppliers')}</span></a>
          </section>
        )}
      </div>
    </div>
  );
}
