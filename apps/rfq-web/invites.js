// TAP-105: closed requests - who sees a request, the buyer's own suppliers, one-time links and the supplier's agreement.
// Klick sends the link to nobody: the buyer copies it. Its secret part stands after #, so it reaches no server log.
import { act, api, ApiError, base, can, categoryName, cityName, company, companyName, dateText, dateTimeText, go, keepInvite, loadReference, page, route, setFlash, soon, state, submitting } from './app.js';
import { announce, badge, button, check, clearErrors, factList, field, h, icon, input, noteBox, radios, required, searchField, select, showErrors, t, box, metric, metricStrip, rowList, split, task } from './ui.js';
import { bindAnswer, hasAnswer, linkFacts, linkLines, linkPrices } from './answers.js';
import { dropAnswer, hasInvites, isClosed, purposeNote } from './early.js';
import { guestLook, guestPage } from './guests.js';
import { ratingText } from './shared.js';


// ---------- The request form ----------
/** Who sees the request and what for. After publication the purpose is fixed, and an open request does not become closed. */
export function audience(source, revising) {
  if (!state.invites || (revising && !isClosed(source))) return null;
  return h('fieldset', { class: 'audience' }, h('legend', null, t('ivAudience')),
    revising ? null : field(t('ivPurpose'), select('purpose', ['purchase', 'budget', 'research'].map((x) => [x, t(`ivPurpose_${x}`)]), source?.purpose ?? 'purchase'), { hint: t('ivPurposeHint') }),
    radios(t('ivWho'), 'visibility', [['feed', t('ivWho_feed')], ['invited', t('ivWho_invited')]], source?.visibility ?? 'feed'),
    h('p', { class: 'hint' }, t(revising ? 'ivWhoOpen' : 'ivWhoHint')));
}
export function audienceBody(form, source, revising) {
  // Without the choice on the page a repeated closed request still does not become open.
  if (!form.visibility) return !revising && source && isClosed(source) ? { visibility: 'invited' } : {};
  return { visibility: form.visibility.value, ...(form.purpose ? { purpose: form.purpose.value } : {}) };
}

