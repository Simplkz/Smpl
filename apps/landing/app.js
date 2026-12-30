// Klick landing (TAP-053): the front page. It collects nothing: no forms, no cookies, no browser storage;
// the words of the search box go to /app in the address after "#".
// Every action leads to the working site /app on the same address, where the Rules and the consents are.
// The front page and the guides (TAP-074).
// The only request is one GET for the public operator details of the footer.
(function () {
  'use strict';

  var I18N = window.TAP_I18N;
  var LANGS = ['ru', 'kk', 'en'];
  var lang = pickLang();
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
    drawDesk();
    applyLegal();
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

  // The banner with the way of a request (TAP-093): the first step stands again at the end, so on a phone the row goes on
  // without a jump. It rests while it is out of sight, stops by its button
  // and never starts for people who asked their device for less motion.
  var flow = document.querySelector('.flow');
  if (flow && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    var stop = flow.querySelector('.flow-stop');
    var again = flow.querySelector('.flow-step').cloneNode(true);
    again.classList.add('flow-again');
    again.setAttribute('aria-hidden', 'true');
    flow.querySelector('.flow-line').appendChild(again);
    // On a phone the robot runs on from the last step to the first one, so the last one stands before the first, too.
    var before = flow.querySelector('.flow-at5').cloneNode(true);
    before.classList.add('flow-again');
    before.setAttribute('aria-hidden', 'true');
    flow.querySelector('.flow-line').insertBefore(before, flow.querySelector('.flow-step'));
    flow.classList.add('is-moving');
    new IntersectionObserver(function (entries) { flow.classList.toggle('is-away', !entries[entries.length - 1].isIntersecting); }).observe(flow);
    stop.hidden = false;
    stop.addEventListener('click', function () {
      var still = stop.getAttribute('aria-pressed') !== 'true';
      stop.setAttribute('aria-pressed', String(still));
      flow.classList.toggle('is-still', still);
    });
  }

  // The example of a comparison (TAP-185): the visitor says what matters and the choice is counted again from the three invented offers.
  // Without scripts the finished picture stands there and the buttons stay hidden.
  var desk = document.querySelector('[data-desk]');
  var goal = 'sum';
  var taken = false;
  function money(value) { return String(value).replace(/\B(?=(\d{3})+$)/g, ' ') + ' ₸'; }
  function drawDesk() {
    if (!desk) return;
    var rows = Array.prototype.slice.call(desk.querySelectorAll('tbody tr'));
    var of = function (row, name) { return Number(row.getAttribute('data-' + name)); };
    var other = goal === 'sum' ? 'days' : 'sum';
    var counted = rows.filter(function (row) { return taken || !row.hasAttribute('data-other'); })
      .sort(function (a, b) { return of(a, goal) - of(b, goal) || of(a, other) - of(b, other); });
    rows.forEach(function (row) { row.classList.toggle('is-best', row === counted[0]); });
    desk.querySelector('.desk-sum').textContent = money(of(counted[0], 'sum'));
    desk.querySelector('[data-desk-why]').textContent = goal === 'sum' ? t('desk.why') : t('desk.whyDays');
    desk.querySelector('[data-desk-next]').textContent = t('desk.next').replace('{n}', rows.indexOf(counted[1]) + 1).replace('{sum}', money(of(counted[1], 'sum'))).replace('{days}', of(counted[1], 'days'));
    desk.querySelector('[data-desk-risk]').textContent = taken ? t('desk.riskOn') : t('desk.risk');
    desk.querySelector('.desk-ask').textContent = taken ? t('desk.askOn') : t('desk.ask');
    desk.querySelectorAll('[data-goal]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-goal') === goal)); });
    desk.querySelector('[data-take]').setAttribute('aria-pressed', String(taken));
  }
  if (desk) {
    desk.querySelector('.desk-tools').hidden = false;
    desk.addEventListener('click', function (event) {
      var pressed = event.target.closest('button');
      if (!pressed) return;
      if (pressed.hasAttribute('data-take')) taken = !taken; else goal = pressed.getAttribute('data-goal');
      drawDesk();
    });
  }

  // The search box keeps nothing: /app finds the request or the category by these words.
  var find = document.getElementById('find');
  function search() {
    var words = find.value.trim();
    window.location.assign('/app/?lang=' + lang + '#/public' + (words ? '?find=' + encodeURIComponent(words) : ''));
  }
  // Only the front page has it, above the catalogue.
  if (find) {
    document.querySelector('.find-go').addEventListener('click', search);
    // The list of goods (TAP-128): with words in it the link takes them along, an empty one opens the empty form.
    var list = document.getElementById('list');
    document.querySelector('.list-go').addEventListener('click', function (event) {
      var text = list.value.trim();
      if (!text) return;
      event.preventDefault();
      window.location.assign('/app/?lang=' + lang + '#/requests/new?list=' + encodeURIComponent(text));
    });
    find.addEventListener('keydown', function (event) { if (event.key === 'Enter') search(); });
  }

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
