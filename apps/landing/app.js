// Klick landing (TAP-053, TAP-188): the front page, pricing and guides. It collects nothing: no forms, no cookies; only a local display preference (TAP-197).
// Every action leads to the working site /app on the same address, where the Rules and the consents are.
// It only reads what is public: the operator details of the footer and, on the front page, three open requests.
(function () {
  'use strict';

  var I18N = window.TAP_I18N;
  var LANGS = ['ru', 'kk', 'en'];
  var lang = pickLang();
  var theme = readTheme();
  document.documentElement.dataset.theme = theme;
  function readTheme() {
    try { return localStorage.getItem('klick-theme') === 'dark' ? 'dark' : 'light'; } catch { return 'light'; }
  }
  function syncTheme() {
    document.querySelectorAll('[data-theme-toggle]').forEach(function (node) {
      node.setAttribute('aria-pressed', String(theme === 'dark'));
      node.setAttribute('aria-label', t('nav.themeDark'));
      node.title = t('nav.themeDark');
    });
  }
  function applyTheme(next, save) {
    theme = next === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.theme = theme;
    if (save) { try { localStorage.setItem('klick-theme', theme); } catch { /* private mode */ } }
    syncTheme();
  }
  document.querySelectorAll('[data-theme-toggle]').forEach(function (node) {
    node.addEventListener('click', function () { applyTheme(theme === 'dark' ? 'light' : 'dark', true); });
  });
  window.addEventListener('storage', function (event) {
    if (event.key === 'klick-theme' || event.key === null) applyTheme(readTheme(), false);
  });
  var legal = null;
  var langPicker = document.querySelector('.lang-picker');
  var langToggle = langPicker.querySelector('.lang-toggle');
  var langList = langPicker.querySelector('.lang-list');

  function pickLang() {
    var fromUrl = new URLSearchParams(window.location.search).get('lang');
    return LANGS.indexOf(fromUrl) >= 0 ? fromUrl : 'ru';
  }

  function t(key) {
    var dict = I18N[lang] || I18N.ru;
    return Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : I18N.ru[key];
  }

  function applyLang(next) {
    lang = next;
    document.documentElement.lang = lang;
    document.querySelectorAll('[data-i18n]').forEach(function (el) {
      el.textContent = t(el.getAttribute('data-i18n'));
    });
    document.querySelectorAll('[data-i18n-attr]').forEach(function (el) {
      el.getAttribute('data-i18n-attr').split(';').forEach(function (pair) {
        var parts = pair.split(':');
        el.setAttribute(parts[0], t(parts[1]));
      });
    });
    // The working site opens in the language chosen here.
    document.querySelectorAll('a[data-app]').forEach(function (a) {
      a.setAttribute('href', '/app/?lang=' + lang + '#/' + a.getAttribute('data-app'));
    });
    document.querySelectorAll('a[data-page]').forEach(function (a) {
      var to = a.getAttribute('href').split('#');
      a.setAttribute('href', to[0].split('?')[0] + (lang === 'ru' ? '' : '?lang=' + lang) + (to[1] ? '#' + to[1] : ''));
    });
    var current = null;
    document.querySelectorAll('.lang-btn').forEach(function (btn) {
      var on = btn.getAttribute('data-lang') === lang;
      btn.setAttribute('aria-pressed', String(on));
      if (on) current = btn;
    });
    langToggle.querySelector('.lang-current').textContent = current.querySelector('.lang-code').textContent;
    langToggle.setAttribute('aria-label', langToggle.querySelector('.lang-current').textContent + ', ' + t('nav.lang') + ': ' + current.querySelector('.lang-name').textContent);
    var url = new URL(window.location.href);
    if (lang === 'ru') url.searchParams.delete('lang'); else url.searchParams.set('lang', lang);
    window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    syncTheme();
    drawDesk();
    drawNow();
    applyLegal();
    document.querySelectorAll('.site-nav a[data-page]').forEach(function (a) { if (a.pathname === window.location.pathname) a.setAttribute('aria-current', 'page'); });
  }

  // Operator details and links to the legal texts exist only while a legal release is published;
  // before the launch is allowed (PROD-HOLD) the page says that sign-up is closed.
  function applyLegal() {
    var o = legal && legal.strict ? legal.operator : null;
    document.querySelectorAll('[data-hold]').forEach(function (el) { el.hidden = !(legal && legal.hold); });
    document.querySelector('[data-docs]').hidden = !o;
    document.querySelectorAll('[data-research]').forEach(function (el) { el.hidden = Boolean(legal && legal.research === false); });
    var line = document.querySelector('[data-operator]');
    // Invented details are not shown here; the real ones of an approved release are (TAP-083).
    line.hidden = !o || legal.sample;
    line.textContent = !line.hidden
      ? ['Klick', t('footer.operator') + ': ' + o.OPERATOR_LEGAL_NAME, o.OPERATOR_ADDRESS, o.SUPPORT_EMAIL, o.OPERATOR_PHONE].filter(Boolean).join(' · ')
      : '';
  }
  fetch('/v1/public/legal', { credentials: 'omit' })
    .then(function (response) { return response.ok ? response.json() : null; })
    .then(function (found) { legal = found; applyLegal(); })
    .catch(function () { /* the page works without the footer details */ });

  // Language pop-up: the button opens the list; Escape, a click outside or leaving it with Tab closes it.
  function setLangOpen(open, refocus) {
    langToggle.setAttribute('aria-expanded', String(open));
    langList.hidden = !open;
    if (!open && refocus) langToggle.focus();
  }
  langToggle.addEventListener('click', function () { setLangOpen(langList.hidden); });
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && !langList.hidden) setLangOpen(false, true);
  });
  document.addEventListener('pointerdown', function (event) {
    if (!langList.hidden && !langPicker.contains(event.target)) setLangOpen(false);
  });
  langPicker.addEventListener('focusout', function (event) {
    if (!langPicker.contains(event.relatedTarget)) setLangOpen(false);
  });
  document.querySelectorAll('.lang-btn').forEach(function (btn) {
    btn.addEventListener('click', function () { applyLang(btn.getAttribute('data-lang')); setLangOpen(false, true); });
  });

  // The example of a comparison: the button shows the other answer to "what matters more", counted from the two offers in the list.
  // Without scripts the finished picture stands there and the button stays hidden.
  var desk = document.querySelector('[data-desk]');
  var goal = 'sum';
  function money(value) { return String(value).replace(/\B(?=(\d{3})+$)/g, ' ') + ' ₸'; }
  function drawDesk() {
    if (!desk) return;
    var rows = Array.prototype.slice.call(desk.querySelectorAll('[data-sum]'));
    var best = rows.slice().sort(function (a, b) { return a.getAttribute('data-' + goal) - b.getAttribute('data-' + goal); })[0];
    rows.forEach(function (row) { row.classList.toggle('is-best', row === best); });
    desk.querySelector('[data-desk-sum]').textContent = money(best.getAttribute('data-sum'));
    desk.querySelector('[data-desk-why]').textContent = goal === 'sum' ? t('desk.why') : t('desk.whyDays');
    desk.querySelector('[data-desk-turn]').textContent = goal === 'sum' ? t('desk.byDays') : t('desk.bySum');
  }
  if (desk) {
    desk.querySelector('[data-desk-turn]').hidden = false;
    desk.querySelector('[data-desk-turn]').addEventListener('click', function () { goal = goal === 'sum' ? 'days' : 'sum'; drawDesk(); });
  }

  // Three open requests (TAP-188): the same public list a guest sees in /app. A title is shown only if the server gives one.
  var now = document.querySelector('[data-now]');
  var found = null;
  function node(tag, cls, text) { var x = document.createElement(tag); if (cls) x.className = cls; if (text) x.textContent = text; return x; }
  function named(list, code) { var x = list.filter(function (y) { return y.code === code; })[0]; return x ? x.name[lang] || x.name.ru : ''; }
  function drawNow() {
    if (!now || !found) return;
    var box = now.querySelector('[data-now-list]');
    box.replaceChildren.apply(box, found.items.map(function (r) {
      var card = node('article', 'feature'), top = node('div', 'now-top'), go = node('a', 'btn btn-secondary btn-sm', t('now.go'));
      var day = new Date(r.offersDueAt).toLocaleDateString(lang === 'kk' ? 'kk-KZ' : lang === 'en' ? 'en-GB' : 'ru-RU', { day: 'numeric', month: 'short', timeZone: 'Asia/Almaty' });
      top.append(node('span', 'badge badge-ok', t('now.open')), node('small', '', lang === 'kk' ? day + ' ' + t('now.until') : t('now.until') + ' ' + day));
      go.href = '/app/?lang=' + lang + '#/public/' + r.publicNo;
      go.append(node('span', 'sr-only', ': ' + r.publicNo));
      card.append(top, node('h3', '', r.title || named(found.categories, r.categoryCode)), node('p', '', [named(found.cities, r.cityCode), t('now.items') + ': ' + r.itemCount, r.publicNo].filter(Boolean).join(' · ')), go);
      return card;
    }));
    now.hidden = false;
  }
  if (now) {
    Promise.all(['/v1/public/requests?from=home', '/v1/rfq/categories', '/v1/cities'].map(function (path) {
      return fetch(path).then(function (response) { if (!response.ok) throw new Error(path); return response.json(); });
    })).then(function (got) {
      var list = function (x) { return Array.isArray(x) ? x : x.items; };
      if (!list(got[0]).length) return;
      found = { items: list(got[0]).slice(0, 3), categories: list(got[1]), cities: list(got[2]) };
      drawNow();
    }).catch(function () { /* the page works without them */ });
  }

  // The guides: a sheet over the page; the address names the open one, so a link from /app or a letter opens it.
  var sheets = Array.prototype.slice.call(document.querySelectorAll('.drawer'));
  function openSheet() {
    sheets.forEach(function (x) { if (x.open && '#' + x.id !== window.location.hash) x.close(); });
    var next = sheets.filter(function (x) { return '#' + x.id === window.location.hash; })[0];
    if (next && !next.open) { next.showModal(); next.scrollTop = 0; }
  }
  sheets.forEach(function (x) {
    x.addEventListener('close', function () { if (window.location.hash === '#' + x.id) window.history.replaceState(null, '', window.location.pathname + window.location.search); });
    x.addEventListener('click', function (event) {
      if (event.target === x || event.target.closest('[data-close]')) { event.preventDefault(); x.close(); }
    });
  });
  if (sheets.length) { window.addEventListener('hashchange', openSheet); openSheet(); }
  // Addresses of the earlier front page.
  if (now && window.location.hash === '#prices') window.location.replace('/pricing' + window.location.search);
  if (now && window.location.hash === '#faq') window.location.replace('/guides' + window.location.search + '#faq');

  // On a narrow screen the links of the header open under a button; Escape or a link closes them.
  var menu = document.querySelector('.menu-toggle');
  var nav = document.getElementById('site-nav');
  function setMenuOpen(open, refocus) {
    menu.setAttribute('aria-expanded', String(open));
    nav.classList.toggle('is-open', open);
    if (!open && refocus) menu.focus();
  }
  menu.addEventListener('click', function () { setMenuOpen(menu.getAttribute('aria-expanded') !== 'true'); });
  nav.addEventListener('click', function (event) { if (event.target.closest('a')) setMenuOpen(false); });
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && menu.getAttribute('aria-expanded') === 'true') setMenuOpen(false, true);
  });

  applyLang(lang);
})();