// ---------- The request page ----------
const linkBox = (token) => {
  const link = `${location.origin}${location.pathname}#/request-invite/${token}`;
  const shown = input('requestLink', 'text', link, { readonly: true });
  return noteBox({ kind: 'ok', role: 'status' }, h('p', null, t('ivLinkReady')), field(t('ivLink'), shown),
    h('div', { class: 'actions' }, button(t('inviteCopy'), { class: 'btn btn-secondary', onclick: async () => {
      shown.select();
      try { await navigator.clipboard.writeText(link); announce(t('inviteCopied')); } catch { announce(t('inviteCopyManual')); }
    } }), navigator.share ? button(t('gaShare'), { class: 'btn btn-secondary', onclick: () => navigator.share({ text: t('gaShareText'), url: link }).catch(() => {}) }) : null));
};
/** Who sees this request: the own suppliers and the links; `guests` and the first `asked` list may still be on their way. */
export async function audiencePanel(r, guests, asked) {
  if (!hasInvites(company())) return null;
  const closed = isClosed(r), at = `${base()}/requests/${r.id}`;
  const frame = (...content) => (closed ? h('section', { class: 'panel', 'aria-labelledby': 'who-h' }, h('h2', { id: 'who-h' }, t('ivWho')), ...content)
    : h('details', { class: 'panel' }, h('summary', null, t('ivInviteOwn')), ...content));
  const lead = h('p', null, t(closed ? 'ivPanelClosed' : 'ivPanelOpen'));
  if (r.status === 'draft' || r.status === 'pending_moderation') return closed ? frame(lead, h('p', { class: 'hint' }, t('ivAfterPublish'))) : null;
  if (r.status !== 'open') return null;
  const works = can('buy');
  const lists = h('div', { class: 'iv-part', tabindex: '-1' }), made = h('div', { class: 'iv-part' });
  const draw = async () => {
    const board = await (asked ?? api('GET', `${at}/invitations`));
    asked = null; // after a change the list is asked for anew
    const change = (label, name, work, done, attrs = {}) => button(label, { class: 'btn btn-secondary', 'aria-label': `${label}: ${name}`, ...attrs, onclick: (event) => act(event.target, async () => {
      if (await work() === false) { event.target.disabled = false; return; }
      await draw();
      lists.focus({ preventScroll: true }); // the pressed button is gone
      announce(done);
    }, { stay: true }) });
    const own = board.suppliers.map((s) => h('li', { class: 'card' }, h('h3', null, s.name), h('p', { class: 'badges' }, badge(s.state === 'answered' ? 'ok' : '', t(`ivState_${s.state}`), s.reason ? `: ${t(`tmWhy_${s.reason}`)}` : '')),
      works && s.state === 'none' ? h('div', { class: 'actions' }, change(t('matchInvite'), s.name, async () => {
        if (!confirm(t('ivInviteConfirm', { name: s.name }))) return false;
        return api('PUT', `${at}/invitations/${s.id}`);
      }, t('matchInviteDone', { name: s.name }))) : null,
      works && ['invited', 'seen'].includes(s.state) ? h('div', { class: 'actions' }, change(t('ivTakeBack'), s.name, () => api('DELETE', `${at}/invitations/${s.id}`), t('ivTakenBack'))) : null));
    const answered = new Set(((await guests)?.items ?? []).map((g) => g.linkId));
    const links = board.links.map((x) => (answered.has(x.id) ? { ...x, state: 'answered' } : x)).map((l) => h('li', { class: 'card' }, h('h3', null, l.note), h('p', { class: 'meta' }, badge('', t(`ivLink_${l.state}`)),
      l.state === 'waiting' ? h('span', null, `${t('inviteUntil')}: ${dateTimeText(l.expiresAt)}`) : null),
      works && l.state === 'waiting' ? h('div', { class: 'actions' }, change(t('inviteRevoke'), l.note, async () => {
        await api('DELETE', `${base()}/request-links/${l.id}`);
        made.replaceChildren();
      }, t('ivLinkRevoked'))) : null));
    lists.replaceChildren(...[h('h3', null, t('navSuppliers')), own.length ? h('ul', { class: 'cards' }, own) : h('p', { class: 'hint' }, t('ivNoneYet')),
      links.length ? h('h3', null, t('ivLinks')) : null, links.length ? h('ul', { class: 'cards' }, links) : null].filter(Boolean));
  };
  const form = works ? h('form', { novalidate: true }, h('h3', null, t('ivNew')), field(t('ivNote'), input('note', 'text', '', { maxlength: 100, required: true }), { hint: t('ivNoteHint') }),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('ivMake')))) : null;
  form?.addEventListener('submit', (event) => {
    event.preventDefault();
    const errors = required(form, ['note']);
    if (errors.length) return showErrors(form, errors);
    submitting(form, async () => {
      try {
        made.replaceChildren(linkBox((await api('POST', `${at}/links`, { note: form.note.value.trim() })).token));
      } catch (error) {
        if (error instanceof ApiError && error.status === 400 && error.body.field === 'note') return showErrors(form, [{ name: 'note', message: t(error.body.reason === 'contacts' ? 'ivNoteContacts' : 'errField') }]);
        throw error;
      }
      clearErrors(form);
      form.reset();
      await draw();
    });
  });
  await draw();
  return frame(lead, form, made, lists);
}

