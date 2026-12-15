import type { Metadata } from 'next';
import { dictionary, locales, type Locale } from './i18n';

/** Public origin used in canonical, hreflang and sitemap URLs. */
export const siteUrl = (process.env.SMPL_SITE_URL ?? 'http://127.0.0.1:3020').replace(/\/$/, '');

export function absolute(path: string) {
  return siteUrl + path;
}

/** Canonical and hreflang alternates for a path that exists in both languages. */
export function localizedMetadata(locale: Locale, path: string, title: string, description?: string): Metadata {
  const languages = Object.fromEntries(locales.map((code) => [code === 'kk' ? 'kk-KZ' : 'ru-KZ', absolute(`/${code}${path}`)]));
  return {
    title,
    description,
    alternates: { canonical: absolute(`/${locale}${path}`), languages: { ...languages, 'x-default': absolute(`/ru${path}`) } },
    openGraph: { title, description, locale: dictionary(locale).intlLocale.replace('-', '_'), siteName: 'Smpl' },
  };
}

export function money(locale: Locale, minor: string) {
  return new Intl.NumberFormat(dictionary(locale).intlLocale, { style: 'currency', currency: 'KZT' }).format(Number(minor) / 100);
}

export function shortDate(locale: Locale, value: string) {
  return new Intl.DateTimeFormat(dictionary(locale).intlLocale, {
    day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Oral',
  }).format(new Date(value));
}

export function count(locale: Locale, value: string | number) {
  return new Intl.NumberFormat(dictionary(locale).intlLocale).format(typeof value === 'string' ? BigInt(value) : value);
}

export function percent(locale: Locale, part: number, total: number) {
  return new Intl.NumberFormat(dictionary(locale).intlLocale, { style: 'percent', maximumFractionDigits: 0 }).format(part / total);
}
