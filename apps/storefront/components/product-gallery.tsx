'use client';

import { useState } from 'react';

interface Labels { gallery: string; photoOf: string[] }

/**
 * The product photos: one large image and, when there are several, a row of thumbnail buttons.
 * The server renders the first photo, so the page shows it without JavaScript; the buttons switch photos
 * once the page is interactive. `labels.photoOf[i]` is the spoken name of photo i + 1 ("Фото 2 из 5").
 */
export function ProductGallery({ photos, name, labels }: { photos: string[]; name: string; labels: Labels }) {
  const [selected, setSelected] = useState(0);
  const current = Math.min(selected, photos.length - 1);
  if (!photos.length) {
    return <div className="gallery"><div className="product-photo placeholder" aria-hidden="true">Smpl</div></div>;
  }
  return (
    <div className="gallery">
      <img src={photos[current]} alt={photos.length > 1 ? `${name}. ${labels.photoOf[current]}` : name}
        width={640} height={480} fetchPriority={current === 0 ? 'high' : 'auto'} decoding="async" />
      {photos.length > 1 ? (
        <ul className="gallery-thumbs" aria-label={labels.gallery}>
          {photos.map((photo, index) => (
            <li key={photo}>
              <button type="button" aria-pressed={index === current} aria-label={labels.photoOf[index]}
                onClick={() => setSelected(index)}>
                <img src={photo} alt="" width={64} height={48} loading="lazy" decoding="async" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
