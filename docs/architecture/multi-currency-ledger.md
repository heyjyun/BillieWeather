# Unified multi-currency ledger (2026-12-02)

Status: implemented on `main` for Development. This document is the contract that Rails/PostgreSQL, the
local apps (SQLite + `packages/finance-core`), BAIE tools and both UIs implement. It extends
[global-currency-fx.md](global-currency-fx.md) (market rates, valuation) and
[finance-domain-spec.md](finance-domain-spec.md) (entries, links, invariants). Nothing here introduces a second
rate provider, a second accounting database or a per-edition schema: Personal and Business books share it.

## 1. Conceptual entities → physical tables

| Concept | PostgreSQL | SQLite (migration 0017) |
|---|---|---|
| Financial book | `finance_books` (`book_type` personal/business, `base_currency` = functional currency) | one file = one book |
| Financial institution | `finance_bank_accounts.bank_name` (no separate table yet) | `accounts.bank_name` |
| Financial account | `finance_bank_accounts` (`currency` = primary currency) | `accounts` |
| Payment instrument | `finance_payment_instruments` (cards/wallets drawing on one account) | `payment_instruments` |
| Account currency subledger | `finance_account_currency_ledgers` (unique account × currency) | `account_currency_ledgers` |
| Dated balance observation | `finance_currency_balances` (existing) | `fx_currency_balances` (existing) |
| Original transaction | `finance_transactions` (+ `original_*`, lifecycle columns) | `transactions` (+ same columns) |
| Settlement | `finance_settlements` | `settlements` |
| Settlement allocation | `finance_settlement_allocations` | `settlement_allocations` |
| Market rates | `finance_fx_snapshots` (existing, unchanged) | `fx_snapshots` cache (existing) |
| Ledger account / journal entry / journal line | `finance_ledger_accounts`, `finance_journal_entries`, `finance_journal_lines` | opt-in private-book accounting in `local_business_book` and `local_journal_entries`; each entry stores its balanced lines and native amounts |
| Reconciliation | `reconciliation_status` + `finance_transaction_links(pending_to_posted)` + settlements | same columns |
| Currency Display preference | `finance_account_display_preferences` (per viewer × account) | `account_display_preferences` |
| Audit | `finance_audit_events` (existing) | `audit_events` (existing) |

There is no "multi-currency enabled" flag anywhere. Every account can hold any number of currency subledgers.
A single-currency account is an account with one active subledger.

## 2. Currency concepts (never interchangeable)

| Concept | Where it lives |
|---|---|
| Original transaction currency | `transactions.original_currency` when separately known, else the recorded denomination of a user-entered row |
| Recorded denomination | `COALESCE(source_currency, statement.currency, account.currency)` (existing) |
| Settlement currency | `settlements.settled_currency` (cached on the transaction as `settled_currency`) |
| Account currency | `account_currency_ledgers.currency_code`; `bank_accounts.currency` is the primary one |
| Functional currency | `finance_books.base_currency` of the book that owns the journal |
| Display currency | the existing global selector (`Fx::Preferences`/`useFx`) — presentation only |
| Reporting currency | parameter of a report call; defaults to display currency |

Changing the display currency or the Currency Display mode writes only preference rows. It never touches
transactions, settlements, subledgers or journal lines (tests: `test/services/finance/multi_currency/*`).

## 3. Transaction facts and lifecycle dimensions

`amount` + recorded denomination is the amount **as recorded** by its source document or the person, and is never
rewritten by a settlement. New columns:

| Column | Meaning | Default for existing rows |
|---|---|---|
| `original_amount`, `original_currency` | the economic original when it is separately known (receipt, manual entry, statement foreign-amount column). NULL = not separately known. A currency without an amount is allowed (amount unknown). | backfill copies the recorded amount for user-entered rows (manual/receipt/recurring) only; imported rows stay NULL |
| `bank_posting_status` | `pending` · `posted` · `cancelled` · `reversed` | `posted` |
| `settlement_status` | `not_required` (the row itself is the posting) · `unsettled` · `partially_settled` · `settled` | `not_required` |
| `reconciliation_status` | `unreconciled` · `suggested` · `reconciled` | `unreconciled` |
| `settled_amount`, `settled_currency`, `settled_on` | cache of confirmed allocations (single currency, same account, enforced by the service); rebuildable and verified by `finance:multi_currency:verify` | NULL |
| `settled_into_id` | a bank statement row that became the settlement evidence of an existing entry; kept, not live | NULL |
| `payment_instrument_id` | card/wallet used; liabilities stay on the account | NULL |
| `reverses_transaction_id` | the offsetting row of a full reversal; both rows stay, net zero, audited | NULL |

