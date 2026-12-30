# Редизайн Klick 3.2: 35 экранов макета и страницы сайта

Адреса с `#` открываются в `/app/`. API - `/v1/companies/:id/…`, права проверяют сервер и база. Приоритет - порядок групп: A, B, C, D, E.

| № | Группа | Экран | Адрес | Где в коде | Данные | Кому | Что изменено | Состояние |
|---|---|---|---|---|---|---|---|---|
| 1 | A | home | `/` | landing | `GET /v1/public/requests` | гость | по прототипу (TAP-188): окно с примером, пять шагов, два пути, три настоящие открытые заявки | готов |
| 2 | A | public | `#/public` | `publicFeedPage` | `GET /v1/public/requests` | гость | показатели, вкладки, поиск раздела и города, пустой список | готов |
| 3 | A | public-detail | `#/public/OM-…` | `publicRequestPage` | `GET /v1/public/requests/:no` | гость | ответ рядом с заявкой | готов |
| 4 | A | pricing | `/pricing`, старый адрес `/#prices` ведёт сюда | landing | - | гость | своя страница (TAP-188); тарифы Intelligence не показаны | частично: цены Intelligence не утверждены |
| 5 | A | guides | `/guides`, старый адрес `/#faq` ведёт сюда | landing | - | гость | шесть карточек, вопросы и ответы (TAP-188) | готов |
| 6 | A | login | `#/login` | `loginPage` | `POST /v1/auth/sessions` | гость | тёмная половина и форма | готов |
| 7 | A | signup | `#/signup` | `signupPage` | `POST /v1/auth/register` | гость | та же панель, шаги | готов |
| 8 | A | onboarding | `#/company/new` и «Первые шаги» на `#/home` | `companyNewPage`, `homePage` | `POST /v1/companies` | участник | общий вид со входом, возврат к нужной заявке | готов |
| 9 | B | buyer | `#/home` | `homePage` | `GET …/home`, `…/analytics` | покупатель | карточки показателей | готов |
| 10 | B | purchases | `#/purchases` | `purchasesPage` | `GET …/requests`, `…/research`, `…/research/links` | покупатель | один лист: поиск, столбцы, этап | готов |
| 11 | B | new | `#/new`, `#/requests/new` | `newPurchasePage`, `requestFormPage` | `POST …/requests` | закупки | оболочка, поля | готов |
| 12 | B | suppliers | `#/suppliers` | `suppliersPage` | `GET …/suppliers` | покупатель | оболочка | готов |
| 13 | B | supplier-detail | `#/suppliers/:id` | `supplierPage` | `GET …/suppliers/:id` | покупатель | оболочка | готов |
| 14 | B | prices | `#/research/history` | `historyPage` | `GET …/research/history` | покупатель | таблица | готов |
| 15 | B | nomenclature | `#/research/list` | `nomenclaturePage` | файл читается в браузере | покупатель | оболочка | частично: код ЕНСТРУ не подключён |
| 16 | B | analytics | `#/analytics` | `analyticsPage` | `GET …/analytics` | покупатель | показатели, цвета графиков | готов |
| 17 | B | company | `#/company`, `#/team`, `#/reviews`, `#/security` | `companyPage` и другие | `GET /v1/companies` | по роли | вкладки одного раздела | готов |
| 18 | C | need | `#/requests/:id?stage=need`, `#/research/new` | `requestPage`, `researchStartPage` | `GET …/requests/:id` | покупатель | лента этапов | готов |
| 19 | C | market | `#/research/:id`, `#/research/search` | `researchPage`, `searchPage` | `GET …/research/:id` | покупатель | лента этапов, показатели | готов |
| 20 | C | quotes | `#/requests/:id` | `requestPage` | `GET …/requests/:id/offers` | покупатель | таблица и тёмная панель рекомендации | готов |
| 21 | C | decision | `#/requests/:id/decision` | `decisionPage` | `GET …/requests/:id/decision/options` | покупатель | выбранный вариант на тёмном | готов |
| 22 | C | approval | `#/research/approvals` | `approvalsPage` | `GET …/research/approvals` | согласующий | оболочка | готов |
| 23 | C | report | `#/requests/:id/report` | `reportPage` | `GET …/requests/:id/decision` | покупатель | оболочка, печать | готов |
| 24 | C | document | `#/research/:id/doc/:doc` | `researchDocumentPage` | `GET …/research/:id/documents/:doc` | покупатель | оболочка | готов |
| 25 | D | supplier | `#/home` | `homePage` | `GET …/home` | поставщик | карточки показателей | готов |
| 26 | D | feed | `#/feed`, `#/feed/invited` | `feedPage` | `GET …/feed` | поставщик | вкладки | готов |
| 27 | D | feed-detail | `#/feed/:id` | `feedItemPage` | `GET …/feed/:id`, `PUT …/feed/:id/offer` | поставщик | оболочка, форма | готов |
| 28 | D | offers | `#/offers` | `myOffersPage` | `GET …/offers` | поставщик | свой раздел меню | готов |
| 29 | D | saved | `#/saved` | `savedPage` | `GET …/feed?scope=saved` | поставщик | свой раздел меню | готов |
| 30 | D | supplier-analytics | `#/analytics` | `analyticsPage` | `GET …/analytics` | поставщик | показатели | готов |
| 31 | D | supplier-company | `#/company`, `#/plan` | `companyPage`, `planPage` | `GET …/supplier-profile` | поставщик | вкладки | готов |
| 32 | D | guest | `#/request-invite/:token` | `requestInvitePage`, `guests.js` | `POST /v1/public/guest-answers/look`, `…/send` | по одноразовой ссылке | общие стили | ограничен: выключен до ответа юриста |
| 33 | E | notifications | `#/notifications` | `notificationsPage` | `GET /v1/rfq/notifications` | участник | оболочка | готов |
| 34 | E | legal | `#/docs/:name` | `docPage` | `GET /v1/public/legal` | гость | оболочка, тексты не менялись | готов |
| 35 | E | help | `#/help` | `helpPage` | - | гость | покупателю, поставщику, общие вопросы, правила | частично: формы обращений в поддержку нет |

## Страницы сайта, которых нет в макете

Получили ту же оболочку: восстановление пароля, второй фактор, приглашения сотрудников и поставщиков, жалобы, перенос заявки, персональные данные, установка на телефон, списки позиций и их версии, сводка закупок, страницы модератора (заявки, компании, подбор, жалобы, отзывы, возражения, риски, тарифы, показатели), ошибка и загрузка.

После TAP-188 все экраны выглядят по прототипу. Новая страница: `#/docs` - «Правила и конфиденциальность», список документов площадки. Прототипные «Все экраны», «Интерактивная концепция» и вымышленные компании не перенесены.
