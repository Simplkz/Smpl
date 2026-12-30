// TAP-110: an equivalent against what the buyer asked for. The supplier answers point by point, the buyer sees the answers side
// by side. The site neither checks the goods nor names the best: what is not answered is shown as not stated.
import { dateText, money, state } from './app.js';
import { badge, button, check, field, h, input, select, t } from './ui.js';
import { answerTo, markPoint, pointState, specPoints, tally } from './specs.js';

const BADGE = { meets: 'ok', differs: 'warn', check: 'warn', unknown: '' };
const rank = (point) => t(point.wish ? 'rsWish' : point.ask ? 'rsToClarify' : 'rsMustShort');
/** A mandatory point without an answer is "not confirmed", a desirable one is just "not stated". */
const stateText = (is, wish) => t(is === 'unknown' && !wish ? 'eq_unconfirmed' : `eq_${is}`);

// ---------- The buyer's request ----------
/** TAP-113: under the characteristics, a choice for each: mandatory, only desirable or still to be clarified (TAP-189). The mark goes into the text itself. */
export function priorityFields(area) {
  if (!state.deals) return null;
  const list = h('div'), note = h('p', { class: 'hint', role: 'status' });
  const box = h('div', { class: 'must-box', role: 'group', 'aria-label': t('mustTitle'), 'data-must': '' }, h('p', null, t('mustTitle')), h('p', { class: 'hint' }, t('mustHint')), list, note);
  const draw = () => {
    const points = specPoints(area.value);
    note.textContent = '';
    box.hidden = !points.length;
    list.replaceChildren(...points.map((point) => {
      let was = point.wish ? 'wish' : point.ask ? 'ask' : 'must';
      const pick = select('specMust', [['must', t('rsMustShort')], ['wish', t('rsWish')], ['ask', t('rsToClarify')]], was);
      pick.addEventListener('change', () => {
        const text = markPoint(area.value, point.asked, { must: null, wish: t('rsWish'), ask: t('rsToClarify') }[pick.value]);
        const full = text.length > area.maxLength;
        note.textContent = full ? t('mustNoRoom') : '';
        if (full) { pick.value = was; return; }
        was = pick.value;
        // The points keep their order, so the other choices stay where they are and the focus is not lost.
        const at = specPoints(area.value).findIndex((x) => x.asked === point.asked);
        area.value = text;
        const now = specPoints(text);
        if (now.length === points.length) point = now[at]; else draw();
      });
      return h('div', { class: 'must-row' }, field(point.name, pick));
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
  const rows = specPoints(item.specs).map((point) => {
    const { asked, name } = point, was = answerTo(prior?.analogParams, asked);
    const answer = select('paramAnswer', [['', t('eq_unknown')], ['meets', t('eq_meets')], ['differs', t('eq_differs')]], was ? (was.meets ? 'meets' : 'differs') : '');
    const value = field(t('eqValue'), input('paramValue', 'text', was?.value, { maxlength: 200, 'aria-label': `${t('eqValue')}: ${name}` }));
    const sync = () => { value.hidden = !answer.value; };
    answer.addEventListener('change', sync);
    sync();
    const row = h('div', { class: 'grid2', 'data-param': '' }, field([name, h('span', { class: 'hint' }, ` (${rank(point)})`)], answer), value);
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

// ---------- Inside a market research (TAP-115) ----------
// The buyer writes down what a data sheet says about each equivalent; the server compares (src/research/equivalents.ts).
const today = () => new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);
/** The five answers of a research, and what they say together. */
const ANSWERS = { meets: 'ok', differs: 'warn', check: 'warn', unknown: '', na: '', unasked: '' };
const VERDICT = { full: 'ok', no: 'warn', unconfirmed: 'warn' };
const of = (block, name) => block.querySelector(`[name="${name}"]`);
/** One equivalent; its answers follow the lines of the specification above and are drawn by syncEquivalents. */
export function equivalentBlock(x) {
  const block = h('fieldset', { class: 'item-block', 'data-equivalent': '' }, h('legend', null), field(t('rsEqName'), input('eqName', 'text', x?.name, { maxlength: 200 })),
    h('div', { class: 'grid2' }, field(t('rsSource'), input('eqSource', 'text', x?.source, { maxlength: 500 }), { optional: true, hint: t('rsEqSourceHint') }), field(t('rsCheckedOn'), input('eqChecked', 'date', x?.checkedOn, { max: today() }), { optional: true })),
    h('div', { 'data-answers': '' }), h('p', { class: 'hint', 'data-no-lines': '' }, t('rsEqNoLines')), button(t('rsEqRemove'), { class: 'btn btn-quiet', 'data-remove': '' }));
  block.prior = x?.answers ?? [];
  return block;
}
/** Every named line of the specification has its row in every equivalent; a removed line takes its answers away. */
export function syncEquivalents(lines, list) {
  const named = [...lines.children].filter((x) => of(x, 'lineName').value.trim());
  [...list.children].forEach((block, n) => {
    block.querySelector('legend').textContent = t('rsEqNo', { n: n + 1 });
    block.querySelector('[data-remove]').setAttribute('aria-label', `${t('rsEqRemove')} ${n + 1}`);
    const box = block.querySelector('[data-answers]'), rows = new Map([...box.children].map((row) => [row.spec, row]));
    named.forEach((spec, i) => {
      let row = rows.get(spec);
      if (!row) {
        const was = block.prior.find((x) => x.line === i + 1);
        const title = h('span'), answer = select('eqAnswer', [['', t('rsSt_unknown')], ['meets', t('rsSt_meets')], ['differs', t('rsSt_differs')], ['na', t('rsSt_na')]], was ? (was.na ? 'na' : was.meets ? 'meets' : 'differs') : '');
        const value = field(t('eqValue'), input('eqValue', 'text', was?.value, { maxlength: 200 })), sync = () => { value.hidden = !answer.value || answer.value === 'na'; };
        answer.addEventListener('change', sync);
        sync();
        row = h('div', { class: 'grid2' }, field(title, answer), value);
        row.spec = spec;
        row.title2 = title;
      }
      rows.delete(spec);
      const name = of(spec, 'lineName').value.trim(), wanted = [of(spec, 'lineValue').value.trim(), of(spec, 'lineUnit').value.trim()].filter(Boolean).join(' ');
      const words = `${name}${wanted ? `: ${wanted}` : ''} (${rank(!of(spec, 'lineMust').checked)})`;
      if (row.title2.textContent !== words) { row.title2.textContent = words; of(row, 'eqValue').setAttribute('aria-label', `${t('eqValue')}: ${name}`); }
      if (box.children[i] !== row) box.insertBefore(row, box.children[i] ?? null);
    });
    for (const row of rows.values()) row.remove();
    block.prior = []; // the saved answers are in the rows now; a new line starts without one
    block.querySelector('[data-no-lines]').hidden = named.length > 0;
  });
}
/** What stands in the form. `lineNo`: the block of a line - its number in the saved specification. */
export function readEquivalents(list, lineNo, errors) {
  return [...list.children].map((block, n) => {
    const at = t('rsEqNo', { n: n + 1 }), one = { name: of(block, 'eqName').value.trim(), answers: [] };
    if (one.name.length < 2) errors.push({ control: of(block, 'eqName'), label: at, message: t('errRequired') });
    for (const [to, from] of [['source', 'eqSource'], ['checkedOn', 'eqChecked']]) if (of(block, from).value.trim()) one[to] = of(block, from).value.trim();
    for (const row of block.querySelector('[data-answers]').children) {
      const answer = of(row, 'eqAnswer').value, control = of(row, 'eqValue'), value = control.value.trim();
      if (!answer || !lineNo.has(row.spec)) continue;
      if (answer === 'differs' && !value) errors.push({ control, label: `${at}, ${of(row.spec, 'lineName').value.trim()}`, message: t('errRequired') });
      one.answers.push({ line: lineNo.get(row.spec), meets: answer === 'meets', ...(answer === 'na' ? { na: true } : value ? { value } : {}) });
    }
    return one;
  });
}
/** The table of a saved research or of a fixed version: the states come from the server. */
export function equivalentsPanel(body, result) {
  const all = body.equivalents, states = result.equivalents;
  if (!all?.length || !states) return null;
  const lines = body.spec.lines.map((line, i) => ({ line, i }));
  const row = (title, cell) => h('tr', null, h('th', { scope: 'row' }, title), all.map((x, n) => h('td', null, cell(x, n))));
  const total = (must) => (_, n) => {
    const count = {};
    for (const { line, i } of lines) if (line.must === must && states[n][i] !== 'unasked') count[states[n][i]] = (count[states[n][i]] ?? 0) + 1;
    return ['meets', 'differs', 'check', 'unknown', 'na'].filter((x) => count[x]).map((x) => `${t(`rsSt_${x}`)}: ${count[x]}`).join(', ') || '-';
  };
  return h('section', { 'aria-labelledby': 'rs-eq' }, h('h2', { id: 'rs-eq' }, t('eqTitle')), h('p', { class: 'hint' }, t('rsEqNotice')),
    h('div', { class: 'panel scroll-x', role: 'region', tabindex: '0', 'aria-label': t('eqTitle'), 'data-equivalents': '' }, h('table', { class: 'price-grid analog-grid' },
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, t('rsSpec')), all.map((x) => h('th', { scope: 'col' }, x.name)))),
      h('tbody', null,
        [...lines.filter((x) => x.line.must), ...lines.filter((x) => !x.line.must)].map(({ line, i }) => row([line.name, h('div', { class: 'hint' }, `${line.value ? `${line.value}${line.unit ? ` ${line.unit}` : ''}` : t('rsNotGiven')} · ${rank(!line.must)}`)], (x, n) => {
          const is = states[n][i], value = x.answers.find((a) => a.line === i + 1)?.value;
          return [badge(is === 'unknown' && line.must ? 'warn' : ANSWERS[is], is === 'unasked' ? t('rsEqUnasked') : t(`rsSt_${is}`)), value ? h('div', null, value) : null, is === 'check' ? h('div', { class: 'hint' }, t('rsEqCheckWhy')) : null];
        })),
        lines.some((x) => x.line.must) ? row(t('eqTotalMust'), total(true)) : null, lines.some((x) => !x.line.must) ? row(t('eqTotalWish'), total(false)) : null,
        result.verdicts ? row(t('rsVerdict'), (_, n) => h('span', { class: VERDICT[result.verdicts[n]] }, t(`rsVerdict_${result.verdicts[n]}`))) : null,
        row(t('rsSource'), (x) => [x.source ?? t('rsNotGiven'), x.checkedOn ? `, ${dateText(x.checkedOn)}` : '', x.source && x.checkedOn ? null : h('div', null, badge('warn', t('rsOrigin_unverified')))])))));
}

// ---------- The buyer's comparison ----------
const tallyText = (points, params, wish) => Object.entries(tally(points, params)).filter(([, n]) => n).map(([key, n]) => `${stateText(key, wish)}: ${n}`).join(', ');
/** For the CSV file: every point with its state and value in one cell. */
export const pointsText = (specs, params) => specPoints(specs).map((point) => {
  const { asked, name } = point, wish = point.wish || point.ask, answer = answerTo(params, asked);
  return `${name} (${rank(point)}) - ${stateText(pointState(asked, answer), wish)}${answer?.value ? ` (${answer.value})` : ''}`;
}).join('; ');

/** A table for every line that has an equivalent among its offers. */
export function analogSection(r, offers, lines) {
  if (!state.deals) return null;
  const tables = [];
  for (const [lineNo, line] of lines) {
    const found = offers.filter((o) => !o.outdated).map((o) => ({ o, mine: (line.offers ?? []).find((x) => x.supplierNo === o.supplierNo) })).filter(({ mine }) => mine?.analog);
    if (!found.length) continue;
    const item = r.items.find((x) => x.lineNo === lineNo) ?? line, points = specPoints(item.specs), must = points.filter((x) => !x.wish && !x.ask), open = points.filter((x) => x.ask), wishes = points.filter((x) => x.wish);
    const row = (title, cell) => h('tr', null, h('th', { scope: 'row' }, title), found.map((x) => h('td', null, cell(x))));
    tables.push(h('div', { class: 'panel scroll-x', role: 'region', tabindex: '0', 'aria-label': `${t('eqTitle')}: ${lineNo}. ${line.name}`, 'data-analogs': lineNo },
      h('table', { class: 'price-grid analog-grid' }, h('caption', null, `${lineNo}. ${[item.name, item.brand, item.model].filter(Boolean).join(', ')}`),
        h('thead', null, h('tr', null, h('th', { scope: 'col' }, t('eqAsked')), found.map(({ o }) => h('th', { scope: 'col' }, t('supplierN', { n: o.supplierNo }), o.status === 'expired' ? h('div', { class: 'hint' }, t('offerExpired')) : null)))),
        h('tbody', null,
          row(t('eqOffered'), ({ mine }) => mine.analogNote ?? '-'),
          [...must, ...open, ...wishes].map((point) => row([point.name, h('div', { class: 'hint' }, rank(point))], ({ mine }) => {
            const { asked } = point, wish = point.wish || point.ask;
            const answer = answerTo(mine.analogParams, asked), is = pointState(asked, answer);
            return [badge(is === 'unknown' && !wish ? 'warn' : BADGE[is], stateText(is, wish)), answer?.value ? h('div', null, answer.value) : null, is === 'check' ? h('div', { class: 'hint' }, t('eqCheckWhy')) : null];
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