Refunds keep the existing `refund_of` link (I-15 cap). Accounting posting status is not a column: it is the
existence of a `posted` journal entry for the source (`source_type`, `source_id`).

A new entry recorded on a bank-held account (anything except `cash`) in a currency other than the account's
primary currency starts `pending` + `unsettled`. Same-currency entries and cash wallets start `posted` +
`not_required`, which is the previous behaviour.

## 4. Amount resolution (the only implementation of these rules)

Ruby: `Finance::Amounts::Resolver` · TypeScript: `packages/finance-core/src/amounts.ts` · shared cases:
`packages/finance-core/fixtures/amount-resolution.json` (both suites replay them).

Input: the recorded amount and denomination, `original_*`, the two statuses, and the confirmed allocations
(`settled_amount`, `settled_currency`, `original_amount` portion, settlement date, rate, rate source).

Output (all decimal strings, never floats):

* `original` — `{amount, currency, basis}` with basis `original` (separately known), `recorded` (user-entered or
  same as recorded) or `unknown` (an imported row whose original was never stated: it is shown as the recorded
  amount only, never relabelled as a foreign original).
* `confirmed` — `{amount, currency}` or null: Σ confirmed allocations, or the recorded amount when
  `settlement_status = not_required` and `bank_posting_status = posted`.
* `estimated` — `{amount, currency}` or null: for `pending`/`unsettled`, the original (or recorded) amount; for
  `partially_settled`, original − Σ allocated original portions, in the original currency. Null if a portion
  is unknown (then `estimate_incomplete: true`).
* `posting` — the confirmed component; the only thing that moves a native subledger balance.
* `display_basis` — confirmed when complete, else confirmed + estimated components, each labelled.
* `effective_rate` — `{rate, from, to, source}` from settlements (`disclosed` from the bank, `derived` =
  settled/original when both are known for the same allocation and no separate fee). Never a market rate.

Conversion of any component into a display/reporting currency uses the existing `Fx::Valuation` with the
market sheet: the result is labelled `estimated: true` when the component is an estimate, and `market: true`
whenever a conversion was applied. Daily market updates change only these derived values.

### Purpose-specific bases

| Purpose | Basis |
|---|---|
| Native account balance | Σ `posting` per (account, currency) + opening balance in the primary currency; non-primary currencies start from the latest dated observation. Pending never counts. |
| Projected balance / cash-flow forecast | native balance + Σ `estimated` (converted at market into the subledger currency, labelled estimate) |
| Current net worth / overview | native balances valued at current market rates (`Fx::Portfolio`). Every non-primary currency of an account is the `Amounts::NativeBalances` row of that subledger (latest observation + what posted after it, or the posted rows alone when nothing was observed), the same rows the Accounts page lists, so the rows' consolidated values add up to the header net worth (`test/services/finance/fx/portfolio_subledger_test.rb`). The primary-currency balance is `OverviewData#balances` (statement-based for imported accounts; see below). |
| Spending reports, budgets | `confirmed` when present (historical settlement facts), else the estimate; converted at the transaction-date reference sheet (`Fx::LedgerValues`, ≤ 7 days carry-forward) |
| General ledger | journal lines (functional amounts fixed at posting time) |

Net worth and the Accounts page (PWA-022, 2026-12-10). Before this date `Fx::Portfolio` took a non-primary currency
from the raw observation (`finance_currency_balances.amount`) only: postings after the observation, and foreign
postings on an account with no observation, did not reach net worth, available funds or the Accounts header. It now
reads `Amounts::NativeBalances#others`. Two things are deliberately not unified:

* The primary-currency balance of an imported, statement-backed account: `Fx::Portfolio` uses
  `OverviewData#balances` (latest statement balance + later movement, unknown when the account holds a statement in
  another currency), the account row's `consolidated` uses `NativeBalances` (opening + every posting). They agree for
  manual accounts and accounts with a confirmed opening balance, and can differ after a back-dated entry on a
  statement-backed account (owner decision D6, `docs/campaigns/task-01/FINANCIAL-INVARIANTS.md` §C).
* An account whose own currency was never named contributes only what was observed for it (observation + tail); its
  posted rows are not a balance until the owner names the currency (Fx policy), although its row lists them.

