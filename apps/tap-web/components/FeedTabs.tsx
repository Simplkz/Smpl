import type { Lang } from '@/lib/data.ts';
import { href, translator } from '@/lib/i18n.ts';

// One feed of a supplier: what fits, saved and answered are its tabs (TAP-137).
export function FeedTabs({ lang, now }: { lang: Lang; now: '' | 'saved' | 'offers' }) {
  const t = translator(lang);
  return (
    <nav className="feed-tabs" aria-label={t('supplierTitle')}>
      {([['', 'feedFits'], ['saved', 'savedTitle'], ['offers', 'myOffersTitle']] as const).map(([path, label]) => (
        <a key={label} className="btn btn-secondary" href={href(lang, path ? `supplier/${path}` : 'supplier')} aria-current={path === now ? 'page' : undefined}>{t(label)}</a>
      ))}
    </nav>
  );
}
