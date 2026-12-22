import type { Lang } from '@/lib/data.ts';
import { daysLeft, msLeft } from '@/lib/due.ts';
import { translator } from '@/lib/i18n.ts';

// Days left in words that need no plural forms; the last two days stand out.
export function DueBadge({ lang, due }: { lang: Lang; due: string }) {
  const t = translator(lang);
  const days = daysLeft(due);
  if (msLeft(due) <= 0) return <span className="badge badge-muted">{t('dueOver')}</span>;
  return <span className={'badge' + (days < 2 ? ' badge-warn' : '')}>{days ? t('dueDays', { n: days }) : t('dueToday')}</span>;
}
