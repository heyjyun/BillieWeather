# D4 Small Business Owner - Hearth & Grain Bakery LLC (Portland, OR)

**BillieWeather Synthetic Financial Dataset** - profile `D4` (D4_small_business_bakery). **All people, businesses, banks, account numbers, customers and suppliers are fictional and the data is synthetic.** Brand names appear only as card-transaction text.

- Reference date (`as_of`): 2026-11-30 - history 2021-12-01 to 2026-11-30, evaluation future 2026-12-01 to 2027-02-28
- Profile (import) currency: USD; generator 1.2.0; base seed 20261201
- Dataset kind: demo

## Narrative

Hearth & Grain Bakery LLC (fictional), owner Lena Novak, is a bakery-cafe in Portland, OR with 9-14 employees and a growing wholesale
bread business. Retail sales arrive as daily card-processor deposits (T+1, weekends batched to Monday) with day-of-week and monthly
seasonality (December x1.35, January x0.80, summer farmers-market uplift). Wholesale invoices (Net 30): Greenleaf Grocery Co-op
(reliable, about a third of wholesale), Fernway Cafes (occasionally late, one disputed order with a credit memo), Alder Hotel Group
(chronically late, sometimes pays two invoices at once), Copperpot Restaurant Group (deteriorating through 2025, defaults Sep 2025,
written off Dec 2025, small 2026 recovery net of a 30% agency fee), Riverbend School District catering (public sector, slow but reliable)
and Pine & Plow Market (new in Sep 2026). Costs: flour mill, dairy, packaging and coffee suppliers, biweekly payroll with quarterly
payroll-tax deposits, rent with a January CPI escalator, gas-heavy utilities, waste hauling, repairs, linen service, an equipment lease,
insurance, licences, marketing and supplies, a leased delivery van, an SBA-style equipment loan (originated Mar 2022, 7.25%, variable
reset to 9.0% in Mar 2024) that financed an $88,500 deck oven and mixer carried as a depreciating fixed asset (10-year straight line) and a line of credit (opened 2025) drawn in the Jan-Feb slump. A duplicate supplier bill was paid twice in
Aug 2024 and refunded. Staff payroll is about 30% of revenue, rent about 8%, ingredients and packaging about 29% and the other operating
costs about 19%, so the bakery earns roughly 10-14% before owner pay. The owner takes a biweekly draw to a personal checking account,
quarterly owner tax distributions funded from the tax reserve in business savings, and a profit-based quarterly distribution that leaves
a working balance in the operating account; surplus personal cash goes to a brokerage account.

## Capability exercise

Seasonal revenue forecasting, AR aging, late payment and default, expected credit loss vs realised loss, customer concentration, AP
timing, payroll recurrence, loan amortisation with a rate reset, a duplicate supplier bill anomaly, short-horizon cash forecasting, customers above
and below the 3-settled-invoice threshold.

## Accounts

| key | name | type | currency | import path | opened |
|---|---|---|---|---|---|
| op | Willamette Commerce Operating Checking | checking | USD | bank_csv | 2021-12-01 |
| bsav | Willamette Commerce Business Savings | savings | USD | bank_csv | 2021-12-01 |
| pchk | Willamette Commerce Personal Checking | checking | USD | bank_csv | 2021-12-01 |
| obrk | Brightpath Brokerage (owner, personal) | investment | USD | snapshot_only | 2021-12-01 |
| bcard | Willamette Business Visa | credit_card | USD | bank_csv | 2021-12-01 |
| eqloan | Equipment Loan (oven and mixer) | loan | USD | snapshot_only | 2022-03-15 |
| loc | Revolving Line of Credit | credit_card | USD | snapshot_only | 2025-01-02 |

## Events (history only)

Facts dated on or before `as_of`. Anything scheduled after `as_of` is evaluation-only and listed in `evaluation/events.csv`.

| date | end | type | description |
|---|---|---|---|
| 2022-03-01 | 2022-03-01 | price_increase | Menu price increase (inflation) |
| 2022-03-15 | 2022-03-15 | loan_origination | Equipment loan $92,000 originated (7 years, 7.25%) |
| 2023-03-20 | 2023-03-20 | compliance_cost | Health-inspection fix $3,200 |
| 2024-01-01 | 2025-12-31 | growth | Catering growth spurt |
| 2024-03-01 | 2024-03-01 | lease_start | Second delivery van leased |
| 2024-03-15 | 2024-03-15 | rate_reset | Variable-rate reset 7.25% -> 9.0% |
| 2024-08-12 | 2024-08-29 | ap_error | Cascade Milling bill paid twice, refunded |
| 2025-01-01 | 2025-02-28 | seasonal_slump | Working-capital crunch covered by the line of credit (recurs each Jan-Feb) |
| 2025-01-02 | 2025-01-02 | credit_line | Line of credit opened; drawn in the Jan-Feb slump |
| 2025-07-01 | 2025-07-01 | wage_increase | Oregon minimum wage step each July (payroll share ratio steps up) |
| 2025-09-01 | 2025-12-15 | customer_default | Copperpot defaults; written off Dec 2025; 2026 agency recovery net of 30% fee |

## Files and roles

- `accounts.csv` and `bank_statements/<account>/<account>_<year>.csv`: import files (history only, no labels).
- `financial_ledger.csv`: manual ledger entries for non-profile-currency accounts (if present).
- `receivable_invoices.csv`, `receivable_payments.csv`, `recurring_bills.csv`, `budgets.csv`, `fixed_assets.csv`, `asset_valuations.csv`: supporting import data (if present).
- `assets_and_liabilities.csv`: month-end snapshots for reporting/reconciliation; not an import file.
- `evaluation/`: EVALUATION ONLY, never import (expected results, future 90 days, ground truth, anomalies, parameters).

## Counts (history)

- transactions_history: 7048
- ledger_entries_history: 0
- invoices: 881
- accounts: 7
