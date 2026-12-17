'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { Lang } from '@/lib/data.ts';
import { defaultCity } from '@/lib/cities.ts';
import { translator } from '@/lib/i18n.ts';
import { Icon } from '@/components/Icons.tsx';

// City in the header (TAP-026): Offerme works only in Aktobe Region, so the pop-up shows Aktobe and says so.
// Nothing is stored.
export function CityPicker({ lang }: { lang: Lang }) {
  const t = translator(lang);
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        document.getElementById(`${id}-button`)?.focus();
      }
    };
    const onPointer = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [open, id]);

  return (
    <div className="city-picker" ref={box}
      onBlur={(event) => { if (!box.current?.contains(event.relatedTarget as Node | null)) setOpen(false); }}>
      <button type="button" id={`${id}-button`} className="city-toggle" aria-expanded={open} aria-controls={`${id}-panel`}
        aria-label={`${t('cityLabel')}: ${defaultCity.name[lang]}`} onClick={() => setOpen((value) => !value)}>
        <Icon name="pin" />
        <span>{defaultCity.name[lang]}</span>
        <Icon name="chevron" className="icon lang-chevron" />
      </button>
      <div id={`${id}-panel`} className="city-panel" hidden={!open}>
        <p className="city-head">{t('cityLabel')}</p>
        <ul className="city-list" aria-label={t('cityLabel')}>
          <li>
            <button type="button" aria-pressed="true" className="is-served"
              onClick={() => { setOpen(false); document.getElementById(`${id}-button`)?.focus(); }}>
              <span>{defaultCity.name[lang]}</span>
              <Icon name="check" className="icon lang-check" />
            </button>
          </li>
        </ul>
        <p className="city-region"><Icon name="info" />{t('regionOnly')}</p>
      </div>
    </div>
  );
}
