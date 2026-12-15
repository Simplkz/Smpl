import type { Lang } from '@/lib/data.ts';
import { translator } from '@/lib/i18n.ts';
import { NewRequestForm } from '@/components/NewRequestForm.tsx';

export default async function NewRequest({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  const t = translator(lang);
  return (
    <>
      <div className="page-head"><h1>{t('newTitle')}</h1></div>
      <NewRequestForm lang={lang} />
    </>
  );
}
