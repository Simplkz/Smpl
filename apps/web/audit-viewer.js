'use strict';

(() => {
  const { translate: t, dates } = window.smplLocale;
  const time = dates('Asia/Oral');
  const form = document.getElementById('audit-filters');
  const output = document.getElementById('audit-items');
  const status = document.getElementById('audit-status');
  const previous = document.getElementById('audit-prev');
  const next = document.getElementById('audit-next');
  let request;
  let filters = new URLSearchParams();
  let trail = [null];
  let nextCursor = null;

  function element(tag, text) {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
  }

  function label(field, value) {
    const option = Array.from(form.elements[field].options).find(({ value: optionValue }) => optionValue === value);
    return option ? t(option.textContent) : value;
  }

  function render(item) {
    const entry = document.createElement('article');
    entry.className = 'cart-group';
    const timestamp = element('time', time.format(new Date(item.occurredAt)));
    timestamp.dateTime = item.occurredAt;
    const details = document.createElement('dl');
    details.className = 'order-delivery';
    details.append(
      element('dt', t('Исполнитель')), element('dd', item.actorUserId ?? item.actorDbRole),
      element('dt', t('Результат')), element('dd', label('outcome', item.outcome)),
      element('dt', t('Цель')), element('dd', item.targetId ?? '—'),
    );
    entry.append(element('h2', label('action', item.action)), timestamp, details);
    return entry;
  }

  async function load(candidate) {
    request?.abort();
    const controller = new AbortController();
    request = controller;
    const params = new URLSearchParams(filters);
    const cursor = candidate.at(-1);
    if (cursor) params.set('before', cursor);
    status.textContent = t('Загружаем журнал…');
    previous.disabled = next.disabled = true;
    try {
      const response = await fetch('/v1/audit/events?' + params, {
        cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(t(data.message) || t('Не удалось загрузить журнал аудита.'));
      if (request !== controller) return;
      output.replaceChildren(...data.items.map(render));
      trail = candidate;
      nextCursor = data.nextCursor;
      previous.hidden = trail.length === 1;
      next.hidden = !nextCursor;
      status.textContent = data.items.length ? '' : t('Событий с такими фильтрами нет.');
    } catch (error) {
      if (request !== controller) return;
      output.replaceChildren();
      previous.hidden = next.hidden = true;
      status.textContent = error.name === 'TimeoutError' ? t('Не удалось загрузить журнал аудита.') : error.message;
    } finally {
      if (request === controller) previous.disabled = next.disabled = false;
    }
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    filters = new URLSearchParams(Array.from(new FormData(form), ([key, value]) => [key, value.trim()])
      .filter(([, value]) => value));
    output.replaceChildren();
    void load([null]);
  });
  previous.addEventListener('click', () => void load(trail.slice(0, -1)));
  next.addEventListener('click', () => void load([...trail, nextCursor]));
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    output.replaceChildren();
    void load(trail);
  });
  void load(trail);
})();
