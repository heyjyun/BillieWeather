# Business journal consistency (2026-12-10)

This document defines the implemented contract between the ledger (transactions, accounts, links, settlements, receivables) and the double-entry journal of
a Business book ([multi-currency-ledger.md](multi-currency-ledger.md) §6). It replaces "post from `after_commit`".

Findings it closes: NIGHTLY_REVIEW F2, PWA-012 / A03-A15-02 (no durable repair marker, no periodic reconcile),
A03-A15-01 / F8 for the accounting job (a retry escaping `after_commit` under the `:inline` adapter).

## 1. The problem

The journal is a projection of ledger facts. Until now it was refreshed only by
`after_commit :schedule_accounting_post` on six models. Three things broke it:

1. **Writes without callbacks.** `update_columns`, `update_all`, `insert_all!`, `BulkInsert` and `delete_all` are used
   on purpose by the bulk paths (one row lock, no per-row work). Confirmed stale at HEAD, one failing test each:
   trash and restore, batch delete, receipt supersede / release / resupersede / undo, merchant-rule and AI
   categorization, kind sync, category rename and remove, statement account reassignment, `Ledger#bulk`,
   receivables history import, removal of a superseding row, account currency change.
2. **Nothing durable between the commit and the post.** The request to post lived in memory. A process that died
   after the commit, a job refused by the job lease, a deadlock or any error in the poster left the journal stale
   with only a log line. Under the `:inline` adapter (Production) a deadlock made `retry_on ... wait:` raise
   `NotImplementedError` out of the writer's request after its commit.
3. **Nothing looked again.** `ReconcileBookJob` ran only when a book was switched to Business.