For a purchase settled in instalments, each confirmed allocation enters the foreign subledger on its
settlement date. A pocket observation covers all postings through that day. A later allocation on the
same purchase moves only its own portion. Today's booking-date aggregates can serve the balance while
all confirmed settlements are already effective. When a future-dated settlement exists in the selected
accounts, the balance uses the same dated allocations as a historical valuation.

Pending, unsettled and cancelled entries move neither a subledger nor net worth; their estimates are
`NativeBalances#pending`.

`Transaction.live` additionally excludes rows with `settled_into_id`. `Transaction.included` additionally
excludes `cancelled` rows. A `reversed` original stays counted together with its offsetting row.

## 5. Settlements and reconciliation

`Finance::Settlements::Recorder.attach!(transaction:, amount:, currency:, on:, …)` is the only writer. In one DB
transaction it:

1. ensures the subledger for (account, settled currency) — evidence: a confirmed posting (`origin: posting`);
2. creates the settlement with a deterministic `fingerprint` (account, currency, amount, date, bank reference or
   source row), so re-importing the same statement cannot post it twice (unique index);
3. creates the allocation (portion of the settlement, portion of the original if known);
4. records the rate: `disclosed` when the bank printed one; `derived` = settled ÷ original only when both are
   known for the whole allocation and no separate fee is identified; otherwise `none`;
5. refreshes the transaction cache and statuses (`partially_settled` / `settled`, `bank_posting_status = posted`
   once fully settled, `reconciliation_status = reconciled`);
6. marks the statement row (if any) `settled_into_id = transaction.id` and confirms a `pending_to_posted` link;
7. writes an audit event with undo data.

`Finance::Settlements::Reconciler` runs after every statement import (beside the receipt reconciler). For each
newly imported live row it looks for pending/unsettled entries on the same account, same sign, booked 1 day
before to 10 days after, with either the same currency and amount, or a different currency and a settled ÷
original ratio within ±5 % of the market reference for the original date. Exactly one candidate with an
exact same-currency amount, or exact bank reference, is attached automatically; anything else becomes a
`suggested` `pending_to_posted` link for the existing review workflow. A difference between the settlement and
market rate is never booked as a fee or FX loss.

Receipt entries keep the existing receipt workflow (`ReceiptReconciler`): the bank row stays the live, confirmed
posting, the receipt entry is superseded, and the receipt's amount and currency are carried onto the bank row as its
`original_*` (evidence, never a market estimate). The settlement reconciler skips receipt-origin entries so the two
workflows never compete for the same bank row.

Reversal: `Recorder.reverse!(settlement)` sets the settlement's status to `reversed` (no separate reversing row;
nothing is deleted), removes it from the cache, restores the statement row to live, marks the evidence link
`rejected` so the reconciler never attaches that pair again, and leaves an audit trail. The entry and the restored
row then both count until a person decides (Reconciliation › Bank settlements). After a reversal the same evidence
may settle again: the fingerprint carries a generation (count of reversed settlements of that row or reference).
A settlement a person records by hand with neither a source row nor a bank reference has no external identity and
is never treated as a duplicate.

Removal (`Recorder.release_for_removal!`): before an entry or statement row leaves the ledger, every settlement it
received or evidences is reversed, so no bank amount disappears:

* hard delete of an entry (trash purge) or of a statement (its rows): settlements reversed, the reversed
  settlement's `source_transaction_id` cleared, rows that were retired into the entry become live;
* trash (soft delete) of a settled entry: settlements reversed with the evidence link set back to `suggested`, so a
  restore offers the same pair again;
* "Delete my financial data", account deletion and demo cleanup delete every new table in foreign-key order.

People decide on the Reconciliation page (`POST reconciliation/relationships`, owner-scoped): confirm or reject a
suggested bank row; enter the bank amount by hand (exact decimal text, account currency by default); or post the
entry as entered (`Recorder.confirm_as_entered!`, for accounts without statements or a bank that kept the original
currency; opens a `user`-origin subledger). An overlapping statement that repeats a row already used as a
settlement is recognized as a duplicate (`DuplicateDetector.stored_rows` includes retired rows). The device
download keeps sending such rows: devices do not receive web manual entries, so the bank row stays their record.
Settled entries' amounts can no longer be edited (correct through a reversal or an adjusting entry).

## 6. Accounting (double entry)

`Finance::Accounting::Poster` posts deterministic, balanced journal entries in the book's functional currency.
Every entry is idempotent by `source_key` and immutable once posted: corrections are reversal entries.
Default chart: one asset/liability ledger account per (financial account, currency subledger); income and
expense accounts per category root; `Realized FX gain/loss`; `Accounts receivable`; `Opening balance equity`.

