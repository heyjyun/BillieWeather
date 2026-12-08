# Task 01 architecture: financial consistency and materialization engine

Written by the campaign lead (`claude-eeacfe1b`), 2026-12-08. This describes what is implemented on `main`. Planned
parts are marked PLANNED. The decisions and their alternatives are in ARCHITECTURE-DECISIONS.md; the reader-facing
guarantees are in MATERIALIZATION-CONTRACT.md.

## 1. The problem in one paragraph

Every money figure was recomputed from `finance_transactions` on each request, by several code paths that restate the
same rules. Nothing could be stored, because nothing said reliably that an owner's money rows had changed: 29 write
paths skip Active Record callbacks or `updated_at`. The engine supplies that signal, keeps a small set of persisted
monthly facts current from it, and serves existing readers from the facts only when it can prove in the reading
statement itself that they are current. The ledger tables remain the only authority.

## 2. Parts

| Part | Code | Role |
| --- | --- | --- |
| Change signal | `lib/billie_finance_signal.rb` | PostgreSQL statement-level triggers append to `finance_change_log` |
| Facts definition | `Finance::Materialization::Facts` | the two aggregate SELECTs; one definition for build, refresh and verification |
| Refresher | `Finance::Materialization::Refresher` | consumes the log, recomputes dirty buckets or rebuilds, keeps revisions |
| Reader gate | `Finance::Materialization.serve` / `.fresh_sql` | mode, freshness, fallback, shadow comparison |
| Balance reader | `Finance::Materialization::AccountGroups`, used by `Finance::AccountFacts` | balances and every reader built on AccountFacts |
| Flow reader | `Finance::Flows`, used by `Finance::Snapshot` and `Finance::SpendingBreakdown` | income, expense and category totals |
| Converted facts | `Finance::Materialization::Valued` | monthly sums of the entries that need currency conversion, per reporting currency (§4a) |
| Verifier | `Finance::Materialization::Verifier` | stored facts against the ledger; repair; quarantine |
| Operations | `lib/tasks/finance_materialization.rake` | install, uninstall, status, refresh, verify, rebuild |

Tables (migrations `20261208160000` and `20261208170000`, both additive): `finance_change_log`,
`finance_materialization_states`, `finance_materialization_epochs`, `finance_account_period_facts`,
`finance_flow_period_facts`, `finance_materialization_events`, `finance_flow_valued_facts`,
`finance_flow_valued_periods`.

## 3. The change signal

**Mechanism.** Each covered table has four triggers (`finance_mz_ins`, `_upd`, `_del`, `_trunc`), `AFTER ... FOR EACH
STATEMENT` with transition tables. They fire for Active Record saves, `update_all`, `insert_all!`, `delete_all`,
foreign-key cascades and SQL typed by hand. They only INSERT into `finance_change_log`:

| effect | Written when | Meaning |
| --- | --- | --- |
| `keys` (account, month) | a `finance_transactions` row is inserted or deleted, or an UPDATE changes one of the fact input columns | that bucket's facts must be recomputed; an UPDATE logs the old and the new bucket |
| `all` | the `currency` or owner of a bank account or statement changes | the denomination of an unknown set of rows changed; rebuild the owner |
| `touch` | any other change of a covered table | the domain's revision moves; no fact is invalidated |

`TRUNCATE` has no transition tables, so it inserts a row in `finance_materialization_epochs`, which invalidates every
owner.

**Why insert-only.** A counter row per owner, updated by the trigger, would be a row lock held until commit. Two
writers of one owner that touch rows in opposite order would then deadlock where they do not today, and a writer
outside the per-user lock would wait for one inside it. Inserts never wait for each other, so the signal adds no
lock, no wait and no deadlock. It also carries what changed, which a counter cannot.

**Coverage is a decision per table.** `BillieFinanceSignal::TOUCH`, `VIA` (child tables without `user_id`, attributed
through their parent) and `LEDGER` list the covered tables by domain (`ledger`, `receipts`, `planning`, `assets`,
`receivables`, `classification`, `accounting`); `EXCLUDED` lists the rest with a reason. A finance table in none of
the lists fails `test/lib/billie_finance_signal_test.rb`, and so does a `finance_transactions` column that is neither
a fact input nor declared display-only. A new table or column from any campaign is therefore classified on purpose.

**Schema representation (decision D4).** `db/schema.rb` stays. The triggers are installed by
`BillieFinanceSignal.install!`, which is idempotent, replaces changed objects, removes obsolete ones, and starts a new
epoch whenever it changed anything (writes made while a trigger was absent were not recorded). The test environment
runs it after every schema load (`config/initializers/finance_materialization.rb` hooks
`ActiveRecord::Tasks::DatabaseTasks.load_schema`). Other environments run `rake finance:materialization:install`.
`BillieFinanceSignal.installed?` checks the catalog: the fingerprint of this version's SQL stored as a function
comment, the number of enabled triggers, and `session_replication_role`. The engine asks at most every 30 seconds per
process; without the signal every reader computes live.

