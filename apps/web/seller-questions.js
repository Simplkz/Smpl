'use strict';
// Buyer questions for the company cabinet and the moderator's question queue. Runs after the
// cabinet's inline script and reuses its helpers (request, action, status, byId, orderElement, t).

let questionsCompany = null;
let questionsRevision = 0;
let questionsCursor = null;
let questionsState = 'unanswered';
const questionsStatus = byId('questions-status');
const questionModerationStatus = byId('question-moderation-status');
const questionReportLabels = {
  spam: t('Спам или реклама'), offensive: t('Оскорбления'), personal_data: t('Личные данные'),
  not_about_product: t('Не о товаре'), other: t('Другое'),
};

function questionsPath(company, suffix = '') {
  return '/v1/companies/' + encodeURIComponent(company.id) + '/questions' + suffix;
}

function sellerQuestionItem(company, question) {
  const item = orderElement('li', '', 'seller-review');
  const product = orderElement('strong', question.product.name + ' · ' + question.product.sku);
  product.translate = false;
  const text = orderElement('p', question.text);
  text.translate = false;
  item.append(product, orderElement('small', orderDate(question.createdAt) +
    (question.answer ? t(' · есть ответ') : t(' · ждёт ответа')) + (question.hidden ? t(' · скрыт модератором') : ''), 'muted'), text);
  if (question.answer) {
    const answer = orderElement('p', t('Ваш ответ: ') + question.answer.text, 'muted');
    item.append(answer);
  }
  if (question.hidden) return item;

  const box = orderElement('details');
  box.open = !question.answer;
  const form = orderElement('form');
  const field = orderElement('label', t('Ответ покупателю'));
  const answerText = orderElement('textarea');
  answerText.maxLength = 1000;
  answerText.required = true;
  answerText.value = question.answer?.text ?? '';
  field.append(answerText);
  const save = orderElement('button', question.answer ? t('Изменить ответ') : t('Опубликовать ответ'));
  save.type = 'submit';
  form.append(field, save);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void action(save, questionsStatus, async () => {
      await request(questionsPath(company, '/' + encodeURIComponent(question.id) + '/answer'), 'PUT', { text: answerText.value });
      if (questionsCompany !== company) return;
      await loadQuestions();
      status(questionsStatus, t('Ответ опубликован на странице товара.'));
    });
  });
  box.append(orderElement('summary', question.answer ? t('Изменить ответ') : t('Ответить')), form);

  const reportBox = orderElement('details');
  const reportForm = orderElement('form');
  const reason = orderElement('select');
  for (const [value, label] of Object.entries(questionReportLabels)) reason.append(new Option(label, value));
  const reasonLabel = orderElement('label', t('Причина'));
  reasonLabel.append(reason);
  const send = orderElement('button', t('Отправить жалобу'), 'ghost');
  send.type = 'submit';
  reportForm.append(reasonLabel, send);
  reportForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void action(send, questionsStatus, async () => {
      await request('/v1/questions/' + encodeURIComponent(question.id) + '/report', 'POST', { reason: reason.value });
      status(questionsStatus, t('Жалоба отправлена модератору. Вопрос останется на месте до решения.'));
    });
  });
  reportBox.append(orderElement('summary', t('Пожаловаться модератору')), reportForm);
  item.append(box, reportBox);
  return item;
}

async function loadQuestions(append = false) {
  const company = questionsCompany;
  if (!company) return;
  const revision = append ? questionsRevision : ++questionsRevision;
  const query = new URLSearchParams({ state: questionsState });
  if (append && questionsCursor) query.set('before', questionsCursor);
  const data = await request(questionsPath(company, '?' + query));
  if (questionsCompany !== company || questionsRevision !== revision) return;
  const list = byId('seller-question-list');
  if (!append) list.replaceChildren();
  for (const question of data.items) list.append(sellerQuestionItem(company, question));
  questionsCursor = data.nextCursor;
  byId('more-seller-questions').hidden = !data.nextCursor;
  byId('seller-questions-empty').hidden = list.childElementCount > 0;
  const unanswered = byId('seller-questions').querySelector('[data-question-state="unanswered"]');
  unanswered.textContent = t('Без ответа') + (data.unansweredCount ? ' · ' + data.unansweredCount : '');
}

