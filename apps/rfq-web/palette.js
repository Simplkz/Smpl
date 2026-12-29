// TAP-176: the quick way to any section - Ctrl+K or the button under the menu. It knows only what the menu already shows.
import { button, company, field, go, h, t } from './app.js';

const words = (node) => { const copy = node.cloneNode(true); copy.querySelectorAll('.count, .sr-only, svg').forEach((x) => x.remove()); return copy.textContent.trim(); };
export function openPalette() {
  if (document.querySelector('dialog.palette')) return;
  const seen = new Set(), places = [];
  for (const a of document.querySelectorAll('.top a[href^="#/"], #nav a[href^="#/"], #cabinet-bar a[href^="#/"], #tabbar a[href^="#/"]')) {
    const href = a.getAttribute('href'), name = words(a);
    if (!name || seen.has(href)) continue;
    seen.add(href);
    places.push([href, name]);
  }
  const c = company(), list = h('ul', { class: 'palette-list' }), find = h('input', { type: 'search', name: 'palette', maxlength: '100', autocomplete: 'off' });
  const dialog = h('dialog', { class: 'palette', 'aria-label': t('qjTitle') }, field(t('qjFind'), find), list, h('div', { class: 'actions' }, button(t('qjClose'), { class: 'btn btn-secondary', onclick: () => dialog.close() })));
  const draw = () => {
    const text = find.value.trim(), found = places.filter(([, name]) => name.toLowerCase().includes(text.toLowerCase()));
    const q = encodeURIComponent(text), ask = text ? [c?.isBuyer && [`#/purchases?q=${q}`, t('qjPurchases', { q: text })], c?.isSupplier && [`#/feed?q=${q}`, t('qjFeed', { q: text })]].filter(Boolean) : [];
    const all = [...found, ...ask];
    list.replaceChildren(...(all.length ? all.map(([href, name]) => h('li', null, h('a', { href, onclick: () => dialog.close() }, name))) : [h('li', { class: 'hint' }, t('qjNone'))]));
  };
  find.addEventListener('input', draw);
  dialog.addEventListener('keydown', (event) => {
    const links = [...list.querySelectorAll('a')], at = links.indexOf(document.activeElement);
    if (event.key === 'Enter' && document.activeElement === find && links[0]) { event.preventDefault(); const to = links[0].getAttribute('href'); dialog.close(); go(to); }
    else if (event.key === 'ArrowDown') { event.preventDefault(); links[Math.min(at + 1, links.length - 1)]?.focus(); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); (at > 0 ? links[at - 1] : find).focus(); }
  });
  dialog.addEventListener('close', () => dialog.remove());
  draw();
  document.body.append(dialog);
  dialog.showModal();
  find.focus();
}
