// TAP-186: small parts of the heavier files that the first page already needs. They stand apart, so those files wait until asked for.
import { api, base, can, company, state } from './app.js';
import { badge, noteBox, t } from './ui.js';
import { hasResearch } from './preparation.js';

// ---------- Prices typed before an account ----------
// In this browser only and until the offers close: the letter that confirms an address opens another tab, so a tab alone would lose them.
export const KEY = 'klick-answer';
export function kept() {
  try {
    const x = JSON.parse(localStorage.getItem(KEY));
    if (x && new Date(x.until) > new Date() && Array.isArray(x.items) && /^[A-Za-z0-9_-]{43}$/.test(x.token)) return x;
    localStorage.removeItem(KEY);
  } catch { /* nothing is kept */ }
  return null;
}
export const dropAnswer = () => { try { localStorage.removeItem(KEY); } catch { /* nothing was kept */ } };
/** The page to go on from after signing in, until the invitation is accepted. */
export const keptInvite = () => { const x = kept(); return x && !x.requestId ? `#/request-invite/${x.token}` : null; };
export const at = (rest = '') => `${base()}/research/approvals${rest}`;
/** The address of a version: a research or a list of positions. */
export const versionHref = (x) => `#/research/${x.place === 'group' ? 'groups/' : ''}${x.of}/v/${x.no}`;
/** How many decisions wait for me; 0 for everybody who does not decide. */
export async function waitingForMe(c = company()) {
  if (!c?.isBuyer || !can('members', c)) return 0;
  const [asked, decisions] = await Promise.all([hasResearch(c) ? api('GET', at('/waiting')).then((x) => x.waiting, () => 0) : 0, decisionsToAnswer()]);
  return asked + decisions.length;
}
/** Decisions on price requests that nobody has answered yet; a finished request waits for nobody. */
export const decisionsToAnswer = () => api('GET', `${base()}/decisions`).then((x) => x.items.filter((d) => d.status === 'review' && ['open', 'expired'].includes(d.requestStatus)), () => []);
// ---------- A refusal ----------
export const declinedBadge = (r) => (state.deals && r.declined ? badge('', t('tmDeclined')) : null);
export const reportHref = (id) => `#/requests/${id}/report`;
/** The section exists only where the server has it and the role may see it. */
export const hasInvites = (c) => Boolean(state.invites && c?.isBuyer && c.serviceRole !== 'sales');
export const isClosed = (r) => r.visibility === 'invited';
export const closedBadge = (r) => (isClosed(r) ? badge('', t('ivClosed')) : null);
/** Only what differs from an ordinary purchase is worth a word. */
export const purposeBadge = (r) => (r.purpose && r.purpose !== 'purchase' ? badge('warn', t(`ivPurpose_${r.purpose}`)) : null);
export const purposeNote = (r) => (r.purpose && r.purpose !== 'purchase' ? noteBox('warn', t(`ivPurposeNote_${r.purpose}`)) : null);
export const PREFIX = 'klick-unfinished:';
export const each = (visit) => {
  try { for (const key of Object.keys(localStorage)) if (key.startsWith(PREFIX)) visit(key); } catch { /* no storage: nothing is kept */ }
};
/** On sign-out: the next person at this computer finds nothing. */
export const dropAllUnfinished = () => { dropList(); each((key) => localStorage.removeItem(key)); };
export const STEPS = ['wfList', 'wfMarket', 'wfPrices', 'wfChoice', 'wfApprove', 'wfReport'];
export const stepNames = () => STEPS.map((key) => t(key));
// ---------- The list typed by hand (TAP-128) ----------
// Kept in this tab only until it becomes the lines of a request: a guest signs up and finds it again. Nothing goes to the server.
const LIST = 'klick-list';
export const LIST_MAX = 4000;
export function keepList(text) { try { const list = String(text ?? '').trim().slice(0, LIST_MAX); if (list) sessionStorage.setItem(LIST, list); else dropList(); } catch { /* private mode */ } }
export function dropList() { try { sessionStorage.removeItem(LIST); } catch { /* nothing was kept */ } }
export const readList = () => { try { return sessionStorage.getItem(LIST) ?? ''; } catch { return ''; } };
export function takeList() { const text = readList(); dropList(); return text; }
