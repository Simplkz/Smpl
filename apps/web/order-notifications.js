'use strict';

(() => {
  const t = window.smplLocale.translate;
  const api = '/v1/notifications';
  const badges = document.querySelectorAll('[data-notification-count]');
  const feed = document.getElementById('notification-feed');
  const list = document.getElementById('notification-list');
  const status = document.getElementById('notification-status');
  const more = document.getElementById('notification-more');
  const statuses = {
    reserved: t('Зарезервирован'), confirmed: t('Подтверждён'), paid: t('Оплачен'),
    shipped: t('Отгружен'), completed: t('Завершён'), cancelled: t('Отменён'),
  };
  const subscriptionNotices = {
    subscription_ending: { title: t('Подписка скоро закончится'), deadlineLabel: t('Оплачено до') },
    subscription_grace: { title: t('Начался льготный период'), deadlineLabel: t('Продажи доступны до') },
    subscription_paused: { title: t('Продажи приостановлены'), deadlineLabel: t('Льготный период закончился') },
  };
  const returnNotices = {
    return_requested: t('Покупатель запросил возврат'),
    return_received: t('Продавец принял возвращённый товар'),
    return_refunded: t('Продавец подтвердил возврат денег'),
  };
  const questionNotices = {
    question_asked: t('Новый вопрос о товаре'),
    question_answered: t('Продавец ответил на ваш вопрос'),
  };
  const claimNotices = {
    claim_opened: t('Покупатель открыл претензию'),
    claim_escalated: t('Покупатель передал претензию модератору'),
    claim_due: t('Завтра истекает срок ответа на претензию'),
    claim_response: t('Продавец ответил на претензию'),
  };
  const dateFormat = window.smplLocale.dates('Asia/Oral');
  const { numberFormat: countFormat } = window.smplLocale;
  let countVersion = 0;
  let currentCount = null;
  let nextCursor = null;
  let loading = false;

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function showCount(value) {
    currentCount = value;
    for (const badge of badges) {
      badge.hidden = value === null;
      badge.textContent = value === null ? '' : countFormat.format(value);
      const link = badge.closest('[data-notification-link]');
      if (value === null) link.removeAttribute('aria-label');
      else link.setAttribute('aria-label', t('Уведомления, непрочитанных ') + countFormat.format(value));
    }
  }

  async function request(path, write = false) {
    const response = await fetch(api + path, {
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
      ...(write ? { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{}' } : {}),
    });
    if (!response.ok) {
      const error = new Error(t('Не удалось обновить уведомления.'));
      error.status = response.status;
      throw error;
    }
    return response.status === 204 ? null : response.json();
  }

  function showSignIn() {
    showCount(null);
    if (!feed) return;
    const signIn = element('a', t('Войти в Smpl'));
    signIn.href = '/?next=%2Fnotifications';
    list.replaceChildren();
    more.hidden = true;
    status.replaceChildren(t('Войдите, чтобы увидеть свои уведомления. '), signIn);
  }

  async function refreshCount() {
    const version = ++countVersion;
    try {
      const { unreadCount } = await request('/unread-count');
      if (version === countVersion) showCount(unreadCount);
    } catch (error) {
      if (error.status === 401 && version === countVersion) showSignIn();
    }
  }

  function renderNotification(item) {
    const entry = element('article', '', 'cart-group notification-entry');
    entry.dataset.unread = String(!item.readAt);
    const summary = element('div');
    const claim = item.claimId ? (claimNotices[item.kind] ?? (item.companyId ? t('Претензия закрыта') : t('По претензии принято решение'))) : null;
    const seller = item.kind === 'new_order' || item.kind === 'return_requested' || item.kind === 'ship_due';
    const subscription = subscriptionNotices[item.kind];
    const question = questionNotices[item.kind];
    const title = claim ?? question ?? subscription?.title ?? returnNotices[item.kind]
      ?? (item.kind === 'ship_due' ? t('Завтра истекает срок отправки заказа') : seller ? t('Новый заказ') : t('Статус заказа изменён'));
    const link = element('a', question ? item.product?.name ?? t('Товар')
      : subscription ? item.companyName ?? t('Подписка компании') : t('Заказ ') + item.orderId.slice(0, 8));
    if (claim) {
      link.href = item.companyId
        ? '/?' + new URLSearchParams({ company: item.companyId, claims: '1' })
        : '/orders/' + encodeURIComponent(item.orderId) + '#order-claim';
    } else if (question) {
      link.translate = false;
      link.href = item.kind === 'question_asked'
        ? '/?' + new URLSearchParams({ company: item.companyId, questions: '1' })
        : '/products/' + encodeURIComponent(item.product?.ref ?? '') + '#questions';
    } else if (subscription) {
      link.href = '/?' + new URLSearchParams({ company: item.companyId, subscription: '1' });
    } else if (seller) {
      link.href = '/?' + new URLSearchParams({ company: item.companyId, order: item.orderId });
    } else {
      link.href = '/orders/' + encodeURIComponent(item.orderId);
    }
    const time = element('time', dateFormat.format(new Date(item.createdAt)));
    time.dateTime = item.createdAt;
    const info = element('p');
    info.append(link);
    if (subscription) {
      const deadline = element('time', dateFormat.format(new Date(item.subscriptionDeadline)));
      deadline.dateTime = item.subscriptionDeadline;
      info.append(' · ' + subscription.deadlineLabel + ' ', deadline);
    } else if (!seller && !claim && statuses[item.orderStatus]) {
      info.append(' · ' + statuses[item.orderStatus]);
    }
    summary.append(element('h2', title), info, time);
    const actions = element('div', '', 'notification-entry-actions');
    const readState = element('span', item.readAt ? t('Прочитано') : t('Непрочитано'), 'notification-state');
    readState.setAttribute('role', 'status');
    actions.append(readState);
    if (!item.readAt) {
      const button = element('button', t('Отметить прочитанным'), 'secondary');
      button.type = 'button';
      button.addEventListener('click', async () => {
        button.disabled = true;
        try {
          await request('/' + encodeURIComponent(item.id) + '/read', true);
          entry.dataset.unread = 'false';
          readState.textContent = t('Прочитано');
          button.remove();
          if (currentCount !== null) showCount(Math.max(0, currentCount - 1));
          void refreshCount();
        } catch (error) {
          if (error.status === 401) showSignIn();
          else readState.textContent = t('Не удалось отметить уведомление. Попробуйте ещё раз.');
        } finally {
          button.disabled = false;
        }
      });
      actions.append(button);
    }
    entry.append(summary, actions);
    return entry;
  }

  async function loadFeed(append = false) {
    if (loading || (append && !nextCursor)) return;
    loading = true;
    more.disabled = true;
    const version = ++countVersion;
    try {
      const query = append ? '?' + new URLSearchParams({ before: nextCursor }) : '';
      const { items, unreadCount, nextCursor: after } = await request(query);
      const entries = items.map(renderNotification);
      if (append) list.append(...entries);
      else list.replaceChildren(...entries);
      if (version === countVersion) showCount(unreadCount);
      nextCursor = after;
      more.hidden = !nextCursor;
      status.textContent = list.childElementCount ? '' : t('Уведомлений пока нет.');
    } catch (error) {
      if (error.status === 401) showSignIn();
      else status.textContent = t('Не удалось загрузить уведомления. Обновите страницу и попробуйте снова.');
    } finally {
      loading = false;
      more.disabled = false;
    }
  }

  document.addEventListener('smpl-session-change', (event) => {
    if (event.detail) void refreshCount();
    else {
      countVersion++;
      showSignIn();
    }
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) {
      if (feed) void loadFeed();
      else void refreshCount();
    }
  });
  window.addEventListener('focus', () => {
    if (feed) void loadFeed();
    else void refreshCount();
  });

  if (feed) {
    more.addEventListener('click', () => void loadFeed(true));
    void loadFeed();
  } else {
    void refreshCount();
  }
})();
