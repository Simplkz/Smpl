// TAP-111: the words of the "no connection" page in the language chosen in the app, and the way back.
const TEXT = {
  ru: ['Нет связи', 'Проверьте интернет. Когда связь появится, страница откроется сама.', 'Попробовать снова'],
  kk: ['Байланыс жоқ', 'Интернетті тексеріңіз. Байланыс пайда болғанда бет өзі ашылады.', 'Қайталап көру'],
  en: ['No connection', 'Check your internet. The page opens by itself once you are back online.', 'Try again'],
};
let lang = new URLSearchParams(location.search).get('lang');
try { lang ??= localStorage.getItem('klick-lang'); } catch { /* private mode */ }
lang ??= navigator.language.slice(0, 2);
if (!Object.hasOwn(TEXT, lang)) lang = 'ru';
document.documentElement.lang = lang;
['title', 'text', 'again'].forEach((id, i) => { document.getElementById(id).textContent = TEXT[lang][i]; });
document.getElementById('again').addEventListener('click', () => location.reload());
window.addEventListener('online', () => location.reload());
