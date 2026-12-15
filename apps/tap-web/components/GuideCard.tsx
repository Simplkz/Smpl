import type { Guide } from '@/lib/content.ts';
import type { Lang } from '@/lib/data.ts';
import { href, translator } from '@/lib/i18n.ts';

export function GuideCard({ lang, guide }: { lang: Lang; guide: Guide }) {
  const t = translator(lang);
  return (
    <li>
      <p className="eyebrow small">{guide.audience === 'buyer' ? t('guideForBuyer') : t('guideForSupplier')}</p>
      <h3>{guide.title[lang]}</h3>
      <p>{guide.summary[lang]}</p>
      <a href={href(lang, `guides/${guide.slug}`)}>{t('guideRead')} →</a>
    </li>
  );
}
