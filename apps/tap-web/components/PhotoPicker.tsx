'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { Lang } from '@/lib/data.ts';
import { translator } from '@/lib/i18n.ts';
import { checkPhoto, PHOTO_TYPES } from '@/lib/validate.ts';
import { Icon } from '@/components/Icons.tsx';

interface Picked { key: number; url: string; name: string }

// Photos of a product: chosen from the gallery or taken with the camera (the phone offers both).
// Mock-up: files never leave this screen. They are shown from a local object URL and forgotten on reload;
// nothing is uploaded or stored. The real version strips location and other metadata before saving.
export function PhotoPicker({ lang, label, max }: { lang: Lang; label: string; max: number }) {
  const t = translator(lang);
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [photos, setPhotos] = useState<Picked[]>([]);
  const [error, setError] = useState('');
  const urls = useRef<string[]>([]);

  useEffect(() => () => urls.current.forEach((url) => URL.revokeObjectURL(url)), []);

  function add(files: FileList | null) {
    if (!files) return;
    let problem = '';
    const next: Picked[] = [];
    for (const file of Array.from(files)) {
      if (photos.length + next.length >= max) { problem = t('errPhotoMax', { n: max }); break; }
      const verdict = checkPhoto(file.type, file.size);
      if (verdict) { problem = t(verdict); continue; }
      const url = URL.createObjectURL(file);
      urls.current.push(url);
      next.push({ key: Date.now() + next.length, url, name: file.name });
    }
    setPhotos((list) => [...list, ...next]);
    setError(problem);
    if (input.current) input.current.value = '';
  }

  function remove(key: number) {
    setPhotos((list) => {
      const gone = list.find((photo) => photo.key === key);
      if (gone) URL.revokeObjectURL(gone.url);
      return list.filter((photo) => photo.key !== key);
    });
    setError('');
  }

  return (
    <div className="field photo-field">
      <span className="label" id={`${id}-label`}>{label}</span>
      <span className="hint" id={`${id}-hint`}>{t('photoHint', { n: max })}</span>
      <div className="photo-row">
        {photos.map((photo, index) => (
          <figure key={photo.key} className="photo-thumb">
            {/* eslint-disable-next-line @next/next/no-img-element -- local preview of a chosen file */}
            <img src={photo.url} alt={t('photoAlt', { n: index + 1 })} />
            <button type="button" className="photo-remove" aria-label={t('photoRemove', { n: index + 1 })} onClick={() => remove(photo.key)}>×</button>
          </figure>
        ))}
        {photos.length < max && (
          <label className="photo-add">
            <input ref={input} type="file" accept={PHOTO_TYPES.join(',')} multiple className="sr-only"
              aria-labelledby={`${id}-label`} aria-describedby={`${id}-hint ${id}-demo${error ? ` ${id}-error` : ''}`}
              onChange={(event) => add(event.target.files)} />
            <Icon name="camera" />
            <span>{t('photoAdd')}</span>
          </label>
        )}
      </div>
      {error && <span id={`${id}-error`} className="error" role="alert">{error}</span>}
      <span id={`${id}-demo`} className="hint">{t('photoDemo')}</span>
    </div>
  );
}

// Photos already attached to a request or a quote (fictional drawings in the mock-up).
export function PhotoStrip({ photos, alt }: { photos: string[]; alt: string }) {
  if (!photos.length) return null;
  return (
    <span className="photo-row photo-strip">
      {photos.map((src, index) => (
        <a key={src} className="photo-thumb" href={src} target="_blank" rel="noopener">
          {/* eslint-disable-next-line @next/next/no-img-element -- static demo drawing */}
          <img src={src} alt={photos.length > 1 ? `${alt} (${index + 1})` : alt} loading="lazy" />
        </a>
      ))}
    </span>
  );
}
