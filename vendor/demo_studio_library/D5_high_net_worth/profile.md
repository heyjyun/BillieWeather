# D5 High Net Worth - Helena Vos (San Francisco and Amsterdam)

**BillieWeather Synthetic Financial Dataset** - profile `D5` (D5_high_net_worth). **All people, businesses, banks, account numbers, customers and suppliers are fictional and the data is synthetic.** Brand names appear only as card-transaction text.

- Reference date (`as_of`): 2026-11-30 - history 2021-12-01 to 2026-11-30, evaluation future 2026-12-01 to 2027-02-28
- Profile (import) currency: USD; generator 1.2.0; base seed 20261201
- Dataset kind: demo

## Narrative

Helena Vos (fictional), 56, is a former software executive turned board member, angel investor and landlord, living in San Francisco and
keeping an Amsterdam apartment. Income: quarterly director fees, brokerage dividends and money-market interest (yields rising with
2022-2023 rates), net Oakland condo rent after an 8% management fee, Amsterdam medium-term rental from 2024 (EUR, seasonal), and a
liquidity event in July 2022 (secondary share sale, $2.4M) followed by large estimated tax payments. Liabilities: a 2.875% primary
residence mortgage (about $1.42M at window start), an Oakland rental mortgage and, from June 2023, a EUR 690k mortgage on the Amsterdam
apartment (EUR 1.15M, 3.9%, transfer tax). The Presidio Wealth brokerage follows a seeded path calibrated to annual index returns and the
allocation shifts from 60/40 to 50/50 in March 2024. Home values follow annual appreciation rates (San Francisco slightly down in
2022-23), cars depreciate straight-line. Expenses: CA property tax (Apr 10 / Dec 10), HOA, insurance, household staff payroll, club dues,
December charitable gifts, an art-auction purchase (Nov 2024, anomaly-sized) and EUR travel. EUR activity is loaded through
financial_ledger.csv; the USD accounts are bank CSV imports.

## Capability exercise

Net worth and asset/liability management with three amortising loans (one in EUR), investment performance and an allocation shift,
multi-currency assets, rental income tracking, large irregular cash events and tax payments, anomaly-sized purchases.

## Accounts

| key | name | type | currency | import path | opened |
|---|---|---|---|---|---|
| chk | Golden Gate Private Checking | checking | USD | bank_csv | 2021-12-01 |
| mm | Golden Gate Private Money Market | savings | USD | bank_csv | 2021-12-01 |
| card | Golden Gate Private Visa Infinite | credit_card | USD | bank_csv | 2021-12-01 |
| nl | Keizersbank Betaalrekening | checking | EUR | ledger | 2021-12-01 |
| brk | Presidio Wealth Brokerage | investment | USD | snapshot_only | 2021-12-01 |
| angel | Angel Investments (SAFE and notes) | investment | USD | snapshot_only | 2021-12-01 |
| mort1 | Primary Residence Mortgage | loan | USD | snapshot_only | 2021-12-01 |
| mort2 | Oakland Condo Mortgage | loan | USD | snapshot_only | 2021-12-01 |
| mortnl | Amsterdam Apartment Mortgage (EUR) | loan | EUR | snapshot_only | 2023-06-15 |

## Events (history only)

Facts dated on or before `as_of`. Anything scheduled after `as_of` is evaluation-only and listed in `evaluation/events.csv`.

| date | end | type | description |
|---|---|---|---|
| 2022-07-12 | 2022-09-15 | liquidity_event | Secondary sale of startup shares $2.4M, followed by large estimated tax payments |
| 2023-06-15 | 2023-06-15 | property_purchase | Amsterdam apartment EUR 1.15M, 60% EUR mortgage, Dutch transfer tax |
| 2023-11-09 | 2023-11-09 | vehicle_purchase | Second vehicle purchased |
| 2024-03-01 | 2024-03-01 | rental_start | Amsterdam medium-term rental begins |
| 2024-03-08 | 2024-03-08 | allocation_change | Brokerage 60/40 -> 50/50 (sell equities, buy Treasuries; realises gains) |
| 2024-11-14 | 2024-11-14 | large_purchase | Art auction purchase $185,000 |
| 2025-12-15 | 2025-12-15 | annual_gift | Donor-advised fund gift each December |

## Files and roles

- `accounts.csv` and `bank_statements/<account>/<account>_<year>.csv`: import files (history only, no labels).
- `financial_ledger.csv`: manual ledger entries for non-profile-currency accounts (if present).
- `receivable_invoices.csv`, `receivable_payments.csv`, `recurring_bills.csv`, `budgets.csv`, `fixed_assets.csv`, `asset_valuations.csv`: supporting import data (if present).
- `assets_and_liabilities.csv`: month-end snapshots for reporting/reconciliation; not an import file.
- `evaluation/`: EVALUATION ONLY, never import (expected results, future 90 days, ground truth, anomalies, parameters).

## Counts (history)

- transactions_history: 2895
- ledger_entries_history: 458
- invoices: 0
- accounts: 9