A fourth gap was found while fixing these: the posting of an entry also depends on facts that are not on its row
(the category tree chooses the account; the book's functional currency states every amount). A change of those
left every affected entry stale, and even a full reconciliation did not notice, because it compared row facts only.

## 2. Design in one paragraph

Every write that can change a posting records a **marker** ("this source of this Business book changed") in the
writer's own database transaction. Posting happens after the commit **from the markers**, reads the committed facts
again, and removes a marker only when the journal agrees with its source. Markers are written by the model layer
itself for every Active Record write method, so the bulk paths are covered without a call at the write site and
without per-row work. A scheduled **sweep** drains what an interrupted process left, and an **audit** compares whole
books with their sources so that a write nobody marked is still found. Posting itself was already idempotent
(source fingerprint, immutable entries, reversal + new version); that is kept and extended.

## 3. Parts

| Part | Code | Role |
| --- | --- | --- |
| Outbox table | `finance_journal_dirty_sources` (migration `20261210020000`) | `(book_id, source_type, source_id, attempts, retry_at, last_error)`; insert-only for writers |
| Tracking | `Finance::JournalSource` (`app/models/concerns/finance/journal_source.rb`) | marks on save, destroy, `update_columns`, `delete`, `update_all`, `delete_all`, `insert_all(!)`, `upsert_all` |
| Category tree | `Finance::JournalDimension` (+ `config/initializers/finance_journal.rb`) | marks the entries of a subtree when the tree changes |
| Outbox service | `Finance::Accounting::Outbox` | `mark`, `mark_sources`, `mark_book`, `drain`, `sweep`, `status` |
| Poster | `Finance::Accounting::AutomaticPosting` / `Poster` (existing) | compares fingerprint and account, reverses, posts the next version |
| Audit | `Finance::Accounting::Consistency` | `drift` (dry run), `audit`, `audit_due`, `violations`, `projection`, `rebuilt_projection` |
| Audit state | `finance_journal_states` | per book: last audit, revision audited, drift found |
| Jobs | `Finance::AccountingPostJob` (drain one book), `ReconcileBookJob` | enqueued after commit; the marker is the durable part |
| Operations | `lib/tasks/finance_accounting.rake` | `finance:accounting:sweep`, `:status`, `:verify` |

### 3.1 Markers

- Written only for owners whose default book is a Business book (the `INSERT ... SELECT` joins `finance_books`).
  Personal books keep no markers. Section 3.2 describes the lookup and mode lock.
- **Insert-only, no unique index.** Inserting a marker takes no lock on an existing marker. The drain reads a batch of marker ids, posts their sources, and deletes exactly those
  ids. A marker committed after the drain read its batch has another id and survives, so a change that lands while
  its source is being posted is posted again. (A unique `(book, source)` row with `ON CONFLICT DO NOTHING` would lose
  that change; `DO UPDATE` would add a row lock between writers.)
- **The foreign key to `finance_books` and the poster's lock.** The key (`ON DELETE CASCADE`) removes markers with
  the book on "Delete my financial data" and account deletion. Inserting a referencing row takes `FOR KEY SHARE` on
  the book row. The poster used to hold that row `FOR UPDATE`, and waits for the writer's user row when it inserts
  a journal entry, so writer and poster could have deadlocked. The poster now locks the book `FOR NO KEY UPDATE`
  (`AutomaticPosting::BOOK_LOCK`): posters of one book still exclude each other, and a marker insert never waits
  for them. Markers of a book that is no longer a Business book are deleted by the sweep.
- Source type `Finance::Book` means "compare every source of the book" (book switched to Business, functional
  currency changed).
- Markers hold types and ids only: no amounts, descriptions or names.

### 3.2 What is tracked, and at what cost

| Write | Tracking | Marker work (excluding book-mode coordination) |
| --- | --- | --- |
| `save`, `create`, `update`, `destroy` on a journal source | `after_save` / `after_destroy`, inside the transaction | 1 (the old `after_commit` also ran 1 lookup) |
| `update_columns`, `update_column`, `delete` | overridden in the concern | 1 |
| `update_all`, `delete_all`, `delete_by` | lock the selected ids in primary-key order, mark the old rows, and constrain the write to those ids | one lock query and a set-based marker query, plus queries for affected dependents |
| `insert_all(!)`, `upsert_all`, `BulkInsert.insert!` | returned primary keys identify the rows. Alternative return shapes and upserts that replace dependency links can schedule a book reconciliation | set-based for source ids, one marker per owner when reconciling books |
| Account or statement `currency` change | marks the rows that take their denomination from it | 1 set-based |
| Category `parent_id`, `category_kind`, `name`, destroy | `JournalDimension`: recursive CTE over the subtree | 1 set-based |
| Income root `system_key`, `category_kind`, `parent_id`, `sort_order`, created or removed | `JournalDimension`: the owner's receivable invoices (their accrual's income account is `ChartOfAccounts#invoice_income`) | 1 set-based |
| Delete of a row the database cascades from or nullifies into another source (`JournalSource::DEPENDENTS`): a transaction's links, matched payments and settlements; an invoice's payments and their matched rows; a payment's matched row; a settlement's settled and source rows | marked **before** the delete, only when the deleted rows belong to a Business book; `update_all` / `update_columns` on payments, settlements and invoices also mark the sources they named before | 1 per dependent, never per row |
| Book becomes Business / base currency changes | `Finance::Book` `after_save`: book marker | 1 |

Writers take a shared transaction-level advisory lock per affected owner before checking which books are Business. Enabling a Business book takes the matching exclusive lock before saving. If a Personal writer commits first, promotion sees that source. If promotion commits first, the writer sees the Business book and records its marker. Source writes for different owners have independent locks. A relation without a known owner selects its distinct owner ids before taking the locks.

Subtree marking compares category names ignoring case, as `CategoryTree` resolves them. A write that touches only columns that cannot change a posting leaves no marker. For transactions that list is
Task 01's display-only classification (`BillieFinanceSignal::TRANSACTION_DISPLAY_COLUMNS`, minus the columns amount
resolution reads): `test/lib/billie_finance_signal_test.rb` already forces every new column to be classified, and
`journal_guard_test.rb` proves no listed column changes a fingerprint. An unlisted column is tracked.

