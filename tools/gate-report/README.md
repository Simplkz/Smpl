# GATE report

Weekly report on the Concierge pilot against the GATE 1 and GATE 2 criteria (roadmap task B3). Node.js 20+ only, no packages.

```
node tools/gate-report/gate-report.mjs <pilot-journal.xlsx | folder with requests.csv, quotes.csv, suppliers.csv[, interviews.csv]>
node tools/gate-report/test/check.mjs
```

- `template/pilot-journal.xlsx` — the pilot journal to copy into the encrypted pilot folder. Private sheets (companies, consents, disclosures, requests from participants) are never read; the report reads only the sheets named `… (requests)`, `… (quotes)`, `… (suppliers)`, `… (interviews)`.
- `template/*.csv` — the same four tables as empty CSV files. `test/fixtures/` — synthetic tables and their workbook copy for the tests.
- `make-journal.py` rebuilds both workbooks (needs Python with openpyxl); run it after changing the columns.
- Real data is refused inside this repository. Only pseudonyms and codes are accepted; free text, e-mails and phone numbers stop the report.
- The output is aggregates only. The GATE decision stays with the founder.

Table format, definitions and thresholds (in Russian): [docs/GATE_METRICS.md](../../docs/GATE_METRICS.md). Journal setup: [docs/gate0/JOURNAL_SETUP.md](../../docs/gate0/JOURNAL_SETUP.md).
