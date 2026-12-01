# D6 Financial Stress - Tanya Brooks (Columbus, OH)

**BillieWeather Synthetic Financial Dataset** - profile `D6` (D6_financial_stress). **All people, businesses, banks, account numbers, customers and suppliers are fictional and the data is synthetic.** Brand names appear only as card-transaction text.

- Reference date (`as_of`): 2026-11-30 - history 2021-12-01 to 2026-11-30, evaluation future 2026-12-01 to 2027-02-28
- Profile (import) currency: USD; generator 1.2.0; base seed 20261201
- Dataset kind: demo

## Narrative

Tanya Brooks (fictional), 41, is a single parent of two and a warehouse shift supervisor at Ridgeway Distribution (fictional) in Columbus,
OH. Phase 1 (to Jun 2023): stable but thin biweekly pay ($1,780 net), about ten days of cash buffer, cards near 30% utilised. Phase 2
(Jul 2023 - Dec 2024): overtime cut (-15%), rent up 9% at renewal, a $2,850 transmission repair on the card, children's orthodontics on a
BNPL plan, utilisation creeping past 70%, minimum payments only, the first late fee in Oct 2024, overdraft and NSF fees. Phase 3 (Jan -
Aug 2025): layoff in Feb 2025, state unemployment benefits (weekly, 26 weeks), food-delivery gig payouts, a 401(k) hardship withdrawal, a
payday-style cash advance, missed card payments while cash is genuinely short (30- and 60-day delinquencies, cured when the hardship withdrawal arrives). Phase 4 (Sep 2025 onward): a new, lower-paid job
($1,640 biweekly), a consolidation loan in Jan 2026 that pays off both cards (utilisation drops, an amortising loan appears), fragile
budget discipline.

## Capability exercise

Short-horizon cash forecasting, financial-distress signals, budget overruns, recurring obligations, rising debt, delinquency and fee anomalies,
income-source change (classification of unemployment benefits and gig income), recovery trajectory.

## Accounts

| key | name | type | currency | import path | opened |
|---|---|---|---|---|---|
| chk | Buckeye Community Checking | checking | USD | bank_csv | 2021-12-01 |
| sav | Buckeye Community Savings | savings | USD | bank_csv | 2021-12-01 |
| card1 | Arcway Platinum Visa | credit_card | USD | bank_csv | 2021-12-01 |
| card2 | StoreLine Retail Card | credit_card | USD | bank_csv | 2021-12-01 |
| auto | Auto Loan (2016 sedan) | loan | USD | snapshot_only | 2021-12-01 |
| payday | Payday cash advance | loan | USD | snapshot_only | 2025-04-03 |
| consol | Debt consolidation loan | loan | USD | snapshot_only | 2026-01-15 |

## Events (history only)

Facts dated on or before `as_of`. Anything scheduled after `as_of` is evaluation-only and listed in `evaluation/events.csv`.

| date | end | type | description |
|---|---|---|---|
| 2023-07-01 | 2023-07-01 | income_cut | Overtime cut: pay down about 15% |
| 2023-07-01 | 2023-07-01 | rent_increase | Rent renewal +9% |
| 2023-08-02 | 2026-11-30 | informal_support | Occasional Zelle transfers from a relative cover overdrafts (informal support, history only) |
| 2023-10-09 | 2023-10-09 | car_repair | Transmission repair $2,850 on the card |
| 2024-02-05 | 2025-01-05 | bnpl_plan | Child's orthodontics on a BNPL plan (12 payments) |
| 2024-10-08 | 2024-10-08 | delinquency | First late fee on a card |
| 2025-02-07 | 2025-02-07 | layoff | Laid off from Ridgeway Distribution |
| 2025-03-04 | 2025-08-26 | benefits | State unemployment benefits, weekly for 26 weeks |
| 2025-03-07 | 2025-12-26 | gig_income | Food-delivery gig payouts (weekly, volatile) |
| 2025-03-10 | 2025-06-30 | delinquency | Skipped card payments: 30- and 60-day delinquencies |
| 2025-04-03 | 2025-04-17 | cash_advance | Payday-style cash advance repaid with a fee |
| 2025-04-14 | 2025-04-14 | retirement_withdrawal | 401(k) hardship withdrawal, taxed |
| 2025-09-12 | 2025-09-12 | new_job | New job (logistics coordinator), lower pay |
| 2026-01-15 | 2026-01-15 | debt_consolidation | Consolidation loan pays off both cards |

## Files and roles

- `accounts.csv` and `bank_statements/<account>/<account>_<year>.csv`: import files (history only, no labels).
- `financial_ledger.csv`: manual ledger entries for non-profile-currency accounts (if present).
- `receivable_invoices.csv`, `receivable_payments.csv`, `recurring_bills.csv`, `budgets.csv`, `fixed_assets.csv`, `asset_valuations.csv`: supporting import data (if present).
- `assets_and_liabilities.csv`: month-end snapshots for reporting/reconciliation; not an import file.
- `evaluation/`: EVALUATION ONLY, never import (expected results, future 90 days, ground truth, anomalies, parameters).

## Counts (history)

- transactions_history: 2531
- ledger_entries_history: 0
- invoices: 0
- accounts: 7
