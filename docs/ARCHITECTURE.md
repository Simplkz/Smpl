# Архитектура TAP B2B (черновик)

Задача A3 из [ROADMAP.md](ROADMAP.md). Основа — разделы 7–15 и 19–22 мастер-промта v4.0 и аудит [SMPL_AUDIT.md](SMPL_AUDIT.md).

**Статус: черновик для согласования.** Этот документ — не разрешение на разработку. Код RFQ-модулей пишется только после GATE 2 (P0-core). До этого допустимы только:
- закрытие запрещённых маршрутов (B2);
- перенос сброса пароля (B1, решение TAP-006);
- синтетические прототипы.

Метки: [ФАКТ] — проверено в коде `main` 07364e4; [ОЦЕНКА] — расчёт или суждение; [ГИПОТЕЗА] — требует проверки пилотом.

## 1. Принципы

1. **Модульный монолит.**
   - Одно приложение NestJS (`apps/api`) и одна PostgreSQL 17.
   - Нет микросервисов, очередей, Redis и поисковых движков. Поиск — полнотекстовый поиск PostgreSQL.
2. **Стек Smpl сохраняется** (ADR-001, [adr/0001-keep-smpl-stack.md](adr/0001-keep-smpl-stack.md)).
   - Стек: NestJS 11, `pg` без ORM, SQL-миграции, RLS с FORCE, SECURITY DEFINER-функции.
   - Prisma и Drizzle не вводим: они не совместимы с подходом «права в БД» без переписывания.
3. **Права проверяются дважды.**
   - Сервис NestJS проверяет роль и состояние.
   - PostgreSQL изолирует строки через RLS.
   - Интерфейс и флаги не считаются защитой.
4. **Расширение, а не переписывание.**
   - Новые таблицы и столбцы; старые не удаляются.
   - Порядок миграций: расширение → перенос → переключение → удаление (только отдельным релизом с согласия основателя).
5. **Переносимость.** Docker Compose и Caddy без сервисов конкретного облака, поэтому переезд к провайдеру в РК — это перенос контейнеров и бэкапа.

## 2. Компоненты

```mermaid
flowchart LR
  subgraph Клиенты
    B[Покупатель] --- S[Поставщик] --- O[Оператор / модератор]
  end
  B & S & O --> GW[Caddy: HTTPS, HSTS, лимиты]
  GW --> WEB[Веб-интерфейс RFQ, ru/kk]
  GW --> API[apps/api — NestJS]
  API --> PG[(PostgreSQL 17, RLS)]
  API --> MAIL[SMTP — провайдер не выбран]
  PG --> BK[(Бэкапы в РК)]
```

| Модуль API | Что делает | Основа в Smpl | Этап |
|---|---|---|---|
| `auth` | Регистрация, вход, сессии, сброс пароля, 2FA операторов | REUSE + перенос сброса из PR #50 | P0-core |
| `organizations` | Компания, участники, профиль покупателя и поставщика, город | REFACTOR `companies` | P0-core |
| `verification` | Уровни доверия, ручная проверка | REFACTOR `verification` | P0-core |
| `catalog-ref` | Справочники городов, категорий закупок и единиц измерения | Новый (таблица `product_categories` остаётся у замороженного каталога) | P0-core |
| `requests` | Заявки, позиции, версии заявки, модерация | Новый | P0-core |
| `offers` | КП, неизменяемые версии, позиции КП, сравнение | Новый | P0-core |
| `allocations` | Выбор поставщиков и объёмов | Новый | P0-core |
| `contacts` | Согласие и раскрытие контактов, журнал просмотров | Новый | P0-core |
| `outcomes` | Добровольная отметка результата внешней закупки | Новый | P0-core |
| `notifications` | Внутренние уведомления и письма о событиях RFQ (миграция 058, `/v1/rfq/notifications`, очередь писем) | Сделан (D3) | P0-launch |
| `moderation` | Очередь премодерации, жалобы, блокировки, журнал | REFACTOR `moderator_audit` | P0-core |
| `intake` | Заявка без регистрации (черновик для оператора); C10: перенос пилотной заявки или поставщика в площадку по одноразовому токену и с согласием человека (`pilot_transfers`, `POST /v1/pilot-transfers/preview`, `POST /v1/companies/:companyId/pilot-transfers/claim`, команды оператора `transfer-invite`, `transfer-revoke`, `transfers`) | Новый | P0-launch |
| `public-feed` | Публичная лента заявок (минимальная проекция, миграция 057, `/v1/public/requests`) | Сделан (D2) | P0-launch |
| `analytics` | События без персональных данных, KPI для GATE | Новый | P0-core (минимум) |
| `legacy` | Каталог, корзина, заказы, подписки, счета, накладные | FREEZE | Не подключается |

