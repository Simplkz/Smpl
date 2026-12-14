'use strict';
// Seller reputation, reviews and review moderation for the company cabinet. Runs after the
// cabinet's inline script and reuses its helpers (request, action, status, byId, orderElement, t).

let reputationCompany = null;
let reputationRevision = 0;
let reputationCursor = null;
const reputationStatus = byId('reputation-status');
const reviewModerationStatus = byId('review-moderation-status');
const reportReasonLabels = {
  spam: t('Спам или реклама'), offensive: t('Оскорбления'), personal_data: t('Личные данные'),
  not_about_product: t('Не о товаре'), fake: t('Похоже на ненастоящий отзыв'), other: t('Другое'),
};
const autoFlagLabels = {
  repeat_buyer: t('Третий и следующий отзыв одного покупателя продавцу за 30 дней'),
  duplicate_text: t('Такой же текст уже есть у другого покупателя этого продавца'),
};

function reputationPath(company, suffix) {
  return '/v1/companies/' + encodeURIComponent(company.id) + suffix;
}

function percent({ count, total }) {
  return total ? orderNumberFormat.format(Math.round(count / total * 1000) / 10) + ' % (' + count + ' / ' + total + ')' : '—';
}

function renderReputationSummary(summary) {
  const list = byId('reputation-summary');
  const { cancellations, lateShipments, completion } = summary.metrics;
  const rows = [
    [t('Уровень'), summary.level === null ? t('Недостаточно данных: нужно 10 продаж за 180 дней') : summary.level + ' / 5'],
    [t('Индекс надёжности'), summary.index.replace('.', ',')],
    [t('Продаж за 180 дней'), String(summary.sales)],
    [t('Отмены продавцом'), percent(cancellations)],
    [t('Отправка позже срока'), percent(lateShipments)],
    [t('Завершённые заказы старше 30 дней'), percent(completion)],
    [t('Претензии'), t('Не учитываются до запуска защиты покупателя')],
    [t('Оценка покупателей'), summary.ratings.count
      ? summary.ratings.average.replace('.', ',') + ' · ' + t('отзывов: ') + summary.ratings.count : t('Нет отзывов')],
  ];
  list.replaceChildren();
  for (const [label, value] of rows) {
    const item = document.createElement('div');
    item.append(orderElement('dt', label), orderElement('dd', value));
    list.append(item);
  }
}

function sellerReviewItem(company, review) {
  const item = orderElement('li', '', 'seller-review');
  item.append(orderElement('strong', review.product.name + ' · ' + review.product.sku),
    orderElement('small', '★'.repeat(review.rating) + ' · ' + orderDate(review.createdAt) +
      (review.edited ? t(' · изменён') : '') + (review.hidden ? t(' · скрыт модератором') : ''), 'muted'));
  if (review.text) item.append(orderElement('p', review.text));
  if (review.reply) item.append(orderElement('p', t('Ваш ответ: ') + review.reply.text, 'muted'));
  if (company.role !== 'owner') return item;

  const replyBox = orderElement('details');
  const form = orderElement('form');
  const field = orderElement('label', t('Публичный ответ'));
  const text = orderElement('textarea');
  text.maxLength = 1000;
  text.required = true;
  text.value = review.reply?.text ?? '';
  field.append(text);
  const save = orderElement('button', review.reply ? t('Изменить ответ') : t('Ответить'));
  save.type = 'submit';
  form.append(field, orderElement('p', t('Ответ увидят все покупатели. Не указывайте контакты: общение идёт через Smpl.'), 'muted'), save);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void action(save, reputationStatus, async () => {
      await request(reputationPath(company, '/reviews/' + encodeURIComponent(review.id) + '/reply'), 'PUT', { text: text.value });
      if (reputationCompany !== company) return;
      await loadReputation();
      status(reputationStatus, t('Ответ опубликован.'));
    });
  });
  replyBox.append(orderElement('summary', review.reply ? t('Изменить ответ') : t('Ответить на отзыв')), form);

  const reportBox = orderElement('details');
  const reportForm = orderElement('form');
  const reason = orderElement('select');
  for (const [value, label] of Object.entries(reportReasonLabels)) reason.append(new Option(label, value));
  const reasonLabel = orderElement('label', t('Причина'));
  reasonLabel.append(reason);
  const send = orderElement('button', t('Отправить жалобу'), 'ghost');
  send.type = 'submit';
  reportForm.append(reasonLabel, send);
  reportForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void action(send, reputationStatus, async () => {
      await request('/v1/reviews/' + encodeURIComponent(review.id) + '/report', 'POST', { reason: reason.value });
      status(reputationStatus, t('Жалоба отправлена модератору. Отзыв останется на месте до решения.'));
    });
  });
  reportBox.append(orderElement('summary', t('Пожаловаться модератору')), reportForm);
  if (!review.hidden) item.append(replyBox, reportBox);
  return item;
}

