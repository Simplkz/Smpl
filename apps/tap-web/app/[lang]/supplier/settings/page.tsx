import type { Lang } from '@/lib/data.ts';
import { ProfileSettings } from '@/components/ProfileSettings.tsx';

export default async function Settings({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  return <ProfileSettings lang={lang} role="supplier" />;
}