### Заморозка старых модулей

- Модули `legacy` (каталог, витрины, корзина, заказы, счета, накладные, избранное, уведомления о заказах) не подключаются к `AppModule`, если не задано `SMPL_LEGACY_PAID_ROUTES=on` (C8). Тогда их 58 маршрутов отвечают 404, потому что не существуют.
- Ещё 6 старых маршрутов живут в модулях, которые нужны RFQ (подписка и её платежи, реквизиты, публикация витрины). Их закрывает `legacy-paid-routes.ts` до авторизации тем же ответом 404.
- По умолчанию флаг выключен. В production он запрещён проверкой при старте. Включают его только старые регрессионные тесты smoke и load.
- Таблицы и миграции 005–035 остаются в БД без изменений.
- Приёмочный тест 7 (`npm run test:free-access`, C8): API без флага отдаёт только просмотренный список маршрутов; все 64 закрытых маршрута (список строится сравнением запуска с флагом и без) отвечают как несуществующие, гостю и владельцу; весь путь заявки работает у компаний без строки подписки, без ответа 402 и без полей подписки, тарифа или платежа; ни одна функция, триггер или внешний ключ RFQ не ссылается на платёжные и маркетплейсные таблицы.

[ФАКТ] С C8 (20.12.2026) модули маркетплейса подключаются в `main.ts` только при `SMPL_LEGACY_PAID_ROUTES=on`.

[ФАКТ] Подписки и реквизиты не вынесены в отдельные модули. Они встречаются в коде:
- `companies.module.ts` и `company-bank-details.ts`;
- `verification.module.ts`;
- `order-notifications.module.ts`;
- `main.ts`.

Поэтому для них одного отключения модуля мало. Нужен общий guard `LegacyRouteGuard` со списком запрещённых путей, который отвечает 404 до обработчика. Позже эти маршруты переносятся в модуль `legacy`.

## 3. Сопоставление сущностей

Сущности — из раздела 20 мастер-промта.

| Сущность TAP B2B | Что есть в Smpl | Решение |
|---|---|---|
| User | `users` (002) | REUSE. Позже — защита по F2 |
| Organization | `companies` (001, 003, 004) | REFACTOR: добавить `city_code`, `is_buyer`, `is_supplier`, `trust_level` |
| OrganizationMember | `company_members` (роли `owner`, `member`) | REUSE. Роль оператора — отдельная таблица, не роль компании |
| CompanyProfile | Поля `companies` | Новая таблица `supplier_profiles` (описание, регион обслуживания, условия работы) — только для поставщиков |
| Verification | `verification_status` + `company_verification_events` | REFACTOR: уровни Registered / Contact Verified / Business Verified / Trusted Supplier поверх событий |
| City | Нет | Новый справочник `cities` (Актобе первым) |
| Category | `product_categories` (для товаров каталога) | Новая `rfq_categories` с иерархией. Каталог товаров заморожен, смешивать нельзя |
| SupplierCategory | Нет | Новая `supplier_categories` |
| PurchaseRequest | Нет | `purchase_requests` |
| RequestItem | Нет | `request_items` |
| CommercialOffer / OfferVersion / OfferItem | Нет (`cart_checkouts` и `buyer_orders` — другое, не переносить) | `offers`, `offer_versions`, `offer_items` |
| SupplierInvitation | Нет | `request_invitations` (ручное приглашение оператором) |
| Allocation | Нет | `allocations` |
| ContactConsent / ContactDisclosure | Нет | `contact_disclosures` + `contact_views` |
| RequestOutcome | Нет | `request_outcomes` |
| Notification / NotificationPreference | `order_notifications` — жёстко привязана к заказам | Новая `rfq_notifications`, `notification_preferences`. Старую не трогать |
| AuditLog | `moderator_audit` (037) | REFACTOR: общий `audit_log` для модераторов и чувствительных действий; старый журнал оставить |
| AbuseReport | Нет | `abuse_reports` |
| AnalyticsEvent | Нет | `analytics_events` (без ПДн) |
| Вложения | `product-photo.ts` обрабатывает изображения через sharp | Отложено. Включается только при безопасной реализации (раздел 22.1) |