## 4. What is materialized

Two base tables, both keyed by owner, account and booking month, both exact sums in each row's own denomination.
Nothing in them is converted or rounded, so they do not depend on rate sheets, the reporting currency or the day.
Converted sums are a separate layer with its own validity rule (§4a).

| Table | Extra key | Measures | Serves |
| --- | --- | --- | --- |
| `finance_account_period_facts` | denomination | entries, posted sum, confirmed rows, last entry date, last adjustment date, statement currencies | balances (everything `AccountFacts` returns) |
| `finance_flow_period_facts` | denomination, kind, category, excluded, cancelled | entries, basis sum, exact entries and their basis sum, tax-review entries, first/last date, smallest id | income, expense and category totals |

Two grains because they are read differently: a balance read sums a few hundred rows per account, a category total
needs kind and category. One combined table would make every balance read sum the larger grain.

Not materialized, on purpose:

- Opening balances, statement closing balances, observation dates, account flags: read from their tables at read time.
- Anything with a day-of-read dependency. Sums "up to today" are composed at read time (§6).
- Per-entry FX evidence (`LedgerValues#evidence`). A caller that needs it is served row by row.

## 4a. Converted facts

`Fx::LedgerValues` converts each entry in another denomination on its own date, with its own quote, and rounds it
before summing. A monthly sum cannot be derived from the base facts without changing results, and this row-by-row
work in Ruby was most of the cost of the heavy pages. `Materialization::Valued` therefore stores, per owner,
reporting currency, account, month, kind, category and flags, the sum **as `LedgerValues` itself computed it**,
with the smallest entry id and the ids of the entries that could not be valued.

A stored conversion is valid while three things are unchanged:

| Input | How a change is caught |
| --- | --- |
| The entries of the month | the change signal: the refresher deletes a month's converted facts when one of its buckets is dirty, and all of them on a rebuild |
| The code that defines a conversion | `Valued.version`, a digest of the source files (`LedgerValues`, `Valuation`, `Registry`, `Snapshot`, `Store`, `Amounts::Sql`, `Valued`) and the engine version |
| The rate sheets | the month's **stamp** |

The stamp: `LedgerValues` ignores a sheet more than 7 days older than the entry, so the only sheets that can value an
entry of month M are those effective from 7 days before M's first day to M's last day. The stamp is the digest of
their ids (content digests, enforced by a check constraint) and synchronization times (which decide between two
sheets of one day), with the version. The reading statement recomputes each month's stamp from
`finance_fx_snapshots` and uses the month only when the stored stamp is equal. A sheet that is added, replaced or
removed therefore ends exactly the months it can value, at the next read, with no trigger on the sheet table and no
cursor that a late commit could slip past.

Months without valid converted facts are computed on first use (`Valued#build`): under the owner lock, only when the
owner's facts are fresh, stamps read before any sheet is loaded (so a sheet changing meanwhile leaves a stamp that
is older than the values, never newer), by a new `LedgerValues` so that no sheet cached earlier in the request is
used. If the lock is busy the reader converts row by row as before.

Not served from converted facts: a `LedgerValues` with an assumed valuation day or a substituted store
(`LedgerValues#standard?`), partial months, and callers that did not pass `evidence: false`.

## 5. Keeping facts current, and why it is correct

`Refresher#call`, one transaction at READ COMMITTED:

1. `pg_try_advisory_xact_lock` on the owner. Not obtained: return `:busy` (the reader computes live).
2. `DELETE FROM finance_change_log WHERE user_id = ? RETURNING ...`: consume every visible log row.
3. No state row, another epoch or another engine version, an `all` entry, or more than 600 dirty buckets: delete
   the owner's facts and insert them again from the ledger. Otherwise delete and re-insert only the dirty buckets,
   reading the ledger rows of those accounts and months.
4. Add the consumed entries to the owner's revision counters and commit.

Invariant: in every snapshot, for every bucket, the stored facts equal the aggregate of the ledger rows in that
snapshot, or a `keys`/`all` log row for it is visible, or the state row is missing or from another epoch or version.

Argument. A fact input changes only in a transaction that also inserts the log row (the trigger), and both commit
together. A refresher's statements in step 3 each take a snapshot later than the DELETE of step 2, so every change
whose log row was consumed is in the recomputed bucket. A change that commits after step 2 keeps its own log row,
which is still there after the refresher commits. The refresher's writes become visible at once at its commit, so a
reader sees the old facts with the consumed rows still present, or the new facts without them. Two refreshers of one
owner cannot interleave (the lock), which is what prevents an older aggregate overwriting a newer one. Buckets are
recomputed from the ledger, never adjusted by a delta, so applying the same change twice, late, or after a crash
gives the same facts, and a rolled-back refresh leaves log and facts as they were.

Writers never wait for the engine: they insert log rows, and the refresher reads the ledger without locks and writes
only derived tables that writers do not touch.

## 6. Reading

