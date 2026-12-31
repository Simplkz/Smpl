// TAP-194: what Klick gives a company in time and money. Everything is typed by the person and counted here: nothing is sent or kept.
// Expected and measured are two answers, never one sum; no figure "with Klick" is offered by us. Loaded when opened.
import { money, page, state } from './app.js';
import { factList, field, h, input, noteBox, t } from './ui.js';

const STEPS = ['Prep', 'Collect', 'Compare'];
/** Fewer measured purchases say nothing about a habit. */
export const MEASURED = 5;
const EXPECTED = ['count', 'hour', ...STEPS.flatMap((x) => [`now${x}`, `new${x}`])], ACTUAL = ['hour', 'done', 'was', 'became'];

/** Sums in tenge, time in minutes of everybody who takes part. null: the person has not said. */
export function benefit(v) {
  const said = (key) => v[key] ?? 0, missing = (keys) => keys.filter((key) => v[key] === null || v[key] === undefined);
  const out = { expected: { missing: missing(EXPECTED) }, actual: { missing: missing(ACTUAL) } };
  if (!out.expected.missing.length) {
    const saved = STEPS.reduce((sum, x) => sum + v[`now${x}`] - v[`new${x}`], 0), one = (saved / 60) * v.hour;
    const worth = one * v.count, monthly = said('plan') + said('other'), once = said('setup') + said('staff') * said('train') * v.hour, net = worth - monthly, spent = monthly * 12 + once;
    Object.assign(out.expected, { hours: (saved * v.count) / 60, worth, monthly, once, net, year: net * 12 - once, ratio: spent ? (net * 12 - once) / spent : null,
      payback: !once ? null : net > 0 ? once / net : Infinity, enough: !monthly ? null : one > 0 ? Math.ceil(monthly / one) : Infinity, half: Math.min(worth, worth / 2) - monthly });
  }
  if (!out.actual.missing.length) {
    if (v.done < MEASURED) out.actual.few = true;
    else {
      const hours = (v.done * (v.was - v.became)) / 60, worth = hours * v.hour;
      Object.assign(out.actual, { hours, worth, confirmed: said('confirmed'), spent: said('spent'), net: worth + said('confirmed') - said('spent') });
    }
  }
  return out;
}

export function benefitPage() {
  const lang = state.lang === 'en' ? 'en-US' : 'ru-RU', number = (x, digits = 1) => x.toLocaleString(lang, { maximumFractionDigits: digits }), sum = (x) => money(String(Math.round(x) * 100));
  const ask = (key, hint) => field(t(`bn_${key}`), input(key, 'text', '', { inputmode: 'decimal', maxlength: 12, autocomplete: 'off' }), hint ? { hint: t(hint) } : {});
  const pair = (...fields) => h('div', { class: 'duo' }, fields);
  const group = (key, ...content) => h('fieldset', null, h('legend', null, t(key)), content);
  const form = h('form', { novalidate: true, class: 'panel' },
    group('bnWork', pair(ask('count'), ask('hour')), h('p', { class: 'hint' }, t('bnHourHint'))),
    group('bnTime', h('p', { class: 'hint' }, t('bnTimeHint')), STEPS.map((x) => pair(ask(`now${x}`), ask(`new${x}`)))),
    group('bnCosts', h('p', { class: 'hint' }, t('bnPlanHint')), pair(ask('plan'), ask('other')), pair(ask('staff'), ask('train')), ask('setup')),
    group('bnMeasured', h('p', { class: 'hint' }, t('bnMeasuredHint', { n: MEASURED })), pair(ask('was'), ask('became')), pair(ask('done'), ask('spent')), ask('confirmed', 'bnConfirmedHint')));
  form.addEventListener('submit', (event) => event.preventDefault());
  const answer = h('div', { 'aria-live': 'polite' });
  const wait = (keys) => h('p', null, t('bnMissing'), ' ', keys.map((key) => t(`bn_${key}`)).join('; '), '.');
  const show = () => {
    const values = {};
    for (const x of form.querySelectorAll('input')) {
      const clean = x.value.replace(/\s/g, '').replace(',', '.'), good = /^\d+(\.\d+)?$/.test(clean);
      values[x.name] = good ? Number(clean) : null;
      if (clean && !good) x.setAttribute('aria-invalid', 'true'); else x.removeAttribute('aria-invalid');
    }
    const { expected: e, actual: a } = benefit(values), months = (x) => (x === null ? t('bnNothing') : x === Infinity ? t('bnNever') : t('fdMonths', { n: number(x) }));
    answer.replaceChildren(
      h('section', { class: 'panel', 'aria-labelledby': 'bn-expected', 'data-expected': '' }, h('h2', { id: 'bn-expected' }, t('bnExpected')), h('p', { class: 'hint' }, t('bnExpectedHint')),
        e.missing.length ? wait(e.missing) : factList([t('bnHours'), number(e.hours)], [t('bnWorth'), sum(e.worth)], [t('bnMonthly'), sum(e.monthly)], [t('bnNet'), h('b', null, sum(e.net))], [t('bnHalf'), sum(e.half)],
          [t('bnOnce'), sum(e.once)], [t('bnYear'), h('b', null, sum(e.year))], [t('bnRatio'), e.ratio === null ? t('bnNothing') : `${number(e.ratio * 100, 0)}%`], [t('bnPayback'), months(e.payback)],
          [t('bnEnough'), e.enough === null ? t('bnNothing') : e.enough === Infinity ? t('bnNever') : number(e.enough, 0)])),
      h('section', { class: 'panel', 'aria-labelledby': 'bn-actual', 'data-actual': '' }, h('h2', { id: 'bn-actual' }, t('bnActual')), h('p', { class: 'hint' }, t('bnActualHint')),
        a.missing.length ? wait(a.missing) : a.few ? h('p', null, t('bnFew', { n: MEASURED })) : factList([t('bnHoursAll'), number(a.hours)], [t('bnWorth'), sum(a.worth)], [t('bn_confirmed'), sum(a.confirmed)], [t('bn_spent'), sum(a.spent)], [t('bnNetAll'), h('b', null, sum(a.net))])));
  };
  form.addEventListener('input', show);
  show();
  page(t('bnTitle'), h('p', { class: 'muted' }, t('bnLead')), noteBox('info', t('bnTimeIsNotMoney')), h('div', { class: 'duo bn' }, form, answer),
    h('details', null, h('summary', null, t('bnHow')), h('ul', null, ['bnHow1', 'bnHow2', 'bnHow3', 'bnHow4', 'bnHow5'].map((key) => h('li', null, t(key))))));
}
