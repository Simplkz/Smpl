'use strict';

const cartRoot = document.getElementById('buyer-cart');
const cartStatus = document.getElementById('buyer-cart-status');
const cartContent = document.getElementById('buyer-cart-content');
const numberFormat = new Intl.NumberFormat('ru-KZ');

function money(minor) {
  const amount = BigInt(minor);
  return numberFormat.format(amount / 100n) + ',' + String(amount % 100n).padStart(2, '0') + ' ₸';
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function loginLink() {
  const link = element('a', 'Войти в Smpl');
  link.href = '/?next=' + encodeURIComponent(location.pathname + location.search);
  return link;
}

async function cartRequest(path, method = 'GET', body) {
  const response = await fetch('/v1/cart' + path, {
    method,
    signal: AbortSignal.timeout(10000),
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  if (response.status === 204) return;
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(result?.message || 'Не удалось обновить корзину.');
    error.status = response.status;
    throw error;
  }
  return result;
}

function displayError(status, error) {
  if (error.status === 401) {
    status.replaceChildren(document.createTextNode('Для корзины войдите в аккаунт. '), loginLink());
  } else {
    status.textContent = error.message || 'Не удалось обновить корзину.';
  }
}

for (const button of document.querySelectorAll('[data-cart-add]')) {
  button.addEventListener('click', async () => {
    const status = button.nextElementSibling;
    button.disabled = true;
    status.textContent = '';
    try {
      await cartRequest('/items', 'POST', { productRef: button.dataset.cartAdd, quantity: 1 });
      status.textContent = 'Добавлено в корзину.';
    } catch (error) {
      displayError(status, error);
    } finally {
      button.disabled = false;
    }
  });
}

async function loadCart() {
  const cart = await cartRequest('');
  cartContent.replaceChildren();
  if (!cart.groups.length) {
    const browse = element('a', 'Перейти в каталог');
    browse.href = '/catalog';
    cartContent.append(element('p', 'В корзине пока нет товаров.'), browse);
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
    section.append(element('p', 'Сумма продавца: ' + money(group.subtotalMinor), 'cart-total'));
    cartContent.append(section);
  }
  cartContent.append(element('p', 'Итого: ' + money(cart.totalMinor), 'cart-total'));
  if (cart.blockedItems) cartContent.append(element('p', 'Позиции с недоступным количеством или статусом не включены в сумму.'));
}

function cartRow(item) {
  const article = element('article', '', 'cart-row');
  article.append(element('strong', item.name), element('small', item.sku));
  if (item.priceMinor !== null) article.append(element('p', 'Цена за единицу: ' + money(item.priceMinor)));
  if (item.priceChanged) article.append(element('small', 'Цена изменилась. При добавлении: ' + money(item.addedPriceMinor)));
  if (item.status === 'unavailable') article.append(element('p', 'Товар больше недоступен.'));
  if (item.status === 'insufficient_stock') article.append(element('p', 'Выбранного количества больше нет в наличии.'));
  if (item.lineTotalMinor !== null) article.append(element('p', 'Сумма: ' + money(item.lineTotalMinor)));

  const controls = element('form', '', 'cart-controls');
  const changeable = item.status !== 'unavailable';
  const input = element('input');
  if (changeable) {
    const label = element('label', 'Количество');
    input.type = 'number';
    input.min = '1';
    input.max = '999';
    input.step = '1';
    input.required = true;
    input.value = item.quantity;
    label.append(input);
    const save = element('button', 'Сохранить', 'primary');
    save.type = 'submit';
    controls.append(label, save);
  } else {
    article.append(element('small', 'Количество: ' + String(item.quantity)));
  }
  const remove = element('button', 'Удалить', 'secondary');
  remove.type = 'button';
  controls.append(remove);
  article.append(controls);

  const change = async (method, body) => {
    for (const control of controls.elements) control.disabled = true;
    cartStatus.textContent = '';
    try {
      await cartRequest('/items/' + encodeURIComponent(item.id), method, body);
      await loadCart();
      cartStatus.textContent = method === 'DELETE' ? 'Позиция удалена.' : 'Корзина обновлена.';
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
  loadCart().then(() => { cartStatus.textContent = ''; }).catch((error) => displayError(cartStatus, error));
}
