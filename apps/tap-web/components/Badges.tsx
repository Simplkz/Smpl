import type { Lang, RequestStatus } from '@/lib/data.ts';
import { categories } from '@/lib/data.ts';
import { translator } from '@/lib/i18n.ts';

export function StatusBadge({ lang, status }: { lang: Lang; status: RequestStatus }) {
  const t = translator(lang);
  return <span className={'badge ' + (status === 'open' ? 'badge-open' : 'badge-muted')}>{t(`status_${status}`)}</span>;
}

export function categoryName(lang: Lang, code: string) {
  return categories.find((category) => category.code === code)?.name[lang] ?? code;
}
