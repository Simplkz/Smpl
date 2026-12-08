export interface PublicSeller {
  slug: string;
  name: string;
}

export interface PublicProduct {
  ref: string;
  sku: string;
  name: string;
  description: string;
  priceMinor: string;
  inStock: boolean;
  seller?: PublicSeller;
}

export interface PublicStorefront {
  storefront: PublicSeller;
  items: PublicProduct[];
  nextCursor: string | null;
}

const kzt = new Intl.NumberFormat('ru-KZ', { style: 'currency', currency: 'KZT' });
const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escape(value: string) {
  return value.replace(/[&<>"']/g, (character) => entities[character]);
}

export function renderProductCards(items: PublicProduct[]) {
  if (!items.length) return '<p>Товары не найдены.</p>';
  const cards = items.map((item) => `
    <li class="card">
      <span class="sku">${escape(item.sku)}</span>
      <h2>${escape(item.name)}</h2>
      ${item.seller ? '<a class="seller" href="/stores/' + encodeURIComponent(item.seller.slug) + '">' +
        escape(item.seller.name) + '</a>' : ''}
      ${item.description ? '<p class="description">' + escape(item.description) + '</p>' : ''}
      <div class="offer">
        <strong>${kzt.format(Number(item.priceMinor) / 100)}</strong>
        <span class="availability ${item.inStock ? 'available' : ''}">${item.inStock ? 'В наличии' : 'Нет в наличии'}</span>
      </div>
      ${item.inStock ? '<button class="primary" type="button" data-cart-add="' + escape(item.ref) +
        '">В корзину</button><span class="cart-feedback" role="status"></span>' : ''}
    </li>`).join('');
  return '<ul class="products" aria-label="Товары">' + cards + '</ul>';
}

export function renderStorefront({ storefront, items, nextCursor }: PublicStorefront) {
  const url = '/stores/' + encodeURIComponent(storefront.slug);
  return renderPublicPage(storefront.name, renderProductCards(items) +
    (nextCursor ? '<nav class="pages" aria-label="Страницы товаров"><a href="' + url + '?after=' +
      encodeURIComponent(nextCursor) + '">Следующая страница</a></nav>' : ''));
}

export function renderPublicPage(title: string, content: string) {
  const name = escape(title);
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${name} · Smpl</title>
<style>
  :root { font: 16px/1.5 system-ui, sans-serif; color: #171e29; background: #f6f8fb; }
  * { box-sizing: border-box; }
  body { margin: 0; }
  header { padding: 1rem clamp(1rem,5vw,4rem); background: #fff; border-bottom: 1px solid #dce3ec; }
  header { display: flex; align-items: center; gap: 1.4rem; flex-wrap: wrap; }
  a { color: #203e95; }
  header .brand { font-size: 1.25rem; font-weight: 800; text-decoration: none; }
  header .cabinet { margin-left: auto; }
  main { max-width: 74rem; padding: clamp(1rem,5vw,4rem); margin: auto; }
  h1 { margin: 0 0 1.5rem; font-size: clamp(1.8rem,6vw,3.4rem); line-height: 1.1; letter-spacing: -.03em; overflow-wrap: anywhere; }
  .products { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,17rem),1fr)); gap: 1rem; padding: 0; list-style: none; }
  .card { display: flex; flex-direction: column; gap: .45rem; min-height: 9rem; padding: 1.1rem; border-radius: .85rem; border: 1px solid #dce3ec; background: #fff; overflow-wrap: anywhere; }
  h2 { font-size: 1.15rem; line-height: 1.3; margin: 0; }
  .description { white-space: pre-wrap; color: #526173; margin: 0; }
  .sku,.availability { font-size: .875rem; color: #526173; }
  .offer { display: flex; gap: .6rem 1rem; flex-wrap: wrap; justify-content: space-between; align-items: center; margin-top: auto; padding-top: .5rem; }
  .offer strong { font-size: 1.15rem; }
  .available { color: #1c684b; }
  .seller { font-size: .875rem; }
  .pages { display: flex; gap: 1rem; flex-wrap: wrap; margin-top: 1.25rem; }
  .pages a { padding: .45rem 0; }
  .filters { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,9rem),1fr)); gap: .85rem; align-items: end; margin-bottom: 1.5rem; }
  .filters .search { grid-column: 1/-1; }
  .filters label { display: grid; gap: .3rem; }
  .filters :is(input,select,button) { width: 100%; min-height: 2.65rem; border: 1px solid #cbd5e1; border-radius: .5rem; padding: .45rem .6rem; font: inherit; background: white; color: inherit; }
  .filters button { background: #203e95; color: white; cursor: pointer; border-color: #203e95; }
  .primary,.secondary { min-height: 2.55rem; padding: .45rem .75rem; border: 1px solid #203e95; border-radius: .5rem; font: inherit; cursor: pointer; }
  .primary { color: white; background: #203e95; }
  .secondary { color: #203e95; background: white; }
  button:disabled { opacity: .6; cursor: wait; }
  .cart-feedback:not(:empty) { color: #526173; font-size: .875rem; }
  .cart-group { background: white; border: 1px solid #dce3ec; border-radius: .85rem; padding: 1.1rem; margin-bottom: 1rem; }
  .cart-row { display: grid; gap: .3rem; padding: .85rem 0; border-bottom: 1px solid #dce3ec; overflow-wrap: anywhere; }
  .cart-row small { color: #526173; }
  .cart-row p { margin: 0; }
  .cart-controls { display: flex; align-items: end; flex-wrap: wrap; gap: .5rem; }
  .cart-controls label { display: grid; gap: .15rem; }
  .cart-controls input { width: 5.5rem; min-height: 2.55rem; padding: .3rem; font: inherit; border: 1px solid #cbd5e1; border-radius: .5rem; }
  .cart-total { font-size: 1.18rem; font-weight: 700; }
  .buyer-order-meta { color: #526173; overflow-wrap: anywhere; }
  .buyer-order-title { overflow-wrap: anywhere; }
  .buyer-order-links { display: flex; flex-wrap: wrap; gap: .8rem 1rem; margin-top: .7rem; }
  :focus-visible { outline: 2px solid #203e95; outline-offset: 2px; }
</style>
<script src="/assets/cart-actions.js" defer></script>
</head>
<body>
  <header><a class="brand" href="/catalog">Smpl</a><a href="/catalog">Каталог</a><a href="/cart">Корзина</a><a href="/orders">Мои заказы</a><a class="cabinet" href="/">Кабинет продавца</a></header>
  <main>
    <h1>${name}</h1>
    ${content}
  </main>
</body>
</html>`;
}
