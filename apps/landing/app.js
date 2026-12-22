// Offerme landing.
// Demo mode (this folder as is): the forms never send or store anything: no network calls,
// no cookies, no browser storage. Input lives only in the page and is cleared after the demo confirmation.
// Live mode exists only in a build made by build.mjs after GATE 0: it adds intake.js, which defines
// window.TAP_INTAKE and alone talks to the same-origin pilot API. This file never sends anything itself.
(function () {
  'use strict';

  var I18N = window.TAP_I18N;
  var LANGS = ['ru', 'kk', 'en'];
  var INTAKE = window.TAP_INTAKE || null;
  var lang = pickLang();
  var startedAt = {};
  var langPicker = document.querySelector('.lang-picker');
  var langToggle = langPicker && langPicker.querySelector('.lang-toggle');
  var langList = langPicker && langPicker.querySelector('.lang-list');

  function pickLang() {
    var fromUrl = new URLSearchParams(window.location.search).get('lang');
    return LANGS.indexOf(fromUrl) >= 0 ? fromUrl : 'ru';
  }

  function t(key) {
    var dict = I18N[lang] || I18N.ru;
    return Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : I18N.ru[key];
  }

  // 2026-12-29 → 29.12.2026 (ru, kk) or 29 Dec 2026 (en); built by hand like in the mock-ups.
  var MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function showDate(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    if (!m) return iso;
    return lang === 'en' ? Number(m[3]) + ' ' + MONTHS_EN[Number(m[2]) - 1] + ' ' + m[1] : m[3] + '.' + m[2] + '.' + m[1];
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
        if (parts[0] === 'value') el.value = t(parts[1]);
      });
    });
    var current = null;
    document.querySelectorAll('.lang-btn').forEach(function (btn) {
      var on = btn.getAttribute('data-lang') === lang;
      btn.setAttribute('aria-pressed', String(on));
      if (on) current = btn;
    });
    if (langToggle && current) {
      langToggle.querySelector('.lang-current').textContent = current.querySelector('.lang-code').textContent;
      langToggle.setAttribute('aria-label', langToggle.querySelector('.lang-current').textContent + ', ' + t('nav.lang') + ': ' + current.querySelector('.lang-name').textContent);
    }
    var url = new URL(window.location.href);
    if (lang === 'ru') url.searchParams.delete('lang'); else url.searchParams.set('lang', lang);
    window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    document.querySelectorAll('form').forEach(clearMessages);
    if (INTAKE) applyLive();
  }

  function formKind(form) {
    return form.id === 'buyer-form' ? 'buyer' : 'supplier';
  }

  // Live mode: approved consent text of the current language, operator contact, pilot rules.
  // A form whose consent text is not approved in this language stays locked.
  function applyLive() {
    document.querySelectorAll('[data-consent]').forEach(function (box) {
      var consent = (INTAKE.consents[box.getAttribute('data-consent')] || {})[lang];
      box.querySelector('[data-consent-body]').textContent = consent ? consent.text : '';
      box.hidden = !consent;
    });
    document.querySelectorAll('form').forEach(function (form) {
      var open = Boolean((INTAKE.consents[formKind(form)] || {})[lang]);
      form.querySelectorAll('button[type="submit"]').forEach(function (b) { b.disabled = !open; });
      var note = form.querySelector('[data-no-consent]');
      note.hidden = open;
    });
    document.querySelectorAll('[data-operator-contact]').forEach(function (el) { el.textContent = INTAKE.operatorContact; });
    document.querySelectorAll('[data-rules-link]').forEach(function (el) { el.setAttribute('href', INTAKE.rules[lang]); });
  }

  // Phone numbers, emails and 12-digit BIN/IIN must not appear in free text (section 7.4).
  var CONTACT_IN_TEXT = /(\+?\d[\d\s()-]{8,}\d)|([^\s@]+@[^\s@]+\.[^\s@]+)|(\b\d{12}\b)/;

  function todayIso() {
    var d = new Date();
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
    return d.toISOString().slice(0, 10);
  }

  function clearMessages(form) {
    form.querySelectorAll('.error').forEach(function (e) { e.remove(); });
    form.querySelectorAll('[aria-invalid]').forEach(function (e) { e.removeAttribute('aria-invalid'); });
    var result = form.querySelector('.result');
    result.hidden = true;
    result.textContent = '';
    result.classList.remove('is-error');
  }

  function fail(field, key) {
    var host = field.closest('.field');
    field.setAttribute('aria-invalid', 'true');
    var msg = document.createElement('p');
    msg.className = 'error';
    msg.id = field.id ? field.id + '-error' : '';
    msg.textContent = t(key);
    host.appendChild(msg);
    if (field.id) field.setAttribute('aria-describedby', msg.id);
    return field;
  }

  function validate(form) {
    var errors = [];
    form.querySelectorAll('input[required], select[required], textarea[required]').forEach(function (f) {
      if (f.type === 'checkbox' ? !f.checked : !f.value.trim()) errors.push(fail(f, 'msg.required'));
      else if (f.minLength > 0 && f.value.trim().length < f.minLength) errors.push(fail(f, 'msg.tooShort'));
    });
    var need = form.elements.need;
    if (need && need.value.trim() && CONTACT_IN_TEXT.test(need.value)) errors.push(fail(need, 'msg.contactsInText'));
    var qty = form.elements.qty;
    if (qty && qty.value && !(Number(qty.value) > 0)) errors.push(fail(qty, 'msg.qty'));
    var date = form.elements.needBy;
    if (date && date.value && date.value < todayIso()) errors.push(fail(date, 'msg.date'));
    var cats = form.querySelectorAll('input[name="categories"]');
    if (cats.length && !Array.prototype.some.call(cats, function (c) { return c.checked; })) {
      errors.push(fail(cats[0], 'msg.categories'));
    }
    return errors;
  }

  function summary(form) {
    var rows = [];
    if (form.id === 'buyer-form') {
      rows.push(['sum.category', t('cat.' + form.elements.category.value)]);
      rows.push(['sum.qty', form.elements.qty.value + ' ' + t('unit.' + form.elements.unit.value)]);
      rows.push(['sum.needBy', showDate(form.elements.needBy.value)]);
    } else {
      var cats = Array.prototype.filter.call(form.querySelectorAll('input[name="categories"]'), function (c) { return c.checked; })
        .map(function (c) { return t('cat.' + c.value); });
      rows.push(['sum.categories', cats.join(', ')]);
      rows.push(['sum.stock', t('stock.' + form.elements.stock.value)]);
    }
    return rows;
  }

  function showError(form, key) {
    var result = form.querySelector('.result');
    result.textContent = t(key);
    result.classList.add('is-error');
    result.hidden = false;
    result.focus();
  }

  // What the pilot API accepts (apps/api/src/pilot/pilot-intake.module.ts). The phone/email field is "channel".
  function payload(form) {
    var el = form.elements;
    var data = {
      kind: formKind(form), lang: lang, company: el.company.value.trim(), contact: el.contact.value.trim(),
      channel: el.phone.value.trim(), website: el.website.value,
      elapsedMs: Date.now() - (startedAt[form.id] || Date.now()),
    };
    if (data.kind === 'buyer') {
      data.need = el.need.value.trim();
      data.category = el.category.value;
      data.qty = el.qty.value.trim();
      data.unit = el.unit.value;
      data.needBy = el.needBy.value;
    } else {
      data.categories = Array.prototype.filter.call(form.querySelectorAll('input[name="categories"]'), function (c) { return c.checked; })
        .map(function (c) { return c.value; });
      data.stock = el.stock.value;
    }
    return data;
  }

  var FIELD_OF = { channel: 'phone' };

  function sendLive(form) {
    var buttons = form.querySelectorAll('button[type="submit"]');
    buttons.forEach(function (b) { b.disabled = true; });
    form.setAttribute('aria-busy', 'true');
    var result = form.querySelector('.result');
    result.textContent = t('msg.sending');
    result.hidden = false;
    INTAKE.send(payload(form)).then(function (answer) {
      form.removeAttribute('aria-busy');
      buttons.forEach(function (b) { b.disabled = false; });
      clearMessages(form);
      if (answer.status === 'ok') {
        form.reset();
        applyCityValue(form);
        delete startedAt[form.id];
        var done = document.createElement('strong');
        done.textContent = t(formKind(form) === 'buyer' ? 'msg.sentBuyer' : 'msg.sentSupplier');
        result.appendChild(done);
        result.hidden = false;
        result.focus();
        return;
      }
      if (answer.status === 'field') {
        var target = form.elements[FIELD_OF[answer.field] || answer.field];
        if (target && !target.closest && target.length) target = target[0]; // the categories checkboxes
        if (target && target.closest && target.closest('.field')) {
          fail(target, 'msg.fieldCheck');
          showError(form, 'msg.fixErrors');
          target.focus();
          return;
        }
      }
      var messages = { consent: 'msg.consentChanged', closed: 'msg.closed', limit: 'msg.limit', network: 'msg.network',
        noConsent: 'msg.noConsent' };
      showError(form, messages[answer.status] || 'msg.network');
    });
  }

  function onSubmit(event) {
    event.preventDefault();
    var form = event.currentTarget;
    clearMessages(form);
    var result = form.querySelector('.result');
    var errors = validate(form);
    if (errors.length) {
      result.textContent = t('msg.fixErrors');
      result.classList.add('is-error');
      result.hidden = false;
      errors[0].focus();
      return;
    }
    if (INTAKE) {
      sendLive(form);
      return;
    }
    var rows = summary(form);
    var title = document.createElement('strong');
    title.textContent = t(form.id === 'buyer-form' ? 'msg.demoBuyer' : 'msg.demoSupplier');
    var list = document.createElement('dl');
    rows.forEach(function (r) {
      var dt = document.createElement('dt'); dt.textContent = t(r[0]);
      var dd = document.createElement('dd'); dd.textContent = r[1];
      list.appendChild(dt); list.appendChild(dd);
    });
    form.reset();
    applyCityValue(form);
    result.appendChild(title);
    result.appendChild(list);
    result.hidden = false;
    result.focus();
  }

  function applyCityValue(form) {
    var city = form.elements.city;
    if (city) city.value = t('f.cityValue');
  }

  function fillExample(kind) {
    var form = document.getElementById(kind + '-form');
    clearMessages(form);
    var ex = JSON.parse(t('example.' + kind));
    Object.keys(ex).forEach(function (name) {
      var el = form.elements[name];
      if (!el) return;
      if (name === 'categories') {
        form.querySelectorAll('input[name="categories"]').forEach(function (c) { c.checked = ex.categories.indexOf(c.value) >= 0; });
      } else if (el.type === 'checkbox') {
        el.checked = Boolean(ex[name]);
      } else {
        el.value = ex[name];
      }
    });
    var date = form.elements.needBy;
    if (date) {
      var d = new Date(); d.setDate(d.getDate() + 7);
      d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
      date.value = d.toISOString().slice(0, 10);
    }
  }

  // Language pop-up: the button opens the list; Escape, a click outside or leaving it with Tab closes it.
  function setLangOpen(open, refocus) {
    if (!langToggle) return;
    langToggle.setAttribute('aria-expanded', String(open));
    langList.hidden = !open;
    if (!open && refocus) langToggle.focus();
  }
  if (langToggle) {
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
  }
  document.querySelectorAll('.lang-btn').forEach(function (btn) {
    btn.addEventListener('click', function () { applyLang(btn.getAttribute('data-lang')); setLangOpen(false, true); });
  });
  document.querySelectorAll('form').forEach(function (form) {
    form.addEventListener('submit', onSubmit);
    // Time on the form is part of the light anti-spam check; it stays in memory only.
    form.addEventListener('input', function () { if (!startedAt[form.id]) startedAt[form.id] = Date.now(); });
    form.querySelector('.result').setAttribute('tabindex', '-1');
  });
  if (INTAKE) {
    document.querySelectorAll('[data-demo]').forEach(function (el) { el.hidden = true; });
    document.querySelectorAll('[data-live]').forEach(function (el) { el.hidden = false; });
  }
  document.querySelectorAll('[data-fill]').forEach(function (btn) {
    btn.addEventListener('click', function () { fillExample(btn.getAttribute('data-fill')); });
  });
  var dateInput = document.getElementById('b-date');
  if (dateInput) dateInput.min = todayIso();

  applyLang(lang);
})();
