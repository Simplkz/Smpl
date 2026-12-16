# GATE report

Weekly report on the Concierge pilot against the GATE 1 and GATE 2 criteria (roadmap task B3). Node.js 20+ only, no packages.

```
node tools/gate-report/gate-report.mjs <folder with requests.csv, quotes.csv, suppliers.csv[, interviews.csv]>
node tools/gate-report/test/check.mjs
```

- `template/` — empty tables to copy into the encrypted pilot folder. `test/fixtures/` — synthetic tables for the tests.
- Real tables are refused inside this repository. Only pseudonyms and codes are accepted; free text, e-mails and phone numbers stop the report.
- The output is aggregates only. The GATE decision stays with the founder.

Table format, definitions and thresholds (in Russian): [docs/GATE_METRICS.md](../../docs/GATE_METRICS.md).
