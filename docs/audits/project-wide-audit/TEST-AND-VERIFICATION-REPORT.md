# Test and verification report

Every result below was actually run; the commands are given as executed. Every run was niced and used local, disposable resources only.

## Round 5 client fixes (R5b)
- `cd clients/universal && PATH=~/.local/share/mise/installs/node/24.15.0/bin:$PATH nice -n 15 npx vitest run test/accessibility.test.tsx test/categoriesPage.test.tsx test/insightCard.test.tsx test/insightsPage.test.tsx test/r5bUiFixes.test.tsx test/webInsightsBundle.test.tsx`
  → **6 files passed, 44 tests passed** (Director, 2026-12-09, on the working tree with the R5b changes).
- The R5b agent first reported 17 failures in accessibility/categoriesPage/insightsPage. The Director reproduced them under the default
  `node` (v26.13.1): every one fails at 0 ms with `TypeError: Cannot read properties of undefined (reading 'clear')` (localStorage),
  before any test code runs. Under Node 24.15.0 (the CI version) they pass. They are environmental, not caused by the fixes.
- `npx tsc --noEmit`: clean (reported by R5b; to be re-run by the Director before commit).

## New finding from verification
- **PWA-ENV-01 (A20, low, L1 candidate):** `mise.toml` pins only Ruby. Node is pinned only in `.nvmrc` (24.15.0). On this Mac, the default
  `node` on PATH is 26.13.1, and `mise exec` also resolves to 26. On Node 26, 3 Vitest suites (17 tests) fail in setup because Node 26's global
  `localStorage` shadows jsdom's. Agents and developers who run `npx vitest` get false failures. Fix: add `node = "24.15.0"` to mise.toml
  (owner/infra decision: mise.toml is shared tooling).

## Round 5 Rails fixes (R5a, re-run by the R6 reviewer)
All runs were niced, one file at a time, `RAILS_ENV=test nice -n 15 mise exec -- bin/rails test <file>` against the local test DB :5432:
- New: receipt_fields_test (15), provider_privacy_test (3), gateway_error_usage_test (2), workpaper_csv_test (9), plural_forms_test (2), budget_replay_test (2). All pass after the fixes; the R5a agent recorded the failures before each fix.
- Existing, re-run by R6: budget_security_test 26, receipt_reconciliation_test 24, finance_budgets_controller_test 12, finance_budget_planning_test 3, locale_completeness_test 58, gateway_circuit_test 6. 0 failures.
- `npx tsc --noEmit` (Node 24.15): clean (R6).

## F8, journal_source inline retry (Director, 2026-12-10, after the cutover window closed)
- Before the fix: `test/models/concerns/finance_journal_source_inline_retry_test.rb` → `Minitest::UnexpectedError: NotImplementedError: Use a queueing backend to enqueue jobs in the future`.
- After the fix: 1 test, 2 assertions, 0 failures. `test/services/finance/multi_currency/automatic_posting_test.rb` 4 tests and `test/consistency/engine_write_paths_test.rb` 7 tests (983 assertions): 0 failures.

## Verification probes (not committed tests)
V1 ran 7 probes plus budget_security_test, V3 ran Vitest and Rails probes, and A04c ran one probe. All used synthetic data on :5432 or in-memory SQLite. Copies cited by the Fable prompts are in FABLE-PROMPTS/evidence/.

## Not run
There was no full Rails suite, full Vitest run, cargo test, vite build, load or performance measurement, or live advisory audit. The reason is the resource policy while the migration was running on the same Mac.
