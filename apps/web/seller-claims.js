'use strict';
// Buyer claims for the company cabinet and the moderator's claim queues. Runs after the cabinet's
// inline script and reuses its helpers (request, action, status, byId, orderElement, orderDate, t).

let claimsCompany = null;
let claimsRevision = 0;
let claimsCursor = null;
let claimsState = 'active';
let claimQueue = 'escalated';
const claimsStatus = byId('claims-status');
const claimModerationStatus = byId('claim-moderation-status');
const claimReasonLabels = {
  not_received: t('Заказ не получен'), not_as_described: t('Товар не соответствует описанию'),
  damaged: t('Товар повреждён'), incomplete: t('Заказ неполный'),
};
const claimStateLabels = {
  open: t('ждёт вашего ответа'), responded: t('вы отклонили, покупатель может передать модератору'),
  escalated: t('у модератора'), closed: t('закрыта'),
};
const claimOutcomeLabels = {
  withdrawn: t('Покупатель отозвал претензию.'), seller_accepted: t('Вы приняли возврат.'),
  buyer_favour: t('Модератор решил спор в пользу покупателя.'), seller_favour: t('Модератор решил спор в вашу пользу.'),
};
const claimRemedyLabels = {
  requested: t('Возврат ждёт действий продавца'), received: t('Товар получен, нужно вернуть деньги'),
  refunded: t('Возврат денег записан'),
};

function claimsPath(company, suffix = '') {
  return '/v1/companies/' + encodeURIComponent(company.id) + '/claims' + suffix;
}

function claimPhotos(claim, base) {
  const list = orderElement('ul', '', 'claim-photos');
  for (const id of claim.photos) {
    const item = orderElement('li');
    const link = orderElement('a');
    link.href = base + encodeURIComponent(claim.id) + '/photos/' + encodeURIComponent(id);
    link.target = '_blank';
    link.rel = 'noopener';
    const image = orderElement('img');
    image.src = link.href;
    image.alt = t('Фото к претензии');
    image.loading = 'lazy';
    image.width = 96;
    image.height = 96;
    link.append(image);
    item.append(link);
    list.append(item);
  }
  return list;
}

function claimSummary(claim) {
  const parts = [orderElement('p', claim.text)];
  parts[0].translate = false;
  if (claim.response?.text) {
    const response = orderElement('p', (claim.response.offer === 'return' ? t('Ответ: принят возврат. ') : t('Ответ продавца: ')) + claim.response.text, 'muted');
    parts.push(response);
  }
  if (claim.escalation) {
    parts.push(orderElement('p', t('Передано модератору ') + orderDate(claim.escalation.at) +
      (claim.escalation.note ? ' · ' + claim.escalation.note : ''), 'muted'));
  }
  if (claim.outcome) parts.push(orderElement('p', claimOutcomeLabels[claim.outcome]));
  if (claim.decision) parts.push(orderElement('p', t('Обоснование модератора: ') + claim.decision.reason, 'muted'));
  if (claim.remedy) {
    parts.push(orderElement('p', (claim.remedy.goodsLost ? t('Товар не возвращается. ') : '') + claimRemedyLabels[claim.remedy.status], 'muted'));
  }
  return parts;
}

function sellerClaimItem(company, claim) {
  const item = orderElement('li', '', 'seller-review');
  const order = orderElement('strong', t('Заказ ') + claim.order.id.slice(0, 8) + ' · ' + claimReasonLabels[claim.reason]);
  const goods = orderElement('p', (claim.order.items ?? []).map((line) => line.name + ' × ' + line.quantity).join(', '), 'muted');
  goods.translate = false;
  item.append(order, orderElement('small', orderDate(claim.createdAt) + ' · ' + claimStateLabels[claim.status], 'muted'), goods);
  if (claim.status === 'open') item.append(orderElement('p', t('Ответьте до ') + orderDate(claim.respondBy)));
  item.append(...claimSummary(claim));
  if (claim.photos.length) item.append(claimPhotos(claim, '/v1/claims/'));
  if (claim.status === 'closed' || company.role !== 'owner') return item;

  const box = orderElement('details');
  box.open = claim.status === 'open';
  const form = orderElement('form');
  const field = orderElement('label', claim.status === 'open'
    ? t('Ответ покупателю (обязателен при отказе)') : t('Комментарий к возврату (необязательно)'));
  const text = orderElement('textarea');
  text.maxLength = 2000;
  field.append(text);
  const buttons = orderElement('div', '', 'actions');
  const accept = orderElement('button', t('Принять возврат'));
  accept.type = 'submit';
  accept.value = 'return';
  buttons.append(accept);
  if (claim.status === 'open') {
    const decline = orderElement('button', t('Отклонить претензию'), 'ghost');
    decline.type = 'submit';
    decline.value = 'decline';
    buttons.append(decline);
  }
  form.append(field, orderElement('p', t('Если вы примете возврат, он оформится в заказе. Отклонённую претензию покупатель может передать модератору; ' +
    'решение в пользу покупателя снижает репутацию.'), 'muted'), buttons);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const offer = event.submitter.value;
    void action(event.submitter, claimsStatus, async () => {
      if (offer === 'decline' && !text.value.trim()) throw new Error(t('Объясните покупателю, почему вы отклоняете претензию.'));
      await request(claimsPath(company, '/' + encodeURIComponent(claim.id) + '/response'), 'PUT',
        text.value.trim() ? { offer, text: text.value } : { offer });
      if (claimsCompany !== company) return;
      await loadClaims();
      status(claimsStatus, offer === 'return' ? t('Возврат оформлен. Отметьте получение товара и возврат денег в заказе.') : t('Ответ отправлен покупателю.'));
    });
  });
  box.append(orderElement('summary', claim.status === 'open' ? t('Ответить на претензию') : t('Принять возврат')), form);
  item.append(box);
  return item;
}

