'use client';

import type { Lang } from '@/lib/data.ts';
import { href, translator } from '@/lib/i18n.ts';
import { noticesFor, type Role } from '@/lib/notifications.ts';
import { useReadIds } from '@/lib/read-state.ts';
import { Icon } from '@/components/Icons.tsx';

export function useUnread(role: Role) {
  const read = useReadIds(role);
  return noticesFor(role).filter((n) => !read.includes(n.id)).length;
}

// The bell in the header of a cabinet: its count follows the feed on the same page ("mark all as read" clears it).
export function Bell({ lang, role }: { lang: Lang; role: Role }) {
  const t = translator(lang), unread = useUnread(role);
  return (
    <a className="bell" href={href(lang, role + '/notifications')} aria-label={t('ntfBell', { n: unread })}>
      <Icon name="bell" />{unread > 0 && <span className="bell-count" aria-hidden="true">{unread}</span>}
    </a>
  );
}
