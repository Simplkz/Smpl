'use strict';
const t = window.smplLocale.translate;

const cartRoot = document.getElementById('buyer-cart');
const cartStatus = document.getElementById('buyer-cart-status');
const cartContent = document.getElementById('buyer-cart-content');
const { money } = window.smplLocale;
const pendingCheckoutKey = 'smpl.checkout';
let checkoutInProgress = false;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function loginLink() {
  const link = element('a', t('Войти в Smpl'));
  link.href = '/?next=' + encodeURIComponent(location.pathname + location.search);
  return link;
}

async function cartRequest(path, method = 'GET', body, requestHeaders = {}) {
  const response = await fetch('/v1/cart' + path, {
    method,
    signal: AbortSignal.timeout(10000),
    headers: body === undefined ? requestHeaders : { ...requestHeaders, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 204) return;
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(t(result?.message) || t('Не удалось обновить корзину.'));
    error.status = response.status;
    throw error;
  }
  return result;
}

function displayError(status, error) {
  if (error.status === 401) {
    status.replaceChildren(document.createTextNode(t('Для корзины войдите в аккаунт. ')), loginLink());
  } else {
    status.textContent = error.message || t('Не удалось обновить корзину.');
  }
}

for (const button of document.querySelectorAll('[data-cart-add]')) {
  button.addEventListener('click', async () => {
    const status = button.nextElementSibling;
    button.disabled = true;
    status.textContent = '';
    try {
      await cartRequest('/items', 'POST', { productRef: button.dataset.cartAdd, quantity: 1 });
      const link = element('a', t('Перейти в корзину'));
      link.href = '/cart';
      status.replaceChildren(t('Добавлено. '), link);
    } catch (error) {
      displayError(status, error);
    } finally {
      button.disabled = false;
    }
  });
}

function pendingCheckout() {
  try {
    const value = JSON.parse(sessionStorage.getItem(pendingCheckoutKey));
    return value?.key && Array.isArray(value?.items) ? value : null;
  } catch {
    return null;
  }
}

function storeCheckout(value) {
  try {
    if (value) sessionStorage.setItem(pendingCheckoutKey, JSON.stringify(value));
    else sessionStorage.removeItem(pendingCheckoutKey);
  } catch {
    // The active checkout still holds its key if browser storage is unavailable.
  }
}

let currentCheckout = null;

function addCheckoutButton(container, label, start) {
  const button = element('button', label, 'primary');
  button.type = 'button';
  button.addEventListener('click', () => start(button));
  container.append(button);
}

async function loadCart() {
  const cart = await cartRequest('');
  cartContent.replaceChildren();
  const retry = currentCheckout ?? pendingCheckout();
  if (retry) addCheckoutButton(cartContent, t('Повторить оформление'), (button) => submitCheckout(button, retry));
  if (!cart.groups.length) {
    const browse = element('a', t('Перейти в каталог'));
    browse.href = '/catalog';
    cartContent.append(element('p', t('В корзине пока нет товаров.')), browse);
    return;
  }
  for (const group of cart.groups) {
    const section = element('section', '', 'cart-group');
    const title = element('h2');
    const seller = element('a', group.seller.name);
    seller.href = '/stores/' + encodeURIComponent(group.seller.slug);
    title.append(seller);
    section.append(title);
    for (const item of group.items) section.append(cartRow(item));
    section.append(element('p', t('Сумма продавца: ') + money(group.subtotalMinor), 'cart-total'));
    cartContent.append(section);
  }
  const summary = element('section', '', 'cart-summary');
  summary.setAttribute('aria-label', t('Итог корзины'));
  summary.append(element('p', t('Итого: ') + money(cart.totalMinor), 'cart-total'));
  if (cart.blockedItems) {
    summary.append(element('p', t('Обновите количество или удалите недоступные позиции, чтобы оформить заказ.')));
  } else if (!retry) {
    const items = cart.groups.flatMap((group) => group.items.map(({ id, quantity, priceMinor }) => ({ id, quantity, priceMinor })));
    addCheckoutButton(summary, t('Оформить заказ'), (button) =>
      submitCheckout(button, currentCheckout ?? { key: crypto.randomUUID(), items }));
  }
  cartContent.append(summary);
}

async function submitCheckout(button, attempt) {
  if (checkoutInProgress) return;
  checkoutInProgress = true;
  button.disabled = true;
  currentCheckout = attempt;
  storeCheckout(attempt);
  cartStatus.textContent = t('Проверяем цены и резервируем товары…');
  try {
    const receipt = await cartRequest('/checkout', 'POST', { items: attempt.items }, { 'Idempotency-Key': attempt.key });
    currentCheckout = null;
    storeCheckout(null);
    history.replaceState(null, '', '/cart?checkout=' + encodeURIComponent(receipt.id));
    renderReceipt(receipt);
    cartStatus.tabIndex = -1;
    cartStatus.focus();
  } catch (error) {
    if (error.status === 409) {
      currentCheckout = null;
      storeCheckout(null);
      await loadCart().catch(() => undefined);
      displayError(cartStatus, error);
    } else {
      button.textContent = t('Повторить оформление');
      displayError(cartStatus, error);
    }
  } finally {
    checkoutInProgress = false;
    button.disabled = false;
  }
}

function renderReceipt(receipt, notice = t('Заказы оформлены.')) {
  cartContent.replaceChildren();
  cartStatus.textContent = notice;
  const statusLabels = {
    reserved: t('Зарезервирован'), confirmed: t('Подтверждён'), paid: t('Оплачен'), shipped: t('Отгружен'),
    completed: t('Завершён'), cancelled: t('Отменён'),
  };
  const returnLabels = { requested: t('Запрошен возврат'), received: t('Возврат принят'), refunded: t('Деньги возвращены') };
  for (const order of receipt.orders) {
    const section = element('section', '', 'cart-group');
    const status = order.returnInfo ? returnLabels[order.returnInfo.status] : statusLabels[order.status];
    section.append(element('h2', order.seller.name), element('p', t('Заказ ') + order.id + ' · ' + status));
    const lines = element('ul');
    for (const item of order.items) {
      lines.append(element('li', item.name + ' · ' + item.quantity + ' × ' + money(item.priceMinor)));
    }
    section.append(lines, element('p', t('Сумма заказа: ') + money(order.totalMinor), 'cart-total'));
    const details = element('a', t('Детали заказа ') + order.id.slice(0, 8), 'secondary buyer-order-detail-link');
    details.href = '/orders/' + encodeURIComponent(order.id);
    const orderLinks = element('div', '', 'buyer-order-links');
    orderLinks.append(details);
    if (order.invoiceNumber) {
      const invoice = element('a', t('Скачать PDF-счёт ') + order.invoiceNumber);
      invoice.href = window.smplLocale.documentUrl('/v1/buyer/orders/' + encodeURIComponent(order.id) + '/invoice');
      orderLinks.append(invoice);
    }
    section.append(orderLinks);
    if (order.status === 'shipped' && !order.returnInfo) {
      const controls = element('div', '', 'cart-controls');
      const confirm = element('button', t('Подтвердить получение'), 'primary');
      confirm.type = 'button';
      confirm.dataset.confirmReceipt = '';
      confirm.addEventListener('click', () => void confirmReceipt(receipt.id, order.id));
      controls.append(confirm);
      section.append(controls);
    }
    cartContent.append(section);
  }
  const link = element('a', t('Перейти в каталог'));
  link.href = '/catalog';
  const orders = element('a', t('Мои заказы'));
  orders.href = '/orders';
  const links = element('div', '', 'buyer-order-links');
  links.append(link, orders);
  cartContent.append(element('p', t('Итого: ') + money(receipt.totalMinor), 'cart-total'), links);
}

async function confirmReceipt(checkoutId, orderId) {
  if (!window.confirm(t('Подтверждаете получение товаров по этому заказу?'))) return;
  const controls = cartContent.querySelectorAll('[data-confirm-receipt]');
  for (const button of controls) button.disabled = true;
  cartStatus.textContent = '';
  try {
    const result = await cartRequest(
      '/checkouts/' + encodeURIComponent(checkoutId) + '/orders/' + encodeURIComponent(orderId) + '/receipt', 'POST', {},
    );
    renderReceipt(result, t('Получение подтверждено.'));
  } catch (error) {
    displayError(cartStatus, error);
  } finally {
    for (const button of controls) button.disabled = false;
  }
}

function cartRow(item) {
  const article = element('article', '', 'cart-row');
  article.append(element('strong', item.name), element('small', item.sku));
  if (item.priceMinor !== null) article.append(element('p', t('Цена за единицу: ') + money(item.priceMinor)));
  if (item.priceChanged) article.append(element('small', t('Цена изменилась. При добавлении: ') + money(item.addedPriceMinor)));
  if (item.status === 'unavailable') article.append(element('p', t('Товар больше недоступен.')));
  if (item.status === 'insufficient_stock') article.append(element('p', t('Выбранного количества больше нет в наличии.')));
  if (item.lineTotalMinor !== null) article.append(element('p', t('Сумма: ') + money(item.lineTotalMinor)));

  const controls = element('form', '', 'cart-controls');
  const changeable = item.status !== 'unavailable';
  const input = element('input');
  if (changeable) {
    const label = element('label', t('Количество'));
    input.type = 'number';
    input.min = '1';
    input.max = '999';
    input.step = '1';
    input.required = true;
    input.value = item.quantity;
    label.append(input);
    const save = element('button', t('Сохранить'), 'primary');
    save.type = 'submit';
    controls.append(label, save);
  } else {
    article.append(element('small', t('Количество: ') + String(item.quantity)));
  }
  const remove = element('button', t('Удалить'), 'secondary');
  remove.type = 'button';
  controls.append(remove);
  article.append(controls);

  const change = async (method, body) => {
    for (const control of controls.elements) control.disabled = true;
    cartStatus.textContent = '';
    try {
      await cartRequest('/items/' + encodeURIComponent(item.id), method, body);
      await loadCart();
      cartStatus.textContent = method === 'DELETE' ? t('Позиция удалена.') : t('Корзина обновлена.');
    } catch (error) {
      displayError(cartStatus, error);
    } finally {
      for (const control of controls.elements) control.disabled = false;
    }
  };
  controls.addEventListener('submit', (event) => {
    event.preventDefault();
    if (changeable && controls.reportValidity()) void change('PATCH', { quantity: input.valueAsNumber });
  });
  remove.addEventListener('click', () => void change('DELETE'));
  return article;
}

if (cartRoot) {
  const checkout = new URLSearchParams(location.search).get('checkout');
  const initial = checkout
    ? cartRequest('/checkouts/' + encodeURIComponent(checkout)).then(renderReceipt)
    : loadCart().then(() => { cartStatus.textContent = ''; });
  initial.catch((error) => displayError(cartStatus, error));
}
