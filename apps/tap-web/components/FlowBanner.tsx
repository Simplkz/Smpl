'use client';

import { useEffect, useRef, useState } from 'react';
import type { Lang } from '@/lib/data.ts';
import { flowBot, flowPics, flowSky, flowStop } from '@/lib/flow.ts';
import { translator, type Key } from '@/lib/i18n.ts';

const inside = (html: string) => ({ dangerouslySetInnerHTML: { __html: html } }); // our own drawings from lib/flow.ts

// The way of a request (TAP-115 on the site): a robot runs from step to step and does the work. It rests out of sight, stops
// by its button and never starts for people who asked their device for less motion.
export function FlowBanner({ lang }: { lang: Lang }) {
  const t = translator(lang);
  const box = useRef<HTMLDivElement>(null);
  const [moving, setMoving] = useState(false);
  const [still, setStill] = useState(false);
  const [away, setAway] = useState(false);
  useEffect(() => {
    if (!box.current || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    setMoving(true);
    const seen = new IntersectionObserver((entries) => setAway(!entries.at(-1)?.isIntersecting));
    seen.observe(box.current);
    return () => seen.disconnect();
  }, []);
  const step = (n: number, again = false) => (
    <li key={again ? `again-${n}` : n} className={`flow-step flow-at${n}${again ? ' flow-again' : ''}`} aria-hidden={again || undefined}>
      <svg className="flow-pic" viewBox="0 0 240 190" aria-hidden="true" focusable="false" {...inside(flowPics[n - 1] ?? '')} />
      <div>
        <span className="flow-name"><span className="flow-num" aria-hidden="true">{n}</span>{t(`flow${n}` as Key)}</span>
        <span className="flow-text">{t(`flow${n}t` as Key)}</span>
      </div>
    </li>
  );
  return (
    <div ref={box} className={'flow' + (moving ? ' is-moving' : '') + (still ? ' is-still' : '') + (away ? ' is-away' : '')}>
      <div className="flow-sky" aria-hidden="true"><svg viewBox="0 0 1200 120" preserveAspectRatio="xMidYMin slice" focusable="false" {...inside(flowSky)} /></div>
      {/* On a phone the robot runs on from the last step to the first one, so both ends stand twice while it moves. */}
      <ol className="flow-line" aria-label={t('flowLabel')}>{moving && step(5, true)}{[1, 2, 3, 4, 5].map((n) => step(n))}{moving && step(1, true)}</ol>
      <div className="flow-bot" aria-hidden="true"><svg viewBox="0 0 240 190" focusable="false" {...inside(flowBot)} /></div>
      {moving && (
        <button type="button" className="flow-stop" aria-pressed={still} aria-label={t('flowStop')} onClick={() => setStill((x) => !x)}>
          <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" {...inside(flowStop)} />
        </button>
      )}
    </div>
  );
}
