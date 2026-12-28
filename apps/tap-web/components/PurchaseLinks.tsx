'use client';

import type { Lang } from '@/lib/data.ts';
import { useApprovals, waitingIn } from '@/lib/approval-state.ts';
import { href, translator } from '@/lib/i18n.ts';

// The preparation and the approvals open from "Purchases" and not from the menu (TAP-137).
export function PurchaseLinks({ lang }: { lang: Lang }) {
  const t = translator(lang);
  const waits = waitingIn(useApprovals());
  return (
    <div className="actions purchase-links">
      <a className="btn btn-secondary" href={href(lang, 'buyer/research')}>{t('prepAhead')}</a>
      <a className="btn btn-secondary" href={href(lang, 'buyer/approvals')}>{t('navApprovals')}
        {waits > 0 && <><span className="menu-n" aria-hidden="true">{waits}</span><span className="sr-only"> ({t('tdApprove', { n: waits })})</span></>}</a>
    </div>
  );
}
