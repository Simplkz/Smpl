'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import type { Locale } from '@/lib/i18n';

/** Links to the same page in the other language, keeping filters and cursors. */
export function LanguageSwitch({ locale, label }: { locale: Locale; label: string }) {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const other: Locale = locale === 'ru' ? 'kk' : 'ru';
  const path = pathname.replace(/^\/(ru|kk)(?=\/|$)/, `/${other}`);
  return <a href={path + (search ? `?${search}` : '')} lang={other} hrefLang={other}>{label}</a>;
}
