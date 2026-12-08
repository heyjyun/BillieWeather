# Materialization contract

What code that reads or writes financial data may rely on, and what it must do. Applies to every campaign.

## For readers

1. **A served figure is never stale.** `Finance::Materialization.serve` returns the materialized result only when the
   statement that produced it also reported `fresh`. Otherwise it returns the live computation.
2. **Results are identical in every mode.** For the same database snapshot, `off`, `shadow` and `on` return equal
   values from `AccountFacts`, `Snapshot`, `SpendingBreakdown` and `Flows`. A difference is a defect; shadow mode
   records it as a `shadow_mismatch` event.
3. **Use the existing readers.** Do not query the fact tables (`finance_account_period_facts`,
   `finance_flow_period_facts`, `finance_flow_valued_facts`) directly. Their rows are meaningful only together with the freshness check, and their columns may change with the
   engine version.
4. **Per-entry FX evidence.** `Flows.new(values:, evidence: false)` is served from converted facts and leaves
   `values.evidence` empty; `values.missing_ids` is still complete. Omit `evidence: false` when the caller reads
   `values.evidence`.
5. **New aggregate reads** go through `Finance::AccountFacts` (balances) or `Finance::Flows` (income, expense,
   category, monthly totals). A reader that needs another shape adds it to `Flows`, with a test that compares it to
   `Fx::LedgerValues` on the same entries.
6. **Cache keys.** `Finance::Materialization.revision(user_id, domain:)` returns `"<epoch>.<revision>"`, or nil when
   the signal is not installed. Read it before the data it guards. A nil revision means "do not cache". Domains:
   `ledger`, `receipts`, `planning`, `assets`, `receivables`, `classification`, `accounting`; omit `domain` for any
   change.

## For writers

1. **Nothing to call.** Any INSERT, UPDATE, DELETE or TRUNCATE on a covered table is recorded by the database, whether
   it comes from a model, `update_all`, `insert_all`, a cascade or SQL.
2. **Do not write with triggers disabled** (`session_replication_role = replica`, `ALTER TABLE ... DISABLE TRIGGER`)
   outside a maintenance operation. After such an operation run `rake finance:materialization:install`, which starts
   a new epoch and so invalidates every owner.
3. **New finance table:** add it to `TOUCH`, `VIA` or `EXCLUDED` in `lib/billie_finance_signal.rb`.
   **New column on `finance_transactions`:** add it to `TRANSACTION_FACT_COLUMNS` if any aggregate depends on it,
   otherwise to `TRANSACTION_DISPLAY_COLUMNS`. `test/lib/billie_finance_signal_test.rb` fails until this is done.
4. **A change to `Finance::Amounts::Sql`, `Transaction.live` or the facts SQL** changes the engine version by itself;
   no manual step.

## What the engine will never do

- Write to `finance_transactions`, statements, receipts, accounts or any other authoritative table.
- Serve facts for an owner whose state is quarantined, from another epoch, or from another engine version.
- Block a writer, or make a reader wait for another owner's or the same owner's refresh.
- Retry a failed repair on its own.

## Operations

| Command | Effect |
| --- | --- |
| `rake finance:materialization:install` | install or update triggers; new epoch if anything changed |
| `rake finance:materialization:uninstall` | remove triggers; readers compute live |
| `rake finance:materialization:status` | mode, signal, engine version, epoch, owners built and quarantined, waiting log rows, fact rows, events of the last 7 days |
| `rake finance:materialization:refresh` | consume the log for owners with waiting entries (`LIMIT`, default 500); remove log rows of deleted owners |
| `rake finance:materialization:verify` | compare stored facts with the ledger, least recently verified owners first (`USER_ID`, `LIMIT`), repair once; `REPAIR=0` only reports; exit status 1 on `mismatch` or `quarantined` |
| `rake finance:materialization:rebuild USER_ID=n` | rebuild one owner from the ledger and end a quarantine |

Events (`finance_materialization_events`): kinds `build` (rebuilds after the first), `shadow_mismatch`, `shadow_skipped`, `mismatch`, `repair`, `quarantine`, `error`. Details
hold keys and counts, never amounts, descriptions or merchant names.