Journal sources: `Finance::Transaction`, `BankAccount`, `TransactionLink`, `Settlement`, `ReceivableInvoice`,
`ReceivablePayment`. A settlement allocation is not a source of its own: the recorder always rewrites the settled
entry's cache columns in the same transaction, which marks the entry, and refreshing an entry refreshes its
settlements (and the reverse).

### 3.3 Draining

`Outbox.drain(book)`: batches of 500 markers, grouped by source, **oldest recognition date first** (the order a full
reconciliation uses, so positions are built in date order). Per source: `AutomaticPosting#refresh` under the book
row lock, then the markers are deleted. `refresh` re-reads the committed row, compares the stored fingerprint, the
entry's functional currency and its income / expense account with what the facts require now, and only then reverses
and re-posts. So:

- processing a marker twice, or two drains at once, changes nothing the second time;
- a crash after the journal was written and before the marker was deleted costs one no-op pass;
- a crash before or during posting leaves the marker.

Failures: a deadlock or lock timeout is retried twice at once (no delayed job retry). Anything else, or a third
deadlock, sets `attempts`, `last_error` (the exception class) and `retry_at` (1, 5, 30, 120, 720 then 1440 minutes)
on the markers and moves on: one bad source never blocks a book. Markers are never dropped. A missing exchange rate
is not a failure: the source moves to `finance_pending_accounting_posts` as before and is replayed when the rate
arrives (that replay now goes through the outbox too, so it cannot stop at one bad row).

When it runs: after the outermost transaction that wrote a marker commits (`ActiveRecord::Base.current_transaction
.after_commit`), once per book and transaction, through `AccountingPostJob`. Enqueueing never raises into the
writer (`StandardError` and `ScriptError` are caught): the write is already committed. Under the `:inline` adapter
the drain runs in the writer's request after its commit, as posting did before; it also posts whatever older
markers the book still has.

### 3.4 Sweep and audit (the safety net)

`rake finance:accounting:sweep` (`Outbox.sweep`): drains every Business book with due markers (`LIMIT`, default 200),
drops markers of books that are not Business books, and with `AUDIT=n` audits up to n books.

`Consistency.audit(book)` runs a full reconciliation and records the sources it had to change in
`finance_journal_states` (types and ids, never amounts) and the log. That is the detector for anything the tracking
cannot see: SQL sent through the connection, foreign-key actions, a restored backup, a defect.
`Consistency.audit_due` picks the books audited longest ago and **skips a book whose owner's data revision has not
moved since its last audit**. The revision is Task 01's change signal (`Finance::Materialization.revision`,
statement-level triggers on every finance table): it moves for any write whatever its path. Where the signal is
installed, the audit therefore has trigger-level coverage at the cost of one indexed read per unchanged book; where
it is not, every book is audited in turn.

`rake finance:accounting:verify BOOK_ID=n [REPAIR=0]` does the same for one book and also reports structural
violations; `rake finance:accounting:status` shows waiting and failing markers and audit state.

## 4. Rules for code that writes

1. Source writes through Active Record use the tracking below, including callback-free writes. Record saves, explicit column updates and relation updates that move ownership reconcile both books. Product writes keep source rows within their original owner. A maintenance upsert that resolves a unique-key conflict across owners must explicitly mark both owners' books inside the same transaction because the bulk result exposes only the resulting row.
2. **SQL through the connection** (`execute`, `exec_update`) on a journal source table: call
   `Finance::Accounting::Outbox.mark(Model, ids_or_relation)` in the same transaction (before the statement when it
   deletes rows or changes what the relation matches). `journal_guard_test.rb` scans `app/` and `lib/` for such SQL
   and fails until the file is listed with a reason or marks.
