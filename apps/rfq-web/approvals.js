// TAP-123: a purchase goes to a colleague for a decision: the panel on a version and the page "Approvals".
import { ApiError, act, api, base, button, can, company, dateText, field, h, money, page, setFlash, showErrors, showItemErrors, soon, submitting, t } from './app.js';
import { closed, hasResearch } from './preparation.js';

const at = (rest = '') => `${base()}/research/approvals${rest}`;
/** The address of a version: a research or a list of positions. */
export const versionHref = (x) => `#/research/${x.place === 'group' ? 'groups/' : ''}${x.of}/v/${x.no}`;
const who = (x) => (x?.me ? t('rsYou') : x?.name ?? t('apGone'));
const OUTCOME = { approved: 'badge badge-ok', returned: 'badge badge-warn', recalled: 'badge' };

/** How many decisions wait for me; 0 for everybody who does not decide. */
export async function waitingForMe(c = company()) {
  if (!c?.isBuyer || !can('members', c)) return 0;
  const [asked, decisions] = await Promise.all([hasResearch(c) ? api('GET', at('/waiting')).then((x) => x.waiting, () => 0) : 0, decisionsToAnswer()]);
  return asked + decisions.length;
}
/** Decisions on price requests that nobody has answered yet; a finished request waits for nobody. */
const decisionsToAnswer = () => api('GET', `${base()}/decisions`).then((x) => x.items.filter((d) => d.status === 'review' && ['open', 'expired'].includes(d.requestStatus)), () => []);

/**
 * What stands on a version: a question to me, a question on its way, or the form that sends it.
 * mine: the decision is asked of the person looking, so its form goes up to the panel.
 */
export async function approvalPanel(place, v, reload, asked = askApproval(place, v.no)) {
  const { items, group } = await asked.story;
  if (group && !items.length) return { mine: false, node: v.status === 'review' && can('buy') ? h('p', { class: 'hint' }, t('apWholeList'), ' ', h('a', { href: `#/research/groups/${group}` }, t('rgBack'))) : null };
  const open = items.find((x) => !x.outcome), mine = Boolean(open?.to.me && can('members'));
  const past = items.filter((x) => x.outcome);
  const story = past.length ? h('ul', { class: 'rs-lines' }, past.map((x) => h('li', null, h('span', { class: OUTCOME[x.outcome] }, t(`apOut_${x.outcome}`)), ' ',
    h('span', { class: 'hint' }, `${who(x.from)} → ${who(x.to)}, ${dateText(x.closedAt)}${x.by && x.by.name !== x.to.name && x.outcome !== 'recalled' ? `. ${t('apDecidedBy', { who: who(x.by) })}` : ''}`)))) : null;
  if (v.status !== 'review' || !open && !can('buy')) return { mine, node: story ? h('section', { class: 'panel' }, h('h2', null, t('navApprovals')), story) : null };

  let body;
  if (open) {
    const back = can('members') && !mine || open.from.me ? button(t('apRecall'), { class: 'btn btn-secondary' }) : null;
    back?.addEventListener('click', () => act(back, async () => { await api('DELETE', at(`/${open.id}`)); setFlash(t('apRecalled')); }));
    body = [h('p', null, mine ? t('apAskedYou', { who: who(open.from), date: dateText(open.at) }) : t('apWaits', { who: who(open.to), date: dateText(open.at) })),
      open.note ? h('blockquote', { class: 'ap-note' }, open.note) : null,
      open.able || mine ? null : h('p', { class: 'notice notice-warn' }, t('apUnable')),
      back ? h('div', { class: 'actions' }, back) : null];
  } else {
    const form = await sendForm(place, v, reload, asked.people);
    // Whoever may decide alone needs this seldom: folded.
    if (can('members')) {
      const fold = h('details', { class: story ? null : 'panel' }, h('summary', null, t('apSend')), form);
      return { mine, node: story ? h('section', { class: 'panel' }, h('h2', null, t('navApprovals')), story, fold) : fold };
    }
    body = [form];
  }
  return { mine, node: h('section', { class: 'panel', 'aria-labelledby': 'ap-h' }, h('h2', { id: 'ap-h' }, t(mine ? 'apYourTurn' : open ? 'apOnWay' : 'apSend')), body, story) };
}

