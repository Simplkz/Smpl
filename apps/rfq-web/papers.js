// TAP-190: papers of a supplier - certificates, licences, letters of a maker. They are kept for offers. Klick does not check them, so a
// paper never becomes a confirmed status: the page says so beside every one.
import { act, api, ApiError, base, dateText, route, setFlash, submitting } from './app.js';
import { badge, button, field, h, input, select, showErrors, t } from './ui.js';
import { fileTrouble } from './requirements.js';
import { aktobeToday } from './shared.js';

const KINDS = ['certificate', 'license', 'official', 'maker', 'other'], NAMED = ['official', 'maker'];

export async function papersPanel(may) {
  const { items } = await api('GET', `${base()}/papers`), path = `${base()}/papers`;
  const list = items.length ? h('ul', { class: 'cards rows' }, items.map((x) => h('li', { class: 'card', 'data-paper': x.kind }, h('h3', null, h('a', { href: `${path}/${x.id}/file`, download: '' }, x.title)),
    h('p', { class: 'badges' }, badge('', t(`pp_${x.kind}`)), badge('', t('ppNotChecked')), x.validUntil && x.validUntil < aktobeToday() ? badge('warn', t('ppOver')) : null),
    h('p', { class: 'meta' }, x.brand ? h('span', null, `${t('ppBrand')}: ${x.brand}`) : null, x.validUntil ? h('span', null, t('ppUntil', { date: dateText(x.validUntil) })) : null),
    may ? button(t('gaFileDrop'), { class: 'btn btn-quiet btn-sm', 'aria-label': `${t('gaFileDrop')}: ${x.title}`, onclick: (event) => { if (confirm(t('ppDropSure', { name: x.title }))) act(event.currentTarget, async () => { await api('DELETE', `${path}/${x.id}`); setFlash(t('ppDropped')); }); } }) : null))) : h('p', { class: 'hint' }, t('ppNone'));
  let form = null;
  if (may) {
    const kind = select('paperKind', KINDS.map((x) => [x, t(`pp_${x}`)]), 'certificate'), brand = field(t('ppBrand'), input('paperBrand', 'text', '', { maxlength: 120 }), { hint: t('ppBrandHint') });
    const file = h('input', { type: 'file', name: 'paperFile', accept: '.pdf,.jpg,.jpeg,.png,.webp,.docx' });
    form = h('form', { novalidate: true }, h('div', { class: 'grid2' }, field(t('ppKind'), kind), field(t('ppTitle'), input('paperTitle', 'text', '', { maxlength: 200 })), brand, field(t('ppUntilField'), input('paperUntil', 'date', ''), { optional: true })),
      field(t('ppFile'), file, { hint: t('dkFilesHint') }), h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn btn-secondary' }, t('ppAdd'))));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const title = form.paperTitle.value.trim(), whose = form.paperBrand.value.trim(), errors = [];
      if (title.length < 2) errors.push({ name: 'paperTitle', message: t('errRequired') });
      if (!whose && NAMED.includes(kind.value)) errors.push({ name: 'paperBrand', message: t('errRequired') });
      if (!file.files.length) errors.push({ name: 'paperFile', message: t('errRequired') });
      if (errors.length) return showErrors(form, errors);
      submitting(form, async () => {
        const body = new FormData();
        for (const [name, value] of [['kind', kind.value], ['title', title], ['brand', whose], ['validUntil', form.paperUntil.value]]) if (value) body.append(name, value);
        body.append('file', file.files[0]);
        try {
          if (file.files[0].size > 4 * 1024 * 1024) throw new ApiError(422, { problem: 'big' });
          await api('POST', path, body);
        } catch (error) {
          if (!(error instanceof ApiError) || !(error.body.problem || error.status === 409)) throw error;
          return showErrors(form, [{ name: 'paperFile', message: fileTrouble(file.files[0].name, error) }]);
        }
        setFlash(t('ppAdded'));
        route();
      });
    });
  }
  return h('section', { class: 'panel', 'aria-labelledby': 'papers-h' }, h('h2', { id: 'papers-h' }, t('ppHead')), h('p', { class: 'hint' }, t('ppLead')), list, form ? h('details', { class: 'more-fields' }, h('summary', null, t('ppAdd')), form) : null);
}
