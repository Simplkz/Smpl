'use client';

import { useEffect, useRef } from 'react';
import type { Lang } from '@/lib/data.ts';
import { frontText } from '@/lib/front.ts';

const money = (value: number) => String(value).replace(/\B(?=(\d{3})+$)/g, ' ') + ' ₸';

// A page of the site as it is (lib/front.ts). The only thing that answers is the button of the product window: it shows the other
// of the two invented offers, as on the site. Without scripts the finished picture stands there and the button stays hidden.
export function Front({ lang, html }: { lang: Lang; html: string }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const desk = box.current?.querySelector('[data-desk]');
    const turn = desk?.querySelector<HTMLButtonElement>('[data-desk-turn]');
    if (!desk || !turn) return;
    let goal: 'sum' | 'days' = 'sum';
    const onTurn = () => {
      goal = goal === 'sum' ? 'days' : 'sum';
      const rows = [...desk.querySelectorAll<HTMLElement>('[data-sum]')];
      const best = [...rows].sort((a, b) => Number(a.dataset[goal]) - Number(b.dataset[goal]))[0]!;
      for (const row of rows) row.classList.toggle('is-best', row === best);
      desk.querySelector('[data-desk-sum]')!.textContent = money(Number(best.dataset.sum));
      desk.querySelector('[data-desk-why]')!.textContent = frontText[lang][goal === 'sum' ? 'desk.why' : 'desk.whyDays'];
      turn.textContent = frontText[lang][goal === 'sum' ? 'desk.byDays' : 'desk.bySum'];
    };
    turn.hidden = false;
    turn.addEventListener('click', onTurn);
    return () => turn.removeEventListener('click', onTurn);
  }, [lang]);
  return <div ref={box} className="front" dangerouslySetInnerHTML={{ __html: html }} />;
}
