// TAP-110: an equivalent against what the buyer asked for. The supplier answers point by point, the buyer sees the answers side
// by side. The site neither checks the goods nor names the best: what is not answered is shown as not stated.
import { check, field, h, input, money, select, state, t } from './app.js';
import { answerTo, markPoint, pointState, specPoints, tally } from './specs.js';

const BADGE = { meets: 'badge badge-ok', differs: 'badge badge-warn', check: 'badge badge-warn', unknown: 'badge' };
const rank = (wish) => t(wish ? 'rsWish' : 'rsMustShort');
/** A mandatory point without an answer is "not confirmed", a desirable one is just "not stated". */
const stateText = (is, wish) => t(is === 'unknown' && !wish ? 'eq_unconfirmed' : `eq_${is}`);

// ---------- The buyer's request ----------
/** TAP-113: under the characteristics, a tick for each: mandatory or only desirable. The mark goes into the text itself. */
export function priorityFields(area) {
  if (!state.deals) return null;
  const list = h('div'), note = h('p', { class: 'hint', role: 'status' });
  const box = h('div', { class: 'must-box', role: 'group', 'aria-label': t('mustTitle'), 'data-must': '' }, h('p', null, t('mustTitle')), h('p', { class: 'hint' }, t('mustHint')), list, note);
  const draw = () => {
    const points = specPoints(area.value);
    note.textContent = '';
    box.hidden = !points.length;
    list.replaceChildren(...points.map((point) => {
      const tick = h('input', { name: 'specMust', checked: !point.wish });
      tick.addEventListener('change', () => {
        const text = markPoint(area.value, point.asked, tick.checked ? null : t('rsWish'));
        const full = text.length > area.maxLength;
        note.textContent = full ? t('mustNoRoom') : '';
        if (full) { tick.checked = true; return; }
        // The points keep their order, so the other ticks stay where they are and the focus is not lost.
        const at = specPoints(area.value).findIndex((x) => x.asked === point.asked);
        area.value = text;
        const now = specPoints(text);
        if (now.length === points.length) point = now[at]; else draw();
      });
      return check(point.name, tick);
    }));
  };
  area.addEventListener('input', draw);
  draw();
  return box;
}

// ---------- The supplier's form ----------
/** The points of one line; `prior`: the answers sent or typed before. The caller shows it only while "Equivalent" is ticked. */
export function analogFields(item, prior) {
  if (!state.deals) return null;
  const rows = specPoints(item.specs).map(({ asked, name, wish }) => {
    const was = answerTo(prior?.analogParams, asked);
    const answer = select('paramAnswer', [['', t('eq_unknown')], ['meets', t('eq_meets')], ['differs', t('eq_differs')]], was ? (was.meets ? 'meets' : 'differs') : '');
    const value = field(t('eqValue'), input('paramValue', 'text', was?.value, { maxlength: 200, 'aria-label': `${t('eqValue')}: ${name}` }));
    const sync = () => { value.hidden = !answer.value; };
    answer.addEventListener('change', sync);
    sync();
    const row = h('div', { class: 'grid2', 'data-param': '' }, field([name, h('span', { class: 'hint' }, ` (${rank(wish)})`)], answer), value);
    row.name = name;
    row.asked = asked; // the exact words of the request, as the server expects them
    return row;
  });
  return h('div', { class: 'analog-box', 'data-analog': '' }, h('p', { class: 'hint' }, t(rows.length ? 'eqLead' : 'eqNoSpecsSupplier')), rows,
    field(t('eqDocument'), input('analogDocument', 'text', prior?.analogDocument, { maxlength: 200 }), { optional: true, hint: t('eqDocumentHint') }));
}
/** What stands in the form now; with `errors` the mistakes are added to them. */
export function readAnalog(block, errors, lineNo) {
  const box = block.querySelector('[data-analog]');
  if (!box) return {};
  const analogParams = [];
  for (const row of box.querySelectorAll('[data-param]')) {
    const answer = row.querySelector('[name="paramAnswer"]').value, control = row.querySelector('[name="paramValue"]'), value = control.value.trim();
    if (!answer) continue;
    // "Differs" without a word on how helps nobody.
    if (answer === 'differs' && !value) errors?.push({ control, message: t('errRequired'), label: `${lineNo}, ${row.name}` });
    analogParams.push({ asked: row.asked, meets: answer === 'meets', ...(value ? { value } : {}) });
  }
  const analogDocument = box.querySelector('[name="analogDocument"]').value.trim();
  return { ...(analogParams.length ? { analogParams } : {}), ...(analogDocument ? { analogDocument } : {}) };
}

