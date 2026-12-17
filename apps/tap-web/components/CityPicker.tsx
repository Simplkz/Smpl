'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { Lang } from '@/lib/data.ts';
import { citiesFor, defaultCity, findCity } from '@/lib/cities.ts';
import { translator } from '@/lib/i18n.ts';
import { Icon } from '@/components/Icons.tsx';

// City choice in the header, a pop-up list like the language choice. The served city (Aktobe during the pilot)
// is selected; picking a city that is not served yet keeps the selection and says so. Nothing is stored.
export function CityPicker({ lang }: { lang: Lang }) {
  const t = translator(lang);
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [city, setCity] = useState(defaultCity.code);
  const [refused, setRefused] = useState('');

  useEffect(() => {
    if (!open) { setRefused(''); return; }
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

  const current = findCity(city) ?? defaultCity;
  const choose = (code: string) => {
    const target = findCity(code);
    if (!target) return;
    if (target.served) { setCity(code); setRefused(''); setOpen(false); document.getElementById(`${id}-button`)?.focus(); }
    else setRefused(code);
  };
  const refusedCity = findCity(refused);

  return (
    <div className="city-picker" ref={box}
      onBlur={(event) => { if (!box.current?.contains(event.relatedTarget as Node | null)) setOpen(false); }}>
      <button type="button" id={`${id}-button`} className="city-toggle" aria-expanded={open} aria-controls={`${id}-panel`}
        aria-label={`${t('cityLabel')}: ${current.name[lang]}`} onClick={() => setOpen((value) => !value)}>
        <Icon name="pin" />
        <span>{current.name[lang]}</span>
        <Icon name="chevron" className="icon lang-chevron" />
      </button>
      <div id={`${id}-panel`} className="city-panel" hidden={!open}>
        <p className="city-head">{t('cityLabel')}</p>
        <ul className="city-list" aria-label={t('cityLabel')}>
          {citiesFor(lang).map((option) => (
            <li key={option.code}>
              <button type="button" aria-pressed={option.code === city} className={option.served ? 'is-served' : 'is-soon'}
                onClick={() => choose(option.code)}>
                <span>{option.name[lang]}</span>
                {option.code === city ? <Icon name="check" className="icon lang-check" />
                  : !option.served && <span className="city-soon">{t('citySoon')}</span>}
              </button>
            </li>
          ))}
        </ul>
        <p className="city-status" role="status">
          {refusedCity && t('cityNotServed', { city: refusedCity.name[lang], served: defaultCity.name[lang] })}
        </p>
      </div>
    </div>
  );
}
