// TAP-154: the buyer's own words become proposed characteristics. Each shows the words it was read from; the person adds it.
// A filled line is never changed by "add all": to replace it takes a press of its own beside both values.
import { questionBox } from './ask.js';
import { api, base, errorText, named, state } from './app.js';
import { announce, append, button, field, h, t } from './ui.js';

export function describeBlock({ title, category, lines, append }) {
  const words = h('textarea', { name: 'describe', maxlength: 4000, rows: 3 }, title.value);
  let own = false, asked = 0;
  words.addEventListener('input', () => { own = true; });
  title.addEventListener('input', () => { if (!own) words.value = title.value; });
  const of = (block, name) => block.querySelector(`[name="${name}"]`);
  const blocks = () => [...lines.querySelectorAll('[data-spec]')];
  const now = () => blocks().map((x) => ({ name: of(x, 'lineName').value.trim(), value: of(x, 'lineValue').value.trim(), unit: of(x, 'lineUnit').value.trim() }));
  const out = h('div', { 'data-found': '' }), questions = h('div'), text = (x) => `${x.value}${x.unit ? ` ${x.unit}` : ''}`;
  let ask = null;
  const put = (item, block) => {
    if (item.state === 'new') { append([{ name: named(item.name), value: item.value, unit: item.unit, must: true, origin: 'need' }]); return; }
    of(block, 'lineValue').value = item.value;
    of(block, 'lineUnit').value = item.unit ?? '';
    of(block, 'lineValue').dispatchEvent(new Event('input', { bubbles: true }));
    // The value is the buyer's word now: the source of the former value does not speak for it.
    of(block, 'lineOrigin').value = 'need';
    of(block, 'lineSource').value = '';
    of(block, 'lineChecked').value = '';
  };
  const run = async (focus = false) => {
    if (!words.value.trim()) { out.replaceChildren(h('p', { class: 'hint' }, t('dwEmpty'))); words.focus(); return; }
    const mine = asked += 1, stood = blocks();
    try {
      const { items: found } = await api('POST', `${base()}/research/describe`, { categoryCode: category.value, text: words.value.replace(/\t+/g, ': '), lines: now() });
      if (mine !== asked) return;
      const items = found.map((x) => (state.lang !== 'en' && /^\d+\.\d+$/.test(x.value) ? { ...x, value: x.value.replace('.', ',') } : x));
      const fresh = items.filter((x) => x.state === 'new' || x.state === 'empty'), same = items.filter((x) => x.state === 'same');
      const add = async (list) => {
        const still = now();
        // The table was changed after the reading: read again rather than write over the change.
        if (list.some((x) => x.at && (!stood[x.at - 1].isConnected || (x.state === 'empty' && still[blocks().indexOf(stood[x.at - 1])].value)))) return run(true);
        list.forEach((x) => put(x, stood[x.at - 1]));
        await run(true);
        announce(t('dwAdded', { n: list.length }));
      };
      out.replaceChildren(...[
        items.length ? null : h('p', { class: 'hint' }, t('dwNone')),
        items.length > same.length ? h('ul', { class: 'rd-list' }, items.filter((x) => x.state !== 'same').map((x) => h('li', { 'data-state': x.state },
          h('div', null, h('p', null, `${named(x.name)}: ${text(x)}`), h('p', { class: 'hint' }, t('dwFrom', { words: x.from })), x.state === 'other' ? h('p', { class: 'hint' }, t('dwNow', { value: x.now })) : null),
          button(t(x.state === 'other' ? 'dwReplace' : 'dwAdd'), { class: 'btn btn-quiet', 'aria-label': `${t(x.state === 'other' ? 'dwReplace' : 'dwAdd')}: ${named(x.name)}`, onclick: () => add([x]) })))) : null,
        fresh.length > 1 ? h('div', { class: 'actions' }, button(t('dwAddAll', { n: fresh.length }), { class: 'btn btn-secondary', onclick: () => add(fresh) })) : null,
        same.length ? h('p', { class: 'hint' }, t('dwSame', { names: same.map((x) => named(x.name)).join(', ') })) : null,
      ].filter(Boolean));
      if (!ask) {
        ask = questionBox({ name: title,
          // The names of the lines are longer than those of the questions: "Сечение жилы" answers "Сечение".
          read: () => [words.value, ...now().filter((x) => x.value).flatMap((x) => [`${x.name}: ${text(x)}`, `${x.name.split(' ')[0]}: ${text(x)}`])].join('; '),
          add: (answer) => {
            const next = `${words.value.trim()}\n${answer}`;
            if (next.length > words.maxLength) return false;
            words.value = next;
            own = true;
            run();
            return true;
          } });
        questions.append(ask);
      } else ask.again();
      if (focus) (out.querySelector('button') ?? words).focus();
      else announce(t('dwFound', { n: items.length }));
    } catch (error) {
      if (mine === asked) out.replaceChildren(h('p', { class: 'hint', role: 'alert' }, errorText(error)));
    }
  };
  return h('details', { class: 'rd' }, h('summary', null, t('dwOpen')), field(t('dwWords'), words, { hint: t('dwHint') }),
    h('div', { class: 'actions' }, button(t('dwRead'), { class: 'btn btn-secondary', onclick: () => run() })), out, questions);
}