**Не создаём** аналоги Subscription, Plan, Payment, Invoice, Order, Contract, CRM и Task. [ФАКТ] Старые таблицы `buyer_orders`, `order_invoices` и `company_subscriptions` не используются новыми модулями и не связываются с ними внешними ключами.

## 4. Модель данных P0-core

### Общие правила

- **Деньги.** Целые тиыны в `bigint` с суффиксом `_minor`, как в Smpl [ФАКТ: `products.price_minor bigint`]. Валюта — только KZT, ограничение `CHECK (currency = 'KZT')`.
- **Количества.** `numeric(18,3)`. Точность задаётся единицей измерения (`units.scale`: штуки — 0, килограммы — 3).
- **Время.** Хранится в `timestamptz` (UTC), в интерфейсе показывается в `Asia/Aqtobe`.
- **Идентификаторы.** `uuid`. Публичный номер заявки — `TAP-YYYY-NNNNNN` по последовательности.
- **Права.** Каждая новая таблица получает `ENABLE` + `FORCE ROW LEVEL SECURITY`. Доступ между организациями — только через SECURITY DEFINER-функции с явной проверкой.
- **Контекст транзакции.** Сервис передаёт в каждую транзакцию `smpl.user_id` и `smpl.company_id` через `set_config(..., true)` [ФАКТ: `database.ts:45`].

### ER-диаграмма

```mermaid
erDiagram
  companies ||--o{ company_members : has
  users ||--o{ company_members : in
  companies ||--o| supplier_profiles : "if supplier"
  companies ||--o{ supplier_categories : serves
  rfq_categories ||--o{ supplier_categories : ""
  companies ||--o{ purchase_requests : "buyer"
  purchase_requests ||--o{ request_revisions : versions
  purchase_requests ||--o{ request_items : contains
  purchase_requests ||--o{ request_invitations : invites
  purchase_requests ||--o{ offers : receives
  companies ||--o{ offers : "supplier"
  offers ||--o{ offer_versions : "immutable"
  offer_versions ||--o{ offer_items : prices
  request_items ||--o{ offer_items : "answered by"
  offer_items ||--o{ allocations : selected
  request_items ||--o{ allocations : ""
  purchase_requests ||--o{ contact_disclosures : ""
  purchase_requests ||--o| request_outcomes : ""
```

### Ключевые таблицы

