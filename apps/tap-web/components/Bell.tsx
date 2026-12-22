'use client';

import type { Lang } from '@/lib/data.ts';
import { href, translator } from '@/lib/i18n.ts';
import { noticesFor, type Role } from '@/lib/notifications.ts';
import { useReadIds } from '@/lib/read-state.ts';
import { Icon } from '@/components/Icons.tsx';

// The bell in the cabinet bar: its count follows the feed on the same page ("mark all as read" clears it).
export function Bell({ lang, role }: { lang: Lang; role: Role }) {
  const t = translator(lang);
  const read = useReadIds(role);
  const unread = noticesFor(role).filter((n) => !read.includes(n.id)).length;
  return (
    <a className="btn btn-ghost btn-sm bell" href={href(lang, role + '/notifications')}>
      <Icon name="bell" /><span aria-hidden="true">{t('ntfTitle')}</span><span className="sr-only">{t('ntfBell', { n: unread })}</span>{unread > 0 && <span className="bell-count" aria-hidden="true">{unread}</span>}
    </a>
  );
}