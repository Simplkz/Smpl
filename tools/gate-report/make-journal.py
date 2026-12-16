"""Builds the pilot journal workbook (template) and its synthetic test copy.

    python tools/gate-report/make-journal.py

Writes tools/gate-report/template/pilot-journal.xlsx (empty, for the operator) and
tools/gate-report/test/fixtures/journal.xlsx (the synthetic CSV fixtures, for the tests).
Needs openpyxl. The real journal lives only in the operator's encrypted folder, never in Git.
"""
import csv
from datetime import datetime
from pathlib import Path

from openpyxl import Workbook
from openpyxl.comments import Comment
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.worksheet.datavalidation import DataValidation

HERE = Path(__file__).resolve().parent
FONT = "Arial"
REASONS = "no_quotes,price,lead_time,out_of_stock,not_relevant,buyer_cancelled,buyer_silent,supplier_silent,prohibited,not_b2b,unclear,duplicate,other"

PRIVATE_FILL = PatternFill("solid", start_color="FCE4E4")
REPORT_FILL = PatternFill("solid", start_color="DDEFEF")
HEAD_FONT = Font(name=FONT, bold=True)
BODY_FONT = Font(name=FONT)
THIN = Border(bottom=Side(style="thin", color="999999"))

# (column, width, kind, note). kind: text | date | datetime | int | list:<values>
REPORT_SHEETS = {
    "Заявки (requests)": [
        ("id", 9, "text", "Псевдоним заявки: R-001, R-002…"),
        ("buyer", 9, "text", "Псевдоним покупателя из листа «Компании». Связанные компании — один псевдоним"),
        ("category", 18, "text", "Категория, коротко: Стройматериалы"),
        ("received", 12, "date", "Дата получения"),
        ("status", 11, "list:new,rejected,test,duplicate,sent,closed,cancelled",
         "new — не разобрана; rejected — отклонена до рассылки; test, duplicate — не считаются; sent — разослана; closed — работа закончена; cancelled — покупатель отменил"),
        ("sent_at", 17, "datetime", "Когда разослана поставщикам (время Актобе)"),
        ("quotes_due", 12, "date", "Срок приёма КП, если назван"),
        ("reason", 16, "list:" + REASONS, "Код причины отказа или неуспеха"),
        ("selected", 10, "list:yes,no,unknown", "Выбрал ли покупатель поставщика"),
        ("contact", 10, "list:yes,no,unknown", "Обе стороны подтвердили, что связались по реальной потребности"),
        ("purchase", 10, "list:yes,partial,no,unknown", "Покупатель добровольно подтвердил внешнюю закупку"),
        ("operator_min", 13, "int", "Минуты оператора на заявку"),
    ],
    "КП (quotes)": [
        ("request", 9, "text", "Псевдоним заявки"),
        ("supplier", 9, "text", "Псевдоним поставщика"),
        ("received_at", 17, "datetime", "Когда пришло КП"),
        ("relevant", 10, "list:yes,no", "Подходит ли КП под заявку"),
        ("reason", 16, "list:" + REASONS, "Код, если КП нерелевантно"),
    ],
    "Поставщики (suppliers)": [
        ("id", 9, "text", "Псевдоним поставщика: S-001…"),
        ("categories", 30, "text", "Категории через |, например Стройматериалы|Хозтовары"),
        ("status", 11, "list:ready,declined,inactive", "ready — готов отвечать; declined — отказался; inactive — пропал"),
    ],
    "Интервью (interviews)": [
        ("id", 9, "text", "Псевдоним интервью: I-001…"),
        ("role", 10, "list:buyer,supplier", "С кем интервью"),
        ("date", 12, "date", "Дата"),
        ("problem", 10, "list:yes,partial,no", "Подтвердил ли собеседник проблему"),
    ],
}

PRIVATE_SHEETS = {
    "Компании": [
        ("Псевдоним", 11), ("Роль (покупатель / поставщик)", 16), ("Название компании", 28),
        ("БИН / ИИН ИП (только если нужен для проверки)", 18), ("Контактное лицо", 22), ("Должность", 16),
        ("Телефон", 16), ("Email", 24), ("Канал связи", 14), ("Связанные компании (тот же псевдоним)", 22),
    ],
    "Согласия": [
        ("Номер (C-001)", 11), ("Псевдоним", 11), ("Вид: уведомление / покупатель / поставщик / раскрытие / интервью", 24),
        ("Версия текста", 14), ("Дата и время", 17), ("Канал (почта / мессенджер / бумага)", 18),
        ("Заявка (для раскрытия)", 12), ("Отозвано (дата)", 14),
    ],
    "Раскрытия": [
        ("Номер (D-001)", 11), ("Заявка", 9), ("Чьи контакты (псевдоним)", 14), ("Кому переданы (псевдоним)", 14),
        ("Согласие (C-…)", 12), ("Дата и время", 17), ("Канал", 14),
    ],
    "Запросы участников": [
        ("Дата", 12), ("Псевдоним", 11), ("Запрос: какие данные / исправить / отозвать согласие / жалоба", 26),
        ("Что сделано", 30), ("Дата ответа", 12),
    ],
}

