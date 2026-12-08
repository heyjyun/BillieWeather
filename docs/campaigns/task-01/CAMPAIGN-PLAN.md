# Task 01 campaign plan

Campaign: Financial Data Consistency & Materialization Engine. Lead: `claude-eeacfe1b` (Fable), authorized by the
owner's brief of 2026-12-08 (resolves deferred decision D7). Status of each workstream as of the last commit; details
in PROGRESS.md.

| Workstream | Goal | Outcome |
| --- | --- | --- |
| A. Canonical calculation contracts | one definition per figure | DONE for balances (`AccountFacts`) and flow totals (`Flows`); duplicated net-worth and cash-balance readers documented, not merged (FINANCIAL-INVARIANTS.md §C) |
| B. Data versioning | a change signal that survives writes without callbacks | DONE: database triggers, change log, per-domain revisions, epochs |
| C. Materialization engine | incremental, rebuildable, never stale | DONE: account facts, flow facts, converted facts; freshness in the reading statement |
| D. Incremental computation | recompute only what changed | DONE: per (account, month) bucket; per month for converted facts |
| E. Concurrency | no global locks, pooler-safe | DONE: insert-only writers, per-owner transaction-level try-lock; NOT VERIFIED on Neon |
| F. Invariants and recovery | detect drift, repair derived data only | DONE: verifier, single repair, quarantine |
| G. Canonical statement format | extend `CanonicalTransaction` | FOUNDATION: design document and `Finance::StatementDocument`, not wired; TypeScript side proposed to the OCR/NLP owners |
| H. Currency correctness | 3-decimal currencies, no silent changes | FOUNDATION: audit, `Finance::MoneyUnits`, characterization tests; activation needs D5 |
| I. Shadow mode and integration | flags, progressive adoption | DONE: `off`/`shadow`/`on`; four readers adopted; default `off` |

Sequence followed: verify the handoff against the code → design → signal → facts and refresher → balance reader →
flow reader → verifier → tests (lead) and, in parallel, consistency tests, currency audit and statement format
(Sonnet agents) → benchmarks → converted facts (added after the first benchmark showed where the cost was) →
whole-suite runs in all three modes on a clean export → records.

Out of scope, by the brief: Reconciliation Engine, Knowledge Graph, BAIE V2, Forecasting, NLP V2, OCR, the SQLite
device ledger, any Production operation, any push.
