// Light and dark themes. Dark is the default (index.html starts with data-theme="dark"); this file is loaded in <head>,
// so a light choice applies before the page paints.
// The only thing the landing keeps in the browser is this choice: the key 'tap-theme' with the value 'light' or 'dark'
// (test/check.mjs allows nothing else). No other storage, no cookies.
(function () {
  var root = document.documentElement;
  var COLOR = { light: '#f4f7fb', dark: '#060a14' };

  function saved() {
    try { return localStorage.getItem('tap-theme') === 'light' ? 'light' : 'dark'; } catch (e) { return 'dark'; }
  }

  function apply(theme) {
    if (theme === 'dark') root.setAttribute('data-theme', 'dark');
    else root.removeAttribute('data-theme');
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', COLOR[theme]);
    var button = document.querySelector('.theme-toggle');
    if (button) button.setAttribute('aria-pressed', String(theme === 'dark'));
  }

  apply(saved());

  document.addEventListener('DOMContentLoaded', function () {
    apply(saved());
    var button = document.querySelector('.theme-toggle');
    if (!button) return;
    button.addEventListener('click', function () {
      var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      apply(next);
      try { localStorage.setItem('tap-theme', next); } catch (e) { /* private mode: the choice lasts for this page */ }
    });
  });
})();
