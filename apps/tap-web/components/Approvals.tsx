'use client';

import { useRef, useState } from 'react';
import type { Lang } from '@/lib/data.ts';
import { decide, useApprovals } from '@/lib/approval-state.ts';
import { formatDate, href, translator } from '@/lib/i18n.ts';
import type { Approval, Outcome } from '@/lib/preparation.ts';

const look: Record<Outcome, string> = { approved: 'badge badge-ok', returned: 'badge badge-warn', recalled: 'badge' };

// Decisions inside a company (TAP-123 on the site): what waits for me, what I sent, what is decided.
export function Approvals({ lang }: { lang: Lang }) {
  const t = translator(lang);
  const all = useApprovals();
  const [remark, setRemark] = useState('');
  const [wrong, setWrong] = useState(false);
  const [said, setSaid] = useState('');
  const field = useRef<HTMLTextAreaElement>(null);
  const waiting = all.filter((x) => x.side === 'waiting' && !x.outcome), sent = all.filter((x) => x.side === 'sent' && !x.outcome), done = all.filter((x) => x.outcome);

  function finish(x: Approval, outcome: Outcome) {
    if (outcome === 'returned' && !remark.trim()) { setWrong(true); field.current?.focus(); return; }
    decide(x.id, outcome, outcome === 'recalled' ? '' : remark.trim());
    setSaid(`${x.what[lang]}: ${t(`apOut_${outcome}`)}`);
    setWrong(false);
    if (outcome !== 'recalled') setRemark('');
  }
  const head = (x: Approval) => (
    <>
      <h3>{x.path ? <a href={href(lang, x.path)}>{x.what[lang]}</a> : x.what[lang]}</h3>
      <div className="meta"><span>{t('apVersion', { n: x.no })}</span><span>{t(x.side === 'waiting' ? 'apFrom' : 'apTo', { who: x.who[lang] })}</span><span>{formatDate(lang, x.at)}</span></div>
    </>
  );
  return (
    <>
      <div role="status">{said && <p className="notice notice-ok">{said}</p>}</div>
      <section aria-labelledby="ap-wait" className="home-block">
        <h2 id="ap-wait">{t('apWaiting')}</h2>
        {waiting.length === 0 ? <p className="card">{t('apNoWaiting')}</p> : waiting.map((x) => (
          <div key={x.id} className="card">
            {head(x)}
            {x.note && <p>{x.note[lang]}</p>}
            <div className="field">
              <label htmlFor="ap-remark">{t('apRemark')}</label>
              <textarea id="ap-remark" ref={field} rows={3} maxLength={2000} value={remark} aria-invalid={wrong || undefined} aria-describedby={wrong ? 'ap-hint ap-error' : 'ap-hint'} onChange={(event) => { setRemark(event.target.value); setWrong(false); }} />
              <span id="ap-hint" className="hint">{t('apRemarkHint')}</span>
              {wrong && <span id="ap-error" className="error">{t('apRemarkNeeded')}</span>}
            </div>
            <div className="actions">
              <button type="button" className="btn btn-primary" onClick={() => finish(x, 'approved')}>{t('apApprove')}</button>
              <button type="button" className="btn btn-secondary" onClick={() => finish(x, 'returned')}>{t('apReturn')}</button>
            </div>
            <p className="small muted">{t('apInside')}</p>
          </div>
        ))}
      </section>
      <section aria-labelledby="ap-sent" className="home-block">
        <h2 id="ap-sent">{t('apSentByYou')}</h2>
        {sent.length === 0 ? <p className="card">{t('apNoSent')}</p> : (
          <ul className="list">
            {sent.map((x) => <li key={x.id} className="todo"><div><span className="badge badge-warn">{t('apOnWay')}</span>{head(x)}</div>
              <button type="button" className="btn btn-secondary" onClick={() => finish(x, 'recalled')}>{t('apRecall')}<span className="sr-only">: {x.what[lang]}</span></button></li>)}
          </ul>
        )}
      </section>
      <section aria-labelledby="ap-done" className="home-block">
        <h2 id="ap-done">{t('apDone')}</h2>
        <ul className="list">
          {done.map((x) => <li key={x.id}><span className={look[x.outcome!]}>{t(`apOut_${x.outcome!}`)}</span>{head(x)}
            {x.outcome !== 'recalled' && <p className="small muted">{t('apDecidedBy', { who: t('apYou') })}</p>}{x.remark && <p>{x.remark[lang]}</p>}</li>)}
        </ul>
      </section>
    </>
  );
}
