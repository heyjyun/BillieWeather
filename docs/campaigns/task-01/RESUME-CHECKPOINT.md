# Task 01 resume checkpoint

For a session that continues this campaign. State on 2026-12-08, after commit `c9a42b37` and the records commit.

## Where things are

- Everything is committed on local `main`. Nothing is pushed. No claim of `claude-eeacfe1b` or its agents remains
  (check with `ops/main-commit.sh claims`).
- The engine is default `off`. Development has the tables (automatic update) but no triggers. Production is
  untouched.
- Read first: ARCHITECTURE.md, MATERIALIZATION-CONTRACT.md, then KNOWN-RISKS.md and PENDING-OWNER-DECISIONS.md.

## How to run things

    eval "$(mise env -s bash)"
    export RAILS_ENV=test DATABASE_HOST=127.0.0.1 DATABASE_PORT=<scratch PostgreSQL 18> DATABASE_USERNAME=<role> TEST_ENV_NUMBER=<suffix>
    bin/rails db:create db:schema:load        # installs the triggers too (test environment)
    bin/rails test test/lib/billie_finance_signal_test.rb test/services/finance/materialization test/services/finance/flows_test.rb test/consistency
    BILLIE_FINANCE_MATERIALIZATION=on bin/rails test <any suite>                                   # readers served by the engine
    BILLIE_FINANCE_MATERIALIZATION=shadow BILLIE_FINANCE_MATERIALIZATION_STRICT=1 bin/rails test <any suite>   # any difference raises
    PERF_LEVEL=L3 bin/rails test test/performance/materialization_benchmark.rb                     # L1..L4

A scratch database created before a change to `lib/billie_finance_signal.rb` needs `bin/rails
finance:materialization:install` (or a schema reload).

## Next steps, in order of value

1. Owner: decide D8 (enable in Development: install, `shadow`, then `on`). Watch `finance:materialization:status`.
2. With Neon credentials (D2): run the install as the migration role, confirm the runtime role can write the log,
   run the engine tests' scenarios through the pooler.
3. Move `CategoriesController#load_page` (two `valuation.grouped` calls) to `Finance::Flows` with `evidence: false`
   once the file is free. Then `LedgerReport` (it exposes `valuation`; callers read `missing_ids` only).
4. `Snapshot#to_h` still reads the ledger for `statement_count` on filtered ranges and for the eight recent entries;
   both are index reads.
5. Use `Materialization.revision(user_id, domain: "ledger")` as the forecast cache key and for insight staleness.
6. Schedule `finance:materialization:refresh` and `verify` once the engine is on in an environment.
7. D5 stages without a migration (CURRENCY-PRECISION.md), D6 rule (CANONICAL-STATEMENT-FORMAT.md).

## Things that are easy to get wrong

- Control queries of the engine must not be answered by the Rails query cache: use `Materialization.uncached` or
  `connection.execute`.
- A read and its freshness must come from one statement. Do not add a "check, then read" pair.
- Compute a month's rate-sheet stamp before loading any sheet, and with a new `LedgerValues` (ARCHITECTURE.md §4a).
- Never edit the two migrations; add a new one.
- A new reader must be compared with the live computation in a test before it is served from facts.