// ---------- My suppliers ----------
/** The star of the own company: suppliers do not see it, and it changes neither the comparison nor who may answer. */
function starButton(s) {
  const words = h('span', null), star = h('button', { type: 'button', class: 'btn btn-quiet save-btn' }, icon('star'), words, h('span', { class: 'sr-only' }, `: ${s.name}`));
  const draw = () => { words.textContent = t(s.favourite ? 'bwStarred' : 'bwStar'); star.setAttribute('aria-pressed', String(s.favourite)); };
  draw();
  star.addEventListener('click', () => act(star, async () => { await api('PUT', `${base()}/suppliers/${s.id}/favourite`, { favourite: !s.favourite }); s.favourite = !s.favourite; draw(); announce(words.textContent); }, { stay: true }).then(() => { star.disabled = false; }));
  return star;
}
const AREAS = { city: 'areaCity', region: 'areaRegion', country: 'areaCountry' };
export async function suppliersPage() {
  if (!hasInvites(company())) return page(t('navSuppliers'), h('p', { class: 'panel' }, t(state.invites ? 'roleCannot' : 'errNotFound')));
  const [{ items }] = await Promise.all([api('GET', `${base()}/suppliers`), loadReference()]);
  const drawn = (found) => (found.length ? rowList([t('supplierCol'), t('spKind'), t('city'), t('wfColState'), t('spAnswersCol')], found.map((s) => [h('a', { class: 'stretch', href: `#/suppliers/${s.id}` }, s.name),
    [s.categories.slice(0, 2).map(categoryName).join(', '), s.serviceArea ? `${t('spArea')}: ${t(AREAS[s.serviceArea])}` : '', s.checkedOn ? t('spCheckedOn', { date: dateText(s.checkedOn) }) : t('spNoChecks')].filter(Boolean).join(' · '),
    [s.kind ? t(`spKind_${s.kind}`) : t('spKindUnknown'), s.cityCode ? cityName(s.cityCode) : '-', [badge(s.cooperation === 'active' ? 'ok' : s.cooperation === 'paused' ? 'warn' : '', t(`spWork_${s.cooperation}`)), s.favourite ? badge('brand', t('bwStarred')) : null, s.rating?.count ? badge('', ratingText(s.rating)) : null], t('spAnswersOf', { n: s.answers, all: s.invitations })],
    h('span', { class: 'btn btn-secondary btn-sm', 'aria-hidden': 'true' }, t('pfOpen'))]), t('spFound', { n: found.length })) : h('p', { class: 'panel' }, t(items.length ? 'spNoneFound' : 'ivSuppliersEmpty')));
  items.sort((a, b) => b.favourite - a.favourite);
  const shown = h('div', null, drawn(items)), codes = [...new Set(items.flatMap((s) => s.categories))].map((c) => [c, categoryName(c)]).sort((a, b) => a[1].localeCompare(b[1]));
  // A short list is seen at a glance: the search comes when it helps. It works on the page and asks the server nothing.
  const find = items.length > 5 ? h('form', { class: 'panel sp-find', role: 'search', novalidate: true }, searchField(t('spFind'), 'q', '', { placeholder: t('spFindHint') }),
    field(t('spWork'), select('cooperation', [['', t('spAny')], ...['new', 'active', 'paused'].map((x) => [x, t(`spWork_${x}`)])], '')),
    codes.length > 1 ? field(t('category'), select('category', [['', t('allCategories')], ...codes], '')) : null,
    items.some((s) => s.serviceArea) ? field(t('spArea'), select('area', [['', t('spAny')], ...Object.entries(AREAS).map(([k, v]) => [k, t(v)])], '')) : null,
    items.some((s) => s.favourite) ? check(t('bwOnlyStarred'), h('input', { name: 'starred' })) : null,
    field(t('spKind'), select('supplierKind', [['', t('spAny')], ...['maker', 'dealer', 'reseller'].map((x) => [x, t(`spKind_${x}`)])], ''))) : null;
  const filter = () => {
    const words = find.q.value.trim().toLocaleLowerCase('ru').split(/\s+/).filter(Boolean);
    const found = items.filter((s) => {
      const text = [s.name, s.cityCode ? cityName(s.cityCode) : '', ...s.categories.map(categoryName)].join(' ').toLocaleLowerCase('ru');
      return words.every((w) => text.includes(w)) && (!find.cooperation.value || s.cooperation === find.cooperation.value) && (!find.supplierKind.value || s.kind === find.supplierKind.value)
        && (!find.elements.category?.value || s.categories.includes(find.elements.category.value)) && (!find.elements.area?.value || s.serviceArea === find.elements.area.value) && (!find.elements.starred?.checked || s.favourite);
    });
    shown.replaceChildren(drawn(found));
    announce(t('spFound', { n: found.length }));
  };
  find?.addEventListener('submit', (event) => event.preventDefault());
  find?.q.addEventListener('input', filter);
  find?.addEventListener('change', filter);
  const n = (test) => String(items.filter(test).length);
  page(t('navSellers'), h('p', { class: 'muted' }, t('ivSuppliersLead')), h('div', { class: 'actions' }, button(t('spAddSupplier'), { class: 'btn', onclick: () => { const title = document.getElementById('how-h'); title.tabIndex = -1; title.focus({ preventScroll: true }); title.scrollIntoView(); } })),
    items.length ? metricStrip(t('navSellers'), [metric(t('spInList'), String(items.length), null, { plain: true }), metric(t('spWorking'), n((s) => s.cooperation === 'active'), null, { plain: true }), metric(t('spNeedCheck'), n((s) => !s.checkedOn), t('spNeedCheckWhy'), { plain: true }), metric(t('spCategories'), String(new Set(items.flatMap((s) => s.categories)).size), null, { plain: true })], true) : null, find, shown,
    h('section', { class: 'panel iv-part', 'aria-labelledby': 'how-h' }, h('h2', { id: 'how-h' }, t('ivHow')), h('ol', null, h('li', null, t('ivHow1')), h('li', null, t('ivHow2')), h('li', null, t('ivHow3'))),
      can('buy') ? h('div', { class: 'actions' }, h('a', { class: 'btn', href: '#/requests/new' }, t('newRequest'))) : null));
}