LEGEND = [
    ("Журнал Concierge-пилота TAP B2B", True),
    ("Хранить только в зашифрованной папке пилота, вне OneDrive и других облаков. Не загружать в Git, чаты и ИИ.", False),
    ("", False),
    ("Листы с розовыми заголовками — закрытые: здесь настоящие названия, контакты и согласия.", False),
    ("Листы с бирюзовыми заголовками — обезличенные: только псевдонимы и коды. Их читает отчёт по GATE.", False),
    ("Заполняются строки под заголовками. Заголовки не переименовывать. Подсказка к колонке — в примечании к заголовку.", False),
    ("", False),
    ("Отчёт раз в неделю:  node tools/gate-report/gate-report.mjs <путь к этому файлу>", True),
    ("Отчёт читает только бирюзовые листы и выводит итоговые числа — их можно показывать.", False),
    ("", False),
    ("Пример строки листа «Заявки (requests)»:", True),
    ("R-001 · B-001 · Стройматериалы · 2026-12-01 · closed · 2026-12-01 10:00 · 2026-12-03 · (пусто) · yes · yes · unknown · 40", False),
    ("Пример строки листа «КП (quotes)»:  R-001 · S-002 · 2026-12-01 14:00 · yes · (пусто)", False),
    ("", False),
    ("Определения и пороги GATE: docs/GATE_METRICS.md. Процедура оператора: docs/gate0/OPERATOR_PROCEDURE.md.", False),
]


def header(ws, row, names_widths, fill):
    for col, (name, width) in enumerate(names_widths, start=1):
        c = ws.cell(row=row, column=col, value=name)
        c.font, c.fill, c.border = HEAD_FONT, fill, THIN
        c.alignment = Alignment(wrap_text=True, vertical="top")
        ws.column_dimensions[c.column_letter].width = width
    ws.freeze_panes = ws.cell(row=row + 1, column=1)


def build(path, data=None):
    wb = Workbook()
    legend = wb.active
    legend.title = "Как вести"
    legend.column_dimensions["A"].width = 120
    for i, (text, bold) in enumerate(LEGEND, start=1):
        legend.cell(row=i, column=1, value=text).font = Font(name=FONT, bold=bold, size=12 if i == 1 else 10)

    for name, columns in PRIVATE_SHEETS.items():
        ws = wb.create_sheet(name)
        header(ws, 1, columns, PRIVATE_FILL)
        ws.sheet_properties.tabColor = "E06666"

    for name, columns in REPORT_SHEETS.items():
        ws = wb.create_sheet(name)
        ws.sheet_properties.tabColor = "45B5AA"
        header(ws, 1, [(c, w) for c, w, _, _ in columns], REPORT_FILL)
        for col, (_, _, kind, note) in enumerate(columns, start=1):
            cell = ws.cell(row=1, column=col)
            cell.comment = Comment(note, "TAP B2B")
            letter = cell.column_letter
            rng = f"{letter}2:{letter}2000"
            if kind.startswith("list:"):
                dv = DataValidation(type="list", formula1=f'"{kind[5:]}"', allow_blank=True)
                dv.error, dv.errorTitle = "Выберите значение из списка", "Код"
                ws.add_data_validation(dv)
                dv.add(rng)
            fmt = {"date": "yyyy-mm-dd", "datetime": "yyyy-mm-dd hh:mm", "int": "0"}.get(kind)
            for r in range(2, 202):
                c = ws.cell(row=r, column=col)
                c.font = BODY_FONT
                if fmt:
                    c.number_format = fmt
        if data:
            table = name[name.index("(") + 1:-1]
            for r, row in enumerate(data.get(table, []), start=2):
                for col, (column, _, kind, _) in enumerate(columns, start=1):
                    value = row.get(column, "")
                    if value == "":
                        continue
                    if kind == "date":
                        value = datetime.strptime(value, "%Y-%m-%d")
                    elif kind == "datetime":
                        value = datetime.strptime(value, "%Y-%m-%d %H:%M")
                    elif kind == "int":
                        value = int(value)
                    ws.cell(row=r, column=col, value=value)

    if data:
        # Private rows are made up and must be ignored by the report.
        wb["Компании"].append(["B-001", "покупатель", "ТОО «Пример»", "", "Иван Примеров", "снабженец",
                               "+7 700 000 00 00", "test@example.kz", "почта", ""])
        wb["Согласия"].append(["C-001", "B-001", "покупатель", "buyer-ru-0.1", datetime(2026, 12, 1, 9, 30), "почта", "", ""])
    wb.save(path)


def read_fixtures():
    data = {}
    for table in ("requests", "quotes", "suppliers", "interviews"):
        with open(HERE / "test" / "fixtures" / f"{table}.csv", encoding="utf-8") as f:
            sample = f.readline()
            f.seek(0)
            data[table] = list(csv.DictReader(f, delimiter=";" if sample.count(";") > sample.count(",") else ","))
    return data


if __name__ == "__main__":
    build(HERE / "template" / "pilot-journal.xlsx")
    build(HERE / "test" / "fixtures" / "journal.xlsx", read_fixtures())
    print("written: template/pilot-journal.xlsx, test/fixtures/journal.xlsx")
