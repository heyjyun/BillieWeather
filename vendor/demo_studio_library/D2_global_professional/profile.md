# D2 Global Professional - Sofia Marchetti (London to New York)

**BillieWeather Synthetic Financial Dataset** - profile `D2` (D2_global_professional). **All people, businesses, banks, account numbers, customers and suppliers are fictional and the data is synthetic.** Brand names appear only as card-transaction text.

- Reference date (`as_of`): 2026-11-30 - history 2021-12-01 to 2026-11-30, evaluation future 2026-12-01 to 2027-02-28
- Profile (import) currency: USD; generator 1.2.0; base seed 20261201
- Dataset kind: demo

## Narrative

Sofia Marchetti (fictional), 31, is a management consultant at Altwell Partners (fictional). She lives in London (GBP current account and
ISA-style savings, monthly payroll on the 25th, GBP 68k rising to 76k, a March bonus of 12-18%) until she relocates to New York in
February 2024 on an internal transfer. After the move she is paid semi-monthly in USD ($168k, then $176k), pays $4,200 rent plus a broker
fee, and holds Hudson Crest checking, savings and a travel card (all USD, loaded from bank CSVs) plus Meridian global brokerage. Her GBP
savings are converted to USD in three tranches (Mar 2024, Oct 2024, Jun 2025) at different rates; a EUR account at Banca Lumen receives a
share of family rental proceeds and funds Christmas in Milan each year; a multi-currency wallet (WISE TRANSFER) carries conversions. A
Tokyo client project (Sep-Nov 2025) produces JPY card charges and a per-diem reimbursement. UK self-assessment (HMRC Jan 2025) and US tax
payments follow. GBP and EUR activity is loaded through financial_ledger.csv; the USD accounts are bank CSV imports.

## Capability exercise

Multi-currency balances and conversion, cross-border transfer matching (one leg in each currency, ledger leg linked to a bank row),
international merchant descriptors (Italian, Japanese romanised and kana, Dutch-free UK/US), FX gains and losses on three
conversion tranches, bonus seasonality, a relocation regime change (structural break for forecasting).

## Accounts

| key | name | type | currency | import path | opened |
|---|---|---|---|---|---|
| gcur | Thameslink Current Account | checking | GBP | ledger | 2021-12-01 |
| gsav | Thameslink Savings ISA | savings | GBP | ledger | 2021-12-01 |
| wise | Multi-currency transfer wallet | payment_app | GBP | ledger | 2021-12-01 |
| eur | Banca Lumen Conto EUR | checking | EUR | ledger | 2021-12-01 |
| usdchk | Hudson Crest Checking | checking | USD | bank_csv | 2024-01-08 |
| usdsav | Hudson Crest Savings | savings | USD | bank_csv | 2024-01-08 |
| card | Hudson Crest Sapphire Travel Card | credit_card | USD | bank_csv | 2024-01-08 |
| broker | Meridian Global Brokerage | investment | USD | snapshot_only | 2021-12-01 |

## Events (history only)

Facts dated on or before `as_of`. Anything scheduled after `as_of` is evaluation-only and listed in `evaluation/events.csv`.

| date | end | type | description |
|---|---|---|---|
| 2023-04-01 | 2023-04-01 | income_raise | UK salary GBP 68k -> 76k |
| 2024-02-05 | 2024-03-15 | relocation | Relocation London -> New York: new USD accounts, allowance, broker fee, deposit, payroll switches to USD |
| 2024-03-06 | 2024-03-06 | fx_conversion | GBP 20,000 savings converted to USD |
| 2024-10-08 | 2024-10-08 | fx_conversion | GBP 15,000 savings converted to USD |
| 2025-01-28 | 2025-01-28 | tax_payment | HMRC self-assessment payment on remaining UK income |
| 2025-03-01 | 2025-03-01 | income_raise | US salary $168k -> $176k |
| 2025-06-10 | 2025-06-10 | fx_conversion | GBP 15,000 savings converted to USD |
| 2025-09-01 | 2025-11-14 | client_project | Tokyo client project: JPY per-diem expenses on the card, reimbursed through payroll |
| 2025-12-18 | 2026-01-03 | family_travel | Christmas in Milan each year (EUR spending) |

## Files and roles

- `accounts.csv` and `bank_statements/<account>/<account>_<year>.csv`: import files (history only, no labels).
- `financial_ledger.csv`: manual ledger entries for non-profile-currency accounts (if present).
- `receivable_invoices.csv`, `receivable_payments.csv`, `recurring_bills.csv`, `budgets.csv`, `fixed_assets.csv`, `asset_valuations.csv`: supporting import data (if present).
- `assets_and_liabilities.csv`: month-end snapshots for reporting/reconciliation; not an import file.
- `evaluation/`: EVALUATION ONLY, never import (expected results, future 90 days, ground truth, anomalies, parameters).

## Counts (history)

- transactions_history: 1889
- ledger_entries_history: 1301
- invoices: 0
- accounts: 8