| Таблица | Основные поля | Ограничения и индексы |
|---|---|---|
| `purchase_requests` | `buyer_company_id`, `public_no`, `title`, `category_code`, `city_code`, `mode` (`quick`/`extended`), `priority`, `status`, `offers_due_at`, `needed_by`, `budget_minor` (необязательно), `budget_visible`, `visibility` (`invited`/`feed`), `close_reason`, `entered_by_operator`, `source`, `current_revision` | `status IN (draft, pending_moderation, open, closed, cancelled, expired)`. Переходы — триггером, как `guard_company_verification` [ФАКТ: 004]. Индекс `(status, category_code, city_code)` |
| `request_revisions` | `request_id`, `revision_no`, снимок условий (`payment_terms`, `vat_required`, `delivery_mode`, `partial_allowed`, `warranty`, `certificates_note`), `created_by` | Неизменяема. `UNIQUE (request_id, revision_no)`. Существенное изменение после первого КП → новая ревизия и уведомление |
| `request_items` | `request_id`, `revision_no`, `line_no`, `name`, `brand`, `model`, `sku`, `specs`, `requested_qty`, `unit_code`, `analogs_allowed` | `requested_qty > 0`, масштаб по единице. `UNIQUE (request_id, revision_no, line_no)` |
| `request_invitations` | `request_id`, `supplier_company_id`, `invited_by`, `invited_at`, `viewed_at` | `UNIQUE (request_id, supplier_company_id)`. Запрет приглашать компанию-покупателя |
| `offers` | `request_id`, `supplier_company_id`, `status` (`active`/`withdrawn`; `expired` вычисляется по `valid_until`), `current_version` | `UNIQUE (request_id, supplier_company_id)` — одно КП от компании на заявку, правки идут версиями (до 20). Поставщик ≠ покупатель проверяет `rfq_supplier_can_see`. Версии и позиции неизменяемы (триггер SM147) |
| `offer_versions` | `offer_id`, `version_no`, `request_revision_no`, `coverage` (`full`/`partial`/`alternative`), `valid_until`, `payment_terms`, `delivery_mode`, `delivery_minor`, `supplier_vat_status`, `availability_confirmed_at`, `comment`, `total_net_minor`, `total_vat_minor`, `total_gross_minor` | **Неизменяема**: триггер запрещает UPDATE и DELETE. Суммы считает сервер в транзакции вставки |
| `offer_items` | `offer_version_id`, `request_item_id`, `offered_qty`, `unit_code`, `unit_price_minor`, `price_kind` (`net`/`gross`), `vat_rate_bp`, `vat_exempt_reason`, `is_analog`, `brand`, `model`, `warranty_months` | `request_item_id` из той же заявки и ревизии. Ставка в базисных пунктах. Ставка НДС — параметр `vat_rates (rate_bp, valid_from)`, не константа в коде |
| `allocations` (в БД `request_allocations`, C9) | `request_id`, `revision_no`, `line_no`, `offer_id`, `offer_version`, `qty`, `unit_price_minor`, `line_total_minor`, `created_by`, `idempotency_key`, `buyer_consent_at`, `cancelled_at`, `cancelled_by`, `cancel_reason` | Сумма активных `allocated_qty` по позиции ≤ `requested_qty`; по `offer_item` ≤ `offered_qty`. Проверка — функция `rfq_allocate` под `SELECT … FOR UPDATE` строки заявки. `UNIQUE (request_id, idempotency_key)` |
| `contact_disclosures` | `request_id`, `buyer_company_id`, `supplier_company_id`, `consented_by`, `consented_at`, `revoked_at`, `idempotency_key` | Создаётся только действием покупателя «Выбрать и обменяться контактами». Отзыв останавливает будущие показы |
| `contact_views` | `disclosure_id`, `viewer_user_id`, `viewed_at` | Журнал; лимит просмотров в сутки на пользователя |
| `request_outcomes` | `request_id`, `outcome` (`contacted`/`full`/`partial`/`not_happened`/`unknown`), `reported_by_company_id`, `source` (`buyer`/`supplier`/`operator`), `reported_at` | Информационная запись, не заказ |
| `rfq_notifications` | `recipient_id`, `kind`, `request_id`, `offer_id`, `event_key`, `created_at`, `read_at` | `UNIQUE (recipient_id, event_key)` — защита от дублей (как в `order_notifications`) |
| `audit_log` | `actor_id`, `actor_role`, `action`, `object_type`, `object_id`, `reason`, `occurred_at` | Только вставка, приложение не читает чужие записи. Без ПДн в полях |
| `analytics_events` | `name`, `occurred_at`, `request_id`, `category_code`, `city_code`, `actor_kind` | Без user_id, email и телефонов |

### Видимость (RLS и функции)

| Объект | Покупатель — владелец | Приглашённый поставщик | Другой поставщик | Гость | Оператор |
|---|---|---|---|---|---|
| Заявка, позиции | Всё | Всё, кроме бюджета (если скрыт) и контактов | Только при `visibility = feed`: проекция без названия компании | Публичная проекция (P0-launch) | Назначенные заявки; остальное — по задаче с причиной в журнале |
| КП и версии | Все КП по своей заявке | Только своё | **Нет** | Нет | Не по умолчанию; доступ по задаче, с причиной и записью в журнал |
| Контакты покупателя | — | Только после `contact_disclosures` на эту пару | Нет | Нет | Для проверки контакта при премодерации |
| Контакты поставщика | После раскрытия или после получения КП [ГИПОТЕЗА: правило уточняется в PRODUCT_REQUIREMENTS] | — | Нет | Нет | Да |

Обязательный тест: поставщик A не получает КП поставщика B **ни одним** маршрутом — списки, карточка, сравнение, прямой ID, уведомления.

## 5. Жизненные циклы

**Заявка**
- Основная цепочка: `draft → pending_moderation → open → closed`. Отказ модератора возвращает заявку в `draft` с причиной (C2).
- Из `open` возможны `cancelled` и `expired`; `expired` можно закрыть (`closed`). `pending_moderation` пропускается для компаний с одобренной проверкой. Номер заявки — `OM-ГГГГ-NNNNNN` (C2).
- `closed` требует `close_reason`. Частичный выбор заявку не закрывает.

**Предложение**
- Цепочка: `draft → submitted → superseded | withdrawn | expired`.
- Новая версия переводит предыдущую в `superseded`.
- «Просмотрено» — событие аналитики, не статус.

**Выбор** — отдельная запись `allocations`. Её нельзя создать на версию, если она:
- в статусе `superseded`, `withdrawn` или `expired`;
- чужая, то есть относится к другой заявке.

Отмена выбора:
- освобождает остаток;
- пишет `cancelled_*`;
- уведомляет поставщика.

