// TAP B2B landing — demo mode.
// Until GATE 0 the forms never send or store anything: no network calls,
// no cookies, no browser storage. Input lives only in the page and is cleared
// after the demo confirmation.
(function () {
  'use strict';

  var I18N = window.TAP_I18N;
  var LANGS = ['ru', 'kk'];
  var lang = pickLang();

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
        if (parts[0] === 'value') el.value = t(parts[1]);
      });
    });
    document.querySelectorAll('.lang-btn').forEach(function (btn) {
      btn.setAttribute('aria-pressed', String(btn.getAttribute('data-lang') === lang));
    });
    var url = new URL(window.location.href);
    if (lang === 'ru') url.searchParams.delete('lang'); else url.searchParams.set('lang', lang);
    window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    document.querySelectorAll('form').forEach(clearMessages);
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
      rows.push(['sum.needBy', form.elements.needBy.value]);
    } else {
      var cats = Array.prototype.filter.call(form.querySelectorAll('input[name="categories"]'), function (c) { return c.checked; })
        .map(function (c) { return t('cat.' + c.value); });
      rows.push(['sum.categories', cats.join(', ')]);
      rows.push(['sum.stock', t('stock.' + form.elements.stock.value)]);
    }
    return rows;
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

  document.querySelectorAll('.lang-btn').forEach(function (btn) {
    btn.addEventListener('click', function () { applyLang(btn.getAttribute('data-lang')); });
  });
  document.querySelectorAll('form').forEach(function (form) {
    form.addEventListener('submit', onSubmit);
    form.querySelector('.result').setAttribute('tabindex', '-1');
  });
  document.querySelectorAll('[data-fill]').forEach(function (btn) {
    btn.addEventListener('click', function () { fillExample(btn.getAttribute('data-fill')); });
  });
  var dateInput = document.getElementById('b-date');
  if (dateInput) dateInput.min = todayIso();

  applyLang(lang);
})();
