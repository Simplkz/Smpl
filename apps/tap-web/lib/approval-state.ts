'use client';

import { useSyncExternalStore } from 'react';
import { approvals, type Approval, type Outcome } from '@/lib/preparation.ts';

// Decisions on purchases. Mock-up: kept in memory only, a reload starts again from the demo data.
let now: Approval[] = approvals;
const listeners = new Set<() => void>();

export function decide(id: string, outcome: Outcome, remark = '') {
  now = now.map((x) => (x.id === id ? { ...x, outcome, remark: remark ? { ru: remark, kk: remark, en: remark } : undefined } : x));
  listeners.forEach((listener) => listener());
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useApprovals = (): Approval[] => useSyncExternalStore(subscribe, () => now, () => approvals);
export const waitingIn = (list: Approval[]) => list.filter((x) => x.side === 'waiting' && !x.outcome).length;
