'use strict';

// Buyer protection on the buyer's order page: open a claim, follow the seller's answer, escalate it
// to a moderator, attach photos and see the outcome.
(() => {
  const t = window.smplLocale.translate;
  const dateTime = window.smplLocale.dates('Asia/Oral');
  const reasons = {
    not_received: t('Заказ не получен'), not_as_described: t('Товар не соответствует описанию'),
    damaged: t('Товар повреждён'), incomplete: t('Заказ неполный'),
  };
  const states = {
    open: t('Ждёт ответа продавца'), responded: t('Продавец отклонил претензию'),
    escalated: t('На рассмотрении у модератора'), closed: t('Претензия закрыта'),
  };
  const outcomes = {
    withdrawn: t('Вы отозвали претензию.'),
    seller_accepted: t('Продавец принял возврат.'),
    buyer_favour: t('Модератор решил спор в вашу пользу.'),
    seller_favour: t('Модератор решил спор в пользу продавца.'),
  };
  const remedies = {
    requested: t('Возврат оформлен, продавец должен вернуть деньги.'),
    received: t('Продавец получил товар и должен вернуть деньги.'),
    refunded: t('Продавец подтвердил возврат денег.'),
  };

  function node(tag, text, className) {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    if (className) element.className = className;
    return element;
  }

  function time(value) {
    const element = node('time', dateTime.format(new Date(value)));
    element.dateTime = value;
    return element;
  }

  async function call(path, options = {}) {
    const response = await fetch(path, { cache: 'no-store', signal: AbortSignal.timeout(15000), ...options });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(t(data?.message) || t('Не удалось сохранить изменения.'));
    return data;
  }

  const json = (body) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });

  function explanation() {
    return node('p', t('Smpl не хранит деньги за заказ: оплата идёт напрямую продавцу. Если претензию решат в вашу пользу, продавец ' +
      'оформляет возврат денег, модератор проверяет, что возврат записан, а решение снижает репутацию продавца.'), 'buyer-order-meta');
  }

  function openForm(order, available, status, refresh) {
    const form = node('form', '', 'claim-form');
    const reasonLabel = node('label', t('Что случилось'));
    const reason = node('select');
    reason.name = 'reason';
    reason.required = true;
    for (const value of available.reasons) {
      const option = node('option', reasons[value]);
      option.value = value;
      reason.append(option);
    }
    reasonLabel.append(reason);
    const textLabel = node('label', t('Опишите проблему'));
    const text = node('textarea');
    text.name = 'text';
    text.required = true;
    text.minLength = 10;
    text.maxLength = 2000;
    text.rows = 4;
    textLabel.append(text);
    const hint = node('p', t('Не указывайте телефоны и ссылки. Фотографии можно добавить после отправки.'), 'buyer-order-meta');
    const submit = node('button', t('Открыть претензию'), 'primary');
    submit.type = 'submit';
    form.append(reasonLabel, textLabel, hint, submit);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      submit.disabled = true;
      status.textContent = t('Отправляем претензию…');
      try {
        await call('/v1/buyer/orders/' + encodeURIComponent(order.id) + '/claim', json({ reason: reason.value, text: text.value }));
        await refresh(t('Претензия отправлена продавцу.'));
      } catch (error) {
        status.textContent = error.message;
        submit.disabled = false;
      }
    });
    return form;
  }

  function photoList(claim) {
    const list = node('ul', '', 'claim-photos');
    for (const id of claim.photos) {
      const item = node('li');
      const image = node('img');
      image.src = '/v1/claims/' + encodeURIComponent(claim.id) + '/photos/' + encodeURIComponent(id);
      image.alt = t('Фото к претензии');
      image.loading = 'lazy';
      image.width = 120;
      image.height = 120;
      item.append(image);
      list.append(item);
    }
    return list;
  }

  function photoForm(order, status, refresh) {
    const form = node('form', '', 'claim-photo-form');
    const label = node('label', t('Добавить фото (JPEG, PNG или WebP, до 5 МБ)'));
    const input = node('input');
    input.type = 'file';
    input.name = 'photo';
    input.accept = 'image/jpeg,image/png,image/webp';
    input.required = true;
    label.append(input);
    const submit = node('button', t('Загрузить фото'), 'secondary');
    submit.type = 'submit';
    form.append(label, submit);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!input.files?.length) return;
      submit.disabled = true;
      status.textContent = t('Загружаем фото…');
      const body = new FormData();
      body.append('photo', input.files[0]);
      try {
        await call('/v1/buyer/orders/' + encodeURIComponent(order.id) + '/claim/photos', { method: 'POST', body });
        await refresh(t('Фото добавлено.'));
      } catch (error) {
        status.textContent = error.message;
        submit.disabled = false;
      }
    });
    return form;
  }

  function claimView(order, claim, status, refresh) {
    const box = node('div', '', 'claim-card');
    const heading = node('p');
    heading.append(node('strong', reasons[claim.reason]), ' · ', states[claim.status], ' · ', t('открыта '), time(claim.createdAt));
    box.append(heading, node('p', claim.text, 'claim-text'));
    if (claim.status === 'open') {
      const due = node('p', '', 'buyer-order-meta');
      due.append(t('Продавец должен ответить до '), time(claim.respondBy));
      box.append(due);
    }
    if (claim.response) {
      const response = node('div', '', 'claim-response');
      response.append(node('strong', claim.response.offer === 'return' ? t('Продавец принял возврат') : t('Ответ продавца')));
      if (claim.response.text) response.append(node('p', claim.response.text));
      response.append(time(claim.response.at));
      box.append(response);
    }
    if (claim.escalation) {
      const escalation = node('p', '', 'buyer-order-meta');
      escalation.append(t('Передано модератору '), time(claim.escalation.at));
      if (claim.escalation.note) escalation.append(' · ' + claim.escalation.note);
      box.append(escalation);
    }
    if (claim.outcome) box.append(node('p', outcomes[claim.outcome], 'claim-outcome'));
    if (claim.decision) box.append(node('p', t('Обоснование модератора: ') + claim.decision.reason));
    if (claim.remedy && ['seller_accepted', 'buyer_favour'].includes(claim.outcome)) {
      box.append(node('p', claim.remedy.goodsLost
        ? (claim.remedy.status === 'refunded' ? remedies.refunded : t('Возвращать товар не нужно, продавец должен вернуть деньги.'))
        : remedies[claim.remedy.status]));
    }
    if (claim.photos.length) box.append(photoList(claim));
    if (claim.status !== 'closed') {
      if (claim.photos.length < 3) box.append(photoForm(order, status, refresh));
      const actions = node('div', '', 'claim-actions');
      if (claim.canEscalate) {
        const note = node('textarea');
        note.maxLength = 1000;
        note.rows = 2;
        const noteLabel = node('label', t('Комментарий для модератора (необязательно)'));
        noteLabel.append(note);
        const escalate = node('button', t('Передать модератору'), 'primary');
        escalate.type = 'button';
        escalate.addEventListener('click', async () => {
          escalate.disabled = true;
          try {
            await call('/v1/buyer/orders/' + encodeURIComponent(order.id) + '/claim/escalate',
              json(note.value.trim() ? { note: note.value } : {}));
            await refresh(t('Претензия передана модератору.'));
          } catch (error) {
            status.textContent = error.message;
            escalate.disabled = false;
          }
        });
        actions.append(noteLabel, escalate);
      }
      const withdraw = node('button', t('Отозвать претензию'), 'secondary');
      withdraw.type = 'button';
      withdraw.addEventListener('click', async () => {
        if (!confirm(t('Отозвать претензию? Открыть её заново по этому заказу будет нельзя.'))) return;
        withdraw.disabled = true;
        try {
          await call('/v1/buyer/orders/' + encodeURIComponent(order.id) + '/claim/withdraw', json());
          await refresh(t('Претензия отозвана.'));
        } catch (error) {
          status.textContent = error.message;
          withdraw.disabled = false;
        }
      });
      actions.append(withdraw);
      box.append(actions);
    }
    return box;
  }

  async function render(order, container) {
    const section = node('section', '', 'order-claim');
    section.id = 'order-claim';
    section.setAttribute('aria-labelledby', 'order-claim-title');
    const title = node('h3', t('Защита покупателя'));
    title.id = 'order-claim-title';
    const status = node('p', '', 'buyer-order-meta');
    status.setAttribute('role', 'status');
    section.append(title);
    container.append(section);

    async function refresh(message) {
      const data = await call('/v1/buyer/orders/' + encodeURIComponent(order.id) + '/claim');
      const body = [];
      if (data.claim) body.push(claimView(order, data.claim, status, refresh));
      else if (data.available) {
        const when = node('p');
        if (data.available.until) when.append(t('Открыть претензию можно до '), time(data.available.until), '.');
        else when.append(t('Продавец не отправил заказ в срок. Вы можете открыть претензию «Заказ не получен».'));
        body.push(when, openForm(order, data.available, status, refresh));
      } else {
        section.remove();
        return;
      }
      section.replaceChildren(title, explanation(), ...body, status);
      status.textContent = message ?? '';
    }

    try {
      await refresh();
      if (location.hash === '#order-claim') section.scrollIntoView();
    } catch (error) {
      section.replaceChildren(title, node('p', error.message));
    }
  }

  window.smplOrderClaims = { render };
})();