async function loadReputation(append = false) {
  const company = reputationCompany;
  if (!company) return;
  const revision = append ? reputationRevision : ++reputationRevision;
  const current = () => reputationCompany === company && reputationRevision === revision;
  const query = append && reputationCursor ? '?before=' + encodeURIComponent(reputationCursor) : '';
  const [summary, reviews] = await Promise.all([
    append ? null : request(reputationPath(company, '/reputation')),
    request(reputationPath(company, '/reviews' + query)),
  ]);
  if (!current()) return;
  const list = byId('seller-review-list');
  if (!append) {
    renderReputationSummary(summary);
    byId('handling-form').elements.handlingDays.value = summary.handlingDays;
    list.replaceChildren();
  }
  for (const review of reviews.items) list.append(sellerReviewItem(company, review));
  reputationCursor = reviews.nextCursor;
  byId('more-seller-reviews').hidden = !reviews.nextCursor;
  byId('seller-reviews-empty').hidden = list.childElementCount > 0;
}

async function openCompanyReputation(company) {
  reputationCompany = company;
  reputationCursor = null;
  byId('seller-reputation').hidden = false;
  byId('reputation-company').textContent = company.legalName;
  byId('handling-form').hidden = company.role !== 'owner';
  status(reputationStatus);
  await loadReputation();
  byId('seller-reputation').scrollIntoView({ block: 'nearest' });
}

function closeReputation() {
  reputationCompany = null;
  reputationRevision++;
  byId('seller-reputation').hidden = true;
  byId('reputation-summary').replaceChildren();
  byId('seller-review-list').replaceChildren();
  status(reputationStatus);
}

byId('refresh-reputation').addEventListener('click', (event) => action(event.currentTarget, reputationStatus, () => loadReputation()));
byId('more-seller-reviews').addEventListener('click', (event) => action(event.currentTarget, reputationStatus, () => loadReputation(true)));
byId('handling-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const company = reputationCompany;
  const days = Number(event.currentTarget.elements.handlingDays.value);
  void action(event.submitter, reputationStatus, async () => {
    await request(reputationPath(company, '/shipping-policy'), 'PUT', { handlingDays: days });
    if (reputationCompany !== company) return;
    await loadReputation();
    status(reputationStatus, t('Срок отправки сохранён. Он применяется к заказам, оплата которых подтверждена после изменения.'));
  });
});

async function loadReviewModeration() {
  const user = currentUser;
  const list = byId('review-moderation-list');
  const { items } = await request('/v1/moderation/reviews');
  if (currentUser !== user || !user) return;
  list.replaceChildren();
  if (!items.length) list.textContent = t('Отзывов на проверке нет.');
  for (const item of items) {
    const card = orderElement('form', '', 'review-card');
    card.append(orderElement('h3', (item.product?.name ?? '') + ' · ' + (item.seller?.name ?? '')),
      orderElement('p', '★'.repeat(item.rating) + ' · ' + orderDate(item.createdAt) + (item.hidden ? t(' · скрыт') : ''), 'muted'));
    if (item.text) card.append(orderElement('p', item.text));
    const reasons = Object.entries(item.reports).map(([reason, count]) => reportReasonLabels[reason] + ': ' + count);
    if (item.autoFlag) reasons.push(t('Автоматический сигнал: ') + autoFlagLabels[item.autoFlag]);
    card.append(orderElement('p', reasons.join(' · '), 'muted'));
    const note = orderElement('label', t('Причина решения'));
    const reason = orderElement('textarea');
    reason.maxLength = 1000;
    note.append(reason);
    const buttons = orderElement('div', '', 'actions');
    for (const [decision, caption] of item.hidden
      ? [['restore', t('Вернуть отзыв')], ['keep', t('Оставить скрытым')]]
      : [['keep', t('Оставить опубликованным')], ['hide', t('Скрыть отзыв')]]) {
      const button = orderElement('button', caption, decision === 'hide' ? 'ghost' : '');
      button.type = 'submit';
      button.value = decision;
      buttons.append(button);
    }
    card.append(note, buttons);
    card.addEventListener('submit', (event) => {
      event.preventDefault();
      const decision = event.submitter.value;
      for (const button of buttons.children) button.disabled = true;
      void action(event.submitter, reviewModerationStatus, async () => {
        if (!reason.value.trim()) throw new Error(t('Укажите причину решения.'));
        await request('/v1/moderation/reviews/' + encodeURIComponent(item.id), 'PATCH', { decision, reason: reason.value.trim() });
        await loadReviewModeration();
        status(reviewModerationStatus, decision === 'hide' ? t('Отзыв скрыт.') : t('Решение сохранено.'));
      }).finally(() => { for (const button of buttons.children) button.disabled = false; });
    });
    list.append(card);
  }
}

byId('refresh-review-moderation').addEventListener('click', (event) =>
  action(event.currentTarget, reviewModerationStatus, loadReviewModeration));
document.addEventListener('smpl-session-change', (event) => {
  if (event.detail) return;
  closeReputation();
  byId('review-moderation-list').replaceChildren();
  status(reviewModerationStatus);
});
