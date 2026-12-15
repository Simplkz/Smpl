import type { Guide } from '@/lib/content.ts';
import type { Lang } from '@/lib/data.ts';
import { href, translator } from '@/lib/i18n.ts';
import { Icon } from '@/components/Icons.tsx';

// The whole card is clickable through the title link; the arrow line is decoration.
export function GuideCard({ lang, guide }: { lang: Lang; guide: Guide }) {
  const t = translator(lang);
  return (
    <li className="card-link">
      <p style={{ marginBottom: 14 }}>
        <span className={'badge ' + (guide.audience === 'buyer' ? 'badge-brand' : 'badge-warn')}>
          {guide.audience === 'buyer' ? t('guideForBuyer') : t('guideForSupplier')}
        </span>
      </p>
      <h3><a href={href(lang, `guides/${guide.slug}`)}>{guide.title[lang]}</a></h3>
      <p>{guide.summary[lang]}</p>
      <span className="more" aria-hidden="true">{t('guideRead')} <Icon name="arrow" /></span>
    </li>
  );
}
