# research/ — шаблоны и обезличенные выводы

**Здесь только:**
- шаблоны;
- синтетические примеры;
- необратимо обезличенные агрегаты (например, «8 из 12 покупателей закупают крепёж еженедельно»).

**Сюда нельзя:**
- названия компаний-участников и имена людей;
- телефоны и email;
- БИН и ИИН;
- тексты реальных заявок и КП;
- аудиозаписи и заметки интервью;
- скриншоты переписки.

Это хранится в журнале пилота вне Git ([docs/gate0/OPERATOR_PROCEDURE.md](../docs/gate0/OPERATOR_PROCEDURE.md), раздел 8). Папки `research/private/` и файлы `*.private.*` исключены через `.gitignore` на случай ошибки. Исключение не заменяет правило: реальные данные в репозиторий не копировать.

| Файл | Что это |
|---|---|
| [interviews-short.md](interviews-short.md) | **Действующий:** короткие разговоры с 5 покупателями и 5 поставщиками |
| [synthetic-scenarios.md](synthetic-scenarios.md) | Разбор десяти **выдуманных** сценариев: гипотезы, FAQ, тесты помощника, план интервью. Не доказательство спроса |
| [interview-buyer.md](interview-buyer.md) | Сценарий интервью покупателя |
| [interview-supplier.md](interview-supplier.md) | Сценарий интервью поставщика |
| [interview-record-template.md](interview-record-template.md) | Шаблон обезличенной записи интервью |
| [pilot-journal.xlsx](../tools/gate-report/template/pilot-journal.xlsx) | Шаблон журнала пилота (заполняется вне Git, в зашифрованной папке — [JOURNAL_SETUP.md](../docs/gate0/JOURNAL_SETUP.md)) |
