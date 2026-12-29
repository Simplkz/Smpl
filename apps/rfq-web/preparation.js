// What the whole cabinet needs to know about the preparation of purchases. Its pages are other files, loaded when they are opened (TAP-160).
import { base, h, named, page, state, t } from './app.js';

const CONTEXTS = ['commercial', 'state', 'quasi', 'subsoil', 'internal'];
export const today = () => new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);
export const options = (prefix, codes) => codes.map((code) => [code, t(prefix + code)]);
export const statusBadge = (status) => h('span', { class: `badge ${status === 'approved' ? 'badge-ok' : 'badge-warn'}` }, t(`rsStatus_${status}`));
export const path = (id = '') => `${base()}/research${id && `/${id}`}`;
/** The section exists only where the server has it and the role may see it. */
export const hasResearch = (c) => Boolean(state.research && c?.isBuyer && c.serviceRole !== 'sales');
export const closed = () => page(t('navResearch'), h('p', { class: 'panel' }, t(state.research ? 'roleCannot' : 'errNotFound')));

export const categorySelect = (ref, value) => h('select', { name: 'categoryCode', required: true }, h('option', { value: '' }, t('chooseCategory')),
  ref.categories.filter((x) => !x.parentCode).map((g) => h('optgroup', { label: named(g.name) }, ref.categories.filter((x) => x.parentCode === g.code).map((x) => h('option', { value: x.code, selected: x.code === value }, named(x.name))))));
/** Once regulated, always inside: the way to a commercial request stays closed (the server refuses it too). */
export const contextOptions = (now) => options('rsContext_', !now || now === 'commercial' ? CONTEXTS : CONTEXTS.slice(1));
