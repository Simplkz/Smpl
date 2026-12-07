# Smpl

SaaS-платформа электронной торговли для Казахстана.

[Концепция, PRD, архитектура и этапы](docs/phase-0.md)

## Первый технический срез

Требуются Node.js 24 LTS, npm и PostgreSQL 17. Для локальной базы можно использовать `docker compose up -d --wait`.

В PowerShell из корня репозитория:

```powershell
$env:DATABASE_URL = 'postgresql://smpl:smpl@localhost:5432/smpl'
npm install --prefix apps/api
npm run build --prefix apps/api
npm run migrate --prefix apps/api
npm start --prefix apps/api
```

Проверка из второго терминала:

```powershell
Invoke-RestMethod http://localhost:3001/health/live
Invoke-RestMethod http://localhost:3001/health/ready
```

`/health/ready` проверяет подключение к базе и наличие начальной миграции. При сбое возвращает HTTP 503. Встроенные реквизиты Compose предназначены для локальной разработки. Для запуска в другой среде задайте `DATABASE_URL` через секреты среды.