A materialized read is one statement that returns the result and `fresh` (`Materialization.fresh_sql`): the owner's
state row exists for this engine version and the current epoch, is not quarantined, and no `keys` or `all` log row of
the owner is visible. One statement is one snapshot, so `fresh` describes exactly the facts that were read.

`Materialization.serve` implements the modes (`BILLIE_FINANCE_MATERIALIZATION`, default `off`):

| Mode | Behaviour |
| --- | --- |
| `off` | live computation, as before the engine |
| `shadow` | live result returned; materialized result also computed and compared; a difference is recorded (`shadow_mismatch`) |
| `on` | materialized result when fresh. Not fresh: refresh once and read again. Still not fresh, busy, no signal, or an error: live |

Stale facts are never returned in any mode.

**Balances.** `AccountFacts` sums posted amounts up to several dates per account. `AccountGroups` computes each as the
facts of the months before the date's month plus the ledger rows from the first of that month to the date, so a read
scans at most five boundary months per account whatever the length of the history. "After X up to Y" is a
difference of two such sums. `AccountFacts#sql` returns this statement when the engine is on, so
`BillieQueryPipeline` pre-sends it like the whole-ledger one. Every reader built on `AccountFacts`
(`OverviewData#balances`, `Fx::Portfolio`, `Amounts::NativeBalances`, `BalanceSync.reconciliation_evidence`,
`AccountTableData`) is served without a change of its own.

**Flows.** `Finance::Flows#grouped(scope, *keys)` returns what `Fx::LedgerValues#grouped` returns for the same
entries: same amounts, key order and `missing_ids`. One statement reads, for the whole months of the range, the
directly summable part from the flow facts and (for callers that passed `evidence: false`) the converted part from
the converted facts, with freshness and the list of months whose converted facts are not valid. Partial months at
the ends go through the same `LedgerValues` object row by row. A caller that needs per-entry `evidence` gets the
converted part row by row too, restricted to the accounts whose facts report such rows.
Adopted by `Snapshot` (Overview, Tax, AI Insight context), `SpendingBreakdown` and `InsightChat#monthly_categories`.
`Flows.stats(scope)` returns `Snapshot`'s entry counts and booking-date range from the flow facts in one statement
when the range is made of whole months, and from the ledger otherwise.

## 7. Canonical calculation contracts

The engine does not introduce new definitions of a figure. Each served reader keeps its existing definition
(`Amounts::Sql`, `Transaction.live`, `AccountFacts`, `LedgerValues`) and the facts are defined by the same
expressions, so one definition exists per figure:

| Figure | Contract | Scope, date, currency, rounding |
| --- | --- | --- |
| Account balance and its components | `Finance::AccountFacts` | live rows, POSTED amount, per account and denomination, as of `today`; exact, no conversion |
| Income, expense, category and monthly totals | `Finance::Flows` with a `Flows::Scope` | live or counted rows, BASIS amount, date range, account, kinds, categories; converted by `LedgerValues` per row, half-even at the currency's minor unit |
| "Did this owner's data change" | `Finance::Materialization.revision(user_id, domain:)` | per owner and domain; safe as a cache key when read before the data |

Which of the duplicated net-worth and cash-balance readers are intended differences is recorded in
FINANCIAL-INVARIANTS.md; they are not merged here.

## 8. Verification and recovery

`Verifier#call` refreshes, then runs one statement: stored base facts EXCEPT recomputed facts, both ways, with `fresh`
of the same snapshot. Converted facts with a current stamp are then recomputed by `LedgerValues` and compared;
differing months are deleted (always safe: they are computed again when read) and reported. A difference in a fresh snapshot is a real fault (a write the signal missed, a damaged derived
row). It records the differing bucket keys (never amounts), rebuilds the owner from the ledger and checks again.
Still different: the owner is quarantined, `fresh` is false for them, readers compute live, and nothing retries until
`rake finance:materialization:rebuild`. Repair writes derived tables only.

The verifier uses the engine's own definition of a fact, so it finds drift, not a wrong definition. The definition is
checked by tests against independent references: the pre-AccountFacts queries, `LedgerValues`, and the plain-SQL
oracle in `test/consistency`.

## 9. Compatibility

- PostgreSQL features used: statement-level triggers with transition tables, `CREATE OR REPLACE TRIGGER` (14+),
  transaction-level advisory locks, `hashtextextended`. No extension, no session state. Everything is inside one
  transaction, so transaction-mode PgBouncer (Neon pooler) is not affected. NOT VERIFIED against Neon itself (no
  credentials on this machine).
- The restricted runtime role needs INSERT on `finance_change_log` and its sequence, which the default privileges
  in `ops/neon-release-provision.sql` grant for new tables. Installing triggers needs the migration role.
- SQLite device ledger: unchanged. The device keeps its own derived values; nothing here syncs to it.
- `Finance::DataDeletion` removes an owner's facts, state, events and log rows. Facts, state and events also cascade
  with the user row.
