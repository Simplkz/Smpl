'use client';

import { useSyncExternalStore } from 'react';

// Saved requests of the demo supplier. Mock-up: kept in memory only, a reload starts again from the demo data.
const initial = ['r202', 'r208'];
let saved: string[] = initial;
const listeners = new Set<() => void>();

export function toggleSaved(id: string) {
  saved = saved.includes(id) ? saved.filter((other) => other !== id) : [...saved, id];
  listeners.forEach((listener) => listener());
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useSaved = (): string[] => useSyncExternalStore(subscribe, () => saved, () => initial);
