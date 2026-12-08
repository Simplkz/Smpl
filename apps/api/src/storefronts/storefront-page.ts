export interface PublicStorefront {
  storefront: { slug: string; name: string };
  items: Array<{ sku: string; name: string; description: string; priceMinor: string; inStock: boolean }>;
  nextCursor: string | null;
}

const kzt = new Intl.NumberFormat('ru-KZ', { style: 'currency', currency: 'KZT' });
const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function escape(value: string) {
  return value.replace(/[&<>"']/g, (character) => entities[character]);
}

export function renderStorefront({ storefront, items, nextCursor }: PublicStorefront) {
  const name = escape(storefront.name);
  const url = '/stores/' + encodeURIComponent(storefront.slug);
  const cards = items.map((item) => `
    <li class="card">
      <span class="sku">${escape(item.sku)}</span>
      <h2>${escape(item.name)}</h2>
      ${item.description ? '<p class="description">' + escape(item.description) + '</p>' : ''}
      <div class="offer">
        <strong>${kzt.format(Number(item.priceMinor) / 100)}</strong>
        <span class="availability ${item.inStock ? 'available' : ''}">${item.inStock ? 'В наличии' : 'Нет в наличии'}</span>
      </div>
    </li>`).join('');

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
  header a { color: #203e95; font-size: 1.25rem; font-weight: 800; text-decoration: none; }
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
  nav { display: flex; gap: 1rem; flex-wrap: wrap; margin-top: 1.25rem; }
  nav a { color: #203e95; padding: .45rem 0; }
</style>
</head>
<body>
  <header><a href="/">Smpl</a></header>
  <main>
    <h1>${name}</h1>
    ${cards ? '<ul class="products" aria-label="Товары">' + cards + '</ul>' : '<p>Товаров на этой странице пока нет.</p>'}
    ${nextCursor ? '<nav aria-label="Страницы товаров"><a href="' + url + '?after=' + encodeURIComponent(nextCursor) + '">Следующая страница</a></nav>' : ''}
  </main>
</body>
</html>`;
}