// ---------- The card of an own supplier (TAP-153) ----------
const answeredIn = (minutes) => (minutes < 60 ? t('spInHour') : minutes < 2880 ? t('spInHours', { n: Math.round(minutes / 60) }) : t('spInDays', { n: Math.round(minutes / 1440) }));
/** Every block says who stated it. Klick asks no register: a check here is what the buyer's own company wrote down. */
export async function supplierPage(id) {
  if (!hasInvites(company())) return page(t('spTitle'), h('p', { class: 'panel' }, t(state.invites ? 'roleCannot' : 'errNotFound')));
  const at = `${base()}/suppliers/${id}`;
  const [s] = await Promise.all([api('GET', at), loadReference()]);
  const works = can('buy'), today = new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);
  const block = (key, source, ...content) => h('section', { class: 'panel sp-block', 'aria-labelledby': `${key}-h` }, h('h2', { id: `${key}-h` }, t(key)), h('p', { class: 'hint' }, source), ...content);
  /** A refusal of a field with the words for it; anything else goes the usual way. */
  const sending = (form, names, words, work) => form.addEventListener('submit', (event) => {
    event.preventDefault();
    const errors = required(form, names);
    if (errors.length) return showErrors(form, errors);
    submitting(form, async () => {
      try { await work(); } catch (error) {
        const word = error instanceof ApiError && error.status === 400 && words[error.body.reason ?? error.body.field];
        if (word) return showErrors(form, [{ name: error.body.field, message: t(word) }]);
        throw error;
      }
      await route();
    });
  });

  const p = s.profile;
  const profile = block('spSaid', p ? t('spSaidFrom', { date: dateText(p.updatedAt) }) : t(s.profileShared ? 'spSaidNothing' : 'spNameOnly'),
    p ? factList([t('city'), cityName(p.cityCode)], [t('spArea'), t({ city: 'areaCity', region: 'areaRegion', country: 'areaCountry' }[p.serviceArea])], [t('delivery'), t(p.delivery ? 'yes' : 'no')],
      p.categories.length ? [t('categories'), p.categories.map(categoryName).join(', ')] : null, p.description ? [t('description'), p.description] : null) : null);

  const mark = works ? h('form', { novalidate: true }, h('div', { class: 'grid2' },
    field(t('spWork'), select('cooperation', ['new', 'active', 'paused'].map((x) => [x, t(`spWork_${x}`)]), s.own.cooperation)),
    field(t('spKind'), select('supplierKind', [['', t('spKindUnknown')], ...['maker', 'dealer', 'reseller'].map((x) => [x, t(`spKind_${x}`)])], s.own.kind ?? ''))),
  field(t('spNote'), h('textarea', { name: 'supplierNote', maxlength: 500, rows: 3 }, s.own.note ?? ''), { optional: true, hint: t('spNoteHint') }),
  h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('save')))) : null;
  if (mark) sending(mark, [], { contacts: 'ivNoteContacts' }, async () => {
    await api('PUT', at, { cooperation: mark.cooperation.value, supplierKind: mark.supplierKind.value || null, supplierNote: mark.supplierNote.value.trim() || null });
    setFlash(t('saved'));
  });
  const own = block('spOwn', t('spOwnFrom'), mark ?? factList([t('spWork'), t(`spWork_${s.own.cooperation}`)], [t('spKind'), s.own.kind ? t(`spKind_${s.own.kind}`) : t('spKindUnknown')], s.own.note ? [t('spNote'), s.own.note] : null));

  const add = works ? h('form', { novalidate: true }, field(t('spRegister'), input('register', 'text', '', { maxlength: 150, required: true }), { hint: t('spRegisterHint') }),
    h('div', { class: 'grid2' }, field(t('spResult'), select('result', ['found', 'not_found', 'unavailable'].map((x) => [x, t(`spResult_${x}`)]), '', { required: true, placeholder: t('spChoose') })),
      field(t('rsCheckedOn'), input('checkedOn', 'date', today, { max: today, required: true }))),
    field(t('spUrl'), input('registerUrl', 'text', '', { maxlength: 500, inputmode: 'url', autocomplete: 'off' }), { optional: true, hint: t('spUrlHint') }),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('spAdd')))) : null;
  if (add) sending(add, ['register', 'result', 'checkedOn'], { contacts: 'ivNoteContacts', number: 'spUrlNumber', registerUrl: 'spUrlWrong' }, async () => {
    await api('POST', `${at}/checks`, { register: add.register.value.trim(), result: add.result.value, checkedOn: add.checkedOn.value, registerUrl: add.registerUrl.value.trim() || null });
    setFlash(t('spAdded'));
  });
  const checks = block('spChecks', t('spChecksFrom'),
    s.checks.length ? h('ul', { class: 'cards' }, s.checks.map((k) => h('li', { class: 'card' }, h('h3', null, k.register),
      h('p', { class: 'badges' }, badge('', t(`spResult_${k.result}`))),
      h('p', { class: 'meta' }, h('span', null, t('spCheckedOn', { date: dateText(k.checkedOn) })), k.url ? h('a', { href: k.url, target: '_blank', rel: 'noopener noreferrer', 'aria-label': `${t('spOpen')}: ${k.register}` }, t('spOpen')) : null),
      works ? h('div', { class: 'actions' }, button(t('spDelete'), { class: 'btn btn-secondary', 'aria-label': `${t('spDelete')}: ${k.register}`, onclick: (event) => {
        if (confirm(t('spDeleteConfirm', { name: k.register }))) act(event.target, async () => { await api('DELETE', `${at}/checks/${k.id}`); setFlash(t('spDeleted')); });
      } })) : null))) : h('p', null, h('strong', null, t('spNoChecks'))),
    s.checks.some((k) => k.result === 'not_found') ? noteBox('warn', t('spNotFoundNote')) : null,
    add ? h('details', null, h('summary', null, t('spWrite')), add) : null);

  const n = s.counts;
  const history = block('spHistory', t('spHistoryFrom'), n.requests ? h('p', { class: 'meta' }, h('span', null, t('spRequests', { n: n.requests })), h('span', null, t('spAnswers', { n: n.answered })), h('span', null, t('spChosen', { n: n.chosen })), h('span', null, t('spDeclined', { n: n.declined }))) : h('p', null, t('spNoHistory')),
    s.history.length ? h('ul', { class: 'cards' }, s.history.map((r) => h('li', { class: 'card' }, h('h3', null, h('a', { class: 'stretch', href: `#/requests/${r.requestId}` }, r.title)),
      h('p', { class: 'badges' }, badge(['answered', 'chosen'].includes(r.state) ? 'ok' : '', t(`ivState_${r.state}`), r.reason ? `: ${t(`tmWhy_${r.reason}`)}` : '')),
      h('p', { class: 'meta' }, h('span', null, r.publicNo), h('span', null, dateText(r.at)), r.minutes === null ? null : h('span', null, answeredIn(r.minutes)))))) : null,
    n.requests > s.history.length ? h('p', { class: 'hint' }, t('spLast', { n: s.history.length })) : null);

  // Only open requests take invitations; the server checks it again.
  const asking = h('div', null);
  if (works) soon(api('GET', `${base()}/requests?status=open`)).then(({ items }) => {
    const known = new Set(s.history.map((r) => r.requestId)), free = items.filter((r) => !known.has(r.id));
    if (!free.length) return asking.replaceChildren(h('p', { class: 'hint' }, t('bwInviteNone')));
    const which = select('request', free.map((r) => [r.id, `${r.publicNo} - ${r.title}`]), free[0].id), send = button(t('bwInvite'), {});
    send.addEventListener('click', () => act(send, async () => { await api('PUT', `${base()}/requests/${which.value}/invitations/${id}`, {}); setFlash(t('bwInvited')); }));
    asking.replaceChildren(h('section', { class: 'panel sp-block', 'aria-labelledby': 'ask-h' }, h('h2', { id: 'ask-h' }, t('bwInviteTitle')), field(t('bwInviteWhich'), which, { hint: t('bwInviteHint') }), h('div', { class: 'actions' }, send)));
  }).catch(() => {});
  page(s.name, h('p', { class: 'over' }, badge(s.own.cooperation === 'active' ? 'ok' : s.own.cooperation === 'paused' ? 'warn' : '', t(`spWork_${s.own.cooperation}`)), badge('', s.rating?.count ? ratingText(s.rating) : t('bwNoRating'))),
    h('div', { class: 'actions' }, h('a', { class: 'btn btn-secondary', href: '#/suppliers' }, icon('back'), t('navSellers')), works ? starButton(s) : null), split([profile, history, own, checks], [asking, block('spKlick', t('spKlickFrom'), factList([t('spInKlick'), dateText(s.klick.since)], [t('spDocs'), s.klick.verified ? `${t('verified')}, ${dateText(s.klick.verifiedAt)}` : t('notVerified')], [t('spContacts'), t('spContactsLater')]), h('p', { class: 'hint' }, t('lgVerifiedNote')))]),
    works ? h('div', { class: 'actions' }, button(t('ivRemove'), { class: 'btn btn-secondary', onclick: (event) => {
      if (!confirm(t('ivRemoveConfirm', { name: s.name }))) return;
      act(event.target, async () => { await api('DELETE', at); setFlash(t('ivRemoved')); go('#/suppliers'); });
    } })) : null);
}

