'use strict';

(() => {
  const t = window.smplLocale.translate;
  const endpoint = '/v1/buyer/favorites';
  const listPage = document.getElementById('buyer-favorites');
  const buttons = [...document.querySelectorAll('[data-favorite-ref]')];
  if (!buttons.length) return;

  function setSaved(button, saved) {
    button.dataset.favoriteSaved = String(saved);
    button.textContent = saved ? t('Убрать из избранного') : t('В избранное');
  }

  async function loadFavorites() {
    for (const button of buttons) button.disabled = true;
    try {
      const params = new URLSearchParams({ refs: buttons.map((button) => button.dataset.favoriteRef).join(',') });
      const response = await fetch(endpoint + '/status?' + params, { signal: AbortSignal.timeout(6000) });
      if (!response.ok) return;
      const { refs } = await response.json();
      const saved = new Set(refs);
      for (const button of buttons) setSaved(button, saved.has(button.dataset.favoriteRef));
    } catch {
      // Saving remains available if the initial status could not be loaded.
    } finally {
      for (const button of buttons) button.disabled = false;
    }
  }

  for (const button of buttons) {
    button.addEventListener('click', async () => {
      const feedback = button.nextElementSibling;
      const save = button.dataset.favoriteSaved !== 'true';
      button.disabled = true;
      feedback.textContent = '';
      try {
        const response = await fetch(endpoint + '/' + encodeURIComponent(button.dataset.favoriteRef), {
          method: save ? 'PUT' : 'DELETE',
          ...(save ? { headers: { 'Content-Type': 'application/json' }, body: '{}' } : {}),
          signal: AbortSignal.timeout(10000),
        });
        if (response.status === 401) {
          const signIn = document.createElement('a');
          signIn.href = '/?next=' + encodeURIComponent(location.pathname + location.search);
          signIn.textContent = t('Войти в Smpl');
          feedback.replaceChildren(t('Войдите, чтобы пользоваться избранным. '), signIn);
        } else if (response.ok) {
          if (listPage && !save) {
            location.reload();
          } else {
            setSaved(button, save);
            feedback.textContent = save ? t('Товар сохранён.') : t('Товар убран из избранного.');
          }
        } else {
          feedback.textContent = response.status === 404 ? t('Товар больше недоступен.') : t('Не удалось обновить избранное.');
        }
      } catch {
        feedback.textContent = t('Сервер не ответил. Попробуйте ещё раз.');
      } finally {
        button.disabled = false;
      }
    });
  }

  if (!listPage) void loadFavorites();
})();