**Идемпотентность.** Публикация, выбор, раскрытие контактов и уведомления принимают `Idempotency-Key`; повтор возвращает тот же результат.

Каждый переход описывается в таблице: роль, условие, событие, код ошибки `SMxxx`, тест.

## 6. Сравнение предложений

Сравнение считается функцией БД или сервиса по данным версий; в таблицы не сохраняется.

**Основной режим** — полная сумма к оплате: брутто плюс известная доставка.

**Метка «минимальная сопоставимая стоимость»** ставится, только если совпадают:
- набор позиций;
- количества;
- единицы;
- валюта;
- условия доставки.

Если доставка, налог или количество неизвестны, предложение получает статус «требуется уточнение» без метки.

**Частичное покрытие** ранжируется отдельно от полного и никогда не становится «самым выгодным».

**Аналоги** помечены отдельно.

**НДС** не начисляется поставщику-неплательщику. Ставка берётся из `vat_rates` по дате версии КП. [ФАКТ из мастер-промта, проверить заново: базовая ставка 16 % с 01.01.2026.]

## 7. Подбор поставщиков

**P0.** Фильтры (категория, город, регион обслуживания, уровень проверки) плюс ручное приглашение оператором. Автоматического скоринга нет.

**P1** [ГИПОТЕЗА; веса уточняются по ручному подбору в пилоте]. Сделано 22.12.2026 (миграция 069, TAP-042): оценка и её части в списке кандидатов оператора, счётчик подходящих поставщиков у покупателя; рейтинг не учитывается, пока нет отзывов. Отзывы подтверждённых участников (миграция 070): средняя оценка видна покупателю у предложения и оператору у кандидата от трёх отзывов, в оценку подбора пока не входит.

Формула: `score = Σ wᵢ · xᵢ`, где каждый признак `xᵢ` приведён к шкале 0–1. Веса хранятся в таблице `matching_weights`, поэтому меняются без правки кода.

| Признак | Вес |
|---|---|
| Категория / подкатегория | 0,30 |
| Город и регион доставки | 0,20 |
| Ключевые слова и специализация | 0,15 |
| Доля ответов | 0,10 |
| Скорость реакции | 0,10 |
| Уровень проверки | 0,10 |
| Подтверждённые полезные контакты | 0,05 |

Новый поставщик получает нейтральные 0,5 по поведенческим признакам. Показ ротируется. Рейтинг учитывается только при достаточном числе отзывов. Платного продвижения нет.

## 8. API

REST `/v1/...`. Ошибки — единым JSON `{code, message}`. Пагинация — курсором, как в каталоге Smpl [ФАКТ: `after_rank`/`after_sku`]. Описание — OpenAPI-файл в репозитории.

| Группа | Маршруты (черновик) |
|---|---|
| Auth | Существующие 7 + `password-reset` (перенос) |
| Organizations | `GET/POST /v1/companies`, `PATCH /v1/companies/:id` (с `cityCode`, `isBuyer`, `isSupplier`), `GET/PUT /v1/companies/:id/supplier-profile` (описание, район работы, доставка и категории одним запросом) — сделано в C1 |
| Справочники | `GET /v1/rfq/categories`, `/v1/cities`, `/v1/units` — сделано в C1, публичные |
| Requests | Сделано в C2 для покупателя: `GET/POST /v1/companies/:companyId/requests` (`?status=`), `GET/PUT …/requests/:id` (черновик), `POST …/:id/publish`, `…/revisions`, `…/cancel`, `…/close` (`reason`). Поле `visibility` (`feed`/`invited`). Лента поставщика — C3: `GET /v1/companies/:companyId/feed?scope=matching|invited`, `GET …/feed/:id` (проекция без компании покупателя, бюджет — только если покупатель его показал) |
| Offers | Сделано в C4: поставщик — `GET/PUT /v1/companies/:companyId/feed/:requestId/offer` (PUT = новая версия), `POST …/offer/withdraw`, `GET /v1/companies/:companyId/offers`; покупатель — `GET /v1/companies/:companyId/requests/:id/offers` (активные КП, поставщики пронумерованы, без компании). C5: `GET /v1/companies/:companyId/requests/:id/comparison` — таблица сравнения только для покупателя (подсказки без выбора победителя). C6: `GET/PUT /v1/companies/:companyId/contact` (контакт для заявок, меняет владелец); покупатель — `POST /v1/companies/:companyId/requests/:id/selection {offerId, consent: true}`, `GET …/selection` (карточка и контакт поставщика), `POST …/selection/outcome {purchased|not_purchased}`; выбранный поставщик — `GET /v1/companies/:companyId/feed/:requestId/offer/contacts` (карточка и контакт покупателя). Каждое чтение контакта пишется в `contact_disclosures` |
| Allocations | C9: `GET /v1/companies/:companyId/requests/:id/allocations`, `POST …/allocations {offerId, lineNo, qty, consent}` с заголовком `Idempotency-Key`, `POST …/allocations/:allocationId/cancel {reason}` |
| Contacts | `POST /v1/requests/:id/contact-disclosures`, `DELETE …/:id`, `GET …/:id/contacts` (с записью в журнал) |
| Outcomes | `PUT /v1/requests/:id/outcome` |
| Notifications | Существующие 5 маршрутов переводятся на `rfq_notifications` |
| Moderation / Admin | Сделано в C2: `GET /v1/moderation/requests`, `POST …/:id/decision` (`approve`/`reject` с причиной). C3: `GET /v1/moderation/requests?status=open`, `GET …/:id/suppliers`, `POST …/:id/invitations`. C7: `GET /v1/moderation/reports?status=`, `POST /v1/moderation/reports/:id/decision {decision, reason, blockCompany?, hideOffer?}`, `POST /v1/moderation/companies/:id/block|unblock {reason}`, `POST /v1/moderation/offers/:id/access {reportId, reason}` (КП только по открытой жалобе на него, журнал `offer_access_log`), `GET /v1/moderation/metrics`. Компании: `GET/POST /v1/companies/:companyId/reports` |
| Analytics | `GET /v1/admin/kpi` — только агрегаты |