/** TAP-174: both answers are asked for together with the report itself. */
export const askApproval = (place, no) => ({ story: soon(api('GET', at(`/of/${place}/${no}`))), people: can('buy') ? soon(api('GET', at('/people'))) : null });
async function sendForm(place, v, reload, people) {
  const { items } = await people;
  if (!items.length) return h('p', null, t(can('members') ? 'apNobodyYou' : 'apNobody'), ' ', can('members') ? h('a', { href: '#/team' }, t('navTeam')) : null);
  const to = h('select', { name: 'to', required: true }, h('option', { value: '' }, t('rdChoose')), items.map((x) => h('option', { value: x.id }, `${x.name} (${t(`role_${x.role === 'owner' ? 'owner' : 'admin'}`)})`)));
  if (items.length === 1) to.value = items[0].id;
  const form = h('form', { novalidate: true }, h('p', { class: 'hint' }, t(can('members') ? 'apSendHintYou' : 'apSendHint')),
    field(t('apTo'), to), field(t('apNote'), h('textarea', { name: 'note', maxlength: 1000, rows: 2 }), { optional: true }),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('apSend'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!to.value) return showItemErrors(form, [{ control: to, label: t('apTo'), message: t('apChoose') }]);
    submitting(form, async () => {
      try {
        await api('POST', at(), { of: place, no: v.no, to: to.value, ...(form.note.value.trim() ? { note: form.note.value.trim() } : {}) });
      } catch (error) {
        // A colleague decided, archived or fixed a newer version meanwhile.
        if (error instanceof ApiError && error.status === 409) return showErrors(form, [{ message: t(error.body?.message === 'There is a newer version' ? 'apNewer' : 'apLate') }]);
        if (error instanceof ApiError && error.body?.field === 'to') return showItemErrors(form, [{ control: to, label: t('apTo'), message: t('apUnable') }]);
        throw error;
      }
      setFlash(t('apSent'));
      await reload();
    });
  });
  return form;
}

export async function approvalsPage() {
  const c = company();
  if (!c.isBuyer || c.serviceRole === 'sales') return closed();
  const [data, decisions] = await Promise.all([hasResearch(c) ? api('GET', at()) : { waiting: [], sent: [], done: [] }, decisionsToAnswer()]);
  const card = (x, kind) => h('li', { class: 'card todo' },
    h('div', null, h('h3', null, x.title), kind === 'done' ? h('p', { class: 'badges' }, h('span', { class: OUTCOME[x.outcome] }, t(`apOut_${x.outcome}`))) : null,
      kind !== 'done' && x.note ? h('p', null, x.note) : null,
      h('p', { class: 'meta' }, h('span', null, t('rsVersionNo', { n: x.no })), h('span', null, kind === 'sent' ? t('apTo2', { who: who(x.to) }) : t('apFrom', { who: who(x.from) })), h('span', null, dateText(kind === 'done' ? x.closedAt : x.at))),
      kind === 'sent' && !x.able ? h('p', { class: 'hint' }, t('apUnable')) : null),
    h('a', { class: kind === 'waiting' ? 'btn' : 'btn btn-secondary', href: versionHref(x) }, t(kind === 'waiting' ? 'apDecide' : 'apOpen'), h('span', { class: 'sr-only' }, `: ${x.title}`)));
  const part = (kind, empty) => (data[kind].length || empty ? h('section', { 'aria-labelledby': `ap-${kind}` }, h('h2', { id: `ap-${kind}` }, t(`apPart_${kind}`)),
    data[kind].length ? h('ul', { class: 'cards' }, data[kind].map((x) => card(x, kind))) : h('p', { class: 'panel' }, t(empty))) : null);
  const choices = decisions.length ? h('section', { 'aria-labelledby': 'ap-choices' }, h('h2', { id: 'ap-choices' }, t('apChoices')), h('ul', { class: 'cards' }, decisions.map((d) => h('li', { class: 'card todo' },
    h('div', null, h('h3', null, d.title), h('p', { class: 'meta' }, h('span', null, `${t('requestNo')} ${d.publicNo}`), h('span', null, money(d.totalMinor)))),
    h('a', { class: can('members') ? 'btn' : 'btn btn-secondary', href: `#/requests/${d.requestId}/report` }, t(can('members') ? 'apDecide' : 'apOpen'), h('span', { class: 'sr-only' }, `: ${d.title}`)))))) : null;
  const none = !choices && !data.waiting.length && !data.sent.length && !data.done.length;
  page(t('navApprovals'), h('p', { class: 'muted' }, t('apLead')),
    none ? h('section', { class: 'panel' }, h('p', null, t('apEmpty')), h('div', { class: 'actions' }, h('a', { class: 'btn btn-secondary', href: '#/purchases' }, t('navPurchases'))))
      : [choices, can('members') && hasResearch(c) ? part('waiting', choices ? undefined : 'apNoWaiting') : null, part('sent'), part('done')]);
}
