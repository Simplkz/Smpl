import { Suspense } from 'react';
import type { Category } from '@/lib/api';
import { dictionary, legacyHref, type Locale } from '@/lib/i18n';
import { LanguageSwitch } from './language-switch';

export function Header({ locale, categories }: { locale: Locale; categories: Category[] }) {
  const t = dictionary(locale);
  const other: Locale = locale === 'ru' ? 'kk' : 'ru';
  return (
    <header className="masthead">
      <div className="shell masthead-top">
        <a className="brand" href={`/${locale}`} aria-label={`Smpl — ${t.home}`}>
          <span className="brand-mark" aria-hidden="true">s</span>Smpl
        </a>
        <form className="search" action={`/${locale}/catalog`} method="get" role="search" aria-label={t.searchLabel}>
          <label className="visually-hidden" htmlFor="site-search">{t.searchPlaceholder}</label>
          <input id="site-search" type="search" name="q" maxLength={100} placeholder={t.searchPlaceholder} autoComplete="off" />
          <button type="submit">{t.searchButton}</button>
        </form>
        <div className="masthead-tools">
          <details className="city">
            <summary aria-label={`${t.city}: ${t.cityName}`}>
              <span aria-hidden="true">📍</span><span>{t.cityName}</span>
            </summary>
            <div className="city-panel"><p>{t.cityNote}</p></div>
          </details>
          <Suspense fallback={<a href={`/${other}`} lang={other} hrefLang={other}>{t.otherLanguage}</a>}>
            <LanguageSwitch locale={locale} label={t.otherLanguage} />
          </Suspense>
        </div>
      </div>
      <nav className="main-nav" aria-label={t.mainNavigation}>
        <ul className="shell">
          <li><a href={`/${locale}/catalog`}>{t.nav.catalog}</a></li>
          {categories.map((category) => (
            <li key={category.slug}>
              <a href={`/${locale}/catalog?category=${encodeURIComponent(category.slug)}`}>
                {t.categoryNames[category.slug] ?? category.name}
              </a>
            </li>
          ))}
          <li><a href={legacyHref('/favorites', locale)}>{t.nav.favorites}</a></li>
          <li><a href={legacyHref('/orders', locale)}>{t.nav.orders}</a></li>
          <li><a href={legacyHref('/cart', locale)}>{t.nav.cart}</a></li>
          <li><a href={legacyHref('/', locale)}>{t.nav.cabinet}</a></li>
        </ul>
      </nav>
    </header>
  );
}
