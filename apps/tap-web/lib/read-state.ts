'use client';

import { useSyncExternalStore } from 'react';
import { noticesFor, type Role } from '@/lib/notifications.ts';

// Which notifications are read, shared by the account menu and the feed on the same page.
// Mock-up: kept in memory only, so a reload starts again from the demo data (nothing is stored).
const initial = (role: Role) => noticesFor(role).filter((n) => n.read).map((n) => n.id);
const state: Record<Role, string[]> = { buyer: initial('buyer'), supplier: initial('supplier') };
const listeners = new Set<() => void>();

export function markRead(role: Role, ids: string[]) {
  const next = [...new Set([...state[role], ...ids])];
  if (next.length === state[role].length) return;
  state[role] = next;
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export function useReadIds(role: Role): string[] {
  return useSyncExternalStore(subscribe, () => state[role], () => state[role]);
}
