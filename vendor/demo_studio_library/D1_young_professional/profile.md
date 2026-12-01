# D1 Young Professional - Jordan Ellis (Chicago, IL)

**BillieWeather Synthetic Financial Dataset** - profile `D1` (D1_young_professional). **All people, businesses, banks, account numbers, customers and suppliers are fictional and the data is synthetic.** Brand names appear only as card-transaction text.

- Reference date (`as_of`): 2026-11-30 - history 2021-12-01 to 2026-11-30, evaluation future 2026-12-01 to 2027-02-28
- Profile (import) currency: USD; generator 1.2.0; base seed 20261201
- Dataset kind: demo

## Narrative

Jordan Ellis (fictional), 25 at the start of the window, is a junior operations analyst at Corvane Systems (fictional) renting a studio in
Logan Square, Chicago, using transit and no car. A federal student loan (about $27,000) was in forbearance and resumes in October 2023.
Pay is semi-monthly ($62,000, a 3.5% merit raise each March, promotion to Product Analyst in April 2024 at $84,000, annual bonuses from
2024). The savings transfer doubles after the promotion. In August 2024 Jordan moves to a one-bedroom ($1,850), paying a deposit and
moving costs; the old deposit comes back six weeks later and the card revolves for two months. Other events: dental emergency
(Nov 2023), laptop (Mar 2024), Japan trip (Apr 2025, JPY-denominated card charges with foreign fees), wedding-guest season (summer 2025),
a December holiday peak every year. Accounts: Lakeshore Federal checking and high-yield savings, Northbeam Rewards Visa, a Corvane 401(k)
and Brightpath Roth IRA (snapshot-only investments) and the student loan (liability).

## Capability exercise

Classification (Uber trips vs Uber Eats, Amazon marketplace, Apple billing, Venmo and Zelle in several roles, payroll deposit, card
payment, merchant refunds), recurring detection with a price change (Netflix, Spotify, rent), transfer matching (savings, card
payments, Roth contributions), budget overrun at the move, steady-income forecasting with a step change after the promotion, net-worth growth.

## Accounts

| key | name | type | currency | import path | opened |
|---|---|---|---|---|---|
| chk | Lakeshore Federal Checking | checking | USD | bank_csv | 2021-12-01 |
| sav | Lakeshore High-Yield Savings | savings | USD | bank_csv | 2021-12-01 |
| card | Northbeam Rewards Visa | credit_card | USD | bank_csv | 2021-12-01 |
| k401 | Corvane 401(k) | investment | USD | snapshot_only | 2021-12-01 |
| roth | Brightpath Roth IRA | investment | USD | snapshot_only | 2021-12-01 |
| brk | Brightpath Taxable Brokerage | investment | USD | snapshot_only | 2021-12-01 |
| sloan | Federal Student Loan | loan | USD | snapshot_only | 2021-12-01 |

## Events (history only)

Facts dated on or before `as_of`. Anything scheduled after `as_of` is evaluation-only and listed in `evaluation/events.csv`.

| date | end | type | description |
|---|---|---|---|
| 2023-10-01 | 2023-10-01 | loan_resumes | Student-loan forbearance ends; payments resume |
| 2023-11-14 | 2023-11-14 | medical_emergency | Dental emergency $1,180 on the card |
| 2024-03-09 | 2024-03-09 | large_purchase | Laptop purchase on the card |
| 2024-04-01 | 2024-04-01 | income_raise | Promotion to Product Analyst, salary $84,000; savings transfer rises to $600 |
| 2024-07-28 | 2024-09-25 | housing_move | Move to one-bedroom: deposit, moving costs, rent $1,850, old deposit refunded, card revolves |
| 2025-01-01 | 2025-01-01 | price_change | Netflix price increase 15.49 -> 17.99 |
| 2025-04-05 | 2025-04-16 | trip | Japan trip: flights, JPY card charges, foreign transaction fees |
| 2025-06-01 | 2025-09-15 | wedding_season | Three weddings: travel, lodging, gifts, attire |
| 2025-12-01 | 2025-12-31 | seasonal_peak | Holiday spending peak (recurs each December) |

## Files and roles

- `accounts.csv` and `bank_statements/<account>/<account>_<year>.csv`: import files (history only, no labels).
- `financial_ledger.csv`: manual ledger entries for non-profile-currency accounts (if present).
- `receivable_invoices.csv`, `receivable_payments.csv`, `recurring_bills.csv`, `budgets.csv`, `fixed_assets.csv`, `asset_valuations.csv`: supporting import data (if present).
- `assets_and_liabilities.csv`: month-end snapshots for reporting/reconciliation; not an import file.
- `evaluation/`: EVALUATION ONLY, never import (expected results, future 90 days, ground truth, anomalies, parameters).

## Counts (history)

- transactions_history: 3057
- ledger_entries_history: 0
- invoices: 0
- accounts: 7