async function loadClaims(append = false) {
  const company = claimsCompany;
  if (!company) return;
  const revision = append ? claimsRevision : ++claimsRevision;
  const query = new URLSearchParams({ state: claimsState });
  if (append && claimsCursor) query.set('before', claimsCursor);
  const data = await request(claimsPath(company, '?' + query));
  if (claimsCompany !== company || claimsRevision !== revision) return;
  const list = byId('seller-claim-list');
  if (!append) list.replaceChildren();
  for (const claim of data.items) list.append(sellerClaimItem(company, claim));
  claimsCursor = data.nextCursor;
  byId('more-seller-claims').hidden = !data.nextCursor;
  byId('seller-claims-empty').hidden = list.childElementCount > 0;
  const active = byId('seller-claims').querySelector('[data-claim-state="active"]');
  active.textContent = t('Открытые') + (data.active ? ' · ' + data.active : '');
}

async function openCompanyClaims(company) {
  claimsCompany = company;
  claimsCursor = null;
  byId('seller-claims').hidden = false;
  byId('claims-company').textContent = company.legalName;
  status(claimsStatus);
  await loadClaims();
  byId('seller-claims').scrollIntoView({ block: 'nearest' });
}

for (const button of byId('seller-claims').querySelectorAll('[data-claim-state]')) {
  button.addEventListener('click', () => {
    claimsState = button.dataset.claimState;
    for (const other of byId('seller-claims').querySelectorAll('[data-claim-state]')) {
      other.setAttribute('aria-pressed', String(other === button));
    }
    claimsCursor = null;
    void action(button, claimsStatus, () => loadClaims());
  });
}
byId('refresh-claims').addEventListener('click', (event) => action(event.currentTarget, claimsStatus, () => loadClaims()));
byId('more-seller-claims').addEventListener('click', (event) => action(event.currentTarget, claimsStatus, () => loadClaims(true)));

async function loadClaimModeration() {
  const user = currentUser;
  const queue = claimQueue;
  const list = byId('claim-moderation-list');
  const { items } = await request('/v1/moderation/claims?' + new URLSearchParams({ state: queue }));
  if (currentUser !== user || !user || queue !== claimQueue) return;
  list.replaceChildren();
  if (!items.length) {
    list.textContent = queue === 'escalated' ? t('Претензий на рассмотрении нет.') : t('Нет решённых претензий без записи о возврате.');
  }
  for (const item of items) {
    const card = orderElement('form', '', 'review-card');
    const heading = orderElement('h3', (item.seller?.name ?? '') + ' · ' + claimReasonLabels[item.reason]);
    heading.translate = false;
    const goods = orderElement('p', (item.order?.items ?? []).map((line) => line.name + ' × ' + line.quantity).join(', '), 'muted');
    goods.translate = false;
    const facts = [t('Открыта ') + orderDate(item.createdAt)];
    if (item.order?.shippedAt) facts.push(t('отгружен ') + orderDate(item.order.shippedAt));
    if (item.order?.shipBy) facts.push(t('срок отправки ') + orderDate(item.order.shipBy));
    if (item.order?.trackingNumber) facts.push(t('трек ') + item.order.trackingNumber);
    card.append(heading, goods, orderElement('p', facts.join(' · '), 'muted'), ...claimSummary(item));
    if (item.photos.length) card.append(claimPhotos(item, '/v1/moderation/claims/'));
    if (queue === 'escalated') {
      const note = orderElement('label', t('Обоснование решения'));
      const reason = orderElement('textarea');
      reason.maxLength = 1000;
      note.append(reason);
      const buttons = orderElement('div', '', 'actions');
      for (const [decision, caption] of [['buyer', t('В пользу покупателя')], ['seller', t('В пользу продавца')]]) {
        const button = orderElement('button', caption, decision === 'seller' ? 'ghost' : '');
        button.type = 'submit';
        button.value = decision;
        buttons.append(button);
      }
      card.append(note, buttons);
      card.addEventListener('submit', (event) => {
        event.preventDefault();
        const decision = event.submitter.value;
        void action(event.submitter, claimModerationStatus, async () => {
          if (!reason.value.trim()) throw new Error(t('Укажите обоснование решения.'));
          await request('/v1/moderation/claims/' + encodeURIComponent(item.id), 'PATCH', { decision, reason: reason.value.trim() });
          await loadClaimModeration();
          status(claimModerationStatus, decision === 'buyer'
            ? t('Решение в пользу покупателя сохранено, возврат оформлен.') : t('Решение в пользу продавца сохранено.'));
        });
      });
    }
    list.append(card);
  }
}

for (const button of byId('claim-moderation').querySelectorAll('[data-claim-queue]')) {
  button.addEventListener('click', () => {
    claimQueue = button.dataset.claimQueue;
    for (const other of byId('claim-moderation').querySelectorAll('[data-claim-queue]')) {
      other.setAttribute('aria-pressed', String(other === button));
    }
    void action(button, claimModerationStatus, loadClaimModeration);
  });
}
byId('refresh-claim-moderation').addEventListener('click', (event) =>
  action(event.currentTarget, claimModerationStatus, loadClaimModeration));
document.addEventListener('smpl-session-change', (event) => {
  if (event.detail) return;
  claimsCompany = null;
  claimsRevision++;
  byId('seller-claims').hidden = true;
  byId('seller-claim-list').replaceChildren();
  byId('claim-moderation-list').replaceChildren();
  status(claimsStatus);
  status(claimModerationStatus);
});