// ---------- The supplier ----------
export async function requestInvitePage(token) {
  const hash = `#/request-invite/${token}`;
  const link = (href, key, quiet) => h('a', { class: `btn${quiet ? ' btn-secondary' : ''}`, href }, t(key));
  let x;
  try {
    [x] = await Promise.all([guestLook(token), loadReference()]);
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 404)) throw error;
    if (hasAnswer(token)) dropAnswer();
    return page(t('ivAcceptTitle'), h('div', { class: 'panel' }, h('p', null, t('ivGone'))));
  }
  // Without an account the answer is given right here (TAP-149); whoever has given one comes back to it, signed in or not.
  if (x.guest && (!state.me || x.answer)) return guestPage(token, x);
  const c = company(), title = x.title ?? t('ivAcceptTitle');
  const show = (...content) => page(title, x.title ? h('p', { class: 'muted' }, t('saLead')) : null, purposeNote(x), h('div', { class: 'panel' }, linkFacts(x)), linkLines(x), content);
  if (!state.me) {
    keepInvite(hash);
    if (!x.items) return show(h('div', { class: 'panel' }, h('p', null, t('ivGuest')), h('p', { class: 'actions' }, link('#/login', 'navLogin'), link('#/signup', 'navSignup', true))));
    return page(title, h('p', { class: 'muted' }, t('saLead')), purposeNote(x), h('div', { class: 'panel' }, linkFacts(x)), linkPrices(token, x, (way) => go(`#/${way}`)));
  }
  const typed = hasAnswer(token) ? noteBox('ok', t('saWaiting')) : null;
  if (!c) {
    keepInvite(hash);
    return show(typed, h('div', { class: 'panel' }, h('p', null, t('ivNeedCompany')), h('p', { class: 'actions' }, link('#/company/new', 'createCompany'))));
  }
  if (!c.isSupplier) return show(h('div', { class: 'panel' }, h('p', null, t('supplierOnly')), h('p', { class: 'actions' }, link('#/company', 'navProfile'))));
  if (!can('sell')) return show(h('p', { class: 'hint' }, t('roleCannot')));
  show(typed, h('div', { class: 'panel' }, h('p', null, t('ivAgree', { name: companyName(c) })), state.plans ? h('p', { class: 'hint' }, t('ivCounts')) : null,
    h('div', { class: 'actions' }, button(t('ivAccept'), { onclick: (event) => act(event.target, async () => {
      const { requestId } = await api('POST', `${base()}/request-links/accept`, { token });
      bindAnswer(token, requestId);
      setFlash(t('ivAccepted'));
      go(`#/feed/${requestId}`);
    }) }))));
}
/** Under the invitations: who may invite this company, and the way out. */
export async function invitingPanel() {
  if (!state.invites) return null;
  const { items } = await api('GET', `${base()}/inviting-buyers`);
  if (!items.length) return null;
  return h('details', { class: 'panel iv-part' }, h('summary', null, t('ivBuyers', { n: items.length })), h('p', { class: 'hint' }, t('ivBuyersLead')),
    h('ul', { class: 'cards' }, items.map((x) => h('li', { class: 'card' }, h('h3', null, t('ivBuyerOf', { no: x.publicNo ?? '-' })), h('p', { class: 'meta' }, t('ivSince', { date: dateText(x.since) })),
      can('sell') ? h('div', { class: 'actions' }, button(t('ivLeave'), { class: 'btn btn-secondary', 'aria-label': `${t('ivLeave')}: ${x.publicNo ?? ''}`, onclick: (event) => {
        if (!confirm(t('ivLeaveConfirm'))) return;
        act(event.target, async () => { await api('DELETE', `${base()}/inviting-buyers/${x.id}`); setFlash(t('ivLeft')); });
      } })) : null))));
}
