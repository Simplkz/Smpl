'use strict';

(() => {
  const t = window.smplLocale.translate;

  for (const form of document.querySelectorAll('form[data-review-report]')) {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const button = form.querySelector('button[type="submit"]');
      const message = form.querySelector('[role="status"]');
      button.disabled = true;
      message.textContent = t('Отправляем жалобу…');
      try {
        const response = await fetch('/v1/reviews/' + encodeURIComponent(form.dataset.reviewReport) + '/report', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason: form.elements.reason.value }),
          signal: AbortSignal.timeout(10000),
        });
        if (response.status === 401) {
          const next = encodeURIComponent(location.pathname + location.search + '#reviews');
          const login = document.createElement('a');
          login.href = '/?next=' + next;
          login.textContent = t('Войти в Smpl');
          message.replaceChildren(document.createTextNode(t('Войдите, чтобы отправить жалобу. ')), login);
          return;
        }
        const data = await response.json().catch(() => null);
        if (!response.ok) throw new Error(t(data?.message) || t('Не удалось отправить жалобу.'));
        message.textContent = t('Жалоба отправлена модератору. Отзыв останется на месте до решения.');
      } catch (error) {
        message.textContent = error.message || t('Не удалось отправить жалобу.');
      } finally {
        button.disabled = false;
      }
    });
  }
})();