Лимиты частоты действуют на публикацию заявок, отправку КП, раскрытие контактов и гостевую форму. Реализация — по образцу `auth_rate_limits`.

## 9. Интерфейс

[ФАКТ] Кабинет Smpl — один `index.html` на 1589 строк без сборки (F5). Next.js-приложение есть только в неслитой ветке маркетплейса.

**Решение ([ADR-002](adr/0002-tap-web-nextjs.md), принято основателем 15.12.2026).** Новые экраны TAP B2B сделать в отдельном Next.js-приложении `apps/tap-web`: мобильная вёрстка, ru/kk, без платных сервисов.
- Работает через тот же API и ту же cookie-сессию за общим шлюзом Caddy.
- Старый `apps/web` остаётся для модераторов, пока их экраны не перенесены.

Альтернатива — новые разделы в `index.html`. Она дешевле на старте, но хуже для мобильной вёрстки и тестов. [ОЦЕНКА]

## 10. Данные, хостинг и внешние сервисы

- **Расположение данных.** БД, бэкапы и логи с ПДн размещаются только у провайдера в РК. Провайдер не выбран; реальные данные до GATE 0 не собираются.
- **Почта.** SMTP-провайдер выбирается с проверкой трансграничной передачи (ст. 16). До выбора письма пишутся в локальную папку только в dev.
- **Без сторонних сервисов.** Нет внешней аналитики, мониторинга ошибок, CDN и ИИ-моделей. Мониторинг — собственный, из `infra/pilot`.
- **Логи.** Структурированные, с маскировкой email, телефонов и токенов. Тела заявок и КП не логируются.
- **Сроки хранения.** Определяются в карте данных пакета GATE 0 (A4). В схеме предусмотрены `deleted_at` и обезличивание вместо физического удаления там, где нужен аудит.

## 11. Риски для реализации

| Риск | Что делать |
|---|---|
| Номера миграций 038–045 уже заняты в неслитых ветках маркетплейса | Если ветки не сливаются (TAP-006), новые миграции TAP начинаются с `100_` — без конфликта при любом исходе |
| Тяжёлые SECURITY DEFINER-функции трудно тестировать | Каждая функция — с тестом прав в `smoke`-наборе; отдельный набор `test:rfq` |
| Сравнение с НДС и аналогами усложняет P0 | В P0-core — только полное и частичное покрытие и брутто-сумма; режим «без возмещаемого НДС» — P1 |

## 12. Открытые вопросы основателю

1. ~~ADR-002~~ — решено: Next.js (`apps/tap-web`).
2. ~~TAP-006~~ — решено: перенос без маркетплейса (`feat/signup-password-reset`).
3. Правило показа контактов поставщика покупателю: после КП или только после выбора.
4. Нужны ли вложения (фото, спецификации) в P0-core или их можно отложить.
