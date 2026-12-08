# Pending owner decisions (Task 01)

None of these blocked the campaign. Each has a recommendation and the work already prepared for it.

| # | Decision | Recommendation | Prepared | Effect of waiting |
| --- | --- | --- | --- | --- |
| D1 | Enable Development on this Mac (`git config core.hooksPath .githooks`, `ops/dev-update.sh install-agent`) | Owner's choice of machine | nothing needed from Task 01 | commits on this Mac do not reach the Dev app automatically |
| D2 | Neon `development` credentials on this Mac | Provide through `.env.local` by the owner, never through chat | the engine's Neon checks are listed in MIGRATION-AND-ROLLBACK.md §5 | engine NOT VERIFIED against the Neon pooler and restricted role |
| D3 | gcloud authentication for Production deploys | Owner | none | no Production release; Task 01 did not need one |
| D4 | `structure.sql` or a verified trigger installer | **Decided by the campaign (reversible): installer.** ARCHITECTURE-DECISIONS.md AD-7. The owner may overrule | `BillieFinanceSignal` | none |
| D5 | 3-decimal currencies (KWD, BHD, OMR, JOD, TND, ...) | Do not activate yet. Approve the no-migration stages (adopt `Finance::MoneyUnits` in place of `round(2)`, shared validators including import paths). Until activation, refuse 3-decimal amounts explicitly instead of rounding. CURRENCY-PRECISION.md | `Finance::MoneyUnits`, characterization tests, fixture; engine fact columns are numeric(38,4) and have no currency assumptions | KWD/BHD settled amounts lose the third decimal on the dashboard today (verified defect, CURRENCY-PRECISION.md) |
| D6 | Statement or ledger wins after a back-dated correction | Neither silently. Statement evidence is never rewritten; the ledger changes only by the person's edits; the difference is shown as a reconciliation finding with explicit resolutions (adjustment entry, re-import). CANONICAL-STATEMENT-FORMAT.md | `Finance::StatementDocument` (not wired), `Oracle#statement_drift` | `OverviewData#balances` and `BankAccount#balance` keep disagreeing for statement-backed accounts after such a correction |
| D8 (new) | Enable the engine in Development: run `finance:materialization:install`, then `shadow`, then `on` | Approve for Development first; Production after a shadow period with zero mismatches | MIGRATION-AND-ROLLBACK.md | the engine stays off; no behaviour change |
| D9 (new) | Push `main` | Owner authorizes each push (`ops/git-sync.sh push main`) | all campaign work is committed locally | other machines do not have the work |
