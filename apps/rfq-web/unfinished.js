// TAP-109: a request that is not finished yet. What has been typed is kept in this browser only, for this person and this
// company, for seven days: nothing goes to the server, nothing is published. Saving the request or signing out removes it.
import { named, state } from './app.js';
import { h, t } from './ui.js';
import { dropList } from './workflow.js';
import { categoryIndex, hintCategories, searchCategories } from './categories.js';

const PREFIX = 'klick-unfinished:';
const DAYS = 7;
const slot = (where) => `${PREFIX}${state.me?.id}:${state.companyId}:${where}`;
const each = (visit) => {
  try { for (const key of Object.keys(localStorage)) if (key.startsWith(PREFIX)) visit(key); } catch { /* no storage: nothing is kept */ }
};
const readSlot = (key) => {
  try {
    const kept = JSON.parse(localStorage.getItem(key));
    return kept && Date.now() - kept.at < DAYS * 86400_000 && kept.at <= Date.now() + 60_000 && Array.isArray(kept.form?.items) ? kept : null;
  } catch { return null; }
};
/** On sign-out: the next person at this computer finds nothing. */
export const dropAllUnfinished = () => { dropList(); each((key) => localStorage.removeItem(key)); };

/**
 * The place for one form. where: 'new', 'repeat-<id>' or the id of a request; stamp: the state of the request it was typed over -
 * after a change made elsewhere the kept text is out of date and is not offered.
 */
export function unfinished(where, stamp = '') {
  each((key) => { if (!readSlot(key)) localStorage.removeItem(key); });
  const key = slot(where);
  const drop = () => { try { localStorage.removeItem(key); } catch { /* nothing was kept */ } };
  const kept = readSlot(key);
  if (kept && kept.stamp !== stamp) drop();
  return {
    kept: kept?.stamp === stamp ? kept : null,
    drop,
    /** Returns the time of saving, or null where the browser refuses. */
    keep(form) {
      const at = Date.now();
      try { localStorage.setItem(key, JSON.stringify({ at, stamp, form })); return at; } catch { return null; }
    },
  };
}
/** Calls `save` shortly after the last change and at once when the page is being closed. */
export function autosave(form, list, save) {
  let timer = null;
  let over = false;
  const now = () => { clearTimeout(timer); timer = null; if (!over && state.me) save(); };
  const soon = () => { if (over) return; clearTimeout(timer); timer = setTimeout(now, 400); };
  form.addEventListener('input', soon);
  form.addEventListener('change', soon);
  new MutationObserver(soon).observe(list, { childList: true });
  const leave = () => {
    if (!form.isConnected) { document.removeEventListener('visibilitychange', leave); removeEventListener('pagehide', leave); }
    if (timer && (document.visibilityState === 'hidden' || !form.isConnected)) now();
  };
  document.addEventListener('visibilitychange', leave);
  addEventListener('pagehide', leave);
  return { stop() { over = true; clearTimeout(timer); } };
}

/** A search over the list of categories with hints from `text()`. The choice stays with the person: it sets the list below. */
export function categoryFinder(categories, select, text) {
  const index = categoryIndex(categories);
  const id = `find-${select.name}`;
  const search = h('input', { type: 'search', id, maxlength: 60, autocomplete: 'off', placeholder: t('cfPlaceholder') });
  const status = h('p', { class: 'hint', role: 'status' });
  const list = h('ul', { class: 'cat-hints' });
  const show = () => {
    const typed = search.value.trim();
    const found = typed ? searchCategories(index, typed) : select.value ? [] : hintCategories(index, text());
    const line = typed ? (found.length ? t('cfFound', { n: found.length }) : t('cfNone')) : found.length ? t('cfHint') : '';
    if (status.textContent !== line) status.textContent = line;
    list.replaceChildren(...found.map(({ leaf, group }) => h('li', null, h('button', { type: 'button', class: 'cat-hint', 'data-code': leaf.code, onclick: () => {
      select.value = leaf.code;
      search.value = '';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      show();
      status.textContent = t('cfChosen', { name: named(leaf.name) });
      select.focus();
    } }, named(leaf.name), h('span', { class: 'hint' }, named(group?.name))))));
  };
  search.addEventListener('input', (event) => { event.stopPropagation(); show(); });
  // Enter in the search does not send the form.
  search.addEventListener('keydown', (event) => { if (event.key === 'Enter') event.preventDefault(); });
  select.addEventListener('change', show);
  show();
  return { node: h('div', { class: 'field cat-find' }, h('label', { for: id }, t('cfLabel')), search, status, list), refresh: () => { if (!search.value.trim()) show(); } };
}