* Functional amount of a confirmed posting = native amount × the settlement's own conversion when the native
  currency equals the functional currency (rate 1) — otherwise the reference-sheet rate on the recognition date,
  stored on the line with the snapshot id.
* Liability/asset subledgers in a non-functional currency carry an average functional carrying value. Repaying
  native X clears X × (carrying ÷ native balance); the difference to the functional amount actually paid is
  `Realized FX gain/loss`.
* Card repayments and transfers post balance-sheet lines only (never expense).
* Receivables invoices are recognized on the invoice date (accrual), independent of the bank receipt.
* A posted entry whose lines do not sum to zero in functional currency is refused before insert.

Personal users never see debit/credit; the journal is available for Business and reporting.

Implementation: `app/services/finance/accounting/{chart_of_accounts,poster,reports}.rb`. Decisions recorded:

* Expense/refund lines on a foreign-currency subledger are valued at the market reference of the recognition
  date; average carrying value applies to settling positions (transfers, card repayments, receivable payments).
* Excluded rows (`excluded: true`) are still posted: the money moved even if the person hides it from totals.
* Invoice income posts to the Income root ledger account. An unbanked receipt debits Undeposited funds. Linking the receipt to a bank account replaces that posting. An income row matched to a receivable payment posts
  nothing of its own (it is the same money as the payment).
* Rounding: each line half-even at its currency precision; a residue of at most one functional minor unit per line
  goes to realized FX, anything larger is refused (`Poster::Unbalanced`).
* Business books post confirmed sources after commit. Duplicate deliveries compare the financial facts against
  the journal entry's source fingerprint. Changes reverse the immutable prior entry before posting its replacement.
  Statement imports reconcile their bulk-inserted transactions. The Reports page enables Business accounting
  for the owner's default book, reconciles existing sources on activation, and offers a trial balance and per-account general ledger. Written-off invoice balances are recognized as bad debt on the write-off date. A missing rate preserves the prior journal and queues the source for replay by the FX synchronization job. To reconcile a book on demand, run
  `BOOK_ID=<id> bin/rails finance:multi_currency:reconcile_book` on the intended environment. Not yet implemented: periodic revaluation of
  open foreign positions and separate credit-note journals.

### Corrections to historical carrying values

