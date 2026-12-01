# D3 Freelancer & Consultant - Diego Ramirez (Austin, TX)

**BillieWeather Synthetic Financial Dataset** - profile `D3` (D3_freelancer_consultant). **All people, businesses, banks, account numbers, customers and suppliers are fictional and the data is synthetic.** Brand names appear only as card-transaction text.

- Reference date (`as_of`): 2026-11-30 - history 2021-12-01 to 2026-11-30, evaluation future 2026-12-01 to 2027-02-28
- Profile (import) currency: USD; generator 1.2.0; base seed 20261201
- Dataset kind: demo

## Narrative

Diego Ramirez (fictional) is a solo data-visualisation consultant in Austin, TX, working through a single-member LLC with separate
business and personal checking, a tax-reserve savings account and two cards. Invoice-level customers (Net 30): Brightwave Media (monthly
retainer, reliable), Quillon Analytics (occasionally late, one disputed invoice in June 2025 settled with a 20% credit note), Northpass
Agency (chronically late), Tidepool Health (deteriorating: partial payments in 2024, shut down Nov 2024, remainder written off Mar 2025,
15% recovered Aug 2025), Harborview Logistics (a major client lost in mid-2023, producing the low period Jul-Dec 2023), Larkspur Foundation
(second retainer from Jan 2025), Tallgrass Outdoor Co. (new in Sep 2026, too little history for scoring), Ironwood Energy Group (a few large, uneven project invoices a year) and many small one-off clients
paid by Zelle or Stripe; template and workshop sales settle through Stripe, with weekend sales paid out together on Monday. Quarterly estimated taxes (IRS USATAXPYMT, funded from the tax-reserve account), owner draws from business to
personal checking, health-insurance premiums, coworking, software subscriptions, equipment purchases and client travel.

## Capability exercise

Irregular-income forecasting, invoice-level late payment and bad debt (partial payments, dispute with credit note, default with write-off
and recovery), customer concentration, tax seasonality, Zelle business income vs a personal Zelle refund (classification ambiguity), cash dip
and recovery, receivables with customers above and below the 3-settled-invoice abstention threshold.

## Accounts

| key | name | type | currency | import path | opened |
|---|---|---|---|---|---|
| bchk | Pecan Street Business Checking | checking | USD | bank_csv | 2021-12-01 |
| pchk | Pecan Street Personal Checking | checking | USD | bank_csv | 2021-12-01 |
| tsav | Pecan Street Tax Reserve Savings | savings | USD | bank_csv | 2021-12-01 |
| sep | Pecan Street SEP-IRA | investment | USD | snapshot_only | 2021-12-01 |
| brk | Brightpath Taxable Brokerage | investment | USD | snapshot_only | 2021-12-01 |
| bcard | Cobalt Business Card | credit_card | USD | bank_csv | 2021-12-01 |
| pcard | Pecan Street Rewards Card | credit_card | USD | bank_csv | 2021-12-01 |

## Events (history only)

Facts dated on or before `as_of`. Anything scheduled after `as_of` is evaluation-only and listed in `evaluation/events.csv`.

| date | end | type | description |
|---|---|---|---|
| 2022-03-08 | 2022-03-08 | equipment_purchase | Laptop for the business |
| 2023-07-01 | 2023-12-31 | client_loss | Major client (Harborview Logistics) stops issuing work: low-income period |
| 2024-03-12 | 2024-03-12 | equipment_purchase | Monitor |
| 2024-11-15 | 2025-03-15 | customer_default | Tidepool Health shuts down; remaining invoices written off Mar 2025; 15% recovery Aug 2025 |
| 2025-01-02 | 2025-01-02 | new_retainer | Second retainer (Larkspur Foundation) begins |
| 2025-06-05 | 2025-08-05 | invoice_dispute | Quillon scope dispute settled with a 20% credit note |
| 2026-09-01 | 2026-09-01 | new_customer | Tallgrass Outdoor Co. becomes a customer (too little history to score) |

## Files and roles

- `accounts.csv` and `bank_statements/<account>/<account>_<year>.csv`: import files (history only, no labels).
- `financial_ledger.csv`: manual ledger entries for non-profile-currency accounts (if present).
- `receivable_invoices.csv`, `receivable_payments.csv`, `recurring_bills.csv`, `budgets.csv`, `fixed_assets.csv`, `asset_valuations.csv`: supporting import data (if present).
- `assets_and_liabilities.csv`: month-end snapshots for reporting/reconciliation; not an import file.
- `evaluation/`: EVALUATION ONLY, never import (expected results, future 90 days, ground truth, anomalies, parameters).

## Counts (history)

- transactions_history: 4143
- ledger_entries_history: 0
- invoices: 239
- accounts: 7
