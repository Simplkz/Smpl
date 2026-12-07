# Smpl

SaaS-платформа электронной торговли для Казахстана.

[Концепция, PRD, архитектура и этапы](docs/phase-0.md)

## Локальный запуск API

Требуются Node.js 24 LTS, npm, Docker Compose и PostgreSQL 17. Команды из корня репозитория:

В PowerShell из корня репозитория:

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

`/health/ready` проверяет подключение к базе и наличие миграций. При сбое возвращает HTTP 503. Реквизиты Compose предназначены для локальной разработки. API работает под отдельной ограниченной ролью `smpl_app`; для применения миграций используется отдельное подключение.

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

При локальном запуске письмо попадает в `.smpl-mail`, и токен из файла передаётся в `verify-email`. Каталог содержит временные секреты, храните его вне публично доступных путей. Для отправки почты используйте `AUTH_SMTP_URL`, `AUTH_EMAIL_FROM` и `AUTH_VERIFY_URL`. Последняя переменная задаёт URL страницы подтверждения. Промышленный режим требует HTTPS и реальной конфигурации SMTP.

Чтобы проверить сценарий на локальной тестовой базе, задайте в новом терминале те же `DATABASE_URL` и `AUTH_MAIL_DIRECTORY`, затем выполните `npm run test:smoke --prefix apps/api`. Тест создаёт две тестовые учётные записи и компанию. В GitHub Actions база создаётся отдельно для каждого запуска.
