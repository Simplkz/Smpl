import type { Lang } from '@/lib/data.ts';
import { translator } from '@/lib/i18n.ts';
import { NotificationFeed, NotificationSettings } from '@/components/Notifications.tsx';

// Notifications of the supplier cabinet: the feed and the channel settings (mock-up, fictional data).
export default async function Notifications({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  const t = translator(lang);
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('ntfTitle')}</h1>
          <p className="muted">{t('ntfNote')}</p>
        </div>
      </div>
      <div className="ntf-grid">
        <NotificationFeed lang={lang} role="supplier" />
        <NotificationSettings lang={lang} role="supplier" />
      </div>
    </>
  );
}