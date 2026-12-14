'use strict';
// Questions to the seller on a product page: ask, see your own pending questions, withdraw, report.

(() => {
  const t = window.smplLocale.translate;
  const section = document.getElementById('questions');
  if (!section) return;
  const productRef = section.dataset.productRef;
  const form = section.querySelector('[data-question-form]');
  const formStatus = form.querySelector('[role="status"]');
  const mine = section.querySelector('[data-my-questions]');
  const mineList = section.querySelector('[data-my-question-list]');
  const dateFormat = window.smplLocale.dates('Asia/Oral');

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function signIn(target, message) {
    const login = element('a', t('Войти в Smpl'));
    login.href = '/?next=' + encodeURIComponent(location.pathname + location.search + '#questions');
    target.replaceChildren(document.createTextNode(message + ' '), login);
  }

  async function send(path, method, body) {
    const response = await fetch(path, {
      method,
      cache: 'no-store',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    const data = response.status === 204 ? null : await response.json().catch(() => null);
    if (!response.ok) {
      const error = new Error(t(data?.message) || t('Не удалось выполнить действие. Попробуйте ещё раз.'));
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function ownQuestion(question) {
    const item = element('li', '', 'question-item');
    const text = element('p', '', 'question-text');
    text.append(element('span', question.text));
    text.lastChild.translate = false;
    item.append(text);
    const meta = element('p', '', 'question-meta');
    const asked = element('time', dateFormat.format(new Date(question.createdAt)));
    asked.dateTime = question.createdAt;
    meta.append(element('span', t('Вы спросили')), document.createTextNode(' '), asked);
    item.append(meta);
    if (question.hidden) {
      item.append(element('p', t('Вопрос скрыт модератором.'), 'question-meta'));
    } else if (question.answer) {
      const answer = element('div', '', 'question-answer');
      const answerText = element('p', question.answer.text);
      answerText.translate = false;
      answer.append(answerText, element('p', t('Ответ продавца'), 'question-meta'));
      item.append(answer);
    } else {
      item.append(element('p', t('Ждёт ответа продавца. Мы сообщим об ответе в уведомлениях.'), 'question-meta'));
      const withdraw = element('button', t('Удалить вопрос'), 'secondary');
      withdraw.type = 'button';
      const status = element('span', '', 'question-status');
      status.setAttribute('role', 'status');
      withdraw.addEventListener('click', async () => {
        withdraw.disabled = true;
        try {
          await send('/v1/questions/' + encodeURIComponent(question.id), 'DELETE');
          await loadMine();
        } catch (error) {
          status.textContent = error.message;
          withdraw.disabled = false;
        }
      });
      item.append(withdraw, status);
    }
    return item;
  }

  async function loadMine() {
    try {
      const { items } = await send('/v1/products/' + encodeURIComponent(productRef) + '/questions/mine', 'GET');
      mineList.replaceChildren(...items.map(ownQuestion));
      mine.hidden = items.length === 0;
    } catch (error) {
      mine.hidden = true;
      if (error.status !== 401) formStatus.textContent = error.message;
    }
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    formStatus.textContent = t('Отправляем вопрос…');
    try {
      await send('/v1/products/' + encodeURIComponent(productRef) + '/questions', 'POST', { text: form.elements.text.value });
      form.reset();
      formStatus.textContent = t('Вопрос отправлен продавцу. Он появится на странице вместе с ответом.');
      await loadMine();
    } catch (error) {
      if (error.status === 401) signIn(formStatus, t('Войдите, чтобы задать вопрос.'));
      else formStatus.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });

  for (const report of section.querySelectorAll('form[data-question-report]')) {
    report.addEventListener('submit', async (event) => {
      event.preventDefault();
      const button = report.querySelector('button[type="submit"]');
      const message = report.querySelector('[role="status"]');
      button.disabled = true;
      message.textContent = t('Отправляем жалобу…');
      try {
        await send('/v1/questions/' + encodeURIComponent(report.dataset.questionReport) + '/report', 'POST',
          { reason: report.elements.reason.value });
        message.textContent = t('Жалоба отправлена модератору. Вопрос останется на месте до решения.');
      } catch (error) {
        if (error.status === 401) signIn(message, t('Войдите, чтобы отправить жалобу.'));
        else message.textContent = error.message;
      } finally {
        button.disabled = false;
      }
    });
  }

  document.addEventListener('smpl-session-change', () => void loadMine());
  void loadMine();
})();
