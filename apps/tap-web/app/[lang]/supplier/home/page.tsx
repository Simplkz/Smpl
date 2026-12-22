import type { Lang } from '@/lib/data.ts';
import { CabinetHome } from '@/components/CabinetHome.tsx';

export default async function Home({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  return <CabinetHome lang={lang} role="supplier" />;
}
