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
    applyLegal();
  }

  // Operator details and links to the legal texts exist only while a legal release is published;
  // before the launch is allowed (PROD-HOLD) the page says that sign-up is closed.
  function applyLegal() {
    var o = legal && legal.strict ? legal.operator : null;
    document.querySelectorAll('[data-hold]').forEach(function (el) { el.hidden = !(legal && legal.hold); });
    document.querySelector('[data-docs]').hidden = !o;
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

  // The example on the front page: three invented offers in the order of what matters to the visitor.
  var slips = document.querySelector('.slips');
  var orders = { price: ['b', 'a', 'c'], speed: ['c', 'a', 'b'], stock: ['a', 'c', 'b'] };
  document.querySelectorAll('[data-by]').forEach(function (button) {
    button.addEventListener('click', function () {
      var by = button.getAttribute('data-by');
      document.querySelectorAll('[data-by]').forEach(function (b) { b.setAttribute('aria-pressed', String(b === button)); });
      orders[by].forEach(function (id) { slips.appendChild(slips.querySelector('[data-offer="' + id + '"]')); });
      var why = document.querySelector('.why');
      why.setAttribute('data-i18n', { price: 'board.whyPrice', speed: 'board.whySpeed', stock: 'board.whyStock' }[by]);
      why.textContent = t(why.getAttribute('data-i18n'));
    });
  });

  // The map behind the opening (TAP-088): it drifts from left to right, a second copy follows it, and the cities light up
  // one after another. It rests while it is out of sight,
  // stops by its button and never starts for people who asked their device for less motion.
  var map = document.querySelector('.map');
  var stop = document.querySelector('.map-stop');
  var calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  if (map && !calm.matches) {
    var track = map.parentNode;
    var next = map.cloneNode(true);
    next.classList.add('map-next');
    track.appendChild(next);
    track.classList.add('is-moving');
    var cities = map.querySelectorAll('circle');
    var twins = next.querySelectorAll('circle');
    var turn = 0;
    var seen = true;
    new IntersectionObserver(function (entries) { seen = entries[entries.length - 1].isIntersecting; }).observe(track);
    stop.hidden = false;
    stop.addEventListener('click', function () { 
      var still = stop.getAttribute('aria-pressed') !== 'true';
      stop.setAttribute('aria-pressed', String(still));
      track.classList.toggle('is-still', still);
    });
    window.setInterval(function () {
      if (document.hidden || !seen || calm.matches || stop.getAttribute('aria-pressed') === 'true') return;
      // 7 steps along the list of 20: every city has its turn, and the order looks random.
      var at = (turn++ * 7) % cities.length;
      [cities[at], twins[at]].forEach(function (city) {
        city.classList.add('is-lit');
        window.setTimeout(function () { city.classList.remove('is-lit'); }, 1800);
      });
    }, 600);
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
