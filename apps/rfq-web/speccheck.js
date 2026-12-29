// TAP-161: what to check stands beside the form, and every remark leads to its place. The remarks are those of the server for the saved
// research, so there is one set of rules; what was changed since then is marked and is counted anew after saving.
import { button, h, named, t } from './app.js';

/** `reveal` opens the fields hidden in the quick mode. */
export function checksBeside(form, { lines, prices, template, addLine, addPrice, reveal }, { body, result }) {
  const blocks = [...lines.children], rows = [...prices.children], touched = new Set();
  const inside = (block, name) => () => block.querySelector(`[name="${name}"]`);
  const filled = (control) => () => Boolean(control.value.trim());
  const need = (name) => ({ to: () => form[name], done: filled(form[name]) });
  const place = (w) => {
    if (w.code === 'no_purpose') return need('purpose');
    if (w.code === 'no_needed_by') return need('neededBy');
    if (w.code === 'no_spec') return { to: () => addLine, done: () => lines.children.length > 0 };
    if (w.code === 'no_prices') return { to: () => addPrice, done: () => prices.children.length > 0 };
    const block = blocks[w.line - 1], from = ['unverified', 'standard'].includes(w.code);
    return { block, to: inside(block, from ? 'lineSource' : 'lineValue'), done: w.code === 'empty' ? () => !form.contains(block) || filled(block.querySelector('[name="lineValue"]'))() : null };
  };
  const missing = result.warnings.filter((w) => w.code === 'missing');
  const items = result.warnings.filter((w) => w.code !== 'missing').map((w) => ({ ...place(w), text: `${w.line ? `${body.spec.lines[w.line - 1].name}: ` : ''}${t(`rsWarn_${w.code}`, { n: w.with })}` }));
  if (missing.length) items.push({ to: () => (template.hidden ? addLine : template), done: () => false, text: t('rsWarn_missing', { names: missing.map((w) => named(w.name)).join(', ') }) });
  const out = result.rows.map((x, i) => (x.reason ? i : -1)).filter((i) => i >= 0);
  if (out.length) items.push({ block: rows[out[0]], to: inside(rows[out[0]], 'source'), text: t('rsCheckOut', { n: out.length }) });
  for (const x of items) x.done ??= () => !form.contains(x.block) || touched.has(x.block);

  const title = h('h2', { id: 'rs-checks' }), list = h('ul', { class: 'rs-checks' });
  const inner = h('div', null, title, list, h('p', { class: 'hint' }, t(items.length ? 'rsChecksHint' : 'rsChecksNone')));
  const beside = h('section', { class: 'panel rs-beside', 'aria-labelledby': 'rs-checks' }, inner);
  const close = button(t('dockClose'), { class: 'btn btn-secondary', onclick: () => dialog.close() });
  const dialog = h('dialog', { class: 'dialog', 'aria-labelledby': 'rs-checks' }, h('div', { class: 'actions' }, close));
  const open = button('', { class: 'btn btn-secondary rs-open', 'aria-haspopup': 'dialog', onclick: () => { dialog.prepend(inner); dialog.showModal(); } });
  dialog.addEventListener('close', () => beside.append(inner));
  const go = (x) => {
    if (dialog.open) dialog.close();
    const target = x.to();
    if (!target?.isConnected) return;
    if (target.closest('[data-pro]')) reveal();
    for (let at = target.closest('details'); at; at = at.parentElement.closest('details')) at.open = true;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'center' });
  };
  for (const x of items) {
    x.mark = h('span', { class: 'badge badge-ok', hidden: true }, t('rsCheckChanged'));
    list.append(h('li', null, h('button', { type: 'button', class: 'rs-check', onclick: () => go(x) }, h('span', null, x.text), x.mark)));
  }
  const refresh = () => {
    let left = 0;
    for (const x of items) { const done = x.done(); x.mark.hidden = !done; if (!done) left += 1; }
    title.textContent = t('rsWarnings', { n: left });
    open.textContent = t('rsWarnings', { n: left });
  };
  form.addEventListener('input', (event) => { const block = event.target.closest('[data-spec], [data-price]'); if (block) touched.add(block); refresh(); });
  form.addEventListener('click', refresh);
  refresh();
  return h('div', { class: 'rs-work' }, form, beside, open, dialog);
}