3. Bulk writes that return primary keys mark the affected sources. When a caller requests another result shape,
   a book marker covers each affected owner while preserving the requested result. Bulk upserts of categories or
   referencing sources also reconcile the book, since a conflict may overwrite an old category or payment link.
4. A **new model that is posted**: `include Finance::JournalSource`, add it to `AutomaticPosting::SOURCES` and
   `SOURCE_DATES`. The guard test fails when the three disagree.
5. A **new fact outside the source row that changes a posting** (like the category tree): mark the affected sources
   where it changes, and add it to `AutomaticPosting#current?` so reconciliation can see it.
6. A new foreign key that cascades into a journal source table: the guard test lists the existing ones and fails
   for a new one.
7. An explicit `Outbox.mark` must be inside the transaction of the write. Outside any transaction, call it after
   the write, never before.

## 5. Alternatives considered

| Option | Verdict |
| --- | --- |
| A shared `schedule(user_id, ids)` called after commit at each of the ~12 write sites (the nightly review's sketch) | Rejected. Still nothing durable between commit and post; every future callback-free write is a new chance to forget; five files other workstreams are editing. |
| Transactional outbox with explicit calls at each site | Partly taken: the outbox, yes; the calls are made by the model layer instead, so a site cannot forget one. |
| Reuse `finance_pending_accounting_posts` as the outbox (backlog FT-5) | Rejected. Unique `(book, source)` loses a change that lands during processing or needs a row lock between writers; `rate_on` is `NOT NULL` and means something else. It stays the missing-rate queue. |
| PostgreSQL triggers writing the markers (Task 01's technique) | Rejected as the primary mechanism: `db/schema.rb` cannot carry triggers, so correctness in Production would depend on a separate install step that is the owner's to run. Used indirectly instead: Task 01's signal gates the audit. |
| Consume Task 01's `finance_change_log` directly | Rejected. Its rows are per (account, month), not per row, are consumed and deleted by the materialization refresher, and exist only where the signal is installed. |
| Versioned projection (journal generation per source, readers pick the newest) | Already present in the form that matters: entries are immutable, a correction is a reversal plus `:vN`, and the fingerprint is the version of the facts. No reader-side versioning was added. |
| Rebuild the whole journal on every change | Rejected: a 10 000-source book takes minutes; kept as the audit and as the test oracle. |
| Only a periodic full reconciliation | Rejected as the only mechanism (journal stale between runs, cost grows with the book); kept as the safety net. |

## 6. Invariants and where they are tested

Tests are in `test/services/finance/accounting/`.

| # | Invariant | Enforced by | Tested by |
| --- | --- | --- | --- |
| J1 | Every entry balances in functional currency and has at least two lines | `Poster#insert!`, model validation | `Consistency.violations` after every step of the property and concurrency tests |
| J2 | One live (posted, non-reversal) entry per source and entry type; a reversed entry has exactly one reversal | unique `(book, source_key)`, book lock, fingerprint | same |
| J3 | Lifecycle: a row that is gone, trashed, superseded, retired into a settlement, cancelled, pending or settled has no live posting of its own | `Poster#post_transaction` + tracking | `violations[:dead_sources]` (stated from the lifecycle columns alone); per-path tests |
| J4 | No stale posting: after the drain that follows a commit, a full reconciliation changes nothing | outbox + tracking | `journal_write_paths_test.rb` (one test per path), property test |
| J5 | Attribution and currency: a live posting of a row is on the row's own account, in the row's denomination and amount, dated on its booking date; the functional amount follows the reference sheet of that date | `Poster` | oracle in the property test, written without the poster |
| J6 | Deterministic: the incrementally maintained journal has the same live effects as a journal rebuilt from nothing | date-ordered drain; `current?` | `projection == rebuilt_projection` in the property and concurrency tests |
| J7 | Durability: a committed change of a Business book's source has a marker until it is posted | marker in the writer's transaction | `outbox_test.rb`: job never enqueued, enqueue raises, deadlock, drain killed mid-way, reconciliation killed |
| J8 | Idempotence: re-processing a marker creates no entry | fingerprint under the book lock | `outbox_test.rb` |
| J9 | A marker written while its source is being posted is processed | insert-only markers, delete by id | `journal_concurrency_test.rb` (two connections) |
| J10 | The writer is never failed by posting | `Outbox.deliver`, no delayed retry | `outbox_test.rb` |
| J11 | A Personal book stores no markers and no journal | join on Business books | `journal_write_paths_test.rb` |

Not an invariant (do not assert): entry ids, version suffixes and posting dates are equal between an incremental
history and a rebuild. They differ by construction; `Consistency.projection` leaves them out.

## Historical carrying values (D01 design contract)

A correction to historical funding must also correct the later realized gain or loss that used its carrying value. Choose chronological replay of the affected book from the earliest affected recognition date. This extends J6 to non-functional-currency positions. The existing outbox does not implement this rule yet. A periodic market revaluation prices an open position on another date and cannot correct the amount realized on the original repayment. A detected exception would leave two books with identical source facts reporting different realized results.

**Position and order.** Maintain native units and functional carrying amount per book, functional currency, ledger account and native currency. Include both legs of a transfer or card repayment, receivable payments and write-offs, and all entries that fund those positions. Treat each posting as one balanced unit. Use the actual recognition date, including the maximum of the two leg dates for a link, the settlement date, and the write-off date separately from the invoice date. For equal dates use fixed precedence (opening, invoice accrual, independently posted transaction, settlement, transfer or card repayment, receivable payment, write-off), then portable source UUID. Preserve the original key of an explicitly posted manual adjustment as a deterministic tie-breaker and put that adjustment with independent transactions. For a legacy source without a portable UUID, assign and persist a replay key derived from its immutable origin-book identity, source type and original primary key. Preserve that key in every transfer and snapshot. For an imported row lacking both a replay key and unambiguous origin identity, leave the replay pending with the source identified for repair. Never break ties by arrival time or the destination's newly allocated id. Apply a source's lines together before advancing the position for the next source. Linked bank legs and settled-away rows contribute only through the posting that represents them.

**Basis and rounding.** Read the prefix strictly preceding the posting in that order. A reduction of an outstanding position clears native units at the existing average functional cost. A full close consumes the entire remaining functional amount, including rounding residue. A payment crossing zero splits at zero and values the excess at the dated market rate. Round half-even at the applicable precision using the existing posting rules. A correction reverses the original currency and amounts. Imported or pre-existing manual basis and explicit rate evidence survive replay. A change of book functional currency follows the existing accounting policy and calculations must never sum amounts denominated in different functional currencies.

**Atomicity and cost.** The source transaction records the earliest affected point using both the old and new posting dates; a deletion uses the old date. A missing prior date requires replay from the start. Coalesce concurrent markers by minimum date. Under the existing book posting lock, build the expected chronological projection using a prefix checkpoint or by scanning from inception. Start with whole-book suffix replay so a transfer into another position cannot truncate downstream corrections. Compare projected effects before writing anything. Reverse and replace only divergent effects at their original economic dates, preserving the prior lines, revision history, source attribution and rate evidence. Reversals and replaced lines cancel in reports and must never be counted as new input to the replay. The existing source fingerprint alone cannot identify a carrying-basis change.

A complete corrected suffix is published atomically. If a required rate is unavailable or a run fails, retain the prior visible journal and durable pending work. Recheck the source revision before acknowledging the captured marker ids. Concurrent writes keep their own markers. Replaying twice without a fact or rate change creates zero entries. Historical reports change from the first affected date, while earlier reports and independent books keep their original balances. A budgeted worker may stage a large projection and publish after a revision check. A timeout must never mark an incomplete suffix repaired.

**Closed periods and issued records.** The recalculated as-of ledger is a current computational view. Preserve the original contents, identifiers, approval stamps and provenance of issued reports, signed statements and closed-period snapshots. A correction that affects a closed period records which sealed versions differ and the adjustment amount by period. Publish a separately versioned restatement referencing the original only through the existing authorized close/reopen or restatement process. Until that decision, the issued view continues to resolve to its sealed version. A current-period adjusting entry, if separately approved, has its own recognition date and reference; replay must never silently add it or count it twice. The engine must expose the as-of calculation version and report issue version distinctly.

**Acceptance.** Compare independent date-ordered native and functional position balances, realized FX and as-of trial balances against the incremental projection after insertion, correction, date movement, deletion and restoration in arbitrary arrival order. Include same-day ties, cross-zero payments, fully closed positions, a transfer feeding a second subledger, pooled receivables, interrupted replay, missing rates and duplicate delivery. Record affected sources, elapsed time and SQL counts for 2,000- and 20,000-source suffixes before enabling inline replay. No cost threshold or historical reconciliation is approved by this design.

## 7. Limits of the current implementation

- **Carrying-value entries are valued when they are posted.** A transfer, card repayment or receivable payment that
  reduces a position in a non-functional currency uses the average carrying value of what is posted *at that
  moment*. If an earlier-dated source of the same position is added or changed later, the already posted clearing
  entry is not revalued (its own facts did not change), so realized FX can differ from a rebuild in date order. The
  drain posts in date order to keep this rare. A rebuild is the remedy; periodic revaluation is still not
  implemented (multi-currency-ledger.md §6). Same-currency books and market-rate lines are not affected, and J6 is
  tested on those.
- Relation updates and deletes lock the selected source ids in primary-key order. Marker queries and the write use those ids, including when the caller limits the relation. The writer holds an array of selected primary keys in memory until the transaction finishes. Collection updates use the association scope.
- The audit costs one `refresh` per source (several statements each). At today's sizes that is seconds per book;
  for much larger books it needs a batch comparison in SQL first. The sweep bounds it with `AUDIT=n`.
- Inline drains run in the writer's request. A bulk change of thousands of entries of a Business book is posted
  before the request returns, as a statement import already was. Moving the drain to a worker needs a real queue
  adapter and is not part of this change; the markers make that switch safe whenever it is made.
- A transaction that opens more than 64 marking savepoints may lose its after-commit drain. Its markers remain
  available for the sweep.
- Lock order: a poster that creates an `AccountCurrencyLedger` row for the first time and then waits for the user
  row can deadlock with a writer that holds the user row and creates the same row. PostgreSQL aborts one side; a
  poster retries (§3.3), a writer's request fails as any deadlock would. Not observed in the concurrency test.
- The device's private-book accounting (`local_journal_entries` in SQLite) needs none of this: `reconcile` in
  `clients/universal/src/services/localBusinessJournal.ts` compares the whole book with a snapshot of its sources
  each time it runs, so there is no per-write trigger to miss. It was read, not changed.

## 8. Operations (prepared, nothing enabled)

Migration `20261210020000_create_finance_journal_outbox` is additive (two tables). No backfill is needed: with no
markers the behaviour for existing data is the old one, and the first audit of each Business book reconciles it.
Rollback: revert the application commit; the tables can stay or be dropped (markers are derived work).

To schedule the safety net in Production the owner adds one Cloud Run Job and trigger, like the existing ones in
[docs/operations/SCHEDULED_JOBS.md](../operations/SCHEDULED_JOBS.md) (the exact entry is prepared in
`docs/campaigns/fable-deep-architecture/workstreams/WS02.md`):

```
rake billie:release:check finance:accounting:sweep AUDIT=20      # hourly; idempotent; prints counts only
```

Until it is scheduled, markers left by an interrupted process are still posted by the next write to the same book
(every drain takes all due markers of the book), and `finance:accounting:verify BOOK_ID=n` can be run by hand.
