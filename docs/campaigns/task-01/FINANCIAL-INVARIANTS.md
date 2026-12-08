# Financial invariants

Statements that must hold, where each is enforced, and where it is tested. "Engine" invariants are owned by Task 01.
"Ledger" invariants existed before and the engine relies on them.

## A. Engine invariants (enforced)

| # | Invariant | Enforced by | Tested by |
| --- | --- | --- | --- |
| E1 | In any snapshot, each stored bucket equals the ledger aggregate of that bucket, or a `keys`/`all` log row for the owner is visible, or the owner's state is absent, of another epoch or of another engine version | triggers + `Refresher` (ARCHITECTURE.md §5) | `test/consistency/engine_*_test.rb`, `materialization/verifier_test.rb` |
| E2 | A reader in mode `on` returns exactly what mode `off` returns | `Materialization.serve` freshness gate | `materialization/account_groups_test.rb` (reruns the whole `AccountFactsTest`), `flows_test.rb`, strict shadow run of the Rails suite |
| E3 | Every write to a fact input is recorded, including writes that bypass callbacks | statement triggers | `test/lib/billie_finance_signal_test.rb`, `engine_write_paths_test.rb` |
| E4 | Every finance table and every `finance_transactions` column is classified | coverage lists | `billie_finance_signal_test.rb` |
| E5 | Refresh is idempotent and a rolled-back refresh changes nothing | recompute-not-delta, one transaction | `engine_scenarios_test.rb` |
| E6 | The engine writes only its own tables (`Finance::Materialization::TABLES`) | code structure; `Verifier` repairs by rebuild | review; `verifier_test.rb` asserts ledger rows unchanged |
| E7 | A repair is attempted once; a second failure quarantines the owner and readers compute live | `Verifier` | `verifier_test.rb` |
| E8 | Deleting an owner's financial data removes their facts, state, events and log rows | `DataDeletion` + FK cascade | `account_groups_test.rb`, data-deletion tests |
| E10 | A converted fact used by a reader equals what `Fx::LedgerValues` computes for the same entries under the rate sheets visible to the reading statement | month stamp checked in the reading statement; refresher deletes dirty months; version digest | `flows_test.rb` (generated ledgers, bypassing writes, sheet added/replaced/removed, missing sheets, damaged fact) |
| E9 | Events never contain amounts or free text | `Materialization.record` call sites | review |

## B. Ledger invariants the facts depend on (pre-existing definitions)

| # | Invariant | Definition |
| --- | --- | --- |
| L1 | A row counts when it is live: not soft-deleted, not superseded | `Finance::Transaction.live`, `Facts::LIVE` |
| L2 | Posted amount of a row: the amount in the account's denomination that moved the balance | `Finance::Amounts::Sql::POSTED_AMOUNT` |
| L3 | Basis amount and basis currency of a row: what income and expense totals count | `Finance::Amounts::Sql::BASIS_*` |
| L4 | A row's denomination falls back to the profile currency when it has none | `AccountFacts` (and `Facts::CURRENCY`) |
| L5 | A converted amount is rounded per row, half-even, at the target currency's minor unit | `Fx::Valuation#convert`, `Fx::Registry::UNITS` |

The facts SQL uses these constants directly; a change to one changes the engine version (AD-11).

## C. Duplicated figures: intended differences and open ones

From FINANCIAL-CALCULATION-INVENTORY §14. The engine does not merge these; it makes the shared inputs (AccountFacts,
flow totals) single and cheap. Status after Task 01:

| Figure | State | Note |
| --- | --- | --- |
| Account balance: `OverviewData#balances` vs `BankAccount#balance`/`balances_for` for statement-backed accounts | UNRESOLVED, needs D6 | The first is "statement closing balance plus later movement", the second "opening plus all postings". They differ after a back-dated entry. Which is correct is the owner's decision D6. |
| `balances_for` lacks the profile-currency fallback (L4) | UNRESOLVED defect candidate | Only matters for undenominated rows in a foreign-currency account. Not changed: it alters displayed values. |
| Cash balance switch condition (`multiple_units?` vs `accounts.where.not(currency:)`) | UNRESOLVED | Pocket-only users take different branches in `Report`/`ReadHandlers`. Candidate for one predicate on `Fx::Portfolio`. |
| Net worth components (portfolio only / + fixed assets + crypto / + crypto only) | INTENDED per surface, undocumented in the product | No change. An agreement test on one book is PLANNED. |
| Income, expense, category totals | UNIFIED for `Snapshot` and `SpendingBreakdown` through `Finance::Flows`; other readers still call `LedgerValues` directly with their own scopes | `Flows` returns the `LedgerValues` result exactly, so adopting it is value-neutral. |
| Rate-sheet selection (7-day cutoff in `LedgerValues`, none in `Portfolio`) | INTENDED difference, see inventory D5 | No change. |
| Cents helpers `(x*100).round`, `round(2)` literals | UNRESOLVED, needs D5 | See CURRENCY-PRECISION.md; `Finance::MoneyUnits` is the replacement, not yet adopted. |

## D. Not invariants (do not assert)

- "Statement closing balance equals the ledger sum at the statement date." False after any back-dated correction;
  the difference is evidence for reconciliation (`Oracle#statement_drift`), not an error to repair.
- "`finance_profiles.current_balance` equals the live summary." It is a stored copy written by `BalanceSync`.
- "`finance_statements.transaction_count` equals the number of rows." It is not maintained after deletions.
