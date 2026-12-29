'use client';

import { useState } from 'react';
import type { Lang } from '@/lib/data.ts';
import { findRequest, offersFor } from '@/lib/data.ts';
import { href, translator, type Key } from '@/lib/i18n.ts';
import { CHOICE, NEED, OFFERS, StageTrack, stageAt, type StageWay } from '@/components/RequestTrack.tsx';
import { OffersPanel } from '@/components/OffersPanel.tsx';
import { Recommendation } from '@/components/Recommendation.tsx';
import { RequestFacts } from '@/components/RequestFacts.tsx';

// One place for a purchase (TAP-176, as in /app): the need and the offers are two stages of this page, the rest are pages with the same stages.
export function RequestWork({ lang, requestId }: { lang: Lang; requestId: string }) {
  const t = translator(lang);
  const request = findRequest(requestId)!, offers = offersFor(requestId).length, { status } = request;
  const at = stageAt[status];
  const [stage, setStage] = useState(offers || status === 'closed' ? OFFERS : NEED);
  const choosing = status === 'open' && offers > 0;
  const now: Key = status === 'closed' ? 'nowClosed' : status === 'expired' ? 'nowExpired' : status === 'draft' ? 'nowDraft' : offers ? 'nowOffers' : 'nowOpen';
  const ways: Record<number, StageWay> = {
    [NEED]: { open: stage === NEED, pick: () => setStage(NEED) },
    [OFFERS]: { open: stage === OFFERS, pick: () => setStage(OFFERS) },
  };
  if (choosing) ways[CHOICE] = { href: href(lang, `buyer/requests/${requestId}/decision`) };
  return (
    <>
      {at !== undefined && (
        <section className="card track-card" aria-label={t('trackTitle')}>
          <StageTrack lang={lang} at={at} closed={status === 'closed'} empty={!offers} ways={ways} />
          <div className="track-now"><p>{t(now, { n: offers })}</p>
            {offers > 0 && <a className="btn btn-secondary" href="#offers" onClick={() => setStage(OFFERS)}>{t('toOffers')}</a>}</div>
        </section>
      )}
      <div id="offers" hidden={stage !== OFFERS} className={choosing ? 'work-grid' : undefined}>
        <div className="work-main"><OffersPanel lang={lang} requestId={requestId} /></div>
        {choosing && <Recommendation lang={lang} requestId={requestId} />}
      </div>
      <div hidden={stage !== NEED}><RequestFacts lang={lang} request={request} forSupplier={false} /></div>
    </>
  );
}
