import type { Lang } from '@/lib/data.ts';
import { pricesPage } from '@/lib/front.ts';
import { Front } from '@/components/Front.tsx';

// The plans of the suppliers, the site's own page (TAP-188).
export default async function Pricing({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  return <Front lang={lang} html={pricesPage[lang]} />;
}
