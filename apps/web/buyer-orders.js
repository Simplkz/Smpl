'use strict';

(() => {
  const t = window.smplLocale.translate;
  const content = document.getElementById('buyer-orders-content');
  const notice = document.getElementById('buyer-orders-status');
  const statuses = {
    reserved: t('Зарезервирован'), confirmed: t('Подтверждён'), paid: t('Оплачен'),
    shipped: t('Отгружен'), completed: t('Завершён'), cancelled: t('Отменён'),
  };
  const dateTime = window.smplLocale.dates('Asia/Oral');
  const { money, documentUrl } = window.smplLocale;
  const params = new URLSearchParams(location.search);

  function node(tag, text, className) {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    if (className) element.className = className;
    return element;
  }

  function link(text, href, className) {
    const result = node('a', text, className);
    result.href = href;
    return result;
  }

  function listUrl(query) {
    return '/orders' + (query.size ? '?' + query : '');
  }

  function formatDate(date) {
    return dateTime.format(new Date(date));
  }

  function listParams() {
    const query = new URLSearchParams();
    for (const field of ['status', 'from', 'to', 'before']) {
      const value = params.get(field);
      if (value) query.set(field, value);
    }
    return query;
  }

  async function get(path) {
    const response = await fetch('/v1/buyer/orders' + path, {
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const error = new Error(t(data?.message) || t('Не удалось загрузить заказы.'));
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function invoiceLink(order) {
    return link(t('Скачать счёт ') + order.invoiceNumber + ' (PDF)',
      documentUrl('/v1/buyer/orders/' + encodeURIComponent(order.id) + '/invoice'));
  }

  function waybillLink(order) {
    return link(t('Скачать накладную ') + order.waybillNumber + ' (PDF)',
      documentUrl('/v1/buyer/orders/' + encodeURIComponent(order.id) + '/waybill'));
  }

  function renderOrderList(data, query) {
    const filter = node('form', '', 'filters buyer-order-filters');
    filter.action = '/orders';
    filter.method = 'get';
    filter.setAttribute('aria-label', t('Фильтры заказов'));
    const label = node('label', t('Статус'));
    const select = node('select');
    select.name = 'status';
    for (const [value, title] of [['', t('Все заказы')], ...Object.entries(statuses)]) {
      const option = node('option', title);
      option.value = value;
      option.selected = value === (query.get('status') || '');
      select.append(option);
    }
    const apply = node('button', t('Применить'));
    apply.type = 'submit';
    label.append(select);
    filter.append(label);
    for (const [name, caption] of [['from', t('Дата с')], ['to', t('Дата по')]]) {
      const dateLabel = node('label', caption);
      const input = node('input');
      input.type = 'date';
      input.name = name;
      input.value = query.get(name) || '';
      dateLabel.append(input);
      filter.append(dateLabel);
    }
    filter.append(apply);
    content.replaceChildren(filter);

    if (!data.items.length) {
      const filtered = query.has('status') || query.has('from') || query.has('to');
      content.append(node('p', filtered ? t('Заказов с такими фильтрами пока нет.') : t('Заказов на этой странице пока нет.')));
    }
    for (const order of data.items) {
      const card = node('article', '', 'cart-group buyer-order-card');
      const heading = node('h2', order.seller.name);
      const href = '/orders/' + encodeURIComponent(order.id) + (query.size ? '?' + query : '');
      const header = node('div', '', 'buyer-order-card-header');
      const state = node('span', statuses[order.status], 'buyer-order-state');
      state.dataset.status = order.status;
      header.append(heading, state);
      const time = node('time', formatDate(order.createdAt));
      time.dateTime = order.createdAt;
      const meta = node('p', t('Заказ ') + order.id.slice(0, 8) + ' · ', 'buyer-order-meta');
      meta.append(time);
      const footer = node('div', '', 'buyer-order-card-footer');
      footer.append(node('strong', money(order.totalMinor), 'buyer-order-total'),
        link(t('Детали заказа ') + order.id.slice(0, 8), href, 'secondary buyer-order-detail-link'));
      card.append(header, meta, footer);
      const documents = node('div', '', 'buyer-order-links');
      if (order.invoiceNumber) documents.append(invoiceLink(order));
      if (order.waybillNumber) documents.append(waybillLink(order));
      if (documents.childElementCount) card.append(documents);
      content.append(card);
    }

    if (query.has('before') || data.nextCursor) {
      const pages = node('nav', '', 'pages');
      pages.setAttribute('aria-label', t('Страницы заказов'));
      if (query.has('before')) {
        const first = new URLSearchParams(query);
        first.delete('before');
        pages.append(link(t('Первая страница'), listUrl(first)));
      }
      if (data.nextCursor) {
        const next = new URLSearchParams(query);
        next.set('before', data.nextCursor);
        pages.append(link(t('Следующая страница'), listUrl(next)));
      }
      content.append(pages);
    }
  }

  function renderOrderDetail(order) {
    const details = node('section', '', 'cart-group');
    details.append(node('h2', t('Заказ ') + order.id, 'buyer-order-title'));
    details.append(link(order.seller.name, '/stores/' + encodeURIComponent(order.seller.slug)));
    const heading = node('h3', t('Этапы заказа'));
    heading.id = 'order-progress-title';
    const timeline = node('ol', '', 'order-progress');
    timeline.setAttribute('aria-labelledby', heading.id);
    const reached = new Set(order.history.map((event) => event.to));
    const upcoming = order.status === 'cancelled' ? [] : Object.keys(statuses)
      .filter((stage) => stage !== 'cancelled' && !reached.has(stage));
    for (const { to, at } of [...order.history, ...upcoming.map((to) => ({ to, at: null }))]) {
      const step = node('li');
      const current = to === order.status;
      step.dataset.phase = current ? 'current' : at ? 'done' : 'upcoming';
      if (current) step.setAttribute('aria-current', 'step');
      step.append(node('strong', statuses[to]));
      if (at) {
        const time = node('time', formatDate(at));
        time.dateTime = at;
        step.append(time);
      }
      timeline.append(step);
    }
    details.append(heading, timeline);
    if (order.delivery) {
      const shipment = node('dl', '', 'order-delivery');
      shipment.append(node('dt', t('Способ доставки')), node('dd', order.delivery.method));
      if (order.delivery.trackingNumber) {
        const tracking = node('dd');
        const copy = node('button', t('Скопировать трек-номер'), 'secondary');
        copy.type = 'button';
        const feedback = node('div', '', 'buyer-order-meta');
        feedback.setAttribute('role', 'status');
        copy.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(order.delivery.trackingNumber);
            feedback.textContent = t('Трек-номер скопирован.');
          } catch {
            feedback.textContent = t('Не удалось скопировать. Выделите трек-номер вручную.');
          }
        });
        tracking.append(node('div', order.delivery.trackingNumber, 'tracking-number'), copy, feedback);
        shipment.append(node('dt', t('Трек-номер')), tracking);
      }
      details.append(shipment);
    }
    function orderAction(label, path, success, className) {
      const action = node('button', label, className);
      action.type = 'button';
      action.addEventListener('click', async () => {
        action.disabled = true;
        notice.textContent = t('Сохраняем изменения…');
        try {
          const response = await fetch(path, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
            signal: AbortSignal.timeout(10000),
          });
          if (!response.ok) {
            const error = await response.json().catch(() => null);
            throw new Error(t(error?.message) || t('Не удалось сохранить изменения.'));
          }
          renderOrderDetail(await get('/' + encodeURIComponent(order.id)));
          notice.textContent = success;
          notice.tabIndex = -1;
          notice.focus();
        } catch (error) {
          notice.textContent = error.message;
          action.disabled = false;
        }
      });
      details.append(action);
    }
    if (order.returnInfo) {
      const result = order.returnInfo;
      const events = node('ol');
      events.append(node('li', formatDate(result.requestedAt) + t(' · Запрошен возврат заказа')));
      if (result.receivedAt) events.append(node('li', formatDate(result.receivedAt) + t(' · Продавец получил товар')));
      if (result.refundedAt) {
        events.append(node('li', formatDate(result.refundedAt) + t(' · Возврат денег подтверждён: ') + money(result.refundAmountMinor)));
      }
      details.append(node('h3', t('История возврата')), events);
    } else {
      if (order.status === 'shipped') {
        orderAction(t('Подтвердить получение'), '/v1/cart/checkouts/' + encodeURIComponent(order.checkoutId) +
          '/orders/' + encodeURIComponent(order.id) + '/receipt', t('Получение подтверждено.'), 'primary order-receipt-action');
      }
      if (['paid', 'shipped', 'completed'].includes(order.status)) {
        orderAction(t('Запросить возврат заказа'), '/v1/buyer/orders/' + encodeURIComponent(order.id) + '/return',
          t('Запрос на возврат отправлен.'), 'secondary order-receipt-action');
      }
    }
    const items = node('ul');
    for (const item of order.items) {
      items.append(node('li', [item.name, item.sku, item.quantity + ' × ' + money(item.priceMinor)].join(' · ')));
    }
    details.append(node('h3', t('Товары')), items, node('p', t('Сумма заказа: ') + money(order.totalMinor), 'cart-total'));
    const links = node('div', '', 'buyer-order-links');
    if (order.invoiceNumber) links.append(invoiceLink(order));
    if (order.waybillNumber) links.append(waybillLink(order));
    if (links.childElementCount) details.append(links);
    content.replaceChildren(link(t('К моим заказам'), listUrl(listParams())), details);
  }

  async function start() {
    try {
      const id = location.pathname.split('/')[2];
      if (id) {
        renderOrderDetail(await get('/' + encodeURIComponent(id)));
      } else {
        const query = listParams();
        renderOrderList(await get(query.size ? '?' + query : ''), query);
      }
      notice.textContent = '';
    } catch (error) {
      if (error.status === 401) {
        const next = encodeURIComponent(location.pathname + location.search);
        notice.replaceChildren(document.createTextNode(t('Войдите, чтобы открыть свои заказы. ')),
          link(t('Войти в Smpl'), '/?next=' + next));
      } else {
        notice.textContent = error.message || t('Не удалось загрузить заказы.');
        content.replaceChildren(link(t('К моим заказам'), '/orders'));
      }
    }
  }

  void start();
})();
