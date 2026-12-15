// Start page of the mock-up app: opens the home page in the device language (kk, en, otherwise ru).
// Reads only navigator.languages; nothing is stored.
(function () {
  var supported = ['ru', 'kk', 'en'];
  var wanted = (navigator.languages || [navigator.language || 'ru']).map(function (code) {
    return String(code).toLowerCase().split('-')[0];
  });
  var lang = 'ru';
  for (var i = 0; i < wanted.length; i++) {
    if (supported.indexOf(wanted[i]) >= 0) { lang = wanted[i]; break; }
  }
  window.location.replace('/' + lang + '/');
})();