async function openCompanyQuestions(company) {
  questionsCompany = company;
  questionsCursor = null;
  byId('seller-questions').hidden = false;
  byId('questions-company').textContent = company.legalName;
  status(questionsStatus);
  await loadQuestions();
  byId('seller-questions').scrollIntoView({ block: 'nearest' });
}

for (const button of byId('seller-questions').querySelectorAll('[data-question-state]')) {
  button.addEventListener('click', () => {
    questionsState = button.dataset.questionState;
    for (const other of byId('seller-questions').querySelectorAll('[data-question-state]')) {
      other.setAttribute('aria-pressed', String(other === button));
    }
    questionsCursor = null;
    void action(button, questionsStatus, () => loadQuestions());
  });
}
byId('refresh-questions').addEventListener('click', (event) => action(event.currentTarget, questionsStatus, () => loadQuestions()));
byId('more-seller-questions').addEventListener('click', (event) => action(event.currentTarget, questionsStatus, () => loadQuestions(true)));

async function loadQuestionModeration() {
  const user = currentUser;
  const list = byId('question-moderation-list');
  const { items } = await request('/v1/moderation/questions');
  if (currentUser !== user || !user) return;
  list.replaceChildren();
  if (!items.length) list.textContent = t('Вопросов на проверке нет.');
  for (const item of items) {
    const card = orderElement('form', '', 'review-card');
    const heading = orderElement('h3', (item.product?.name ?? '') + ' · ' + (item.seller?.name ?? ''));
    heading.translate = false;
    card.append(heading, orderElement('p', orderDate(item.createdAt) + (item.hidden ? t(' · скрыт') : ''), 'muted'));
    const text = orderElement('p', t('Вопрос: ') + item.text);
    card.append(text);
    if (item.answer) card.append(orderElement('p', t('Ответ: ') + item.answer));
    card.append(orderElement('p', Object.entries(item.reports).map(([reason, count]) => questionReportLabels[reason] + ': ' + count).join(' · '), 'muted'));
    const note = orderElement('label', t('Причина решения'));
    const reason = orderElement('textarea');
    reason.maxLength = 1000;
    note.append(reason);
    const buttons = orderElement('div', '', 'actions');
    for (const [decision, caption] of item.hidden
      ? [['restore', t('Вернуть вопрос')], ['keep', t('Оставить скрытым')]]
      : [['keep', t('Оставить опубликованным')], ['hide', t('Скрыть вопрос')]]) {
      const button = orderElement('button', caption, decision === 'hide' ? 'ghost' : '');
      button.type = 'submit';
      button.value = decision;
      buttons.append(button);
    }
    card.append(note, buttons);
    card.addEventListener('submit', (event) => {
      event.preventDefault();
      const decision = event.submitter.value;
      void action(event.submitter, questionModerationStatus, async () => {
        if (!reason.value.trim()) throw new Error(t('Укажите причину решения.'));
        await request('/v1/moderation/questions/' + encodeURIComponent(item.id), 'PATCH', { decision, reason: reason.value.trim() });
        await loadQuestionModeration();
        status(questionModerationStatus, decision === 'hide' ? t('Вопрос скрыт.') : t('Решение сохранено.'));
      });
    });
    list.append(card);
  }
}

byId('refresh-question-moderation').addEventListener('click', (event) =>
  action(event.currentTarget, questionModerationStatus, loadQuestionModeration));
document.addEventListener('smpl-session-change', (event) => {
  if (event.detail) return;
  questionsCompany = null;
  questionsRevision++;
  byId('seller-questions').hidden = true;
  byId('seller-question-list').replaceChildren();
  byId('question-moderation-list').replaceChildren();
  status(questionsStatus);
  status(questionModerationStatus);
});
