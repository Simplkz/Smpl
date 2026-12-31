// TAP-186: the pages of a moderator. Loaded when opened.
import { act, api, ApiError, categoryName, cityName, companyName, dateText, dateTimeText, errorText, go, itemsTable, loadAccess, loadReference, money, page, renderNav, route, setFlash, state, submitting } from './app.js';
import { announce, badge, button, check, emptyBox, factList, field, h, input, noteBox, radios, showErrors, t, tabBar } from './ui.js';
import { termFacts } from './deals.js';
import { isClosed } from './early.js';
import { section, size, submit } from './legal.js';
import { planName } from './plans.js';
import { ratingText } from './shared.js';
import { fileList } from './requirements.js';

// ---------- Moderation ----------
export async function moderationPage() {
  let items;
  try {
    ({ items } = await api('GET', '/v1/moderation/requests'));
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      return page(t('modTitle'), noteBox('warn', t('modNeedFactor')), h('p', null, h('a', { class: 'btn btn-secondary', href: '#/moderator-factor' }, t('factorOpen'))));
    }
    throw error;
  }
  await loadReference();
  const root = page(t('modTitle'), modTabs('requests'));
  if (!items.length) return root.append(emptyBox(t('modEmpty')));
  for (const r of items) {
    const reject = h('form', { novalidate: true },
      field(t('rejectReason'), h('textarea', { name: 'reason', maxlength: 500, required: true }), { hint: t('rejectHint') }),
      h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn btn-danger' }, t('reject'))));
    reject.addEventListener('submit', (event) => {
      event.preventDefault();
      if ([...reject.reason.value.trim()].length < 3) return showErrors(reject, [{ name: 'reason', message: t('rejectHint') }]);
      submitting(reject, async () => {
        await api('POST', `/v1/moderation/requests/${r.id}/decision`, { decision: 'reject', reason: reject.reason.value.trim() });
        setFlash(t('rejected'));
        route();
      });
    });
    root.append(h('article', { class: 'panel', 'aria-labelledby': `mod-${r.id}` },
      h('h2', { id: `mod-${r.id}` }, r.title),
      h('p', { class: 'meta' }, h('span', null, r.publicNo), h('span', null, r.company), h('span', null, categoryName(r.categoryCode)), h('span', null, cityName(r.cityCode))),
      r.description ? h('p', null, r.description) : null,
      r.supplierNeeds ? h('p', null, h('strong', null, `${t('bwNeeds')}: `), r.supplierNeeds) : null,
      itemsTable((r.items ?? []).map((x) => ({ ...x, qty: String(x.qty).replace(/\.?0+$/, '') }))),
      r.files?.length ? [h('h3', null, t('gaFiles')), fileList(r.files, `/v1/moderation/requests/${r.id}/files`), h('p', { class: 'hint' }, t('bwFilesModerator'))] : null,
      h('div', { class: 'actions' }, button(t('approve'), { onclick: (event) => act(event.target, async () => {
        await api('POST', `/v1/moderation/requests/${r.id}/decision`, { decision: 'approve' });
        setFlash(t('approved'));
      }) })),
      h('details', null, h('summary', { class: 'btn btn-quiet' }, t('reject')), reject)));
  }
}
// M6: risk signals are only a reason to look; the moderator decides with a reason and may block the company.
export async function riskQueuePage() {
  const data = await moderatorOnly(() => api('GET', '/v1/moderation/risk'), t('modRiskTitle'));
  if (!data) return;
  const root = page(t('modRiskTitle'), modTabs('risk'), h('p', null, t('modRiskLead')));
  if (!data.items.length) return root.append(emptyBox(t('modRiskEmpty')));
  for (const s of data.items) {
    const form = h('form', { novalidate: true, class: 'decision' },
      radios(t('reportDecision'), 'decision', [['dismiss', t('riskDismiss')], ['confirm', t('riskConfirm')]], 'dismiss'),
      check(t('decisionBlock'), h('input', { name: 'blockCompany' })),
      field(t('decisionReason'), h('textarea', { name: 'decisionReason', maxlength: 500, rows: 2 }), { hint: t('decisionReasonHint') }),
      h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('decisionSubmit'))));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const decision = form.querySelector('input[name="decision"]:checked')?.value ?? 'dismiss';
      const blockCompany = form.blockCompany.checked;
      const errors = [];
      if ([...form.decisionReason.value.trim()].length < 3) errors.push({ name: 'decisionReason', message: t('decisionReasonHint') });
      if (decision === 'dismiss' && blockCompany) errors.push({ name: 'decision', message: t('decisionDismissPlain') });
      if (errors.length) return showErrors(form, errors);
      if (blockCompany && !confirm(t('blockConfirm'))) return;
      submitting(form, async () => {
        await api('POST', `/v1/moderation/risk/${s.id}/decision`, { decision, reason: form.decisionReason.value.trim(), blockCompany });
        setFlash(t('decisionSaved'));
        route();
      });
    });
    root.append(h('article', { class: 'panel', 'aria-labelledby': `risk-${s.id}` },
      h('h2', { id: `risk-${s.id}` }, t(`risk_${s.rule}`)),
      factList(
        h('dt', null, t('reportAbout')), h('dd', null, s.company.legalName,
          s.company.verified ? [' ', badge('ok', t('verified'))] : null,
          s.company.blocked ? [' ', badge('warn', t('companyBlocked'))] : null),
        h('dt', null, t('riskScore')), h('dd', null, t('riskScoreText', { n: s.score, total: s.company.totalScore })),
        h('dt', null, t('riskEvidence')), h('dd', null, Object.entries(s.evidence ?? {}).map(([k, v]) => `${t(`ev_${k}`)}: ${v}`).join(', ') || '-'),
        h('dt', null, t('reportFiledAt')), h('dd', null, dateTimeText(s.createdAt))),
      form));
  }
}
export async function appealQueuePage() {
  const data = await moderatorOnly(() => api('GET', '/v1/moderation/appeals'), t('modAppealsTitle'));
  if (!data) return;
  const root = page(t('modAppealsTitle'), modTabs('appeals'));
  if (!data.items.length) return root.append(emptyBox(t('modAppealsEmpty')));
  for (const a of data.items) {
    const form = h('form', { novalidate: true, class: 'decision' },
      radios(t('reportDecision'), 'decision', [['lift', t('appealLift')], ['keep', t('appealKeep')]], 'keep'),
      field(t('decisionReason'), h('textarea', { name: 'decisionReason', maxlength: 500, rows: 2 }), { hint: t('decisionReasonHint') }),
      h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('decisionSubmit'))));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if ([...form.decisionReason.value.trim()].length < 3) return showErrors(form, [{ name: 'decisionReason', message: t('decisionReasonHint') }]);
      submitting(form, async () => {
        await api('POST', `/v1/moderation/appeals/${a.id}/decision`, {
          decision: form.querySelector('input[name="decision"]:checked')?.value ?? 'keep', reason: form.decisionReason.value.trim() });
        setFlash(t('decisionSaved'));
        route();
      });
    });
    root.append(h('article', { class: 'panel', 'aria-labelledby': `appeal-${a.id}` },
      h('h2', { id: `appeal-${a.id}` }, a.company.legalName),
      factList(
        h('dt', null, t('blockReasonShown')), h('dd', null, a.block.reason),
        h('dt', null, t('blockedAt')), h('dd', null, dateTimeText(a.block.blockedAt)),
        h('dt', null, t('appealText')), h('dd', null, a.text),
        h('dt', null, t('reportFiledAt')), h('dd', null, dateTimeText(a.createdAt))),
      form));
  }
}
// Moderator pages need a session with a confirmed second factor; without it the API answers 403.
export function modTabs(current) {
  return tabBar(t('modTabs'),
    [['requests', '#/moderation', 'modTabRequests'], ['matching', '#/moderation/matching', 'modTabMatching'], ['reviews', '#/moderation/reviews', 'modTabReviews'], ['companies', '#/moderation/companies', 'modTabCompanies'], ['reports', '#/moderation/reports', 'modTabReports'], ['risk', '#/moderation/risk', 'modTabRisk'],
      ['appeals', '#/moderation/appeals', 'modTabAppeals'], ['review-appeals', '#/moderation/review-appeals', 'lgModReviewAppeals'], ['privacy', '#/moderation/privacy', 'lgModPrivacy'], ['plans', '#/moderation/plans', 'modTabPlans'], ['metrics', '#/moderation/metrics', 'modTabMetrics'], ...(state.access?.founder ? [['founder', '#/moderation/founder', 'fdTab']] : [])]
      .map(([key, href, label]) => ({ href, text: t(label), current: key === current ? 'page' : null })));
}
export async function moderatorOnly(load, title) {
  try {
    return await load();
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      page(title, noteBox('warn', t('modNeedFactor')), h('p', null, h('a', { class: 'btn btn-secondary', href: '#/moderator-factor' }, t('factorOpen'))));
      return null;
    }
    throw error;
  }
}
// P1 (069): open requests and the suppliers that suit each, scored by rules with every part shown. The operator
// decides and invites; nothing is sent automatically.
const MATCH_PARTS = ['category', 'location', 'keywords', 'responses', 'speed', 'verification', 'contacts'];
export async function matchingPage() {
  const data = await moderatorOnly(() => api('GET', '/v1/moderation/requests?status=open'), t('matchTitle'));
  if (!data) return;
  await loadReference();
  const root = page(t('matchTitle'), modTabs('matching'), h('p', null, t('matchLead')));
  if (!data.items.length) return root.append(emptyBox(t('matchEmpty')));
  for (const r of data.items) {
    const holder = h('div');
    const load = button(t('matchShow'), { class: 'btn btn-secondary', 'aria-controls': `match-${r.id}` });
    holder.id = `match-${r.id}`;
    load.addEventListener('click', async () => {
      load.disabled = true;
      try {
        const { items } = await api('GET', `/v1/moderation/requests/${r.id}/suppliers`);
        holder.replaceChildren(items.length ? h('ol', { class: 'cards' }, items.map((s) => matchCard(r, s))) : emptyBox(t('matchNone')));
        load.hidden = true;
        announce(t('matchFound', { n: items.length }));
      } catch (error) {
        load.disabled = false;
        holder.replaceChildren(noteBox({ kind: 'warn', role: 'alert' }, errorText(error)));
      }
    });
    root.append(h('article', { class: 'panel', 'aria-labelledby': `mr-${r.id}` },
      h('h2', { id: `mr-${r.id}` }, r.title),
      h('p', { class: 'meta' }, h('span', null, r.publicNo), h('span', null, r.company), h('span', null, categoryName(r.categoryCode)),
        h('span', null, cityName(r.cityCode)), h('span', null, `${t('dueShort')}: ${dateTimeText(r.offersDueAt)}`),
        h('span', null, `${t('matchInvitations')}: ${r.invitations}`)),
      state.invites && isClosed(r) ? h('p', { class: 'hint' }, t('ivOperator')) : [h('div', { class: 'actions' }, load), holder]));
  }
}
function matchCard(r, s) {
  const invite = button(s.invited ? t('matchInvited') : t('matchInvite'), { class: 'btn', disabled: s.invited });
  invite.addEventListener('click', async () => {
    invite.disabled = true;
    try {
      await api('POST', `/v1/moderation/requests/${r.id}/invitations`, { supplierCompanyId: s.companyId });
      invite.textContent = t('matchInvited');
      announce(t('matchInviteDone', { name: s.legalName }));
    } catch (error) {
      invite.disabled = false;
      invite.closest('li').append(noteBox({ kind: 'warn', role: 'alert' }, errorText(error)));
    }
  });
  return h('li', { class: 'card' },
    h('h3', null, s.legalName),
    h('p', { class: 'meta' }, h('strong', null, t('matchScore', { n: s.score })), h('span', null, t(`vs_${s.verification}`)),
      h('span', null, t({ region: 'matchRegion', country: 'matchCountry' }[s.serviceArea] ?? 'matchCity')), s.delivery ? h('span', null, t('matchDelivery')) : null,
      s.rating?.count ? h('span', null, ratingText(s.rating)) : null),
    h('details', null, h('summary', null, t('matchWhy')),
      factList(MATCH_PARTS.map((part) => [h('dt', null, t(`matchPart_${part}`)), h('dd', null, `${Math.round(Number(s.parts[part]) * 100)}%`)]))),
    h('div', { class: 'actions' }, invite));
}
export async function reviewQueuePage() {
  const data = await moderatorOnly(() => api('GET', '/v1/moderation/reviews'), t('modReviewsTitle'));
  if (!data) return;
  const root = page(t('modReviewsTitle'), modTabs('reviews'), h('p', null, t('modReviewsLead')));
  if (!data.items.length) return root.append(emptyBox(t('modReviewsEmpty')));
  for (const v of data.items) {
    const card = h('article', { class: 'panel', 'aria-labelledby': `rv-${v.id}` },
      h('h2', { id: `rv-${v.id}` }, `${v.author} - ${v.subject}`),
      h('p', { class: 'meta' }, h('strong', null, t('reviewStars', { n: v.rating })), h('span', null, v.requestNo),
        h('span', null, t(v.side === 'buyer' ? 'reviewFromBuyer' : 'reviewFromSupplier')), h('span', null, dateTimeText(v.createdAt))),
      v.body ? h('p', null, v.body) : null);
    if (v.hiddenAt) card.append(noteBox('warn', `${t('reviewHiddenAt', { date: dateTimeText(v.hiddenAt) })}: ${v.hiddenReason}`));
    else {
      const form = h('form', { novalidate: true },
        field(t('reviewHideReason'), h('textarea', { name: 'reason', maxlength: 500, rows: 2, required: true }), { hint: t('reviewHideHint') }),
        h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn btn-danger' }, t('reviewHide'))));
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        if ([...form.reason.value.trim()].length < 3) return showErrors(form, [{ name: 'reason', message: t('reviewHideHint') }]);
        submitting(form, async () => {
          await api('POST', `/v1/moderation/reviews/${v.id}/hide`, { reason: form.reason.value.trim() });
          setFlash(t('reviewHiddenDone'));
          route();
        });
      });
      card.append(h('details', null, h('summary', null, t('reviewHide')), form));
    }
    root.append(card);
  }
}
// Company checks: a moderator approves a company (its requests then open without moderation) or returns it with a reason.
export async function companyQueuePage() {
  const status = new URLSearchParams(location.hash.split('?')[1] ?? '').get('status');
  const state_ = ['pending', 'approved', 'rejected'].includes(status) ? status : 'pending';
  const data = await moderatorOnly(() => api('GET', `/v1/moderation/company-verifications?status=${state_}`), t('modCompaniesTitle'));
  if (!data) return;
  const root = page(t('modCompaniesTitle'), modTabs('companies'),
    h('p', { class: 'actions' }, ['pending', 'approved', 'rejected'].map((s) =>
      h('a', { class: 'btn btn-quiet', href: `#/moderation/companies?status=${s}`, 'aria-current': s === state_ ? 'true' : null }, t(`vs_${s}`)))));
  if (!data.items.length) return root.append(emptyBox(t('modCompaniesEmpty')));
  for (const c of data.items) {
    const card = h('article', { class: 'panel', 'aria-labelledby': `vc-${c.companyId}` },
      h('h2', { id: `vc-${c.companyId}` }, companyName(c)),
      factList(
        c.commercialName ? [h('dt', null, t('commercialName')), h('dd', null, c.commercialName)] : null,
        h('dt', null, t('verifySubmittedAt')), h('dd', null, c.submittedAt ? dateTimeText(c.submittedAt) : '-'),
        c.decidedAt ? [h('dt', null, t('reportDecision')), h('dd', null, `${t(`vs_${c.status}`)}, ${dateTimeText(c.decidedAt)}${c.reason ? `: ${c.reason}` : ''}`)] : null));
    if (c.status === 'pending') {
      const reject = h('form', { novalidate: true },
        field(t('verifyRejectReason'), h('textarea', { name: 'verifyReason', maxlength: 1000, required: true }), { hint: t('verifyRejectHint') }),
        h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn btn-danger' }, t('reject'))));
      reject.addEventListener('submit', (event) => {
        event.preventDefault();
        if ([...reject.verifyReason.value.trim()].length < 3) return showErrors(reject, [{ name: 'verifyReason', message: t('verifyRejectHint') }]);
        submitting(reject, async () => {
          await api('PATCH', `/v1/moderation/company-verifications/${c.companyId}`, { decision: 'rejected', reason: reject.verifyReason.value.trim() });
          setFlash(t('verifyRejected'));
          route();
        });
      });
      card.append(h('div', { class: 'actions' }, button(t('approve'), { onclick: (event) => act(event.target, async () => {
        await api('PATCH', `/v1/moderation/company-verifications/${c.companyId}`, { decision: 'approved' });
        setFlash(t('verifyApproved'));
      }) })), h('details', null, h('summary', { class: 'btn btn-quiet' }, t('reject')), reject));
    }
    root.append(card);
  }
}
export async function reportQueuePage() {
  const status = new URLSearchParams(location.hash.split('?')[1] ?? '').get('status');
  const state_ = ['open', 'resolved', 'dismissed'].includes(status) ? status : 'open';
  const data = await moderatorOnly(() => api('GET', `/v1/moderation/reports?status=${state_}`), t('modReportsTitle'));
  if (!data) return;
  const root = page(t('modReportsTitle'), modTabs('reports'),
    h('p', { class: 'actions' }, ['open', 'resolved', 'dismissed'].map((s) =>
      h('a', { class: 'btn btn-quiet', href: `#/moderation/reports?status=${s}`, 'aria-current': s === state_ ? 'true' : null }, t(`rs_${s}`)))));
  if (!data.items.length) return root.append(emptyBox(t('modReportsEmpty')));
  for (const r of data.items) {
    const subject = r.subject ?? {};
    const card = h('article', { class: 'panel', 'aria-labelledby': `rep-${r.id}` },
      h('h2', { id: `rep-${r.id}` }, `${t(`rc_${r.category}`)}: ${t(`lgTarget_${r.target}`)}`),
      factList(
        h('dt', null, t('requestNo')), h('dd', null, [r.publicNo, r.requestTitle].filter(Boolean).join(' - ')),
        h('dt', null, t('reportFrom')), h('dd', null, r.reporter?.legalName ?? '-'),
        h('dt', null, t('reportAbout')), h('dd', null, subject.legalName ?? '-',
          subject.verified ? [' ', badge('ok', t('verified'))] : null,
          subject.blocked ? [' ', badge('warn', t('companyBlocked'))] : null,
          h('div', { class: 'hint' }, t('openReportsN', { n: subject.openReports ?? 0 }))),
        r.content ? [h('dt', null, t('lgReported')), h('dd', null, r.content)] : null,
        h('dt', null, t('reportDetails')), h('dd', null, r.details),
        h('dt', null, t('reportFiledAt')), h('dd', null, dateTimeText(r.createdAt)),
        r.dueAt ? [h('dt', null, t('lgDue')), h('dd', null, dateTimeText(r.dueAt), r.overdue ? [' ', badge('warn', t('lgOverdue'))] : null)] : null,
        r.decidedAt ? [h('dt', null, t('reportDecision')), h('dd', null, `${t(`rs_${r.status}`)}, ${dateTimeText(r.decidedAt)}: ${r.decisionReason ?? ''}`)] : null));
    if (r.status === 'open') {
      if (r.target === 'offer' && r.offerId) card.append(offerAccessForm(r));
      card.append(decisionForm(r));
    }
    if (subject.companyId) card.append(blockForm(subject));
    root.append(card);
  }
}
// The offer is read only for an open report about it, with a reason of 10+ characters; every read is logged.
function offerAccessForm(r) {
  const out = h('div', { 'aria-live': 'polite' });
  const form = h('form', { novalidate: true },
    field(t('offerAccessReason'), input('accessReason', 'text', '', { maxlength: '500', autocomplete: 'off' }), { hint: t('offerAccessHint') }),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn btn-secondary' }, t('offerAccessSubmit'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if ([...form.accessReason.value.trim()].length < 10) return showErrors(form, [{ name: 'accessReason', message: t('offerAccessHint') }]);
    submitting(form, async () => {
      const o = await api('POST', `/v1/moderation/offers/${r.offerId}/access`, { reportId: r.id, reason: form.accessReason.value.trim() });
      out.replaceChildren(factList(
        h('dt', null, t('myOfferStatus')), h('dd', null, t(`of_${o.status}`)),
        h('dt', null, t('total')), h('dd', null, money(o.totalMinor)),
        h('dt', null, t('leadDays')), h('dd', null, t('leadDaysShort', { n: o.leadDays })), termFacts(o),
        o.comment ? [h('dt', null, t('comment')), h('dd', null, o.comment)] : null),
      h('table', { class: 'stack' },
        h('thead', null, h('tr', null, ...[t('itemName'), t('availability'), t('qty'), t('unitPrice'), t('lineTotal')].map((x) => h('th', { scope: 'col' }, x)))),
        h('tbody', null, (o.items ?? []).map((x) => h('tr', null,
          h('td', { 'data-label': t('itemName') }, String(x.lineNo), x.analog ? ` (${t('analog')}${x.analogNote ? `: ${x.analogNote}` : ''})` : '', x.goods ? h('div', { class: 'hint' }, `${t('dkOffered')}: ${Object.values(x.goods).join(', ')}`) : null, x.deviation ? h('div', { class: 'hint' }, `${t('dkDeviation')}: ${x.deviation}`) : null),
          h('td', { 'data-label': t('availability') }, t(`av_${x.availability}`)),
          h('td', { 'data-label': t('qty') }, x.qty || '-'),
          h('td', { 'data-label': t('unitPrice') }, money(x.unitPriceMinor)),
          h('td', { 'data-label': t('lineTotal') }, money(x.lineTotalMinor)))))));
      form.closest('details').open = true;
    });
  });
  return h('details', null, h('summary', null, t('offerAccessOpen')), form, out);
}
function decisionForm(r) {
  const form = h('form', { novalidate: true, class: 'decision' },
    radios(t('reportDecision'), 'decision', [['resolve', t('decisionResolve')], ['dismiss', t('decisionDismiss')]], 'resolve'),
    ['offer', 'question', 'review'].includes(r.target) ? check(t(r.target === 'offer' ? 'decisionHideOffer' : 'lgHideContent'), h('input', { name: 'hideOffer' })) : null,
    check(t('decisionBlock'), h('input', { name: 'blockCompany' })),
    field(t('decisionReason'), h('textarea', { name: 'decisionReason', maxlength: 500, rows: 2 }), { hint: t('decisionReasonHint') }),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('decisionSubmit'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const decision = form.querySelector('input[name="decision"]:checked')?.value ?? 'resolve';
    const hideOffer = Boolean(form.hideOffer?.checked);
    const blockCompany = form.blockCompany.checked;
    const errors = [];
    if ([...form.decisionReason.value.trim()].length < 3) errors.push({ name: 'decisionReason', message: t('decisionReasonHint') });
    if (decision === 'dismiss' && (hideOffer || blockCompany)) errors.push({ name: 'decision', message: t('decisionDismissPlain') });
    if (errors.length) return showErrors(form, errors);
    if (blockCompany && !confirm(t('blockConfirm'))) return;
    submitting(form, async () => {
      await api('POST', `/v1/moderation/reports/${r.id}/decision`, { decision, reason: form.decisionReason.value.trim(), hideOffer, blockCompany });
      setFlash(t('decisionSaved'));
      route();
    });
  });
  return form;
}
// A moderator blocks or unblocks a company directly too; both need a reason, the history stays.
function blockForm(subject) {
  const lift = Boolean(subject.blocked);
  const form = h('form', { novalidate: true },
    field(t('blockReason'), input('blockReason', 'text', '', { maxlength: '500', autocomplete: 'off' }), { hint: t('decisionReasonHint') }),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: lift ? 'btn btn-secondary' : 'btn btn-danger' }, t(lift ? 'unblockSubmit' : 'blockSubmit'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if ([...form.blockReason.value.trim()].length < 3) return showErrors(form, [{ name: 'blockReason', message: t('decisionReasonHint') }]);
    if (!lift && !confirm(t('blockConfirm'))) return;
    submitting(form, async () => {
      await api('POST', `/v1/moderation/companies/${subject.companyId}/${lift ? 'unblock' : 'block'}`, { reason: form.blockReason.value.trim() });
      setFlash(t(lift ? 'unblocked' : 'blocked'));
      route();
    });
  });
  return h('details', null, h('summary', null, t(lift ? 'unblockOpen' : 'blockOpen')), form);
}
export async function metricsPage() {
  const m = await moderatorOnly(() => api('GET', '/v1/moderation/metrics'), t('modMetricsTitle'));
  if (!m) return;
  await loadReference();
  const share = (x) => (x === null || x === undefined ? '-' : `${Math.round(Number(x) * 100)}%`);
  // Decimals with a comma in ru and kk, as in money().
  const num = (x) => (x === null || x === undefined ? '-' : state.lang === 'en' ? String(x) : String(x).replace('.', ','));
  const group = (title, rows) => h('section', { class: 'panel' }, h('h2', null, title),
    factList(rows.map(([key, value]) => [h('dt', null, t(key)), h('dd', null, value)])));
  const root = page(t('modMetricsTitle'), modTabs('metrics'), h('p', { class: 'hint' }, `${t('metricsAt')}: ${dateTimeText(m.generatedAt)}`));
  root.append(
    group(t('metricsRequests'), [['mPublished', num(m.requests?.published)], ['mLast7', num(m.requests?.last7Days)], ['mLast30', num(m.requests?.last30Days)],
      ['mOpen', num(m.requests?.open)], ['mPending', num(m.requests?.pendingModeration)]]),
    group(t('metricsOffers'), [['mWithOffer', num(m.offers?.requestsWithOffer)], ['mWith3', num(m.offers?.requestsWith3Offers)], ['mShare', share(m.offers?.shareWithOffer)],
      ['mAverage', num(m.offers?.averagePerRequest)], ['mMedianHours', num(m.offers?.medianHoursToFirstOffer)]]),
    group(t('metricsOutcomes'), [['mSelected', num(m.outcomes?.selected)], ['mPurchased', num(m.outcomes?.purchased)], ['mNotPurchased', num(m.outcomes?.notPurchased)],
      ...(state.deals ? [['mConfirmed', num(m.outcomes?.confirmed)], ['mDiffers', num(m.outcomes?.differs)]] : []),
      ['mClosedNoSelection', num(m.outcomes?.closedWithoutSelection)]]),
    group(t('metricsCompanies'), [['mBuyers', num(m.companies?.buyers)], ['mSuppliers', num(m.companies?.suppliers)], ['mActiveSuppliers', num(m.companies?.suppliersActive30Days)],
      ['mBlocked', num(m.companies?.blocked)], ['mOpenReports', num(m.reports?.open)]]));
  const pilot = await api('GET', '/v1/moderation/pilot').catch(() => null);
  if (pilot) {
    const took = (x) => (x.hours === null ? t('plFew', { n: x.n }) : t('plHours', { hours: num(x.hours), n: x.n }));
    root.append(pilot.companies ? group(t('plTitle'), [['plCompanies', num(pilot.companies)], ['plActive', num(pilot.active30Days)], ['plBack', num(pilot.cameBack)],
      ['plRequests', num(pilot.requests)], ['plOffers', num(pilot.offers)], ['mWith3', num(pilot.requestsWith3Offers)], ['plToDecision', took(pilot.requestToDecision)],
      ['plResearches', `${num(pilot.researchesFixed)} / ${num(pilot.researches)}`], ['plToReport', took(pilot.researchToReport)],
      ['plDocuments', `${num(pilot.documentsConfirmed)} / ${num(pilot.documentsUploaded)}`], ['plPaid', `${num(pilot.suppliersPaid)} / ${num(pilot.suppliers)}`], ['plCalls', num(pilot.paidCalls)]])
      : h('section', { class: 'panel' }, h('h2', null, t('plTitle')), h('p', null, t('plNone'))));
    root.append(h('section', { class: 'panel' }, h('h2', null, t('plPlans')), h('p', { class: 'hint' }, t('plPlansHint')),
      h('table', { class: 'stack' }, h('thead', null, h('tr', null, ...['plPlan', 'plPrice', 'plLimits'].map((x) => h('th', { scope: 'col' }, t(x))))),
        h('tbody', null, pilot.plans.map((x) => h('tr', null, h('td', { 'data-label': t('plPlan') }, t(`plan_${x.code}`)),
          h('td', { 'data-label': t('plPrice') }, x.priceMinor === null ? t('plTalk') : money(x.priceMinor), x.approved ? null : h('div', { class: 'hint' }, t('plGuess'))),
          h('td', { 'data-label': t('plLimits') }, Object.entries(x.limits).map(([key, n]) => `${t(`plLimit_${key}`)}: ${n ?? t('plNoLimit')}`).join(', '))))))));
  }
  const top = m.categories30Days ?? [];
  if (top.length) {
    root.append(h('section', { class: 'panel' }, h('h2', null, t('metricsCategories')),
      h('table', { class: 'stack' },
        h('thead', null, h('tr', null, ...[t('category'), t('mRequests'), t('mWithOffer')].map((x, i) => h('th', { scope: 'col', class: i ? 'num' : null }, x)))),
        h('tbody', null, top.map((c) => h('tr', null,
          h('td', { 'data-label': t('category') }, categoryName(c.code)),
          h('td', { 'data-label': t('mRequests'), class: 'num' }, num(c.requests)),
          h('td', { 'data-label': t('mWithOffer'), class: 'num' }, num(c.withOffer))))))));
  }
}
export async function factorPage() {
  await loadAccess();
  const access = state.access;
  if (!access?.mfa) return page(t('factorTitle'), emptyBox(t('factorNotModerator')));
  if (access.mfa === 'verified') {
    return page(t('factorTitle'), noteBox('ok', t('factorVerified')),
      h('p', null, h('a', { class: 'btn', href: '#/moderation' }, t('modTitle'))));
  }
  const root = page(t('factorTitle'), h('p', null, t('factorLead')));
  if (access.mfa === 'verify') return root.append(h('div', { class: 'panel' }, factorVerifyForm(false)));
  const keyBox = h('div', { 'aria-live': 'polite' });
  const showKey = (secret) => {
    keyBox.replaceChildren(h('section', { class: 'panel', 'aria-labelledby': 'factor-key-h' },
      h('h2', { id: 'factor-key-h', tabindex: '-1' }, t('factorKeyTitle')),
      h('p', null, t('factorKeyLead')),
      h('p', null, h('code', { class: 'factor-key' }, secret.replace(/(.{4})/g, '$1 ').trim())),
      factorVerifyForm(true)));
    keyBox.querySelector('h2').focus();
  };
  if (access.mfa === 'confirm') {
    // The key was issued in this session: the API gives it again without a code.
    const { secret } = await api('POST', '/v1/auth/moderator-factor/setup', { code: '' });
    root.append(keyBox);
    return showKey(secret);
  }
  const codeInput = input('connectCode', 'text', '', { autocomplete: 'off', spellcheck: 'false', maxlength: '80' });
  const form = h('form', { novalidate: true },
    field(t('factorConnectCode'), codeInput, { hint: t('factorConnectHint') }),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('factorConnect'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!codeInput.value.trim()) return showErrors(form, [{ name: 'connectCode', message: t('errRequired') }]);
    submitting(form, async () => {
      try {
        const { secret } = await api('POST', '/v1/auth/moderator-factor/setup', { code: codeInput.value.trim() });
        form.closest('.panel').hidden = true;
        showKey(secret);
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) return showErrors(form, [{ name: 'connectCode', message: t('factorBadCode') }]);
        throw error;
      }
    });
  });
  root.append(h('div', { class: 'panel' }, form), keyBox);
}
function factorVerifyForm(first) {
  const code = input('factorCode', 'text', '', { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6', pattern: '[0-9]{6}' });
  const form = h('form', { novalidate: true },
    field(t('factorCode'), code, { hint: t('factorCodeHint') }),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t(first ? 'factorConfirm' : 'factorSignIn'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!/^\d{6}$/.test(code.value.trim())) return showErrors(form, [{ name: 'factorCode', message: t('factorCodeHint') }]);
    submitting(form, async () => {
      try {
        const result = await api('POST', '/v1/auth/moderator-factor/verify', { code: code.value.trim() });
        await loadAccess();
        renderNav(location.hash.slice(1).split('?')[0]);
        if (result?.recoveryCodes?.length) return showRecovery(result.recoveryCodes);
        setFlash(t('factorVerified'));
        go('#/moderation');
      } catch (error) {
        if (error instanceof ApiError && error.status === 401 && state.me) return showErrors(form, [{ name: 'factorCode', message: t('factorBadCode') }]);
        throw error;
      }
    });
  });
  return form;
}
// Shown once: the API keeps only their hashes.
function showRecovery(codes) {
  page(t('factorRecoveryTitle'),
    noteBox('warn', t('factorRecoveryLead')),
    h('ol', { class: 'panel factor-codes' }, codes.map((x) => h('li', null, h('code', null, x)))),
    h('p', null, h('a', { class: 'btn', href: '#/moderation' }, t('factorRecoverySaved'))));
}
// ---------- Moderator: personal data requests, second looks at reviews ----------
export async function privacyQueuePage() {
  const status = new URLSearchParams(location.hash.split('?')[1] ?? '').get('status') === 'decided' ? 'decided' : 'open';
  let data;
  try {
    data = await api('GET', `/v1/moderation/privacy?status=${status}`);
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 403)) throw error;
    return page(t('lgModPrivacy'), modTabs('privacy'), noteBox('warn', t('lgModPrivacyDenied')), h('p', null, h('a', { class: 'btn btn-secondary', href: '#/moderator-factor' }, t('factorOpen'))));
  }
  const late = (x) => (x.overdue ? [' ', badge('warn', t('lgOverdue'))] : null);
  const cards = data.items.map((x) => {
    const card = section(`pr-${x.id}`, `№ ${x.no}. ${t(`lgKind_${x.kind}`)}`,
      factList([t('lgMessage'), x.message], [t('lgModFrom'), [x.contact ?? '-', h('div', { class: 'hint' }, t(x.hasAccount ? 'lgModAccount' : 'lgModGuest'))]],
        [t('lgReceived'), dateTimeText(x.receivedAt)], [t('lgDue'), [dateText(x.dueAt), late(x)]],
        x.answer ? [t('lgAnswer'), x.answer] : null, x.legalBasis ? [t('lgBasis'), x.legalBasis] : null));
    if (x.status !== 'open') return card;
    const form = h('form', { novalidate: true, class: 'decision' },
      radios(t('lgModDecision'), 'decision', [['done', t('lgModDone')], ['refused', t('lgModRefuse')], ...(x.hasAccount ? [x.restricted ? ['unrestrict', t('lgModUnrestrict')] : ['restrict', t('lgModRestrict')]] : [])], 'done'),
      field(t('lgAnswer'), h('textarea', { name: 'answer', maxlength: 2000, rows: 3 }), { hint: t('lgModAnswerHint') }),
      field(t('lgBasis'), input('legalBasis', 'text', '', { maxlength: 500, autocomplete: 'off' }), { hint: t('lgModBasisHint') }), submit(t('decisionSubmit')));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const decision = form.querySelector('input[name="decision"]:checked').value;
      const final = decision === 'done' || decision === 'refused';
      const errors = [];
      if (final && size(form.answer.value) < 10) errors.push({ name: 'answer', message: t('lgModAnswerHint') });
      if (decision === 'refused' && size(form.legalBasis.value) < 3) errors.push({ name: 'legalBasis', message: t('lgModBasisHint') });
      if (errors.length) return showErrors(form, errors);
      submitting(form, async () => {
        await api('POST', `/v1/moderation/privacy/${x.id}`, { decision, ...(final ? { answer: form.answer.value.trim() } : {}), ...(form.legalBasis.value.trim() ? { legalBasis: form.legalBasis.value.trim() } : {}) });
        setFlash(t('decisionSaved'));
        route();
      });
    });
    card.append(form);
    return card;
  });
  const listed = (id, title, rows) => section(id, title, rows.length ? h('ul', { class: 'event-list' }, rows) : h('p', null, t('lgModNoneShort')));
  page(t('lgModPrivacy'), modTabs('privacy'), h('p', null, t('lgModPrivacyLead')),
    h('p', { class: 'actions' }, [['open', 'lgSt_open'], ['decided', 'lgSt_done']].map(([key, label]) =>
      h('a', { class: 'btn btn-quiet', href: `#/moderation/privacy?status=${key}`, 'aria-current': key === status ? 'true' : null }, t(label)))),
    cards.length ? cards : emptyBox(t('lgModNone')),
    listed('inc-h', t('lgModIncidents'), data.incidents.map((x) => h('li', null, h('span', null, `№ ${x.no}. ${x.summary}`, late(x)), h('span', { class: 'hint' }, `${t('lgDue')}: ${dateTimeText(x.dueAt)}`)))),
    listed('hold-h', t('lgModHolds'), data.holds.map((x) => h('li', null, h('span', null, `№ ${x.no}. ${x.basis}`, late(x)), h('span', { class: 'hint' }, `${t('lgModCheck')}: ${dateText(x.checkAt)}`)))));
}
export async function reviewAppealsPage() {
  const data = await moderatorOnly(() => api('GET', '/v1/moderation/review-appeals'), t('lgModReviewAppeals'));
  if (!data) return;
  page(t('lgModReviewAppeals'), modTabs('review-appeals'), h('p', null, t('lgModReviewLead')), data.items.length ? data.items.map((x) => {
    const form = h('form', { novalidate: true, class: 'decision' },
      radios(t('lgModDecision'), 'decision', [['kept', t('lgModKeep')], ['changed', t(x.hidden ? 'lgModShow' : 'lgModHide')]], 'kept'),
      field(t('decisionReason'), h('textarea', { name: 'decisionReason', maxlength: 500, rows: 2 }), { hint: t('decisionReasonHint') }), submit(t('decisionSubmit')));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (size(form.decisionReason.value) < 3) return showErrors(form, [{ name: 'decisionReason', message: t('decisionReasonHint') }]);
      submitting(form, async () => {
        await api('POST', `/v1/moderation/review-appeals/${x.id}`, { changed: form.querySelector('input[name="decision"]:checked').value === 'changed', reason: form.decisionReason.value.trim() });
        setFlash(t('decisionSaved'));
        route();
      });
    });
    return section(`ra-${x.id}`, `${x.requestNo}: ${t('reviewStars', { n: x.rating })}`,
      factList([t('reviewBody'), x.body ?? '-'], x.hiddenReason ? [t('reviewHideReason'), x.hiddenReason] : null, [t(`lgModBy_${x.by}`), x.text],
        [t('lgDue'), [dateText(x.dueAt), x.overdue ? [' ', badge('warn', t('lgOverdue'))] : null]]), form);
  }) : emptyBox(t('lgModNone')));
}
export async function planQueuePage() {
  const data = await moderatorOnly(() => api('GET', '/v1/moderation/plans'), t('modPlansTitle'));
  if (!data) return;
  const root = page(t('modPlansTitle'), modTabs('plans'), h('p', null, t(data.enabled ? 'modPlansLead' : 'planOff')));
  if (!data.items.length) return root.append(emptyBox(t('modPlansEmpty')));
  for (const x of data.items) {
    const form = h('form', { novalidate: true, class: 'decision' },
      radios(t('planPeriod'), 'period', [['month', `${t('planMonth')} - ${money(data.month)}`], ['year', `${t('planYear')} - ${money(data.year)}`]], x.period),
      field(t('planRef'), input('reference', 'text', '', { maxlength: 100, autocomplete: 'off' }), { hint: t('planRefHint') }),
      h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('planRecord'))));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const reference = form.reference.value.trim();
      if (reference.length < 3) return showErrors(form, [{ name: 'reference', message: t('planRefHint') }]);
      const period = form.querySelector('input[name="period"]:checked').value;
      if (!confirm(t('planSure', { company: x.company, price: money(data[period]) }))) return;
      submitting(form, async () => {
        const { until } = await api('POST', `/v1/moderation/plans/${x.companyId}`, { period, reference });
        setFlash(t('planRecorded', { date: dateText(until) }));
        route();
      });
    });
    root.append(h('article', { class: 'panel', 'aria-labelledby': `plan-${x.companyId}` }, h('h2', { id: `plan-${x.companyId}` }, x.company),
      h('p', { class: 'badges' }, badge(x.active ? 'ok' : 'warn', t(x.active ? (x.paid ? 'planIsPaid' : 'planIsTrial') : 'planIsOver'))),
      factList(h('dt', null, t('navPlan')), h('dd', null, planName(x.period)), h('dt', null, t('planUntil')), h('dd', null, dateText(x.until)),
        h('dt', null, t('planLast')), h('dd', null, x.lastReference ?? '-')),
      data.enabled ? h('details', null, h('summary', null, t('planRecord')), form) : null));
  }
}