// ---------- The buyer's comparison ----------
const tallyText = (points, params, wish) => Object.entries(tally(points, params)).filter(([, n]) => n).map(([key, n]) => `${stateText(key, wish)}: ${n}`).join(', ');
/** For the CSV file: every point with its state and value in one cell. */
export const pointsText = (specs, params) => specPoints(specs).map(({ asked, name, wish }) => {
  const answer = answerTo(params, asked);
  return `${name} (${rank(wish)}) - ${stateText(pointState(asked, answer), wish)}${answer?.value ? ` (${answer.value})` : ''}`;
}).join('; ');

/** A table for every line that has an equivalent among its offers. */
export function analogSection(r, offers, lines) {
  if (!state.deals) return null;
  const tables = [];
  for (const [lineNo, line] of lines) {
    const found = offers.filter((o) => !o.outdated).map((o) => ({ o, mine: (line.offers ?? []).find((x) => x.supplierNo === o.supplierNo) })).filter(({ mine }) => mine?.analog);
    if (!found.length) continue;
    const item = r.items.find((x) => x.lineNo === lineNo) ?? line, points = specPoints(item.specs), must = points.filter((x) => !x.wish), wishes = points.filter((x) => x.wish);
    const row = (title, cell) => h('tr', null, h('th', { scope: 'row' }, title), found.map((x) => h('td', null, cell(x))));
    tables.push(h('div', { class: 'panel scroll-x', role: 'region', tabindex: '0', 'aria-label': `${t('eqTitle')}: ${lineNo}. ${line.name}`, 'data-analogs': lineNo },
      h('table', { class: 'price-grid analog-grid' }, h('caption', null, `${lineNo}. ${[item.name, item.brand, item.model].filter(Boolean).join(', ')}`),
        h('thead', null, h('tr', null, h('th', { scope: 'col' }, t('eqAsked')), found.map(({ o }) => h('th', { scope: 'col' }, t('supplierN', { n: o.supplierNo }), o.status === 'expired' ? h('div', { class: 'hint' }, t('offerExpired')) : null)))),
        h('tbody', null,
          row(t('eqOffered'), ({ mine }) => mine.analogNote ?? '-'),
          [...must, ...wishes].map(({ asked, name, wish }) => row([name, h('div', { class: 'hint' }, rank(wish))], ({ mine }) => {
            const answer = answerTo(mine.analogParams, asked), is = pointState(asked, answer);
            return [h('span', { class: is === 'unknown' && !wish ? 'badge badge-warn' : BADGE[is] }, stateText(is, wish)), answer?.value ? h('div', null, answer.value) : null, is === 'check' ? h('div', { class: 'hint' }, t('eqCheckWhy')) : null];
          })),
          must.length ? row(t('eqTotalMust'), ({ mine }) => tallyText(must, mine.analogParams, false)) : null,
          wishes.length ? row(t('eqTotalWish'), ({ mine }) => tallyText(wishes, mine.analogParams, true)) : null,
          row(t('eqDocument'), ({ mine }) => mine.analogDocument ?? t('eq_unknown')),
          row(t('unitPrice'), ({ mine }) => money(mine.unitPriceMinor)),
          row(t('availability'), ({ mine }) => t(`av_${mine.availability}`)),
          row(t('eqLeadTime'), ({ o }) => t('leadDaysShort', { n: o.leadDays }))))),
    points.length ? '' : h('p', { class: 'hint' }, t('eqNoSpecsBuyer')));
  }
  return tables.length ? h('section', { 'aria-labelledby': 'analogs-h' }, h('h3', { id: 'analogs-h' }, t('eqTitle')), h('p', { class: 'hint' }, t('eqNotice')), tables) : null;
}
