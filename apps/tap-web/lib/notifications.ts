// Fictional notifications for the mock-ups (no real data, see data.ts).
// Data minimisation: a notification carries only the event, the request number and the category.
// No company names, people, phones or prices: the details open inside the cabinet after sign-in.
import { findRequest, type Lang } from './data.ts';
import { catalogName } from './catalog.ts';
import type { Key } from './i18n.ts';

export type Role = 'buyer' | 'supplier';
export type NoticeKind = 'new_request' | 'new_offer' | 'offer_updated' | 'deadline' | 'chosen';

export interface DemoNotice {
  id: string;
  role: Role;
  kind: NoticeKind;
  requestId: string;
  at: string; // ISO, shown in Asia/Aqtobe
  read: boolean;
}

// Which events each side can receive; the settings list is built from this.
export const eventsFor: Record<Role, NoticeKind[]> = {
  buyer: ['new_offer', 'offer_updated', 'deadline'],
  supplier: ['new_request', 'chosen', 'deadline'],
};

export const notices: DemoNotice[] = [
  { id: 'nb4', role: 'buyer', kind: 'deadline', requestId: 'r101', at: '2026-12-16T04:00:00Z', read: false },
  { id: 'nb2', role: 'buyer', kind: 'new_offer', requestId: 'r102', at: '2026-12-15T09:30:00Z', read: false },
  { id: 'nb1', role: 'buyer', kind: 'new_offer', requestId: 'r101', at: '2026-12-15T09:00:00Z', read: false },
  { id: 'nb3', role: 'buyer', kind: 'offer_updated', requestId: 'r101', at: '2026-12-15T05:40:00Z', read: true },
  { id: 'ns3', role: 'supplier', kind: 'chosen', requestId: 'r101', at: '2026-12-16T05:15:00Z', read: false },
  { id: 'ns1', role: 'supplier', kind: 'new_request', requestId: 'r202', at: '2026-12-15T07:20:00Z', read: false },
  { id: 'ns2', role: 'supplier', kind: 'new_request', requestId: 'r201', at: '2026-12-15T06:00:00Z', read: false },
  { id: 'ns4', role: 'supplier', kind: 'new_request', requestId: 'r102', at: '2026-12-15T03:10:00Z', read: true },
];

export const noticesFor = (role: Role) => notices.filter((notice) => notice.role === role);
export const unreadCount = (role: Role) => noticesFor(role).filter((notice) => !notice.read).length;

export const kindKey = (kind: NoticeKind): Key => `ntf_${kind}` as Key;
export const kindIcon = { new_request: 'inbox', new_offer: 'file', offer_updated: 'file', deadline: 'info', chosen: 'check' } as const;

// The one line a push message or e-mail would carry: event, request number, category. Nothing else.
export function pushLine(lang: Lang, notice: DemoNotice, t: (key: Key) => string) {
  const request = findRequest(notice.requestId);
  const category = (request && catalogName(request.category)?.[lang]) ?? '';
  return { title: t(kindKey(notice.kind)), body: `${request?.publicNo ?? ''} · ${category}` };
}

export const noticeLink = (notice: DemoNotice) => `${notice.role}/requests/${notice.requestId}`;
