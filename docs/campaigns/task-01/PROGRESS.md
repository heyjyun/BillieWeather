# Task 01 progress

All dates 2026-12-08. Each line says what state the item is in: IMPLEMENTED (on `main`), TESTED (how), or the
reason it is not.

## Commits on `main`

| Commit | Content |
| --- | --- |
| `1f382709`, `abc57a1c`, `fc66fd22` | coordination records, announcement in the shared coordination file |
| `f977abf9`, `46459315` | currency precision audit, `Finance::MoneyUnits`, characterization tests |
| `ea08f022` | canonical statement format document, `Finance::StatementDocument` |
| `0109fb66` | engine slice 1: change signal and installer, migration `20261208160000`, facts, refresher, reader gate, `AccountFacts` and `Flows` integration, verifier, rake tasks, records |
| `6d26f61c` | consistency tests for the engine |
| `c9a42b37` | engine slice 2: converted flow facts, migration `20261208170000`, `InsightChat` adoption |
| (records commit) | benchmark and test results, plan, progress, final report |

## By workstream

- **A** IMPLEMENTED: `Finance::Flows` (one reader for income, expense, category and monthly totals, value-identical
  to `Fx::LedgerValues#grouped`); `AccountFacts` unchanged as the balance contract. NOT DONE: merging the
  net-worth and cash-balance readers (documented as intended or open differences).
- **B** IMPLEMENTED and TESTED: 212 statement-level triggers over the covered tables; coverage lists with a test
  that fails for an unclassified table or column; revisions per domain; epochs for TRUNCATE and reinstall.
- **C, D** IMPLEMENTED and TESTED: account facts, flow facts, converted facts; incremental recompute per bucket;
  full rebuild; freshness in the reading statement; live fallback.
- **E** IMPLEMENTED and TESTED locally: concurrency tests (writers against a looping refresher, simultaneous
  refreshers, a reader in mode `on` during writes). NOT VERIFIED on Neon.
- **F** IMPLEMENTED and TESTED: verifier, one repair, quarantine, fault injection (failed refresh and failed build
  roll back completely), idempotency (replayed and reordered log rows).
- **G** FOUNDATION only: document and value object, not wired; no change to `packages/finance-core`.
- **H** FOUNDATION only: audit, module, tests; no behaviour change; D5 pending.
- **I** IMPLEMENTED: three modes, default `off`. TESTED: whole Rails suite on a clean export of `c9a42b37` in `off`,
  `on` and strict `shadow` (TEST-RESULTS.md).

## Not done, and why

| Item | Reason |
| --- | --- |
| Enabling the engine in Development or Production | needs the trigger install and a flag change; left to the owner (PENDING-OWNER-DECISIONS.md D8) |
| Neon verification | no credentials on this machine (D2) |
| `CategoriesController#load_page` on `Flows` | file claimed by another active session |
| `LedgerReport`, `Budget`, `OverviewData`, command handlers on `Flows` | not started; value-neutral follow-up |
| Scheduled refresh and verify jobs | scheduling in Production is an owner-authorized operation |
| 3-decimal currency activation | D5 |
| Statement-versus-ledger rule | D6 |
| Composite `SET NULL` foreign keys (handoff Q4) | needs a non-additive migration and review |
| Push to GitHub | owner authorizes each push |
