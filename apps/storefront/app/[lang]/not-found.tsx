import { lang } from 'next/root-params';
import { dictionary, isLocale } from '@/lib/i18n';

export default async function NotFound() {
  const value = await lang();
  const locale = isLocale(value) ? value : 'ru';
  const t = dictionary(locale);
  return (
    <div className="empty-state">
      <h1>{t.notFoundTitle}</h1>
      <p>{t.notFoundText}</p>
      <a className="button" href={`/${locale}/catalog`}>{t.backToCatalog}</a>
    </div>
  );
}
