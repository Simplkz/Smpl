'use client';

import type { Lang } from '@/lib/data.ts';
import { translator } from '@/lib/i18n.ts';
import { toggleSaved, useSaved } from '@/lib/saved-state.ts';
import { Icon } from '@/components/Icons.tsx';

export function SaveButton({ lang, id, publicNo }: { lang: Lang; id: string; publicNo: string }) {
  const t = translator(lang);
  const on = useSaved().includes(id);
  return (
    <button type="button" className="btn btn-ghost save-btn" aria-pressed={on} onClick={() => toggleSaved(id)}>
      <Icon name="bookmark" />{on ? t('savedOne') : t('saveOne')}<span className="sr-only">: {publicNo}</span>
    </button>
  );
}
