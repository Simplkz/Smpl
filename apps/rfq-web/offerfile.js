// TAP-108: a supplier's answer from Excel or CSV. The lines go out as a file, the filled file comes back into the form.
// The file stays in the browser and sends nothing: the supplier sees what was understood, moves it into the form and sends the offer.
import { money, state, unitName } from './app.js';
import { announce, button, field, h, t } from './ui.js';
import { toMinor } from './shared.js';
import { askedText, MAX_FILE, readOffer, readSheet, SheetError, writeSheet } from './sheet.js';


const AVAILABILITY = ['in_stock', 'to_order', 'unavailable'];
const at = (block, name) => block.querySelector(`[name="${name}"]`);

function save(r, lines) {
  const items = new Map(r.items.map((x) => [x.lineNo, x]));
  const analogs = r.items.some((x) => x.analogsAllowed);
  const columns = [{ title: '№', width: 6, number: true }, { title: t('itemName'), width: 38 }, { title: t('ofAsked'), width: 34 }, { title: t('ofAskedQty'), width: 14, number: true }, { title: t('unit'), width: 12 },
    { title: t('availability'), width: 16, fill: true, choices: AVAILABILITY.map((x) => t(`av_${x}`)) }, { title: t('priceTenge'), width: 18, fill: true, number: true },
    ...(r.partialAllowed ? [{ title: t('ofOffered'), width: 18, fill: true, number: true }] : []),
    ...(analogs ? [{ title: t('analog'), width: 12, fill: true, choices: [t('yes'), t('no')] }, { title: t('analogNote'), width: 34, fill: true }] : [])];
  const rows = lines.map((block) => {
    const item = items.get(Number(block.dataset.line));
    const has = at(block, 'availability').value;
    const price = toMinor(at(block, 'price').value);
    return [String(item.lineNo), item.name, askedText(item), String(Number(item.qty)), unitName(item.unit),
      has ? t(`av_${has}`) : '', price ? String(Number(price) / 100) : '',
      ...(r.partialAllowed ? [at(block, 'qty').value.trim().replace(',', '.')] : []),
      ...(analogs ? [!at(block, 'analog') ? '' : at(block, 'analog').checked ? t('yes') : t('no'), at(block, 'analogNote')?.value ?? ''] : [])];
  });
  const url = URL.createObjectURL(new Blob([writeSheet(r.publicNo, columns, rows)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const link = h('a', { href: url, download: `klick-${r.publicNo}.xlsx`, hidden: true });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  announce(t('exportDone'));
}

/** `lines`: the blocks of the offer form; `changed`: called when the form has been filled, so that it counts again. */
export function offerFilePanel(r, lines, changed) {
  const units = state.ref?.units ?? [];
  const file = h('input', { type: 'file', name: 'offerFile', accept: '.xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const status = h('p', { role: 'status' });
  const preview = h('div');
  const move = button('', { class: 'btn', hidden: true, 'data-offer-file-add': '' });
  const byLine = new Map(lines.map((x) => [Number(x.dataset.line), x]));
  let ready = [];
  let last = null;
  let turn = 0;
  const clear = () => { ready = []; last = null; preview.replaceChildren(); move.hidden = true; status.textContent = ''; };
  const reason = (x) => t(`ofWrong_${x.wrong}`, { what: (x.fields ?? []).map((name) => t(name).toLowerCase()).join(', ') });
  const taken = ({ lineNo, take }) => {
    if (take.availability === 'unavailable') return t('av_unavailable');
    // What the file does not say stays as it is in the form, and that is said here.
    const kept = at(byLine.get(lineNo), 'availability').value;
    return [money(take.priceMinor), take.availability ? t(`av_${take.availability}`) : kept ? t('ofKept', { text: t(`av_${kept}`) }) : null,
      take.qty ? `${take.qty} ${unitName(r.items.find((x) => x.lineNo === lineNo).unit)}` : null, take.analog ? [t('analog'), take.analogNote].filter(Boolean).join(': ') : null].filter(Boolean).join('; ');
  };
  const show = (found) => {
    clear();
    last = found;
    if (found.error) { status.textContent = found.error === 'prices' ? t('ofPrices', { text: found.titles.join(', ') }) : t('ofColumns'); return; }
    // A price for a line that the form calls unavailable, with no word on it in the file: which of the two holds is asked.
    const all = found.rows.map((x) => (x.take?.priceMinor && !x.take.availability && at(byLine.get(x.lineNo), 'availability').value === 'unavailable' ? { ...x, take: undefined, wrong: 'off' } : x));
    ready = all.filter((x) => x.take);
    const wrong = all.filter((x) => x.wrong), empty = all.filter((x) => x.empty).length;
    const absent = r.items.filter((x) => !found.rows.some((y) => y.lineNo === x.lineNo)).map((x) => x.lineNo);
    status.textContent = [ready.length ? t('ofFound', { n: ready.length, all: r.items.length }) : t('ofNone'), wrong.length ? t('ofBad', { n: wrong.length }) : '',
      empty ? t('ofEmpty', { n: empty }) : '', absent.length ? t('ofAbsent', { text: absent.join(', ') }) : ''].filter(Boolean).join(' ');
    // What needs a look comes first.
    const rows = [...wrong, ...ready];
    preview.replaceChildren(...[
      found.priceTitle && ready.some((x) => x.take.priceMinor) ? h('p', { class: 'hint' }, t('ofPriceFrom', { text: found.priceTitle })) : null,
      found.ignored.length ? h('p', { class: 'hint' }, `${t('pasteIgnored')} ${found.ignored.slice(0, 12).join(', ')}`) : null,
      rows.length ? h('table', { class: 'stack' },
        h('thead', null, h('tr', null, h('th', { scope: 'col' }, t('ofRow')), h('th', { scope: 'col' }, t('itemName')), h('th', { scope: 'col' }, t('ofResult')))),
        h('tbody', null, rows.slice(0, 100).map((x) => h('tr', null, h('td', { 'data-label': t('ofRow') }, x.row), h('td', { 'data-label': t('itemName') }, x.name),
          h('td', { 'data-label': t('ofResult') }, x.wrong ? h('span', { class: 'file-wrong' }, reason(x)) : taken(x)))))) : null].filter(Boolean));
    move.hidden = !ready.length;
    move.textContent = t('ofMove', { n: ready.length });
  };
  // The availability chosen in the form counts for the file too.
  for (const block of lines) at(block, 'availability').addEventListener('change', () => { if (last) show(last); });
  file.addEventListener('change', async () => {
    const mine = turn += 1;
    clear();
    const [chosen] = file.files;
    if (!chosen) return;
    try {
      if (chosen.size > MAX_FILE) throw new SheetError('big');
      const tables = await readSheet(await chosen.arrayBuffer());
      if (mine === turn) show(readOffer(tables, r.items, units, { partial: r.partialAllowed }));
    } catch (error) {
      if (mine === turn) status.textContent = t(`ofFile_${error instanceof SheetError ? error.message : 'broken'}`);
    }
  });
  move.addEventListener('click', () => {
    const { length } = ready;
    const first = byLine.get(ready[0].lineNo);
    for (const { lineNo, take } of ready) {
      const block = byLine.get(lineNo);
      if (take.availability) at(block, 'availability').value = take.availability;
      if (take.priceMinor) at(block, 'price').value = String(Number(take.priceMinor) / 100);
      if (take.qty && at(block, 'qty')) at(block, 'qty').value = take.qty;
      if (take.analog !== undefined && at(block, 'analog')) at(block, 'analog').checked = take.analog;
      if (take.analogNote) at(block, 'analogNote').value = take.analogNote;
    }
    file.value = '';
    clear();
    changed();
    status.textContent = t('ofDone', { n: length });
    at(first, 'availability').focus();
  });
  return {
    node: h('details', { class: 'panel paste' }, h('summary', null, t('ofTitle')), h('p', { class: 'hint' }, t('ofLead')),
      h('div', { class: 'actions' }, button(t('ofSave'), { class: 'btn btn-secondary', 'data-offer-file-save': '', onclick: () => save(r, lines) })),
      field(t('ofFile'), file, { hint: t('ofFileHint') }), status, preview, h('div', { class: 'actions' }, move)),
    /** A file that was read but not moved into the form would be lost without a word. */
    waiting: () => (ready.length ? { control: file, message: t('ofLeft'), label: t('ofFile') } : null),
  };
}
