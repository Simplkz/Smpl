// Offerme landing — live intake (B1, only after GATE 0).
// build.mjs copies this file into the live build and replaces the CONFIG placeholder with the approved
// consent texts, operator contact and pilot rules. It is never loaded by the demo page in this folder.
// Rules: only same-origin requests to /v1/pilot/; no cookies, no browser storage; the form is kept in memory
// only until the API answers.
(function () {
  'use strict';

  var CONFIG = /*TAP_INTAKE_CONFIG*/null;
  if (!CONFIG) return;

  var options = { credentials: 'omit', cache: 'no-store', redirect: 'error' };

  // Versions the server holds now. If the page is older than the server, the visitor is asked to reload
  // instead of agreeing to a text that is no longer current.
  var current = null;
  var ready = fetch('/v1/pilot/consents', options)
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (body) { current = body && body.versions ? body.versions : null; })
    .catch(function () { current = null; });

  function consent(kind, lang) {
    return (CONFIG.consents[kind] || {})[lang] || null;
  }

  function answer(response) {
    if (response.status === 202) return { status: 'ok' };
    if (response.status === 429) return { status: 'limit' };
    if (response.status === 503) return { status: 'closed' };
    if (response.status === 400) {
      return response.json().then(function (body) {
        var field = body && typeof body.field === 'string' ? body.field : '';
        return { status: field === 'consent' ? 'consent' : 'field', field: field };
      }, function () { return { status: 'network' }; });
    }
    return { status: 'network' };
  }

  function send(form) {
    var text = consent(form.kind, form.lang);
    if (!text) return Promise.resolve({ status: 'noConsent' });
    return ready.then(function () {
      var server = current ? current[form.kind + ':' + form.lang] : undefined;
      if (current && !server) return { status: 'closed' };
      if (current && server !== text.version) return { status: 'consent' };
      var body = {};
      Object.keys(form).forEach(function (name) { body[name] = form[name]; });
      body.consentVersion = text.version;
      return fetch('/v1/pilot/leads', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        credentials: options.credentials, cache: options.cache, redirect: options.redirect,
      }).then(answer);
    }).catch(function () { return { status: 'network' }; });
  }

  window.TAP_INTAKE = {
    consents: CONFIG.consents,
    operatorContact: CONFIG.operatorContact,
    rules: CONFIG.rules,
    send: send,
  };
})();
