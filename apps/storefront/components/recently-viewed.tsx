'use client';

import { useEffect, useState } from 'react';

// Stored only on this device. Prices are not kept: they may change, so the product page shows the current one.
const key = 'smpl.recentlyViewed.v1';
const limit = 12;
const ref = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const photo = /^\/v1\/catalog\/photos\/[0-9a-f-]{36}$/i;

interface Viewed { ref: string; name: string; photoUrl?: string }

function read(): Viewed[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is Viewed => typeof item?.ref === 'string' && ref.test(item.ref)
      && typeof item.name === 'string' && (item.photoUrl === undefined || (typeof item.photoUrl === 'string' && photo.test(item.photoUrl))))
      .slice(0, limit);
  } catch {
    return [];
  }
}

function write(items: Viewed[]) {
  try {
    localStorage.setItem(key, JSON.stringify(items.slice(0, limit)));
  } catch { /* Storage can be disabled; the list is optional. */ }
}

export function TrackView({ product }: { product: Viewed }) {
  useEffect(() => {
    write([{ ref: product.ref, name: product.name, photoUrl: product.photoUrl }, ...read().filter((item) => item.ref !== product.ref)]);
  }, [product.ref, product.name, product.photoUrl]);
  return null;
}

export function RecentlyViewed({ locale, title, clearLabel, exclude }: {
  locale: string; title: string; clearLabel: string; exclude?: string;
}) {
  const [items, setItems] = useState<Viewed[]>([]);
  useEffect(() => {
    setItems(read().filter((item) => item.ref !== exclude));
  }, [exclude]);
  if (!items.length) return null;
  return (
    <section className="section" aria-labelledby="recent-title">
      <div className="section-heading">
        <h2 id="recent-title">{title}</h2>
        <button type="button" className="secondary" onClick={() => { write([]); setItems([]); }}>{clearLabel}</button>
      </div>
      <ul className="recent-list">
        {items.map((item) => (
          <li key={item.ref}>
            <a href={`/${locale}/products/${item.ref}`}>
              {item.photoUrl ? <img src={item.photoUrl} alt="" width={176} height={132} loading="lazy" decoding="async" /> : null}
              <span translate="no">{item.name}</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
