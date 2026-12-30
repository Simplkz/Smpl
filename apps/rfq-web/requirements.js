// TAP-187: what a buyer asks besides the goods - warranty, documents, the supplier itself, what matters in the comparison - and the
// files of a request. The same words for the buyer, the supplier, the moderator and whoever answers by a link.
import { act, api, ApiError, base, errorText } from './app.js';
import { button, check, field, h, input, t } from './ui.js';

const DOCUMENTS = ['certificate', 'passport', 'manual', 'test_report', 'warranty_card'];
const CRITERIA = ['price', 'lead', 'payment', 'warranty', 'completeness'];
const NAMES = ['warrantyMonths', 'documents', 'supplierNeeds', 'criteria'];
const filled = (value) => (Array.isArray(value) ? value.length > 0 : Boolean(value));
export const hasRequirements = (r) => NAMES.some((name) => filled(r?.[name]));
export const criteriaText = (list) => list.map((x, i) => `${i + 1}. ${t(`bwBy_${x}`)}`).join(', ');

/** Only what the buyer has named: an empty field says nothing, so it is not shown. */
export function requirementFacts(r) {
  const row = (key, value) => (value ? [h('dt', null, t(key)), h('dd', null, value)] : null);
  return [row('bwWarranty', r.warrantyMonths ? t('bwMonths', { n: r.warrantyMonths }) : null), row('bwDocs', r.documents?.length ? r.documents.map((x) => t(`tmDoc_${x}`)).join(', ') : null),
    row('bwNeeds', r.supplierNeeds), row('bwCriteria', r.criteria?.length ? criteriaText(r.criteria) : null)];
}
/** The part of the detailed form. read(): what goes to the server, only what is named. */
export function requirementFields(source) {
  const months = input('warrantyMonths', 'text', source?.warrantyMonths ? String(source.warrantyMonths) : '', { inputmode: 'numeric', maxlength: 3, autocomplete: 'off' });
  const papers = DOCUMENTS.map((x) => h('input', { name: 'documents', value: x, checked: Boolean(source?.documents?.includes(x)) }));
  const needs = h('textarea', { name: 'supplierNeeds', maxlength: 1000, rows: 3 }, source?.supplierNeeds ?? '');
  let order = (source?.criteria ?? []).filter((x) => CRITERIA.includes(x));
  const said = h('p', { class: 'hint', role: 'status' });
  const say = () => { said.textContent = order.length ? criteriaText(order) : ''; };
  const ways = CRITERIA.map((x) => h('input', { name: 'criteria', value: x, checked: order.includes(x), onchange: (event) => { order = order.filter((y) => y !== x); if (event.target.checked) order.push(x); say(); } }));
  say();
  const node = h('fieldset', { 'data-requirements': '' }, h('legend', null, t('bwRequirements')),
    field(t('bwWarrantyAsk'), months, { optional: true }),
    h('fieldset', { 'data-field': 'documents' }, h('legend', null, t('bwDocs')), papers.map((x) => check(t(`tmDoc_${x.value}`), x))),
    field(t('bwNeeds'), needs, { optional: true, hint: t('bwNeedsHint') }),
    h('fieldset', { 'data-field': 'criteria' }, h('legend', null, t('bwCriteria')), h('p', { class: 'hint' }, t('bwCriteriaHint')), ways.map((x) => check(t(`bwBy_${x.value}`), x)), said));
  /** As typed, for keeping an unfinished form. */
  const typed = () => ({ warrantyMonths: months.value.trim(), documents: papers.filter((x) => x.checked).map((x) => x.value), supplierNeeds: needs.value.trim(), criteria: [...order] });
  return { node, typed, wrong: () => (months.value.trim() && !(/^\d{1,3}$/.test(months.value.trim()) && Number(months.value) >= 1 && Number(months.value) <= 120) ? { control: months, message: t('bwWarrantyWrong'), label: t('bwWarrantyAsk') } : null),
    read: () => { const x = typed(); return Object.fromEntries(Object.entries({ ...x, warrantyMonths: x.warrantyMonths ? Number(x.warrantyMonths) : null }).filter(([, value]) => filled(value))); } };
}

// ---------- Files ----------
const size = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
/** at: where the files are; drop(file) shows a button beside each of them. */
export const fileList = (files, at, drop) => (files?.length ? h('ul', { class: 'plain files' }, files.map((f) => h('li', null, h('a', { href: `${at}/${f.id}`, download: '' }, f.name), h('span', { class: 'hint' }, ` ${size(f.size)}`),
  drop ? button(t('gaFileDrop'), { class: 'btn btn-quiet', 'aria-label': `${t('gaFileDrop')}: ${f.name}`, onclick: (event) => drop(f, event.currentTarget) }) : null))) : null);
export const requestFiles = (r) => (r.files?.length ? h('section', { class: 'panel', 'aria-labelledby': 'files-h' }, h('h2', { id: 'files-h' }, t('gaFiles')), fileList(r.files, `${base()}/requests/${r.id}/files`), h('p', { class: 'hint' }, t('bwFilesNotice'))) : null);

/** Why a file was not taken, in words. */
export function fileTrouble(name, error) {
  if (!(error instanceof ApiError)) throw error;
  const known = ['type', 'old', 'locked', 'broken', 'big', 'slow'].includes(error.body.problem) ? error.body.problem : null;
  return t('gaFileLost', { name, why: known ? t(`rdBad_${known}`) : error.status === 409 ? t('gaFileMany') : error.body.field === 'fileName' ? t('bwFileName') : errorText(error) });
}
/** Files are taken with the draft: chosen here, sent after the request is saved. */
export function fileField(id, kept) {
  let old = [...(kept ?? [])];
  const pick = h('input', { type: 'file', name: 'files', multiple: true, accept: '.pdf,.xlsx,.csv,.docx,.jpg,.jpeg,.png,.webp' });
  const list = h('div', null);
  const draw = () => list.replaceChildren(fileList(old, `${base()}/requests/${id}/files`, (file, press) => act(press, async () => {
    await api('DELETE', `${base()}/requests/${id}/files/${file.id}`);
    old = old.filter((x) => x.id !== file.id);
    draw();
    pick.focus();
  }, { stay: true })) ?? '');
  draw();
  const node = h('fieldset', null, h('legend', null, t('gaFiles')), list, field(t('gaFileMore'), pick, { optional: true, hint: t('bwFilesHint') }));
  /** One after another; what was not taken is named with the reason, and the draft stays saved. */
  const send = async (request) => {
    const lost = [];
    for (const file of pick.files) {
      const body = new FormData();
      body.append('file', file);
      try {
        if (file.size > 4 * 1024 * 1024) throw new ApiError(422, { problem: 'big' });
        await api('POST', `${base()}/requests/${request}/files`, body);
      } catch (error) { lost.push(fileTrouble(file.name, error)); }
    }
    return lost;
  };
  return { node, send, some: () => old.length + pick.files.length > 0 };
}