The D01 design extends chronological accounting to later reductions of a non-functional position when its historical funding changes. Transfers, card repayments, receivable payments and write-offs consume the corrected basis. The current engine can retain the earlier basis. Implementing replay will produce immutable reversing and replacement entries at the affected economic dates. Sealed historical report versions retain their issued values. The design requires a fresh authorized restatement to supersede a sealed version. See the [historical carrying-value contract](journal-consistency.md#historical-carrying-values-d01-design-contract).

## 7. Presentation

* **Currency Display** (per account, per viewer): `single` (default) shows one consolidated value in the global
  display currency with original balances in details; `multi` shows each native subledger balance plus the
  consolidated value. Stored in `finance_account_display_preferences`; locally `account_display_preferences`.
* Transactions show the original amount, settlement amount (if any), Pending/Posted, the converted display amount
  ("≈" when estimated or market-converted), and the settlement rate with its source (disclosed/derived).

## 8. Migration, backfill, verification, rollback

* PostgreSQL migration `20261202150000_unified_multi_currency_ledger.rb` and SQLite `0017_multi_currency_ledger.sql`
  are additive. Defaults make every existing row `posted`/`not_required`, so balances are unchanged.
* `bin/rails finance:multi_currency:backfill [USER_ID=]` (idempotent) creates subledgers (primary currency; each
  currency with a dated observation; each currency of a posted row that differs from the primary) and copies
  the recorded amount into `original_*` for user-entered rows only. It never infers originals or rates from
  market data.
* `bin/rails finance:multi_currency:verify` compares, per account, the legacy balance formula with the new native
  balances, checks settlement caches against allocations and journal entries for balance, and prints every
  difference with its reason (the only expected one: legacy balances that summed rows of different currencies).
* Rollback: the new columns and tables are ignored by older code; reverting the application commit is enough.
  The migration's `down` drops only the new objects. Device migrations are additive and older apps never read
  the new columns.

## 9. Known limitations

* Settlements of one transaction must share one account and one currency (multi-currency settlement of a single
  purchase is refused with `mixed_settlement`); multiple transactions per settlement and multiple settlements per
  transaction are supported.
* Primary transaction `amount` keeps scale 2; three-decimal originals and settlements use the 4-scale columns.
* `book_id` is not yet on accounts and transactions (finance-domain-spec §1): journals use the owner's default book.
* No PostgreSQL trigger enforces journal balance (the schema is dumped as Ruby); the Poster and model validate it.
* SQL aggregates (spending, budgets, LedgerValues) use `COALESCE(settled_amount, amount)`: a partially settled
  entry counts only its settled part there; the remaining estimate is shown by the Resolver (entry details,
  NativeBalances#pending) but not added to the aggregate, because one row cannot carry two currencies in one sum.
* While a suggestion is open (or after a reversal) the entry's estimate and the live bank row both count until a
  person decides on the Reconciliation page. The native apps record, review and reverse private-book settlements in SQLite. Authenticated website-book decisions use the server API.
* Rows in a currency other than the account's primary currency no longer add into the primary balance (`balance`,
  `balances_for`, `adjust`); they are the account's subledger in that currency and appear converted in net worth.
  On mixed legacy accounts the primary balance therefore changes; verification reports each such account (§10).
* The composite FK `fk_finance_transactions_settled_into_owner` uses `ON DELETE SET NULL` on both columns, which
  would violate `user_id NOT NULL`; deletion paths clear `settled_into_id` first (`release_for_removal!`,
  DataDeletion), so the FK action never fires. Changing the FK needs a non-additive migration (owner review).
* `source_statement_id`, ledger account `parent_id` and journal `book_id` are single-column FKs; ownership of those
  is checked in the services and models.

## 10. Migration reconciliation record (2026-12-02, synthetic data)

Seeded with the pre-migration code (`9c0a2f7^`) from `Statements/billieweather-sample.csv`, the Summit card export
(122 rows) and two manual wallet entries, then migrated, backfilled (twice) and verified with HEAD in a disposable
PostgreSQL 18 database:

| Measure | Before | After |
|---|---|---|
| Transaction rows / live rows / Σ amount | 130 / 130 / 2785.20 | 130 / 130 / 2785.20 |
| Checking balance (USD) | 5099.90 | 5099.90 |
| Card balance (USD) | 229.80 | 229.80 |
| CNY wallet primary balance | 955.50 (1000 − 38.50 CNY − 6 **USD**) | 961.50 CNY + a USD subledger of −6.00 |
| Net worth (USD, fixture rate 7.2) | 5463.24 | 5463.24 |
| Spending by category (USD) | identical | identical |

Backfill created 3 primary and 1 posting subledger and 2 recorded originals; the second run created nothing.
`finance:multi_currency:verify`: 2 accounts unchanged, 1 explained (the legacy formula had summed a USD row into a CNY
balance), 0 unexplained, 0 cache mismatches, 0 unbalanced entries. Neon Development is migrated by `ops/dev-update.sh`;
the backfill task is not in `bin/billie-dev-db`'s allowed list and has not been run there.

## 11. Independent review (2026-12-02)

An independent review of `9c0a2f7` and `19bf596` found, and this section's commit fixes (regression tests in
`test/services/finance/multi_currency/review_fixes_test.rb`, `test/integration/finance_bank_settlements_test.rb`,
`client_api_multi_currency_test.rb`, `privacy_data_deletion_test.rb`):

| Finding | Fix |
|---|---|
| Overlapping re-import after a settlement double counted | retired rows are duplicate candidates |
| Financial-data / account / demo deletion failed with settlements | new tables in DataDeletion, self-references cleared |
| Statement deletion with settlement evidence: 500 | `release_for_removal!` before row destroy |
| Hard delete of a settled entry: NOT NULL violation | retired rows released before the FK action |
| Suggestions could not be resolved; manual foreign entries pending forever | Reconciliation › Bank settlements |
| Settled purchases disappeared from devices | device download keeps retired statement rows |
| Same-currency link difference booked as realized FX | refused (`unbalanced`) |
| Receivable payment booked in the invoice currency, not the bank's | bank leg = confirmed posting; FX realized |
| Concurrent subledger creation aborted the caller's transaction | savepoint around create |
| `attach_many!` skipped `attach!`'s checks | shared `check_settleable!`, source-row owner/lock |
| Settled entry amount editable | `amount` immutable once any settlement exists |
| Currency observation tail used booking date | settlement date, else booking date |
| A reversed pair was re-attached automatically; suggested entries skipped | rejected pairs excluded; suggestions closed on settle |

Not changed (documented in §9): partial-settlement aggregates, double counting while a decision is open, primary
balance on mixed legacy accounts, the settled-into FK action, single-column FKs.
