'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { Lang } from '@/lib/data.ts';
import { translator } from '@/lib/i18n.ts';
import { checkPhoto, PHOTO_TYPES } from '@/lib/validate.ts';
import { Icon } from '@/components/Icons.tsx';

interface Picked { key: number; url: string; name: string }

const MAX_SIDE = 1600;

// Draws the photo again on a canvas and keeps only the pixels: location, camera and phone details (EXIF and
// similar metadata) are not copied, and big photos are scaled down. Returns null for a file that is not a picture.
async function withoutMetadata(file: File): Promise<Blob | null> {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.86));
  } catch {
    return null;
  }
}
// Photos of a product: chosen from the gallery or taken with the camera (the phone offers both).
// Mock-up: files never leave this screen. They are shown from a local object URL and forgotten on reload;
// nothing is uploaded or stored. Location and other metadata are removed on the device right away;
// the real version repeats this on the server.
export function PhotoPicker({ lang, label, max }: { lang: Lang; label: string; max: number }) {
  const t = translator(lang);
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [photos, setPhotos] = useState<Picked[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const urls = useRef<string[]>([]);

  useEffect(() => () => urls.current.forEach((url) => URL.revokeObjectURL(url)), []);

  async function add(files: FileList | null) {
    if (!files) return;
    const chosen = Array.from(files);
    if (input.current) input.current.value = '';
    setBusy(true);
    let problem = '';
    const next: Picked[] = [];
    for (const file of chosen) {
      if (photos.length + next.length >= max) { problem = t('errPhotoMax', { n: max }); break; }
      const verdict = checkPhoto(file.type, file.size);
      if (verdict) { problem = t(verdict); continue; }
      const clean = await withoutMetadata(file);
      if (!clean) { problem = t('errPhotoBroken'); continue; }
      const url = URL.createObjectURL(clean);
      urls.current.push(url);
      next.push({ key: Date.now() + next.length, url, name: file.name });
    }
    setPhotos((list) => [...list, ...next]);
    setError(problem);
    setBusy(false);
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
              onChange={(event) => { void add(event.target.files); }} />
            <Icon name="camera" />
            <span>{t('photoAdd')}</span>
          </label>
        )}
      </div>
      {busy && <span className="hint" role="status">{t('photoProcessing')}</span>}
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
