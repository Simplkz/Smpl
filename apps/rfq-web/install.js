// TAP-111: Klick on the screen of a phone. One line in the account menu leads to the page with the button or the steps;
// nothing pops up by itself. The worker behind it (sw.js) keeps only the "no connection" page.
import { page, route } from './app.js';
import { announce, h, noteBox, t } from './ui.js';

let offer = null; // the browser's own install window, when it has one
export const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const onPage = () => location.hash === '#/install';

export function setupInstall() {
  window.addEventListener('beforeinstallprompt', (event) => { event.preventDefault(); offer = event; if (onPage()) route(); });
  window.addEventListener('appinstalled', () => { offer = null; if (onPage()) route(); announce(t('inDone')); });
  if (!('serviceWorker' in navigator)) return;
  const register = () => navigator.serviceWorker.register('/app/sw.js', { scope: '/app/', updateViaCache: 'none' }).catch(() => { /* the site works without it */ });
  if (document.readyState === 'complete') register(); else window.addEventListener('load', register, { once: true });
}

const list = (tag, title, keys) => h('section', { class: 'panel' }, h('h2', null, t(title)), h(tag, { class: 'install-steps' }, keys.map((key) => h('li', null, t(key)))));
export function installPage() {
  const phones = [list('ol', 'inAndroid', ['inAndroid1', 'inAndroid2', 'inAndroid3']), list('ol', 'inIphone', ['inIphone1', 'inIphone2', 'inIphone3'])];
  if (/iPhone|iPad/.test(navigator.userAgent)) phones.reverse();
  page(t('inTitle'),
    h('p', { class: 'lead' }, t('inLead')),
    installed() ? noteBox('', t('inAlready')) : null,
    offer ? h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn', id: 'install-now', onclick: async () => {
      const mine = offer;
      offer = null; // the browser lets it be used once
      await mine.prompt();
      await mine.userChoice;
      if (onPage()) route();
    } }, t('inNow'))) : null,
    installed() ? null : phones,
    installed() ? null : h('p', { class: 'muted' }, t('inComputer')),
    list('ul', 'inKnow', ['inKnow1', 'inKnow2', 'inKnow3']));
}
