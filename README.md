# Smpl

SaaS-платформа электронной торговли для Казахстана.

[Концепция, PRD, архитектура и этапы](docs/phase-0.md)

## Локальный запуск API

Требуются Node.js 24 LTS, npm, Docker Compose и PostgreSQL 17. Команды из корня репозитория:

```powershell
docker compose up -d --wait
Get-Content -Raw infra/dev/database-role.sql | docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U smpl -d smpl
$env:MIGRATION_DATABASE_URL = 'postgresql://smpl:smpl@127.0.0.1:5432/smpl'
$env:DATABASE_URL = 'postgresql://smpl_app:smpl_local_app@127.0.0.1:5432/smpl'
$env:AUTH_MAIL_DIRECTORY = Join-Path (Get-Location).Path '.smpl-mail'
$env:APP_ORIGIN = 'http://127.0.0.1:3001'
npm install --prefix apps/api
npm run build --prefix apps/api
npm run migrate --prefix apps/api
Remove-Item Env:MIGRATION_DATABASE_URL
npm start --prefix apps/api
```

Проверка из второго терминала:

```powershell
Invoke-RestMethod http://127.0.0.1:3001/health/live
Invoke-RestMethod http://127.0.0.1:3001/health/ready
```

Кабинет продавца и экран модератора открываются на [http://127.0.0.1:3001/](http://127.0.0.1:3001/). `/health/ready` проверяет подключение к базе и наличие миграций. При сбое возвращает HTTP 503. Реквизиты Compose предназначены для локальной разработки. API работает под отдельной ограниченной ролью `smpl_app`; для применения миграций используется отдельное подключение.

## Регистрация и компании

| Метод и путь | Данные и результат |
|---|---|
| `POST /v1/auth/register` | `{ email }`, запрос на подтверждение адреса |
| `POST /v1/auth/verify-email` | `{ token, password }`, активация учётной записи |
| `POST /v1/auth/sessions` | `{ email, password }`, сессия в HttpOnly cookie |
| `GET /v1/auth/me` | ID и email текущего пользователя |
| `DELETE /v1/auth/sessions/current` | Завершение текущей сессии |
| `GET /v1/companies` | Компании текущего пользователя |
| `POST /v1/companies` | `{ legalName, businessType, commercialName? }`, где `businessType` — `IP` или `TOO` |
| `GET /v1/companies/{id}` | Профиль компании при наличии членства |
| `PATCH /v1/companies/{id}` | Изменение профиля владельцем |

JSON-запросы на изменение данных должны иметь `Content-Type: application/json`. Для запросов из браузера используется origin приложения `APP_ORIGIN`. Размещайте веб-интерфейс и API за одним HTTPS origin в промышленной среде.

При локальном запуске письмо попадает в `.smpl-mail`. Вставьте токен из файла на вкладке «Подтверждение». Каталог содержит временные секреты, храните его вне публично доступных путей. Для отправки почты используйте `AUTH_SMTP_URL`, `AUTH_EMAIL_FROM` и `AUTH_VERIFY_URL`. Последняя переменная задаёт HTTPS-адрес кабинета, куда приходит ссылка с токеном для подтверждения.

## Проверка компании и публикация

Владелец открывает «Проверка и витрина» и отправляет заявку. Модератор одобряет компанию или отклоняет заявку с обязательной причиной. После отказа владелец может исправить профиль и подать заявку повторно. Пока заявка на проверке и после одобрения юридическое и коммерческое наименования и форма бизнеса заблокированы. После одобрения владелец может опубликовать витрину. Этот этап сохраняет статус публикации и историю действий. Публичный каталог товаров входит в следующий этап.

| Метод и путь | Назначение |
|---|---|
| `GET /v1/companies/{id}/verification` | Статус проверки, причина решения, даты и состояние витрины |
| `POST /v1/companies/{id}/verification` | Подача заявки владельцем из черновика или после отказа |
| `GET /v1/moderation/access` | Проверка роли модератора |
| `GET /v1/moderation/company-verifications?status=pending` | Очередь модератора до 100 заявок |
| `PATCH /v1/moderation/company-verifications/{id}` | Решение `{ decision, reason? }` по заявке |
| `POST /v1/companies/{id}/storefront/publish` | Публикация владельцем. До одобрения возвращает HTTP 409 |

Оператор назначает роль подтверждённой учётной записи из отдельного терминала с административным `MIGRATION_DATABASE_URL`. Операция `revoke` отзывает роль. Модератор не может рассматривать компанию, в которой состоит.

```powershell
npm run moderator --prefix apps/api -- grant moderator@example.test
```

Для сквозного теста на отдельной локальной базе задайте `DATABASE_URL`, `MIGRATION_DATABASE_URL` и `AUTH_MAIL_DIRECTORY` в тестовом терминале и запустите `npm run test:smoke --prefix apps/api`. Тест создаёт временные аккаунты, назначает тестового модератора и проверяет статусы, изоляцию и публикацию. GitHub Actions создаёт базу для каждого запуска.

## Товары

В кабинете выберите «Товары» у компании. Владелец добавляет и редактирует карточки, архивирует и восстанавливает товары. Участникам компании доступен просмотр. Артикул нормализуется в верхний регистр и остаётся уникальным в компании, включая архив.

| Метод и путь | Назначение |
|---|---|
| `GET /v1/companies/{id}/products?status=active` | Активные товары или архив (`archived`). Следующая страница передаётся как `before=<nextCursor>` |
| `POST /v1/companies/{id}/products` | Создание карточки |
| `GET /v1/companies/{id}/products/{productId}` | Карточка товара |
| `PATCH /v1/companies/{id}/products/{productId}` | Изменение полей, перенос в архив (`status: archived`) или восстановление (`status: active`) |

При создании обязательны `sku`, `name`, `priceMinor` и `stock`. Цена передаётся строкой в тиынах, например `"1499950"` для 14 999,50 ₸. Остаток — целое число. Сквозной тест проверяет создание, нормализацию артикула, изменение цены и остатка, архив, восстановление и изоляцию компаний на уровне API и PostgreSQL.
